/**
 * OpenAI-compatible core for the OpenCode <-> JanitorAI proxy.
 *
 * This file intentionally uses only Web-standard APIs (Request, Response,
 * ReadableStream, fetch, TextEncoder/TextDecoder, crypto) so the exact same
 * implementation runs on Node, Vercel, Netlify and Cloudflare Workers.
 */

import { VERSION, loadConfig, resolveUpstreamModel } from "./config.mjs";

const RETRYABLE_STATUS = new Set([401, 402, 403, 408, 409, 425, 429, 500, 502, 503, 504, 529]);
const MAX_MESSAGES = 1000;
const MODELS_CACHE_MS = 5 * 60 * 1000;
const MODELS_ERROR_CACHE_MS = 60 * 1000;

const state = {
    roundRobin: 0,
    cooldowns: new Map(),
    rate: new Map(),
    liveModels: {
        key: "",
        at: 0,
        ids: null
    },
    liveModelsPending: null
};

/* -------------------------------------------------------------------------- */
/* Public entry point                                                          */
/* -------------------------------------------------------------------------- */

export async function handleRequest(request, cfg) {
    const url = new URL(request.url);
    const path = normalizePath(url.pathname);
    const cors = corsHeaders(request, cfg);

    if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: cors });
    }

    if (path === "/v1/models" || path === "/models") {
        if (request.method !== "GET" && request.method !== "HEAD") {
            return errorResponse(405, "Method not allowed", cfg, cors, "method_not_allowed");
        }
        return modelsResponse(request, cfg, cors);
    }

    if (path === "/v1/chat/completions" || path === "/chat/completions") {
        if (request.method === "GET" || request.method === "HEAD") {
            return jsonResponse({
                status: "ok",
                endpoint: "/v1/chat/completions",
                method: "POST",
                models: cfg.models,
                version: VERSION
            }, 200, cors, {}, request.method === "HEAD");
        }
        if (request.method !== "POST") {
            return errorResponse(405, "Method not allowed", cfg, cors, "method_not_allowed");
        }
        return chatCompletions(request, cfg, cors);
    }

    if (path === "/health" || path === "/healthz" || path === "/v1" || path === "/") {
        if (request.method !== "GET" && request.method !== "HEAD") {
            return errorResponse(405, "Method not allowed", cfg, cors, "method_not_allowed");
        }
        return jsonResponse({
            status: "ok",
            version: VERSION,
            upstream: cfg.upstreamUrl,
            models: cfg.models.length,
            keys: cfg.keys.length,
            auth: cfg.keys.length ? "api_key" : cfg.allowNoKey ? "none" : "missing",
            chub_keys: cfg.chub.keys.length,
            live_models: cfg.liveModels,
            max_input_chars: cfg.maxInputChars,
            context_limit: cfg.contextLimit,
            max_tokens: cfg.defaultMaxTokens,
            max_tokens_cap: cfg.maxTokensCap,
            forward_extra_params: cfg.forwardExtraParams,
            time: new Date().toISOString()
        }, 200, cors, {}, request.method === "HEAD");
    }

    return errorResponse(404, `Unknown endpoint ${path}. Use POST /v1/chat/completions.`, cfg, cors, "not_found");
}

/* -------------------------------------------------------------------------- */
/* Chat completions                                                           */
/* -------------------------------------------------------------------------- */

async function chatCompletions(request, cfg, cors) {
    const started = Date.now();
    let prepared = null;

    try {
        if (!authorized(request, cfg)) {
            return errorResponse(401, "Invalid proxy API key.", cfg, cors, "invalid_api_key");
        }

        if (!allowRequest(request, cfg)) {
            return errorResponse(429, "Rate limit exceeded. Try again shortly.", cfg, cors, "rate_limit_error", {
                "Retry-After": "60"
            });
        }

        const raw = await readRequestBody(request, cfg.maxBodyBytes);
        let body;
        try {
            body = JSON.parse(raw || "{}");
        } catch {
            return errorResponse(400, "Request body must be valid JSON.", cfg, cors, "invalid_json");
        }

        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return errorResponse(400, "Request body must be a JSON object.", cfg, cors, "invalid_request");
        }

        prepared = prepareRequest(body, cfg);
        const result = await callUpstream(prepared, cfg, request.signal);
        const extra = responseHeaders(prepared);

        if (result.status === 200 && result.text !== undefined) {
            // Upstream ignored stream:true and returned plain JSON.
            let data = null;
            try {
                data = JSON.parse(result.text);
            } catch {
                /* fall through to error below */
            }
            if (data && !data.error && Array.isArray(data.choices)) {
                result.detach?.();
                return prepared.stream
                    ? streamFromCompletion(data, prepared, cfg, cors)
                    : jsonResponse(normalizeCompletion(data, prepared, cfg), 200, cors, extra);
            }
            return upstreamFailure(result, cfg, cors);
        }

        if (result.status !== 200) {
            return upstreamFailure(result, cfg, cors);
        }

        if (prepared.stream && result.response?.body) {
            return streamResponse(result, prepared, cfg, cors, request.signal);
        }

        return nonStreamResponse(result, prepared, cfg, cors);
    } catch (error) {
        if (request.signal?.aborted) {
            return new Response(null, { status: 499, headers: cors });
        }

        const status = Number(error?.status) || 502;
        const message = status >= 500
            ? `Proxy request failed: ${shortError(error)}`
            : String(error?.message || "Bad request");

        log(cfg, "error", `[proxy] ${status} model=${prepared?.id || "-"} ms=${Date.now() - started} ${shortError(error)}`);

        return jsonResponse({
            error: {
                message,
                type: error?.code || (status >= 500 ? "proxy_error" : "invalid_request"),
                ...(error?.allowedModels ? { allowed_models: error.allowedModels } : {})
            }
        }, status, cors);
    }
}

