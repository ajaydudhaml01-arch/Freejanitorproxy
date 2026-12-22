#!/usr/bin/env node
/**
 * Starts the local OpenCode free-model adapter and the Janitor proxy together.
 *
 *   npm run start:all
 *
 * OpenCode desktop must already be installed and signed in. In the default
 * isolated serve mode the adapter starts its own private OpenCode server on
 * a local port using the bundled CLI; stop both processes with Ctrl+C.
 */

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Let the adapter see the same .env settings as the proxy (for example
// NSFW_FILTER=0 or OPENCODE_MODE=cli).
try {
    if (typeof process.loadEnvFile === "function") process.loadEnvFile(join(root, ".env"));
} catch {
    /* .env is optional */
}

const children = [
    { name: "adapter", args: [join(root, "scripts", "opencode-local-adapter.mjs")] },
    { name: "proxy", args: [join(root, "server.mjs")] }
].map(({ name, args }) => {
    const child = spawn(process.execPath, args, {
        cwd: root,
        stdio: "inherit",
        windowsHide: false
    });
    child.on("exit", (code) => {
        console.log(`[start-all] ${name} exited with code ${code}`);
    });
    return { name, child };
});

let stopping = false;

function stop(signal) {
    if (stopping) return;
    stopping = true;
    for (const { child } of children) {
        if (!child.killed) {
            try {
                child.kill(signal);
            } catch {
                // already gone
            }
        }
    }
}

process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));
