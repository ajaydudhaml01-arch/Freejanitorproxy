# Deploy

Requirements: Node 20+ for the Node targets. The Workers/Vercel/Netlify
targets need no local build - they import the same `src/core.mjs`.

## Local (Windows, macOS, Linux)

```bash
npm run start:all        # adapter on :3100 + proxy on :3000
```

or in two terminals:

```bash
npm run adapter         # terminal 1
node server.mjs         # terminal 2
```

Then expose it:

```bash
cloudflared tunnel --url http://localhost:3000
```

Copy the printed `https://….trycloudflare.com` URL and append
`/v1/chat/completions` for JanitorAI. On Windows, `tunnel.bat` does the same.
For a stable URL use a named Cloudflare tunnel.

## Cloudflare Worker (recommended for streaming)

```bash
npx wrangler secret put OPENCODE_KEY_1
npx wrangler deploy
```

`wrangler.toml` points at `worker.js`. Add other values (`PROXY_ACCESS_KEY`,
`DEFAULT_MODEL`, ...) as secrets or vars in the dashboard. Workers have no
aggressive function-duration limits, which suits long roleplay replies. A
Worker cannot reach the local adapter on `127.0.0.1` - use it with a remote
upstream (paid OpenCode key, Gemini, OpenRouter, TokenReply).

## Vercel

```bash
npx vercel --prod
```

Set the environment variables in the dashboard. `vercel.json` requests
`maxDuration: 60` (Hobby maximum; raise to 300 on Pro). Long replies can
outlive a serverless function - use a Worker or a Node host if that happens.

## Netlify

Set the environment variables in **Site settings -> Environment variables**,
then deploy. `netlify.toml` rewrites `/v1/*` to the single function.

## Railway / Render / Fly.io / VPS

```bash
node server.mjs
```

Set the same environment variables in the dashboard. `proxy.mjs` and
`proxy-railway.mjs` are thin compatibility shims that import `server.mjs`.

## Environment reference

Copy `.env.example` to `.env`. Everything is optional except one of: an
upstream key, `ALLOW_NO_KEY=1`, or a local adapter upstream.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENCODE_KEY_1` … `OPENCODE_KEY_20` | - | Upstream keys, rotated and failed over |
| `OPENCODE_KEYS` | - | Comma-separated key list alternative |
| `OPENCODE_URL` | `https://opencode.ai/zen/v1/chat/completions` | Upstream chat endpoint |
| `UPSTREAM_URL` / `UPSTREAM_KEY_1` | - | Provider-neutral aliases |
| `ALLOW_NO_KEY` | `0` | Allow a keyless upstream (local adapter, Ollama) |
| `DEFAULT_MODEL` | `deepseek-v4.1-flash-free` | Fallback for aliases/unknown ids |
| `MODELS` | bundled free list | Explicit allow-list; also disables live refresh |
| `LIVE_MODELS` | `1` | Mirror the upstream `/v1/models` every 5 minutes |
| `INCLUDE_PAID` | `0` | Include paid chat models in the live list |
| `STRICT_MODELS` | `0` | Reject unknown ids instead of passing them through |
| `KEY_STRATEGY` | `rotate` | `rotate` spreads load; `first` always tries key 1 |
| `INCLUDE_REASONING` | `0` | Forward `reasoning_content` to the client |
| `FALLBACK_TO_REASONING` | `0` | Use reasoning as the reply if content is empty |
| `FORCE_ENGLISH_REASONING` | `0` | Add an English-only reasoning instruction |
| `PROXY_ACCESS_KEY` | - | Require this as the Janitor API key |
| `ALLOWED_ORIGINS` | `*` | Comma-separated CORS origins |
| `RATE_LIMIT_PER_MIN` | `120` | Per-IP request limit; `0` disables |
| `MAX_BODY_MB` | `8` | Request body limit |
| `MAX_TOKENS` | `8192` | Default reply length |
| `MAX_TOKENS_CAP` | `32768` | Hard cap on requested reply length |
| `CONTEXT_LIMIT` | `200000` | Input context budget for trimming |
| `MAX_INPUT_CHARS` | `0` | Character cap on the serialized messages; `0` disables |
| `UPSTREAM_TIMEOUT_MS` | `60000` | Wait for response headers |
| `STREAM_IDLE_TIMEOUT_MS` | `180000` | Wait for the next stream byte |
| `FORWARD_EXTRA_PARAMS` | `0` | Forward `top_k`, `repetition_penalty`, `min_p` |
| `REASONING_EFFORT` | - | `low` / `medium` / `high` when supported |
| `LOG_LEVEL` | `error` | `silent`, `error`, `warn`, `info`, `debug` |
| `CHUB_KEY_1` … | - | Optional Chub keys for `mythomax` |

Adapter-specific settings (`OPENCODE_MODE`, `OPENCODE_LOCAL_URL`,
`OPENCODE_SERVE_ISOLATE_CONFIG`, `OPENCODE_LOCAL_MODEL`,
`OPENCODE_SESSION_AGENT`, `NSFW_FILTER`, `OPENCODE_REFUSAL_RETRY`,
`OPENCODE_REFUSAL_RETRIES`, `OPENCODE_DEEP_THINKING`,
`OPENCODE_REASONING_VARIANT`, timeouts, attempts) are documented at the top of
`scripts/opencode-local-adapter.mjs`.

## Verifying a deployment

```bash
curl https://YOUR-PROXY/health
curl https://YOUR-PROXY/v1/models
PROXY_URL=https://YOUR-PROXY PROXY_KEY=YOUR_KEY npm run quality-check
```

`quality-check` buries three codes in a ~40k-character card and asks for a
long scene; it fails if the backend truncates input or output.