function prepareRequest(body, cfg) {
    const { requested, id } = resolveUpstreamModel(body.model, cfg);

    const messages = normalizeMessages(body, cfg);
    if (!messages.length) {
        const error = new Error("messages must contain at least one valid chat message.");
        error.status = 400;
        error.code = "invalid_messages";
        throw error;
    }

    const limits = cfg.modelLimits[id] || {};
    const outputCap = Math.max(1, Math.min(cfg.maxTokensCap, limits.output || cfg.maxTokensCap));
    const requestedMax = integerOrNull(body.max_tokens ?? body.max_completion_tokens ?? body.max_new_tokens);
    let maxTokens = requestedMax && requestedMax > 0 ? requestedMax : cfg.defaultMaxTokens;
    maxTokens = Math.max(1, Math.min(maxTokens, outputCap));

    const contextLimit = Math.max(1024, Math.min(cfg.contextLimit, limits.context || cfg.contextLimit));
    const trimmed = trimMessages(messages, contextLimit, maxTokens);
    const charTrimmed = trimMessagesToChars(trimmed.messages, cfg.maxInputChars);
    const cleaned = charTrimmed.messages;
    const inputChars = serializedMessagesLength(cleaned);

    log(cfg, "debug", `[proxy] request model=${id} messages=${cleaned.length} chars=${inputChars}`
        + ` max_tokens=${maxTokens} stream=${body.stream === true}`);

    const wantsStream = body.stream === true || body.stream === "true";
    const payload = {
        model: id,
        messages: cleaned,
        stream: wantsStream,
        max_tokens: maxTokens
    };

    const temperature = clampNumber(finiteNumber(body.temperature) ?? cfg.temperature, 0, 2);
    if (temperature !== null) payload.temperature = temperature;

    const topP = clampNumber(finiteNumber(body.top_p) ?? cfg.topP, 0.001, 1);
    if (topP !== null) payload.top_p = topP;

    const stop = normalizeStop(body.stop ?? body.stop_sequences);
    if (stop) payload.stop = stop;

    const presence = clampNumber(finiteNumber(body.presence_penalty), -2, 2);
    if (presence !== null) payload.presence_penalty = presence;

    const frequency = clampNumber(finiteNumber(body.frequency_penalty), -2, 2);
    if (frequency !== null) payload.frequency_penalty = frequency;

    if (cfg.forwardExtraParams) {
        const topK = integerOrNull(body.top_k);
        if (topK !== null && topK > 0) payload.top_k = Math.min(topK, 1000);

        const repetition = clampNumber(finiteNumber(body.repetition_penalty), 0, 2);
        if (repetition !== null) payload.repetition_penalty = repetition;

        const minP = clampNumber(finiteNumber(body.min_p), 0, 1);
        if (minP !== null) payload.min_p = minP;
    }

    const effort = String(body.reasoning_effort || cfg.reasoningEffort || "").toLowerCase();
    if (["low", "medium", "high"].includes(effort)) payload.reasoning_effort = effort;

    const seed = integerOrNull(body.seed);
    if (seed !== null) payload.seed = seed;

    return {
        requested,
        id,
        stream: wantsStream,
        maxTokens,
        trimmed: trimmed.trimmed + charTrimmed.trimmed,
        inputChars,
        messageCount: cleaned.length,
        payload
    };
}

function normalizeMessages(body, cfg) {
    let input = body.messages;

    if (typeof input === "string") input = [{ role: "user", content: input }];
    if ((!Array.isArray(input) || !input.length) && typeof body.prompt === "string") {
        input = [{ role: "user", content: body.prompt }];
    }
    if (!Array.isArray(input)) {
        const error = new Error("messages must be an array of {role, content} objects.");
        error.status = 400;
        error.code = "invalid_messages";
        throw error;
    }
    if (input.length > MAX_MESSAGES) {
        input = input.slice(-MAX_MESSAGES);
    }

    const normalized = [];

    for (const raw of input) {
        if (!raw || typeof raw !== "object") continue;

        let role = String(raw.role || "user").toLowerCase();
        if (role === "developer") role = "system";
        else if (role === "function") role = "tool";
        else if (!["system", "user", "assistant", "tool"].includes(role)) role = "user";

        const content = normalizeContent(raw.content);
        const hasText = typeof content === "string" ? content.length > 0 : Array.isArray(content) && content.length > 0;
        const hasTools = Array.isArray(raw.tool_calls) && raw.tool_calls.length > 0;

        if (!hasText && !hasTools) continue;

        const message = { role, content };
        if (role === "tool" && raw.tool_call_id) message.tool_call_id = String(raw.tool_call_id);
        if (hasTools) message.tool_calls = raw.tool_calls;

        normalized.push(message);
    }

    // Fold every system/developer message into one leading system message.
    // Chat templates handled by the upstream models usually only honour the
    // first system message, and JanitorAI may split the character card.
    const systems = normalized.filter((message) => message.role === "system");
    const rest = normalized.filter((message) => message.role !== "system");

    let systemText = systems
        .map((message) => contentToText(message.content))
        .filter(Boolean)
        .join("\n\n")
        .trim();

    if (cfg.forceEnglishReasoning) {
        const note = "Reasoning language: respond and think in English only.";
        systemText = systemText ? `${systemText}\n\n[${note}]` : `[${note}]`;
    }

    if (systemText) rest.unshift({ role: "system", content: systemText });

    // Merge consecutive same-role text messages. Janitor can split a persona
    // and the user's line (or send an OOC note before the scene) as separate
    // user messages; some upstreams reject non-alternating roles, and models
    // follow one merged turn better than two half-turns.
    const coalesced = [];
    for (const message of rest) {
        const previous = coalesced[coalesced.length - 1];
        if (
            previous
            && previous.role === message.role
            && message.role !== "tool"
            && !previous.tool_calls
            && !message.tool_calls
            && typeof previous.content === "string"
            && typeof message.content === "string"
        ) {
            previous.content = `${previous.content}\n\n${message.content}`;
            continue;
        }
        coalesced.push({ ...message });
    }

    return coalesced;
}

