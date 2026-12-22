import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { handleRequest } from "../src/core.mjs";
import { loadConfig } from "../src/config.mjs";
import { createNodeHandler } from "../src/node-adapter.mjs";
import { startMockUpstream } from "./mock-upstream.mjs";

let mock;

before(async () => {
    mock = await startMockUpstream();
});

after(async () => {
    await mock.close();
});

function makeConfig(overrides = {}) {
    return loadConfig({
        OPENCODE_URL: `${mock.base}/v1/chat/completions`,
        OPENCODE_KEY_1: "good-key",
        MODELS: "deepseek-v4.1-flash-free,mimo-v2.6-flash-free",
        LIVE_MODELS: "0",
        RATE_LIMIT_PER_MIN: "0",
        LOG_LEVEL: "silent",
        KEY_STRATEGY: "first",
        ...overrides
    });
}

async function post(body, options = {}) {
    const path = options.path || "/v1/chat/completions";
    const headers = { "content-type": "application/json", ...(options.headers || {}) };
    const config = makeConfig(options.overrides || {});

    return handleRequest(new Request(`http://proxy.test${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
    }), config);
}

function parseSSE(text) {
    return text
        .split("\n\n")
        .map((block) => block.trim())
        .filter((block) => block.startsWith("data:"))
        .map((block) => block.slice(5).trim())
        .filter((data) => data && data !== "[DONE]")
        .map((data) => JSON.parse(data));
}

test("OPTIONS returns CORS headers", async () => {
    const response = await handleRequest(new Request("http://proxy.test/v1/chat/completions", {
        method: "OPTIONS",
        headers: { Origin: "https://janitorai.com" }
    }), makeConfig());

    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.match(response.headers.get("access-control-allow-headers"), /authorization/i);
});

test("GET /v1/models returns the configured free model list", async () => {
    const response = await handleRequest(new Request("http://proxy.test/v1/models"), makeConfig());
    assert.equal(response.status, 200);

    const json = await response.json();
    assert.ok(json.data.some((model) => model.id === "deepseek-v4.1-flash-free"));
    assert.ok(json.data.some((model) => model.id === "mimo-v2.6-flash-free"));
});

test("GET /v1 returns a health document", async () => {
    const response = await handleRequest(new Request("http://proxy.test/v1"), makeConfig());
    assert.equal(response.status, 200);

    const json = await response.json();
    assert.equal(json.status, "ok");
    assert.equal(json.version, "2.0.0");
});

test("explicit MODELS disables live model replacement", async () => {
    const response = await handleRequest(new Request("http://proxy.test/v1/models"), makeConfig({
        MODELS: "custom-model-free",
        LIVE_MODELS: "1"
    }));

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.deepEqual(json.data.map((model) => model.id), ["custom-model-free"]);
});

test("live model discovery keeps free chat models and drops paid ones", async () => {
    const response = await handleRequest(new Request("http://proxy.test/v1/models"), makeConfig({
        MODELS: "",
        LIVE_MODELS: "1"
    }));

    assert.equal(response.status, 200);
    const json = await response.json();
    const ids = json.data.map((model) => model.id);

    assert.ok(ids.includes("deepseek-v4.1-flash-free"));
    assert.ok(ids.includes("mimo-v2.6-flash-free"));
    assert.equal(ids.includes("some-paid-model"), false);
});

test("non-stream completion is normalised for JanitorAI", async () => {
    const response = await post({
        model: "gpt-4o",
        messages: [
            { role: "system", content: "Character card" },
            { role: "user", content: "Hello" }
        ],
        stream: false
    });

    assert.equal(response.status, 200);
    const json = await response.json();

    assert.equal(json.object, "chat.completion");
    assert.equal(json.model, "gpt-4o");
    assert.equal(json.choices[0].message.role, "assistant");
    assert.equal(json.choices[0].message.content, "Hello from mock");
    assert.equal(json.choices[0].message.reasoning_content, undefined);
    assert.equal(json.usage.total_tokens, 15);

    const upstream = mock.state.requests.at(-1);
    assert.equal(upstream.body.model, "deepseek-v4.1-flash-free");
    assert.equal(upstream.body.messages[0].role, "system");
    assert.equal(upstream.body.messages[0].content, "Character card");
});

test("consecutive same-role messages are merged into one turn", async () => {
    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages: [
            { role: "user", content: "first part" },
            { role: "user", content: "second part" },
            { role: "assistant", content: "reply" },
            { role: "user", content: "latest" }
        ],
        stream: false
    });

    assert.equal(response.status, 200);
    const upstream = mock.state.requests.at(-1);
    const users = upstream.body.messages.filter((message) => message.role === "user");

    assert.equal(users.length, 2);
    assert.equal(users[0].content, "first part\n\nsecond part");
    assert.equal(upstream.body.messages.at(-1).content, "latest");
});

test("legacy model ids are mapped to current ids", async () => {
    const response = await post({
        model: "mimo-v2.5-free",
        messages: [{ role: "user", content: "legacy mapping" }],
        stream: false
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.model, "mimo-v2.5-free");

    const upstream = mock.state.requests.at(-1);
    assert.equal(upstream.body.model, "mimo-v2.6-flash-free");
});

test("streaming response is clean OpenAI SSE with a single [DONE]", async () => {
    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages: [{ role: "user", content: "stream test" }],
        stream: true
    });

    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/event-stream/);

    const text = await response.text();
    const chunks = parseSSE(text);

    const content = chunks
        .flatMap((chunk) => chunk.choices?.[0]?.delta?.content ? [chunk.choices[0].delta.content] : [])
        .join("");

    assert.equal(content, "Hello from mock!");
    assert.equal(text.includes("中文思考"), false, "reasoning must not leak by default");
    assert.equal((text.match(/\[DONE\]/g) || []).length, 1);
    assert.ok(chunks.some((chunk) => chunk.choices?.[0]?.delta?.role === "assistant"));
    assert.ok(chunks.some((chunk) => chunk.usage?.total_tokens === 15));

    const finish = chunks.find((chunk) => chunk.choices?.[0]?.finish_reason);
    assert.equal(finish.choices[0].finish_reason, "stop");
});

test("INCLUDE_REASONING exposes reasoning_content when requested", async () => {
    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages: [{ role: "user", content: "reasoning test" }],
        stream: false
    }, {
        overrides: { INCLUDE_REASONING: "1" }
    });

    const json = await response.json();
    assert.equal(json.choices[0].message.reasoning_content, "中文思考");
    assert.equal(json.choices[0].message.reasoning, "中文思考");
});

test("key failover retries the next key on 429", async () => {
    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages: [{ role: "user", content: "failover-test" }],
        stream: false
    }, {
        overrides: {
            OPENCODE_KEY_1: "rate-key",
            OPENCODE_KEY_2: "good-key"
        }
    });

    assert.equal(response.status, 200);

    const attempts = mock.state.requests.filter((entry) =>
        entry.body.messages?.some((message) => message.content === "failover-test")
    );

    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].headers.authorization, "Bearer rate-key");
    assert.equal(attempts[1].headers.authorization, "Bearer good-key");
});

test("ALLOW_NO_KEY forwards a request without an Authorization header", async () => {
    const response = await post({
        model: "free-keyless-model",
        messages: [{ role: "user", content: "keyless test" }],
        stream: false
    }, {
        overrides: {
            OPENCODE_KEY_1: "",
            ALLOW_NO_KEY: "1",
            MODELS: "free-keyless-model"
        }
    });

    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.choices[0].message.content, "Hello from mock");

    const upstream = mock.state.requests.at(-1);
    assert.equal(upstream.headers.authorization, undefined);
});

test("missing keys without ALLOW_NO_KEY is a clear configuration error", async () => {
    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages: [{ role: "user", content: "no key test" }],
        stream: false
    }, {
        overrides: { OPENCODE_KEY_1: "" }
    });

    assert.equal(response.status, 500);
    const json = await response.json();
    assert.equal(json.error.type, "no_api_keys");
    assert.match(json.error.message, /ALLOW_NO_KEY/);
});

test("all keys failing with 401 returns the upstream status, not a blank 502", async () => {
    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages: [{ role: "user", content: "bad key test" }],
        stream: false
    }, {
        overrides: { OPENCODE_KEY_1: "bad-key" }
    });

    assert.equal(response.status, 401);
    const json = await response.json();
    assert.match(json.error.message, /rejected the API key/i);
});

test("non-retryable upstream 400 is passed through", async () => {
    const response = await post({
        model: "bad-model",
        messages: [{ role: "user", content: "bad model test" }],
        stream: false
    });

    assert.equal(response.status, 400);
    const json = await response.json();
    assert.match(json.error.message, /Model is unavailable/i);
});

test("oversized history is trimmed instead of rejected", async () => {
    const huge = "word ".repeat(240000);
    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages: [
            { role: "system", content: "Character card" },
            { role: "user", content: huge },
            { role: "assistant", content: "Previous reply" },
            { role: "user", content: "Latest message" }
        ],
        stream: false
    });

    assert.equal(response.status, 200);
    assert.ok(Number(response.headers.get("x-proxy-trimmed")) > 0);

    const upstream = mock.state.requests.at(-1);
    assert.equal(upstream.body.messages.at(-1).content, "Latest message");
    const totalChars = upstream.body.messages.reduce(
        (total, message) => total + String(message.content).length,
        0
    );
    assert.ok(totalChars < huge.length);
});

test("FORWARD_EXTRA_PARAMS forwards Janitor sampling settings", async () => {
    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages: [{ role: "user", content: "settings test" }],
        temperature: 0.9,
        top_p: 0.95,
        top_k: 50,
        repetition_penalty: 1.1,
        min_p: 0.05,
        reasoning_effort: "low",
        stream: false
    }, {
        overrides: { FORWARD_EXTRA_PARAMS: "1" }
    });

    assert.equal(response.status, 200);
    const upstream = mock.state.requests.at(-1).body;

    assert.equal(upstream.temperature, 0.9);
    assert.equal(upstream.top_p, 0.95);
    assert.equal(upstream.top_k, 50);
    assert.equal(upstream.repetition_penalty, 1.1);
    assert.equal(upstream.min_p, 0.05);
    assert.equal(upstream.reasoning_effort, "low");
});

test("MAX_INPUT_CHARS keeps a long Janitor request under the upstream character limit", async () => {
    const messages = [
        { role: "system", content: "Character card. ".repeat(250) },
        ...Array.from({ length: 20 }, (_, i) => ({
            role: i % 2 ? "assistant" : "user",
            content: `Message ${i}: ${"x".repeat(300)}`
        })),
        { role: "user", content: "Latest question" }
    ];

    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages,
        stream: false
    }, {
        overrides: { MAX_INPUT_CHARS: "2400" }
    });

    assert.equal(response.status, 200);
    assert.ok(Number(response.headers.get("x-proxy-trimmed")) > 0);

    const upstream = mock.state.requests.at(-1);
    const size = JSON.stringify(upstream.body.messages).length;
    assert.ok(size <= 2400, `serialized messages were ${size} chars`);
    assert.equal(upstream.body.messages.at(-1).content, "Latest question");
    assert.ok(upstream.body.messages[0].content.length < 2400);
});

test("full-context mode preserves the entire Janitor prompt", async () => {
    const system = "Character card detail. ".repeat(1500);
    const response = await post({
        model: "deepseek-v4.1-flash-free",
        messages: [
            { role: "system", content: system },
            { role: "user", content: "Latest message" }
        ],
        stream: false
    }, {
        overrides: {
            MAX_INPUT_CHARS: "0",
            CONTEXT_LIMIT: "1000000",
            MAX_TOKENS: "8192",
            MAX_TOKENS_CAP: "32768"
        }
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-proxy-trimmed"), null);
    assert.ok(Number(response.headers.get("x-proxy-input-chars")) > 30000);
    assert.equal(response.headers.get("x-proxy-max-tokens"), "8192");

    const upstream = mock.state.requests.at(-1);
    assert.equal(upstream.body.messages[0].content, system.trim());
    assert.equal(upstream.body.messages.at(-1).content, "Latest message");
});

test("UPSTREAM_URL and UPSTREAM_KEY_1 are accepted as provider-neutral aliases", async () => {
    const cfg = loadConfig({
        UPSTREAM_URL: "https://example.test/v1/chat/completions",
        UPSTREAM_KEY_1: "generic-key",
        MODELS: "generic-model",
        LIVE_MODELS: "0",
        LOG_LEVEL: "silent"
    });

    assert.equal(cfg.upstreamUrl, "https://example.test/v1/chat/completions");
    assert.deepEqual(cfg.keys, ["generic-key"]);
});

test("health reports the active context and output limits", async () => {
    const response = await handleRequest(new Request("http://proxy.test/health"), makeConfig({
        MAX_INPUT_CHARS: "0",
        CONTEXT_LIMIT: "1000000",
        MAX_TOKENS: "8192",
        MAX_TOKENS_CAP: "32768",
        FORWARD_EXTRA_PARAMS: "1"
    }));

    const json = await response.json();
    assert.equal(json.max_input_chars, 0);
    assert.equal(json.context_limit, 1000000);
    assert.equal(json.max_tokens, 8192);
    assert.equal(json.max_tokens_cap, 32768);
    assert.equal(json.forward_extra_params, true);
});

test("PROXY_ACCESS_KEY protects the proxy", async () => {
    const body = {
        model: "deepseek-v4.1-flash-free",
        messages: [{ role: "user", content: "access key test" }],
        stream: false
    };

    const denied = await post(body, { overrides: { PROXY_ACCESS_KEY: "secret" } });
    assert.equal(denied.status, 401);

    const allowed = await post(body, {
        headers: { authorization: "Bearer secret" },
        overrides: { PROXY_ACCESS_KEY: "secret" }
    });
    assert.equal(allowed.status, 200);
});

test("JanitorAI URL variants route to chat completions", async () => {
    for (const path of [
        "/chat/completions",
        "/v1/v1/chat/completions",
        "/v1/chat/completions/chat/completions",
        "/v1/chat/completions/v1/chat/completions",
        "/api/v1/chat/completions.js"
    ]) {
        const response = await post({
            model: "deepseek-v4.1-flash-free",
            messages: [{ role: "user", content: `path ${path}` }],
            stream: false
        }, { path });

        assert.equal(response.status, 200, path);
    }
});

test("Node adapter streams a real HTTP response", async () => {
    const handler = createNodeHandler({
        OPENCODE_URL: `${mock.base}/v1/chat/completions`,
        OPENCODE_KEY_1: "good-key",
        MODELS: "deepseek-v4.1-flash-free",
        LIVE_MODELS: "0",
        RATE_LIMIT_PER_MIN: "0",
        LOG_LEVEL: "silent"
    });

    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    try {
        const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model: "deepseek-v4.1-flash-free",
                messages: [{ role: "user", content: "adapter test" }],
                stream: true
            })
        });

        assert.equal(response.status, 200);
        const text = await response.text();
        assert.match(text, /"role":"assistant"/);
        assert.match(text, /Hello/);
        assert.match(text, /\[DONE\]/);
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
});
