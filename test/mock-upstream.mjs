import http from "node:http";

/**
 * Minimal fake OpenCode Zen upstream. It deliberately behaves like the real
 * API for the cases the proxy has to normalise:
 *   - 429 on the first key
 *   - 401 on a bad key
 *   - 400 for a retired model
 *   - reasoning_content before content
 *   - a content JSON chunk split across two TCP writes
 */

export async function startMockUpstream() {
    const state = { requests: [] };

    const server = http.createServer(async (req, res) => {
        if (req.method === "GET" && req.url === "/v1/models") {
            return json(res, 200, {
                object: "list",
                data: [
                    {
                        id: "deepseek-v4.1-flash-free",
                        type: "chat",
                        recommended_api: "chat-completions",
                        cost: { text: { output: { price: 0 } } }
                    },
                    {
                        id: "mimo-v2.6-flash-free",
                        type: "chat",
                        recommended_api: "chat-completions",
                        cost: { text: { output: { price: 0 } } }
                    },
                    {
                        id: "some-paid-model",
                        type: "chat",
                        recommended_api: "chat-completions",
                        cost: { text: { output: { price: 5 } } }
                    }
                ]
            });
        }

        if (req.method === "POST" && req.url === "/v1/chat/completions") {
            let raw = "";
            for await (const chunk of req) raw += chunk;

            let body;
            try {
                body = JSON.parse(raw);
            } catch {
                return json(res, 400, { error: { message: "invalid json" } });
            }

            state.requests.push({ body, headers: req.headers });
            const auth = req.headers.authorization || "";

            if (auth === "Bearer rate-key") {
                return json(res, 429, {
                    type: "error",
                    error: {
                        type: "FreeUsageLimitError",
                        message: "Free usage limit reached."
                    }
                }, { "Retry-After": "1" });
            }

            if (auth === "Bearer bad-key") {
                return json(res, 401, { error: { message: "Invalid API key." } });
            }

            if (body.model === "bad-model") {
                return json(res, 400, { error: { message: "Model is unavailable." } });
            }

            if (body.stream) {
                res.writeHead(200, {
                    "Content-Type": "text/event-stream; charset=utf-8",
                    "Cache-Control": "no-store"
                });

                const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
                const base = {
                    id: "chatcmpl-mock",
                    object: "chat.completion.chunk",
                    created: 1700000000,
                    model: body.model
                };

                send({
                    ...base,
                    choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }]
                });
                send({
                    ...base,
                    choices: [{ index: 0, delta: { reasoning_content: "中文思考" }, finish_reason: null }]
                });

                // Split one SSE event across two writes to exercise the parser.
                res.write(`data: {"id":"chatcmpl-mock","object":"chat.completion.chunk","created":1700000000,"model":${JSON.stringify(body.model)},"choices":[{"index":0,"delta":{"content":"Hello`);
                res.write(` from mock"},"finish_reason":null}]}\n\n`);

                send({
                    ...base,
                    choices: [{ index: 0, delta: { content: "!" }, finish_reason: null }]
                });
                send({
                    ...base,
                    choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
                });
                send({
                    ...base,
                    choices: [],
                    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
                });

                res.end("data: [DONE]\n\n");
                return;
            }

            return json(res, 200, {
                id: "chatcmpl-mock",
                object: "chat.completion",
                created: 1700000000,
                model: body.model,
                choices: [{
                    index: 0,
                    message: {
                        role: "assistant",
                        content: "Hello from mock",
                        reasoning_content: "中文思考"
                    },
                    finish_reason: "stop"
                }],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
            });
        }

        json(res, 404, { error: { message: "not found" } });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;

    return {
        base,
        state,
        async close() {
            await new Promise((resolve) => server.close(resolve));
        }
    };
}

function json(res, status, data, extraHeaders = {}) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        ...extraHeaders
    });
    res.end(body);
}