function normalizeContent(content) {
    if (typeof content === "string") return content;
    if (content === null || content === undefined) return "";

    if (Array.isArray(content)) {
        const parts = [];

        for (const part of content) {
            if (typeof part === "string") {
                if (part) parts.push({ type: "text", text: part });
                continue;
            }
            if (!part || typeof part !== "object") continue;

            if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string") {
                if (part.text) parts.push({ type: "text", text: part.text });
                continue;
            }

            if (part.type === "image_url" && part.image_url) {
                const url = typeof part.image_url === "string" ? part.image_url : part.image_url.url;
                if (url) parts.push({ type: "image_url", image_url: { url: String(url) } });
            }
        }

        if (!parts.length) return "";
        if (parts.every((part) => part.type === "text")) {
            return parts.map((part) => part.text).join("");
        }
        return parts;
    }

    return String(content);
}

function contentToText(content) {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
        return content
            .map((part) => {
                if (typeof part === "string") return part;
                if (part?.type === "text") return part.text || "";
                if (part?.type === "image_url") return "[image]";
                return "";
            })
            .join("");
    }
    return content === null || content === undefined ? "" : String(content);
}

/* -------------------------------------------------------------------------- */
/* Context window management                                                  */
/* -------------------------------------------------------------------------- */

function trimMessages(messages, contextLimit, maxOutputTokens) {
    const budget = Math.max(512, contextLimit - maxOutputTokens - 256);
    const before = estimateTokens(messages);

    if (before <= budget) return { messages, trimmed: 0 };

    let system = messages[0]?.role === "system" ? messages[0] : null;
    const rest = system ? messages.slice(1) : messages.slice();

    if (system) {
        const systemBudget = Math.floor(budget * 0.5);
        if (estimateTokens([system]) > systemBudget) {
            system = {
                ...system,
                content: truncateText(contentToText(system.content), systemBudget)
            };
        }
    }

    let used = system ? estimateTokens([system]) : 0;
    const kept = [];

    for (let i = rest.length - 1; i >= 0; i--) {
        const message = rest[i];
        const cost = estimateTokens([message]);

        if (used + cost > budget) {
            if (!kept.length) {
                const remaining = budget - used - 8;
                const text = contentToText(message.content);
                if (remaining > 64 && text) {
                    kept.unshift({ ...message, content: truncateText(text, remaining) });
                }
            }
            break;
        }

        kept.unshift(message);
        used += cost;
    }

    return {
        messages: system ? [system, ...kept] : kept,
        trimmed: Math.max(0, rest.length - kept.length)
    };
}

function serializedMessagesLength(messages) {
    if (!messages.length) return 2;
    return 2
        + messages.reduce((total, message) => total + JSON.stringify(message).length, 0)
        + messages.length - 1;
}

/**
 * Some upstreams enforce a character limit instead of a token window (the
 * Pollinations anonymous tier allows 16,000 characters for messages + tools).
 * Keep the newest turns and truncate the character card only when necessary.
 */
function trimMessagesToChars(messages, maxChars) {
    if (!maxChars || maxChars < 256 || !messages.length) {
        return { messages, trimmed: 0 };
    }

    if (serializedMessagesLength(messages) <= maxChars) {
        return { messages, trimmed: 0 };
    }

    let system = messages[0]?.role === "system" ? messages[0] : null;
    const rest = system ? messages.slice(1) : messages.slice();
    let trimmed = 0;

    if (system) {
        // Character cards are usually the biggest message. Give the system
        // prompt at most 55% of the character budget, leaving room for chat.
        const systemCap = Math.max(400, Math.floor(maxChars * 0.55));
        if (JSON.stringify(system).length > systemCap) {
            const overhead = JSON.stringify({ ...system, content: "" }).length;
            system = {
                ...system,
                content: truncateChars(
                    contentToText(system.content),
                    Math.max(120, systemCap - overhead - 8)
                )
            };
        }
    }

    const kept = [];
    let used = 2 + (system ? JSON.stringify(system).length : 0);
    let haveAny = Boolean(system);

    for (let i = rest.length - 1; i >= 0; i--) {
        const message = rest[i];
        const comma = haveAny ? 1 : 0;
        const messageLength = JSON.stringify(message).length;

        if (used + comma + messageLength <= maxChars) {
            kept.unshift(message);
            used += comma + messageLength;
            haveAny = true;
            continue;
        }

        if (!kept.length) {
            // Nothing fits yet. Keep a truncated version of the newest turn so
            // the request is still a valid conversation.
            const text = contentToText(message.content);
            let available = maxChars - used - comma - 40;

            while (available > 64 && text) {
                const candidate = { ...message, content: truncateChars(text, available) };
                const candidateLength = JSON.stringify(candidate).length;

                if (used + comma + candidateLength <= maxChars) {
                    kept.unshift(candidate);
                    used += comma + candidateLength;
                    haveAny = true;
                    break;
                }

                available = Math.floor(available * 0.8);
            }

            // The newest turn was kept (possibly shortened); older ones dropped.
            trimmed += i;
        } else {
            trimmed += i + 1;
        }
        break;
    }

    return {
        messages: system ? [system, ...kept] : kept,
        trimmed
    };
}

function truncateChars(text, maxChars) {
    const value = text || "";
    const limit = Math.max(0, Math.floor(maxChars));
    if (value.length <= limit) return value;
    if (limit <= 32) return value.slice(0, limit);

    const marker = "\n...[truncated]...\n";
    const head = Math.max(0, Math.floor((limit - marker.length) * 0.7));
    const tail = Math.max(0, limit - marker.length - head);
    return `${value.slice(0, head)}${marker}${tail ? value.slice(-tail) : ""}`;
}

function estimateTokens(messages) {
    let total = 0;
    for (const message of messages) {
        let text = contentToText(message.content);
        if (message.tool_calls) text += JSON.stringify(message.tool_calls);
        total += 4 + estimateTextTokens(text);
    }
    return total;
}

function estimateTextTokens(text) {
    if (!text) return 0;
    let ascii = 0;
    let other = 0;

    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) < 128) ascii++;
        else other++;
    }

    return Math.ceil(ascii / 4 + other * 1.1);
}

