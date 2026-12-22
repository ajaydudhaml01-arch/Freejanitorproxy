/**
 * Node.js / Vercel adapter for the Web-standard proxy core.
 */

import { once } from "node:events";
import { handleRequest } from "./core.mjs";
import { loadConfig } from "./config.mjs";

export function createNodeHandler(env = {}) {
    const config = loadConfig(env);

    return function nodeHandler(req, res) {
        handleNodeRequest(req, res, config).catch((error) => {
            if (!res.headersSent) {
                res.statusCode = 500;
                res.setHeader("Content-Type", "application/json; charset=utf-8");
                res.end(JSON.stringify({
                    error: {
                        message: "Proxy failure.",
                        type: "proxy_error",
                        code: null
                    }
                }));
            } else {
                try {
                    res.destroy();
                } catch {
                    /* ignore */
                }
            }
            if (config.logLevel !== "silent") {
                console.error("[proxy] unhandled adapter error:", error?.message || error);
            }
        });
    };
}

export async function handleNodeRequest(req, res, config) {
    const protocol = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
    const host = req.headers.host || "localhost";
    const url = new URL(req.url || "/", `${protocol}://${host}`);

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        headers.set(key, Array.isArray(value) ? value.join(", ") : String(value));
    }

    let body;
    if (req.method !== "GET" && req.method !== "HEAD") {
        try {
            if (req.body !== undefined && req.body !== null) {
                if (Buffer.isBuffer(req.body)) body = req.body.toString("utf8");
                else if (typeof req.body === "string") body = req.body;
                else body = JSON.stringify(req.body);
            } else {
                body = await readRawBody(req, config.maxBodyBytes);
            }
        } catch (error) {
            return sendJson(res, error?.status || 400, {
                error: {
                    message: error?.message || "Invalid request body.",
                    type: error?.status === 413 ? "payload_too_large" : "invalid_request"
                }
            });
        }

        if (body && Buffer.byteLength(body, "utf8") > config.maxBodyBytes) {
            return sendJson(res, 413, { error: { message: "Request body is too large.", type: "payload_too_large" } });
        }

        if (body !== undefined) {
            headers.set("content-length", String(Buffer.byteLength(body, "utf8")));
        }
    }

    const controller = new AbortController();
    const abort = () => {
        if (!res.writableEnded) {
            try {
                controller.abort();
            } catch {
                /* ignore */
            }
        }
    };

    req.on("aborted", abort);
    res.on("close", abort);

    let response;
    try {
        const request = new Request(url, {
            method: req.method,
            headers,
            body: body === undefined ? undefined : body,
            signal: controller.signal
        });

        response = await handleRequest(request, config);
    } catch (error) {
        cleanup();
        if (!res.headersSent) {
            sendJson(res, Number(error?.status) || 500, {
                error: {
                    message: Number(error?.status) && Number(error?.status) < 500
                        ? String(error.message || "Bad request.")
                        : "Proxy request failed.",
                    type: error?.code || "proxy_error"
                }
            });
        } else {
            try {
                res.destroy();
            } catch {
                /* ignore */
            }
        }
        return;
    }

    if (res.destroyed || res.writableEnded) {
        try {
            await response.body?.cancel();
        } catch {
            /* ignore */
        }
        cleanup();
        return;
    }

    res.statusCode = response.status;

    for (const [key, value] of response.headers) {
        if (key.toLowerCase() === "connection" || key.toLowerCase() === "transfer-encoding") continue;
        try {
            res.setHeader(key, value);
        } catch {
            /* ignore invalid header values */
        }
    }

    if (!response.body) {
        res.end();
        cleanup();
        return;
    }

    if ((response.headers.get("content-type") || "").includes("text/event-stream")) {
        if (typeof res.flushHeaders === "function") res.flushHeaders();
    }

    const reader = response.body.getReader();

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            if (res.destroyed || res.writableEnded) {
                try {
                    await reader.cancel();
                } catch {
                    /* ignore */
                }
                break;
            }

            if (!res.write(Buffer.from(value))) {
                await Promise.race([
                    once(res, "drain"),
                    once(res, "close")
                ]).catch(() => {});
            }
        }
    } catch {
        /* client disconnected or upstream aborted */
    } finally {
        try {
            await reader.cancel();
        } catch {
            /* ignore */
        }
        if (!res.writableEnded) res.end();
        cleanup();
    }

    function cleanup() {
        req.off?.("aborted", abort);
        res.off?.("close", abort);
    }
}

function readRawBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;

        req.on("data", (chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
                const error = new Error("Request body is too large.");
                error.status = 413;
                reject(error);
                req.pause();
                return;
            }
            chunks.push(chunk);
        });

        req.on("end", () => resolve(Buffer.concat(chunks, size).toString("utf8")));
        req.on("error", reject);
        req.on("aborted", () => {
            const error = new Error("Client aborted the request.");
            error.status = 499;
            reject(error);
        });
        req.on("close", () => {
            if (!req.complete) {
                const error = new Error("Client closed the request.");
                error.status = 499;
                reject(error);
            }
        });
    });
}

function sendJson(res, status, data) {
    if (res.headersSent || res.destroyed) {
        if (!res.headersSent) {
            try {
                res.destroy();
            } catch {
                /* ignore */
            }
        }
        return;
    }
    const body = JSON.stringify(data);
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Length", Buffer.byteLength(body));
    res.end(body);
}
