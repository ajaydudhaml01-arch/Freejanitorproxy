/**
 * Configuration for the OpenCode <-> JanitorAI proxy.
 *
 * Every value can be provided through environment variables so the same code
 * runs on a local Node server, Vercel, Netlify, Railway, Render or a
 * Cloudflare Worker.
 */

export const VERSION = "2.0.0";

/**
 * Free chat models exposed by OpenCode Zen at the time this proxy was written.
 * The list can be overridden with MODELS and is refreshed from the upstream
 * /v1/models endpoint when LIVE_MODELS is enabled.
 *
 * Mostly these are coding models. `deepseek-v4.1-flash-free` tends to follow a
 * character card the best, which is why it is the default for JanitorAI.
 */
export const STATIC_FREE_MODELS = [
    "deepseek-v4.1-flash-free",
    "mimo-v2.6-flash-free",
    "nemotron-3.5-lightning-free",
    "nemotron-3.5-super-vl-free",
    "hy4-flash-free",
    "seaglass-alpha-free",
    "iceman-free",
    "flint-40b-free",
    "big-pickle",
    "muse-ember-1.1-free",
    "subq-savant-1.4-free",
    "tidepool-alpha-free",
    "tinsel-alpha-free"
];

/**
 * Nominal per-model windows. These shift as the free catalog rotates, so the
 * proxy clamps whatever it reads here against CONTEXT_LIMIT / MAX_TOKENS_CAP.
 * A model missing from this table simply uses the global limits.
 */
export const MODEL_LIMITS = {
    "deepseek-v4.1-flash-free": { context: 200000, output: 32000 },
    "mimo-v2.6-flash-free": { context: 200000, output: 32000 },
    "nemotron-3.5-lightning-free": { context: 262144, output: 262144 },
    "nemotron-3.5-super-vl-free": { context: 1048576, output: 131072 },
    "hy4-flash-free": { context: 1048576, output: 65536 },
    "seaglass-alpha-free": { context: 1048576, output: 131072 },
    "iceman-free": { context: 262144, output: 131072 },
    "flint-40b-free": { context: 262144, output: 65536 },
    "big-pickle": { context: 200000, output: 32000 },
    "muse-ember-1.1-free": { context: 200000, output: 32000 },
    "subq-savant-1.4-free": { context: 200000, output: 32000 },
    "tidepool-alpha-free": { context: 200000, output: 32000 },
    "tinsel-alpha-free": { context: 200000, output: 32000 }
};

/**
 * Old IDs that appeared in the original README / Janitor guides. Mapping them
 * keeps existing Janitor configurations working after upstream renames models.
 */
const LEGACY_MODEL_MAP = {
    "mimo-v2.5-free": "mimo-v2.6-flash-free",
    "deepseek-v4-flash-free": "deepseek-v4.1-flash-free",
    "deepseek-v4-flash": "deepseek-v4.1-flash-free",
    "nemotron-3-ultra-free": "nemotron-3.5-lightning-free",
    "north-mini-code-free": "deepseek-v4.1-flash-free"
};

/**
 * Clients sometimes have a hard-coded model name. JanitorAI lets you type any
 * id, but other OpenAI clients send gpt-4o / claude-3-5-sonnet etc. Map those
 * to the configured default instead of returning "model not found".
 */
const GENERIC_ALIASES = {
    "gpt-3.5-turbo": "default",
    "gpt-4": "default",
    "gpt-4-turbo": "default",
    "gpt-4o": "default",
    "gpt-4o-mini": "default",
    "gpt-4.1": "default",
    "gpt-4.1-mini": "default",
    "o1": "default",
    "o1-mini": "default",
    "o3": "default",
    "o3-mini": "default",
    "claude-3-haiku": "default",
    "claude-3-5-sonnet": "default",
    "claude-3-7-sonnet": "default",
    "claude-sonnet-4": "default",
    "claude-opus-4": "default",
    "gemini-pro": "default",
    "gemini-1.5-pro": "default",
    "gemini-2.0-flash": "default",
    "deepseek-chat": "default",
    "deepseek-reasoner": "default",
    "llama-3.1-70b": "default",
    "llama-3.1-8b": "default",
    "mixtral-8x7b": "default",
    "mistral-large": "default",
    "auto": "default",
    "/auto": "default",
    "default": "default"
};