function truncateText(text, maxTokens) {
    if (!text) return "";
    if (estimateTextTokens(text) <= maxTokens) return text;

    const maxChars = Math.max(200, Math.floor(maxTokens));
    if (text.length <= maxChars) return text;

    const head = Math.floor(maxChars * 0.6);
    const tail = Math.max(0, maxChars - head - 24);
    return `${text.slice(0, head)}\n...[truncated]...\n${tail ? text.slice(-tail) : ""}`;
}

/* -------------------------------------------------------------------------- */
/* Upstream request / key failover                                            */
/* -------------------------------------------------------------------------- */

async function callUpstream(prepared, cfg, clientSignal) {
    const usesChub = prepared.id === "mythomax" && cfg.chub.keys.length > 0;
    const keys = usesChub
        ? cfg.chub.keys
        : cfg.keys.length ? cfg.keys : cfg.allowNoKey ? [""] : [];
    const url = usesChub ? cfg.chub.url : cfg.upstreamUrl;

    if (!keys.length) {
        const error = new Error(
            usesChub
                ? "No Chub keys configured. Set CHUB_KEY_1."
                : "No OpenCode keys configured. Set OPENCODE_KEY_1 (or OPENCODE_KEYS), or set ALLOW_NO_KEY=1 for a keyless upstream."
        );
        error.status = 500;
        error.code = "no_api_keys";
        throw error;
    }

    const payload = {
        ...prepared.payload,
        model: usesChub ? cfg.chub.upstreamModel : prepared.id
    };

    const uniqueKeys = Array.from(new Set(keys));
    const ordered = cfg.keyStrategy === "first" ? uniqueKeys : rotate(uniqueKeys, state.roundRobin++);
    const cooled = ordered.filter((key) => !isCoolingDown(key));
    const candidates = cooled.length ? cooled : ordered;

    let lastResult = null;

    for (let attempt = 0; attempt < candidates.length; attempt++) {
        if (clientSignal?.aborted) break;

        const key = candidates[attempt];
        const controller = new AbortController();
        const onClientAbort = () => controller.abort();
        let detach = () => {};

        if (clientSignal) {
            if (clientSignal.aborted) controller.abort();
            else {
                clientSignal.addEventListener("abort", onClientAbort, { once: true });
                detach = () => {
                    try {
                        clientSignal.removeEventListener("abort", onClientAbort);
                    } catch {
                        /* ignore */
                    }
                };
            }
        }

        const timeout = setTimeout(() => controller.abort(), cfg.upstreamTimeoutMs);
        let response;

        try {
            const headers = {
                "Content-Type": "application/json",
                "Accept": prepared.stream ? "text/event-stream" : "application/json"
            };

            if (usesChub) {
                headers["samwise"] = key;
                headers["CH-API-KEY"] = key;
            } else if (key) {
                headers["Authorization"] = `Bearer ${key}`;
            }

            response = await fetch(url, {
                method: "POST",
                headers,
                body: JSON.stringify(payload),
                signal: controller.signal
            });
        } catch (error) {
            clearTimeout(timeout);
            detach();

            const abortedByClient = Boolean(clientSignal?.aborted);
            if (abortedByClient) {
                const clientError = new Error("Client closed request.");
                clientError.status = 499;
                throw clientError;
            }

            const timedOut = controller.signal.aborted || /abort/i.test(String(error?.name || ""));
            lastResult = {
                status: timedOut ? 504 : 502,
                text: timedOut ? "Upstream request timed out." : shortError(error),
                headers: null
            };

            log(cfg, "warn", `[proxy] upstream ${lastResult.status} model=${prepared.id} attempt=${attempt + 1}/${candidates.length}`);

            if (attempt < candidates.length - 1) await sleep(backoffMs(attempt), clientSignal);
            continue;
        }

        clearTimeout(timeout);

        if (response.status === 200) {
            const contentType = (response.headers.get("content-type") || "").toLowerCase();

            // A stream was requested but the upstream returned JSON. Read it
            // here so the caller can either stream-synthesise it or error out.
            if (prepared.stream && contentType.includes("application/json")) {
                const text = await safeReadText(response, 16 * 1024 * 1024);
                detach();
                clearCooldown(key);
                return { status: 200, text, json: true, response, headers: response.headers };
            }

            clearCooldown(key);
            return { status: 200, response, controller, detach, headers: response.headers };
        }

        const text = await safeReadText(response, 64 * 1024);
        detach();

        lastResult = {
            status: response.status,
            text,
            headers: response.headers
        };

        if (!RETRYABLE_STATUS.has(response.status)) {
            return lastResult;
        }

        markCooldown(key, response);

        log(cfg, "warn", `[proxy] upstream ${response.status} model=${prepared.id} attempt=${attempt + 1}/${candidates.length}`);

        if (attempt < candidates.length - 1) await sleep(backoffMs(attempt), clientSignal);
    }

    return lastResult || { status: 502, text: "Upstream unavailable.", headers: null };
}

function rotate(list, offset) {
    if (!list.length) return [];
    const index = Math.abs(offset) % list.length;
    return [...list.slice(index), ...list.slice(0, index)];
}

function backoffMs(attempt) {
    return Math.min(150 * 2 ** attempt, 600) + Math.floor(Math.random() * 100);
}

async function sleep(ms, signal) {
    if (!ms) return;
    if (signal?.aborted) return;

    await new Promise((resolve) => {
        if (!signal) {
            setTimeout(resolve, ms);
            return;
        }

        const timeout = setTimeout(done, ms);
        function done() {
            clearTimeout(timeout);
            try {
                signal.removeEventListener("abort", done);
            } catch {
                /* ignore */
            }
            resolve();
        }
        signal.addEventListener("abort", done, { once: true });
    });
}

