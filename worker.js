/**
 * Cloudflare Worker entry point.
 *
 * wrangler.toml points here. Wrangler bundles src/*.mjs automatically.
 */

import { createHandler } from "./src/core.mjs";

let cachedHandler = null;
let cachedEnv = null;

export default {
    async fetch(request, env) {
        if (!cachedHandler || cachedEnv !== env) {
            cachedHandler = createHandler(env);
            cachedEnv = env;
        }
        return cachedHandler(request);
    }
};