function parseList(value) {
    if (!value) return [];
    return String(value)
        .split(/[\s,;]+/)
        .map((item) => item.trim())
        .filter(Boolean);
}

function parseKeys(env, prefix) {
    const keys = [];
    const bulk = env[`${prefix}_KEYS`] || env[`${prefix}_API_KEY`];
    if (bulk) keys.push(...parseList(bulk));

    for (let i = 1; i <= 20; i++) {
        const value = env[`${prefix}_KEY_${i}`];
        if (value) keys.push(String(value).trim());
    }

    return [...new Set(keys.filter(Boolean))];
}

function parseBool(value, fallback) {
    if (value === undefined || value === null || value === "") return fallback;
    return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function parseNumber(value, fallback) {
    if (value === undefined || value === null || value === "") return fallback;
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function parseMap(value) {
    if (!value) return {};
    const text = String(value).trim();
    if (text.startsWith("{")) {
        try {
            const parsed = JSON.parse(text);
            return parsed && typeof parsed === "object" ? parsed : {};
        } catch {
            return {};
        }
    }

    const result = {};
    for (const pair of text.split(",")) {
        const [from, to] = pair.split("=");
        if (from && to) result[from.trim()] = to.trim();
    }
    return result;
}

function normalizeChatUrl(raw) {
    let url = String(raw || "").trim().replace(/\/+$/, "");
    if (!url) return "https://opencode.ai/zen/v1/chat/completions";
    if (/\/chat\/completions$/.test(url)) return url;
    if (/\/v1$/.test(url)) return `${url}/chat/completions`;
    return `${url}/v1/chat/completions`;
}

export function resolveUpstreamModel(requested, cfg) {
    const raw = String(requested || "").trim();
    const name = raw || cfg.defaultModel;

    let id = name;
    const mapped = cfg.modelAliases[id];
    if (mapped) id = mapped === "default" ? cfg.defaultModel : mapped;

    if (id === "mythomax" && !cfg.chub.keys.length) id = cfg.defaultModel;

    if (cfg.strictModels && !cfg.models.includes(id)) {
        const error = new Error(`Unsupported model "${name}". See /v1/models for available ids.`);
        error.status = 400;
        error.code = "model_not_found";
        error.allowedModels = cfg.models;
        throw error;
    }

    // Model ids are free-form upstream. Allow a live model that is newer than
    // the bundled catalog, but never forward obvious junk or prompt text.
    const looksLikeModelId = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,99}$/.test(id);
    return { requested: name, id: cfg.models.includes(id) || looksLikeModelId ? id : cfg.defaultModel };
}

export function loadConfig(env = {}) {
    const defaultModel = String(env.DEFAULT_MODEL || "deepseek-v4.1-flash-free").trim();
    const upstreamUrl = normalizeChatUrl(
        env.OPENCODE_URL || env.OPENCODE_UPSTREAM_URL || env.UPSTREAM_URL
    );
    const upstreamKeys = [
        ...parseKeys(env, "OPENCODE"),
        ...parseKeys(env, "UPSTREAM")
    ];

    const envModels = parseList(env.MODELS);
    const baseModels = envModels.length ? envModels : STATIC_FREE_MODELS;

    const chubKeys = parseKeys(env, "CHUB");
    const models = [...new Set(baseModels)];
    if (chubKeys.length && !models.includes("mythomax")) models.push("mythomax");

    const modelAliases = { ...GENERIC_ALIASES, ...LEGACY_MODEL_MAP, ...parseMap(env.MODEL_MAP) };
    // Any alias whose value is not an explicit model id falls back to default.
    for (const [from, to] of Object.entries(modelAliases)) {
        if (to === "default" || to === "") modelAliases[from] = "default";
    }

    const maxTokensCap = Math.max(1, Math.floor(parseNumber(env.MAX_TOKENS_CAP, 32768)));

    return {
        version: VERSION,
        upstreamUrl,
        modelsUrl: upstreamUrl.replace(/\/chat\/completions$/, "/models"),
        keys: [...new Set(upstreamKeys.filter(Boolean))],
        // Allow a keyless OpenAI-compatible upstream (Pollinations, local
        // Ollama/LM Studio, etc.). Never enable this for OpenCode itself.
        allowNoKey: parseBool(env.ALLOW_NO_KEY, false),
        keyStrategy: String(env.KEY_STRATEGY || "rotate").toLowerCase(),
        chub: {
            url: normalizeChatUrl(env.CHUB_URL || "https://gateway.chub.ai/v1/chat/completions"),
            keys: chubKeys,
            upstreamModel: String(env.CHUB_MODEL || "mobile")
        },
        models,
        modelsFromEnv: envModels.length > 0,
        staticModels: STATIC_FREE_MODELS,
        modelLimits: { ...MODEL_LIMITS },
        modelAliases,
        defaultModel,
        strictModels: parseBool(env.STRICT_MODELS, false),
        liveModels: parseBool(env.LIVE_MODELS, true),
        includePaid: parseBool(env.INCLUDE_PAID, false),
        defaultMaxTokens: Math.max(1, Math.floor(parseNumber(env.MAX_TOKENS, 8192))),
        maxTokensCap,
        contextLimit: Math.max(1024, Math.floor(parseNumber(env.CONTEXT_LIMIT, 200000))),
        temperature: parseNumber(env.TEMPERATURE, null),
        topP: parseNumber(env.TOP_P, null),
        // Forward non-OpenAI sampling fields that JanitorAI can send (top_k,
        // repetition_penalty, min_p). Only enable for providers that accept
        // them; strict OpenAI-compatible APIs may reject unknown fields.
        forwardExtraParams: parseBool(env.FORWARD_EXTRA_PARAMS, false),
        // Optional reasoning level for providers that support it (Gemini,
        // OpenRouter, etc.). Empty = do not send the field.
        reasoningEffort: String(env.REASONING_EFFORT || "").trim().toLowerCase(),
        includeReasoning: parseBool(env.INCLUDE_REASONING, false),
        fallbackToReasoning: parseBool(env.FALLBACK_TO_REASONING, false),
        forceEnglishReasoning: parseBool(env.FORCE_ENGLISH_REASONING, false),
        accessKey: String(env.PROXY_ACCESS_KEY || env.PROXY_KEY || "").trim(),
        allowedOrigins: String(env.ALLOWED_ORIGINS || "*").trim() || "*",
        rateLimitPerMin: Math.max(0, Math.floor(parseNumber(env.RATE_LIMIT_PER_MIN, 120))),
        maxBodyBytes: Math.max(64 * 1024, Math.floor(parseNumber(env.MAX_BODY_MB, 8) * 1024 * 1024)),
        // Optional hard cap on the serialized messages array. Needed for
        // providers with a character limit (Pollinations anonymous: 16k).
        // 0 disables it.
        maxInputChars: Math.max(0, Math.floor(parseNumber(env.MAX_INPUT_CHARS, 0))),
        upstreamTimeoutMs: Math.max(5000, Math.floor(parseNumber(env.UPSTREAM_TIMEOUT_MS, 60000))),
        streamIdleTimeoutMs: Math.max(10000, Math.floor(parseNumber(env.STREAM_IDLE_TIMEOUT_MS, 180000))),
        logLevel: String(env.LOG_LEVEL || "error").toLowerCase()
    };
}