function markCooldown(key, response) {
    const retryAfter = parseRetryAfter(response?.headers?.get?.("retry-after"));
    const defaultMs = response?.status === 402 ? 120000 : 30000;
    const ms = Math.min(Math.max(retryAfter ?? defaultMs, 5000), 180000);

    state.cooldowns.set(key, Date.now() + ms);
    if (state.cooldowns.size > 1000) {
        const now = Date.now();
        for (const [candidate, until] of state.cooldowns) {
            if (until <= now) state.cooldowns.delete(candidate);
        }
    }
}

function isCoolingDown(key) {
    const until = state.cooldowns.get(key);
    if (!until) return false;
    if (until <= Date.now()) {
        state.cooldowns.delete(key);
        return false;
    }
    return true;
}

function clearCooldown(key) {
    if (state.cooldowns.has(key)) state.cooldowns.delete(key);
}

function parseRetryAfter(value) {
    if (!value) return null;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const time = Date.parse(value);
    if (Number.isFinite(time)) return Math.max(0, time - Date.now());
    return null;
}

/* -------------------------------------------------------------------------- */
/* Upstream responses                                                         */
/* -------------------------------------------------------------------------- */

async function nonStreamResponse(result, prepared, cfg, cors) {
    let text;

    try {
        text = await safeReadText(result.response, 16 * 1024 * 1024);
    } finally {
        result.detach?.();
        try {
            result.controller?.abort();
        } catch {
            /* ignore */
        }
    }

    let data;
    try {
        data = JSON.parse(text);
    } catch {
        return jsonResponse({
            error: { message: "Upstream returned invalid JSON.", type: "upstream_error" }
        }, 502, cors);
    }

    if (data?.error) {
        return upstreamFailure({ status: 502, text, headers: result.headers }, cfg, cors);
    }

    return jsonResponse(normalizeCompletion(data, prepared, cfg), 200, cors, responseHeaders(prepared));
}

function normalizeCompletion(data, prepared, cfg) {
    const choices = Array.isArray(data?.choices) ? data.choices : [];
    const meta = completionMeta(data, prepared);

    const normalizedChoices = choices.map((choice, index) => {
        const source = choice?.message || {};
        let content = contentFromMessage(source);
        const reasoning = typeof source.reasoning_content === "string"
            ? source.reasoning_content
            : typeof source.reasoning === "string"
                ? source.reasoning
                : "";

        if (!content && cfg.fallbackToReasoning && reasoning) content = reasoning;

        const message = { role: "assistant", content };
        if (Array.isArray(source.tool_calls) && source.tool_calls.length) {
            message.tool_calls = source.tool_calls;
        }
        if (cfg.includeReasoning && reasoning) {
            message.reasoning_content = reasoning;
            message.reasoning = reasoning;
        }

        return {
            index: Number.isInteger(choice?.index) ? choice.index : index,
            message,
            finish_reason: choice?.finish_reason || "stop"
        };
    });

    if (!normalizedChoices.length) {
        normalizedChoices.push({
            index: 0,
            message: { role: "assistant", content: "" },
            finish_reason: "stop"
        });
    }

    const completion = {
        id: meta.id,
        object: "chat.completion",
        created: meta.created,
        model: prepared.requested || prepared.id,
        choices: normalizedChoices
    };

    if (data?.usage && typeof data.usage === "object") completion.usage = data.usage;
    if (typeof data?.system_fingerprint === "string") completion.system_fingerprint = data.system_fingerprint;

    return completion;
}

function streamResponse(result, prepared, cfg, cors, clientSignal) {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let reader = null;
    let closed = false;

    const stream = new ReadableStream({
        async start(controller) {
            reader = result.response.body.getReader();

            let buffer = "";
            let roleSent = false;
            let finishSent = false;
            let finishReason = null;
            let upstreamDone = false;
            let clientDone = false;
            let errorSent = false;
            let lastActivity = Date.now();
            let lastSent = Date.now();
            let usage = null;
            const meta = completionMeta({}, prepared);

            const enqueue = (text) => {
                if (closed) return;
                try {
                    controller.enqueue(encoder.encode(text));
                    lastSent = Date.now();
                } catch {
                    closed = true;
                }
            };

            const send = (payload) => enqueue(`data: ${JSON.stringify(payload)}\n\n`);

            const sendChunk = (delta, finish = null, usagePayload = null) => {
                const payload = {
                    id: meta.id,
                    object: "chat.completion.chunk",
                    created: meta.created,
                    model: meta.model,
                    choices: [{ index: 0, delta: delta || {}, finish_reason: finish }]
                };
                // Attach usage to the finish chunk instead of sending an
                // OpenAI-style choices:[] chunk. JanitorAI's parser is happier
                // when every chunk has a choice, and OpenAI clients accept
                // usage on the final chunk too.
                if (usagePayload) payload.usage = usagePayload;
                send(payload);
            };

            const ensureRole = () => {
                if (roleSent) return;
                roleSent = true;
                sendChunk({ role: "assistant" });
            };

            const processLine = (line) => {
                if (upstreamDone || errorSent) return;

                const trimmed = line.replace(/\r$/, "");
                if (!trimmed || trimmed.startsWith(":")) return;
                if (!trimmed.startsWith("data:")) return;

                const payload = trimmed.slice(5).trimStart();
                if (!payload) return;
                if (payload === "[DONE]") {
                    upstreamDone = true;
                    return;
                }

                let chunk;
                try {
                    chunk = JSON.parse(payload);
                } catch {
                    return;
                }

                if (chunk?.id) meta.id = String(chunk.id);
                if (chunk?.created !== undefined) {
                    const created = Number(chunk.created);
                    if (Number.isFinite(created)) meta.created = created;
                }

                if (chunk?.error) {
                    ensureRole();
                    send({ error: normalizeError(chunk).error });
                    errorSent = true;
                    upstreamDone = true;
                    return;
                }

                if (chunk?.usage) usage = chunk.usage;

                const choice = Array.isArray(chunk?.choices) ? chunk.choices[0] : null;
                if (!choice) return;

                ensureRole();
                const delta = choice.delta || {};

                const reasoning = delta.reasoning_content ?? delta.reasoning;
                if (cfg.includeReasoning && typeof reasoning === "string" && reasoning.length) {
                    sendChunk({ reasoning_content: reasoning, reasoning });
                }

                if (typeof delta.content === "string" && delta.content.length) {
                    sendChunk({ content: delta.content });
                } else if (Array.isArray(delta.content) && delta.content.length) {
                    sendChunk({ content: delta.content });
                }

                if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
                    sendChunk({ tool_calls: delta.tool_calls });
                }

                if (choice.finish_reason) finishReason = String(choice.finish_reason);
            };

            // Send a comment when the client has been quiet for a while. This
            // also covers reasoning-only periods, where the upstream is busy
            // but every chunk is filtered out by INCLUDE_REASONING=0.
            const heartbeat = setInterval(() => {
                if (Date.now() - lastSent > 15000) {
                    enqueue(": keep-alive\n\n");
                }
            }, 5000);

            const idle = setInterval(() => {
                if (Date.now() - lastActivity > cfg.streamIdleTimeoutMs) {
                    try {
                        result.controller?.abort();
                    } catch {
                        /* ignore */
                    }
                }
            }, 5000);

            try {
                while (!upstreamDone && !errorSent) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    lastActivity = Date.now();
                    buffer += decoder.decode(value, { stream: true });

                    const lines = buffer.split("\n");
                    buffer = lines.pop() || "";

                    for (const line of lines) {
                        processLine(line);
                        if (upstreamDone || errorSent) break;
                    }
                }

                buffer += decoder.decode();
                if (buffer.trim()) processLine(buffer);

                if (!errorSent && !finishSent) {
                    ensureRole();
                    finishSent = true;
                    sendChunk({}, finishReason || "stop", usage);
                }

                if (!clientDone) {
                    clientDone = true;
                    enqueue("data: [DONE]\n\n");
                }
            } catch (error) {
                if (!clientSignal?.aborted && !closed) {
                    enqueue(`data: ${JSON.stringify({
                        error: {
                            message: `Upstream stream failed: ${shortError(error)}`,
                            type: "upstream_error",
                            code: null
                        }
                    })}\n\n`);
                    enqueue("data: [DONE]\n\n");
                }
            } finally {
                clearInterval(heartbeat);
                clearInterval(idle);
                try {
                    await reader.cancel();
                } catch {
                    /* ignore */
                }
                result.detach?.();
                try {
                    result.controller?.abort();
                } catch {
                    /* ignore */
                }
                if (!closed) {
                    try {
                        controller.close();
                    } catch {
                        /* ignore */
                    }
                }
                closed = true;
            }
        },

        cancel() {
            closed = true;
            try {
                reader?.cancel();
            } catch {
                /* ignore */
            }
            result.detach?.();
            try {
                result.controller?.abort();
            } catch {
                /* ignore */
            }
        }
    });

    return new Response(stream, {
        status: 200,
        headers: sseHeaders(cors, prepared)
    });
}

