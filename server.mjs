/**
 * Standalone Node server (Railway, Render, Fly.io, a VPS, or local dev).
 *
 *   node server.mjs
 *
 * Loads .env automatically when present (Node 20.12+).
 */

import http from "node:http";
import { readFileSync } from "node:fs";
import { createNodeHandler } from "./src/node-adapter.mjs";
import { loadConfig } from "./src/config.mjs";

try {
    if (typeof process.loadEnvFile === "function") {
        process.loadEnvFile(".env");
    } else {
        loadDotEnv(".env");
    }
} catch {
    /* .env is optional */
}

// Minimal fallback for Node versions before process.loadEnvFile (20.12).
function loadDotEnv(file) {
    let text;
    try {
        text = readFileSync(file, "utf8");
    } catch {
        return;
    }

    for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (!match) continue;

        let value = match[2].trim();
        if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1);
        }

        if (process.env[match[1]] === undefined) process.env[match[1]] = value;
    }
}

const env = process.env;
const config = loadConfig(env);
const handler = createNodeHandler(env);
const port = Number(env.PORT) || 3000;

// Self-contained Termux installers, served so a phone can fetch them with curl
// from the public tunnel. Read per request so a rebuild is picked up without
// restarting the proxy.
//   /install.sh   - the JanitorAI proxy stack (npm run mobile:build)
//   /v-install.sh - chain-forge V (node scripts/build-v-kit.mjs)
const INSTALLERS = new Map([
    ["/install.sh", { file: new URL("./mobile/janitor-mobile.sh", import.meta.url), name: "janitor-mobile.sh", build: "npm run mobile:build" }],
    ["/mobile/install.sh", { file: new URL("./mobile/janitor-mobile.sh", import.meta.url), name: "janitor-mobile.sh", build: "npm run mobile:build" }],
    ["/v-install.sh", { file: new URL("./mobile/v-install.sh", import.meta.url), name: "v-install.sh", build: "node scripts/build-v-kit.mjs" }]
]);

function readInstaller(entry) {
    try {
        return readFileSync(entry.file);
    } catch {
        return null;
    }
}
const mobileInstaller = readInstaller(INSTALLERS.get("/install.sh"));

const server = http.createServer((req, res) => {
    const path = (req.url || "").split("?")[0];
    const entry = INSTALLERS.get(path);
    if ((req.method === "GET" || req.method === "HEAD") && entry) {
        const installer = readInstaller(entry);
        if (!installer) {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end(`Installer not built. Run: ${entry.build}\n`);
            return;
        }
        res.writeHead(200, {
            "Content-Type": "text/x-shellscript; charset=utf-8",
            "Content-Length": installer.length,
            "Content-Disposition": `inline; filename="${entry.name}"`
        });
        res.end(req.method === "HEAD" ? undefined : installer);
        return;
    }
    handler(req, res);
});

// JanitorAI generations can legitimately run for minutes. Do not cut the
// request short at Node's default 300 second timeout.
server.requestTimeout = 0;
server.headersTimeout = 65000;
server.keepAliveTimeout = 65000;

server.listen(port, "0.0.0.0", () => {
    console.log(`OpenAI-compatible proxy v${config.version} listening on http://0.0.0.0:${port}`);
    console.log(`  Upstream: ${config.upstreamUrl}`);
    console.log(`  Models:   ${config.models.join(", ")}`);
    if (mobileInstaller) console.log("  Mobile installer: /install.sh");
    console.log(`  Keys:     ${config.keys.length} upstream${config.chub.keys.length ? `, ${config.chub.keys.length} Chub` : ""}`);
    if (!config.keys.length && config.allowNoKey) {
        console.log("  Auth:     none (keyless upstream)");
    } else if (!config.keys.length) {
        console.warn("  Warning: no upstream key configured. Set OPENCODE_KEY_1 or UPSTREAM_KEY_1 in .env, or ALLOW_NO_KEY=1 for a keyless upstream");
    }
    if (config.accessKey) {
        console.log("  Access key protection: enabled");
    }
});

function shutdown(signal) {
    console.log(`\nReceived ${signal}; shutting down.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