function streamFromCompletion(data, prepared, cfg, cors) {
    const meta = completionMeta(data, prepared);
    const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
    const source = choice?.message || {};
    let content = contentFromMessage(source);
    const reasoning = typeof source.reasoning_content === "string"
        ? source.reasoning_content
        : typeof source.reasoning === "string"
            ? source.reasoning
            : "";

    if (!content && cfg.fallbackToReasoning && reasoning) content = reasoning;

    const chunk = (delta, finish = null, usage = null) => {
        const payload = {
            id: meta.id,
            object: "chat.completion.chunk",
            created: meta.created,
            model: meta.model,
            choices: [{ index: 0, delta, finish_reason: finish }]
        };
        if (usage) payload.usage = usage;
        return payload;
    };

    let body = "";
    body += `data: ${JSON.stringify(chunk({ role: "assistant" }))}\n\n`;
    if (cfg.includeReasoning && reasoning) {
        body += `data: ${JSON.stringify(chunk({ reasoning_content: reasoning, reasoning }))}\n\n`;
    }
    if (content) body += `data: ${JSON.stringify(chunk({ content }))}\n\n`;
    body += `data: ${JSON.stringify(chunk({}, choice?.finish_reason || "stop", data?.usage))}\n\n`;
    body += "data: [DONE]\n\n";

    return new Response(body, {
        status: 200,
        headers: sseHeaders(cors, prepared)
    });
}

function completionMeta(data, prepared) {
    const created = Number(data?.created);
    return {
        id: data?.id ? String(data.id) : randomId(),
        created: Number.isFinite(created) ? created : Math.floor(Date.now() / 1000),
        model: prepared.requested || prepared.id
    };
}

function contentFromMessage(message) {
    const content = message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
        return content
            .map((part) => {
                if (typeof part === "string") return part;
                if (part?.type === "text") return part.text || "";
                return "";
            })
            .join("");
    }
    return "";
}

function upstreamFailure(result, cfg, cors) {
    let parsed = null;
    if (result.text) {
        try {
            parsed = JSON.parse(result.text);
        } catch {
            /* not JSON */
        }
    }

    const payload = parsed
        ? normalizeError(parsed)
        : {
            error: {
                message: String(result.text || "Upstream request failed.").slice(0, 1200),
                type: "upstream_error",
                code: null
            }
        };

    let status = Number(result.status);
    if (!status || status < 400 || status > 599 || status === 499) status = 502;

    if (status === 401) {
        payload.error.message = "Upstream rejected the API key (401). Check OPENCODE_KEY_1 / OPENCODE_KEYS.";
    }
    if (status === 400 && /model is unavailable/i.test(payload.error.message)) {
        payload.error.message += " Check /v1/models for the current free model ids.";
    }

    log(cfg, "warn", `[proxy] returning upstream ${status}: ${payload.error.message.slice(0, 200)}`);

    const extra = {};
    const retryAfter = result.headers?.get?.("retry-after");
    if (retryAfter) extra["Retry-After"] = retryAfter;

    return jsonResponse(payload, status, cors, extra);
}

function normalizeError(data) {
    let source = data?.error ?? data;
    if (typeof source === "string") source = { message: source };
    if (!source || typeof source !== "object") source = {};

    let message = source.message || data?.message || "Upstream request failed.";
    if (typeof message !== "string") {
        try {
            message = JSON.stringify(message);
        } catch {
            message = String(message);
        }
    }

    message = message.replace(/\s+/g, " ").trim().slice(0, 1200);

    let type = source.type || data?.type || "upstream_error";
    if (type === "error") type = "upstream_error";

    let code = source.code ?? null;
    if (/free usage limit/i.test(message)) {
        code = "free_usage_limit";
        type = "FreeUsageLimitError";
    }

    return {
        error: {
            message,
            type: String(type),
            code
        }
    };
}

/* -------------------------------------------------------------------------- */
/* Models                                                                     */
/* -------------------------------------------------------------------------- */

async function modelsResponse(request, cfg, cors) {
    const ids = await getModelIds(cfg);
    const data = ids.map((id) => ({
        id,
        object: "model",
        created: 1700000000,
        owned_by: id === "mythomax" ? "chub" : "proxy"
    }));

    return jsonResponse({ object: "list", data }, 200, cors, {}, request.method === "HEAD");
}

async function getModelIds(cfg) {
    let ids = cfg.models;

    if (cfg.liveModels && !cfg.modelsFromEnv && (cfg.keys.length || cfg.allowNoKey)) {
        const live = await fetchLiveModels(cfg);
        if (live?.length) {
            ids = live;
            if (!ids.includes(cfg.defaultModel)) ids = [cfg.defaultModel, ...ids];
        }
    }

    if (cfg.chub.keys.length && cfg.models.includes("mythomax")) ids = [...ids, "mythomax"];

    const unique = [...new Set(ids.filter(Boolean))];
    unique.sort((a, b) => {
        if (a === cfg.defaultModel) return -1;
        if (b === cfg.defaultModel) return 1;
        return a.localeCompare(b);
    });

    return unique;
}

async function fetchLiveModels(cfg) {
    const cacheKey = `${cfg.upstreamUrl}|${cfg.includePaid ? "paid" : "free"}`;
    const now = Date.now();

    if (state.liveModels.key === cacheKey) {
        if (state.liveModels.ids && now - state.liveModels.at < MODELS_CACHE_MS) {
            return state.liveModels.ids;
        }
        if (!state.liveModels.ids && now - state.liveModels.at < MODELS_ERROR_CACHE_MS) {
            return null;
        }
    }

    if (state.liveModelsPending) {
        try {
            return await state.liveModelsPending;
        } catch {
            return null;
        }
    }

    state.liveModelsPending = (async () => {
        // Keyless upstreams get one attempt with no Authorization header.
        const keys = cfg.keys.length ? cfg.keys.slice(0, 3) : [""];

        for (const key of keys) {
            try {
                const headers = { Accept: "application/json" };
                if (key) headers.Authorization = `Bearer ${key}`;

                const response = await fetchWithTimeout(cfg.modelsUrl, { headers }, 5000);
                if (!response.ok) continue;

                const json = await response.json();
                if (!Array.isArray(json?.data)) continue;

                // A keyless upstream is configured explicitly, so trust its
                // list instead of applying OpenCode's free/chat metadata rules.
                const ids = json.data
                    .filter((model) => cfg.allowNoKey
                        ? typeof model?.id === "string"
                        : isChatCompletionsModel(model, cfg.includePaid))
                    .map((model) => model.id)
                    .filter(Boolean);

                if (ids.length) {
                    state.liveModels = {
                        key: cacheKey,
                        at: Date.now(),
                        ids: [...new Set(ids)]
                    };
                    return state.liveModels.ids;
                }
            } catch {
                /* try the next key */
            }
        }

        state.liveModels = { key: cacheKey, at: Date.now(), ids: null };
        return null;
    })();

    try {
        return await state.liveModelsPending;
    } finally {
        state.liveModelsPending = null;
    }
}

function isChatCompletionsModel(model, includePaid) {
    if (!model || typeof model.id !== "string") return false;
    if (model.type && model.type !== "chat") return false;

    const recommended = model.recommended_api || "";
    const chatApi = Boolean(model.api?.["chat-completions"]);
    if (recommended !== "chat-completions" && !chatApi) return false;

    if (includePaid) return true;

    const zeroCost = model.cost?.text?.output?.price === 0 || model.cost?.output?.price === 0;
    return model.id.endsWith("-free") || zeroCost;
}

async function fetchWithTimeout(url, options, ms) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);

    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

/* -------------------------------------------------------------------------- */
/* Request helpers                                                            */
/* -------------------------------------------------------------------------- */

async function readRequestBody(request, maxBytes) {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength && contentLength > maxBytes) {
        const error = new Error("Request body is too large.");
        error.status = 413;
        error.code = "payload_too_large";
        throw error;
    }

    if (!request.body) return "";

    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    const chunks = [];
    let size = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            size += value.byteLength;
            if (size > maxBytes) {
                try {
                    await reader.cancel();
                } catch {
                    /* ignore */
                }
                const error = new Error("Request body is too large.");
                error.status = 413;
                error.code = "payload_too_large";
                throw error;
            }

            chunks.push(value);
        }

        const merged = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
        }

        return decoder.decode(merged);
    } finally {
        try {
            reader.releaseLock();
        } catch {
            /* ignore */
        }
    }
}

function authorized(request, cfg) {
    if (!cfg.accessKey) return true;

    const auth = request.headers.get("authorization") || "";
    const bearer = auth.replace(/^Bearer\s+/i, "").trim();
    const apiKey = (request.headers.get("x-api-key") || request.headers.get("api-key") || "").trim();
    const queryKey = new URL(request.url).searchParams.get("key") || "";

    return bearer === cfg.accessKey || apiKey === cfg.accessKey || queryKey === cfg.accessKey;
}

function allowRequest(request, cfg) {
    if (!cfg.rateLimitPerMin) return true;

    // Prefer the headers a tunnel/proxy sets itself; x-forwarded-for is the
    // easiest one for a client to spoof.
    const ip = (
        request.headers.get("cf-connecting-ip") ||
        request.headers.get("x-real-ip") ||
        request.headers.get("x-forwarded-for") ||
        "unknown"
    ).split(",")[0].trim();

    const now = Date.now();
    const windowMs = 60000;
    let bucket = state.rate.get(ip);

    if (!bucket || now - bucket.start >= windowMs) {
        bucket = { start: now, count: 0 };
        state.rate.set(ip, bucket);
    }

    bucket.count++;

    if (state.rate.size > 5000) {
        for (const [candidate, entry] of state.rate) {
            if (now - entry.start > windowMs) state.rate.delete(candidate);
        }
    }

    return bucket.count <= cfg.rateLimitPerMin;
}

/* -------------------------------------------------------------------------- */
/* Response helpers                                                           */
/* -------------------------------------------------------------------------- */

function corsHeaders(request, cfg) {
    const origin = request.headers.get("origin") || "";
    let allowOrigin = "*";

    if (cfg.allowedOrigins !== "*") {
        const allowed = cfg.allowedOrigins
            .split(",")
            .map((entry) => entry.trim())
            .filter(Boolean);
        allowOrigin = allowed.includes(origin) ? origin : "";
    }

    const headers = {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, X-Requested-With, X-Api-Key, Api-Key",
        "Access-Control-Expose-Headers": "X-Proxy-Model, X-Proxy-Requested-Model, X-Proxy-Trimmed, X-Proxy-Input-Chars, X-Proxy-Messages, X-Proxy-Max-Tokens",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin"
    };

    if (allowOrigin) headers["Access-Control-Allow-Origin"] = allowOrigin;

    return headers;
}

function jsonResponse(data, status, cors, extra = {}, head = false) {
    return new Response(head ? null : JSON.stringify(data), {
        status,
        headers: {
            ...cors,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            ...extra
        }
    });
}

function errorResponse(status, message, cfg, cors, code, extra = {}) {
    return jsonResponse({
        error: { message, type: code || "proxy_error", code: code || null }
    }, status, cors, extra);
}

function sseHeaders(cors, prepared) {
    return {
        ...cors,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
        ...responseHeaders(prepared)
    };
}

function responseHeaders(prepared) {
    if (!prepared) return {};
    const headers = {
        "X-Proxy-Model": safeHeader(prepared.id),
        "X-Proxy-Requested-Model": safeHeader(prepared.requested || prepared.id),
        "X-Proxy-Input-Chars": String(prepared.inputChars || 0),
        "X-Proxy-Messages": String(prepared.messageCount || 0),
        "X-Proxy-Max-Tokens": String(prepared.maxTokens || 0)
    };
    if (prepared.trimmed) headers["X-Proxy-Trimmed"] = String(prepared.trimmed);
    return headers;
}

/* -------------------------------------------------------------------------- */
/* Small utilities                                                            */
/* -------------------------------------------------------------------------- */

function normalizePath(pathname) {
    let path = String(pathname || "/").replace(/\/+/g, "/");
    if (path.length > 1) path = path.replace(/\/+$/, "");

    // JanitorAI has an "Add /chat/completions" button and some users press it
    // after already pasting the full URL. Be forgiving.
    while (/\/v1\/v1\//.test(path)) path = path.replace(/\/v1\/v1\//g, "/v1/");
    path = path.replace(/(?:\/v1\/chat\/completions){2,}$/g, "/v1/chat/completions");
    path = path.replace(/(?:\/chat\/completions){2,}$/g, "/chat/completions");

    // Vercel routes handlers through /api/...js, and Netlify may hand the
    // function its own URL. Treat those as the route they were mounted on.
    if (/\/api\/v1\/chat\/completions(?:\.js)?$/.test(path) || /\/api\/chat\/completions(?:\.js)?$/.test(path)) {
        return "/v1/chat/completions";
    }
    if (/\/api\/v1\/models(?:\.js)?$/.test(path) || /\/api\/models(?:\.js)?$/.test(path)) {
        return "/v1/models";
    }
    if (/\/api\/(health|index)(?:\.js)?$/.test(path)) return "/health";
    if (path === "/.netlify/functions/chat") return "/v1/chat/completions";

    return path || "/";
}

function finiteNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function integerOrNull(value) {
    const number = finiteNumber(value);
    return number === null ? null : Math.trunc(number);
}

function clampNumber(value, minimum, maximum) {
    if (value === null || value === undefined || !Number.isFinite(value)) return null;
    return Math.min(Math.max(value, minimum), maximum);
}

function normalizeStop(value) {
    if (typeof value === "string") {
        const stop = value.trim();
        return stop ? [stop] : null;
    }
    if (Array.isArray(value)) {
        const stops = value
            .map((entry) => String(entry).trim())
            .filter(Boolean)
            .slice(0, 4);
        return stops.length ? stops : null;
    }
    return null;
}

async function safeReadText(response, limit = 16 * 1024 * 1024) {
    if (!response) return "";
    try {
        const text = await response.text();
        return text.length > limit ? text.slice(0, limit) : text;
    } catch {
        return "";
    }
}

function shortError(error) {
    if (!error) return "unknown error";
    if (error.name === "AbortError") return "upstream timeout";
    return String(error.message || error).replace(/\s+/g, " ").slice(0, 300);
}

function safeHeader(value) {
    return String(value || "").replace(/[^\x20-\x7E]/g, "").slice(0, 200);
}

function randomId() {
    try {
        return `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    } catch {
        return `chatcmpl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    }
}

function log(cfg, level, ...args) {
    const levels = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };
    const current = levels[cfg.logLevel] ?? 1;
    const wanted = levels[level] ?? 1;
    if (wanted > current) return;

    const method = level === "error" ? "error" : level === "warn" ? "warn" : "log";
    console[method](...args);
}

/* -------------------------------------------------------------------------- */
/* Node / serverless convenience                                              */
/* -------------------------------------------------------------------------- */

export function createHandler(env = {}) {
    const config = loadConfig(env);
    return (request) => handleRequest(request, config);
}
