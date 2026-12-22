# Architecture

## The shape

One Web-standards core, thin platform skins around it:

```
client (JanitorAI, curl, any OpenAI SDK)
        |
        v
  platform entry        server.mjs | worker.js | api/*.js | netlify/functions/chat.mjs
        |
        v
  src/core.mjs          handleRequest(Request) -> Response   (Web APIs only)
        |
        v
  upstream              OpenCode adapter, Gemini, OpenRouter, TokenReply, ...
```

`src/core.mjs` uses only `Request`, `Response`, `ReadableStream`, `fetch`,
`TextEncoder/TextDecoder` and `crypto`, so the same file runs on Node,
Cloudflare Workers, Vercel and Netlify without a build step.

## File map

| Path | Role |
| --- | --- |
| `src/config.mjs` | Environment parsing, model catalog, aliases, limits |
| `src/core.mjs` | Routing, auth, trimming, upstream calls, SSE normalisation |
| `src/node-adapter.mjs` | Node `http` request/response <-> Fetch adapter |
| `server.mjs` | Standalone Node server; also serves the Termux installers |
| `worker.js` | Cloudflare Worker entry (`wrangler.toml` points here) |
| `api/v1/chat/completions.js`, `api/v1/models.js`, `api/health.js` | Vercel handlers |
| `netlify/functions/chat.mjs` | Netlify handler (all routes redirect here) |
| `scripts/opencode-local-adapter.mjs` | Bridge to the local OpenCode app |
| `scripts/start-all.mjs` | Starts adapter + proxy together |
| `scripts/quality-check.mjs` | Long-context / long-reply check against a running proxy |
| `scripts/build-mobile-kit.mjs` | Builds `mobile/janitor-mobile.sh` (Termux installer) |
| `scripts/build-v-kit.mjs` | Builds `mobile/v-install.sh` from a chain-forge V kit |
| `mobile/janitor` | Phone control script (`start`, `stop`, `status`, `models`) |
| `test/` | Mock upstream + `node:test` suites |

The `firebase-functions/`, `supabase/` and `valtown-val.ts` files are v1
single-file leftovers. They have current model ids but none of the v2
streaming, retry, trimming or cleanup work. Use the entries above.

## A request through the core

1. **Route** (`normalizePath`). Accepts `/v1/chat/completions`,
   `/chat/completions`, bare `/v1`, the doubled
   `/v1/chat/completions/chat/completions`, and the Vercel/Netlify function
   paths.
2. **Auth** (`authorized`). When `PROXY_ACCESS_KEY` is set, accepts it as
   `Authorization: Bearer`, `x-api-key`, or `?key=`.
3. **Rate limit** (`allowRequest`). Per-IP fixed window, in memory. Behind a
   tunnel it prefers `cf-connecting-ip`, then `x-real-ip`, then
   `x-forwarded-for`.
4. **Body** (`readRequestBody`). Streamed with a hard byte cap
   (`MAX_BODY_MB`), then JSON-parsed.
5. **Prepare** (`prepareRequest`).
   - Model is resolved through explicit ids, legacy ids and generic OpenAI
     aliases (`gpt-4o` -> default) unless `STRICT_MODELS=1`.
   - Messages are normalised: `developer` -> `system`, string or multimodal
     content accepted, empty messages dropped, all system messages folded
     into one leading system message, and consecutive same-role text messages
     merged into one turn.
   - `max_tokens` is clamped to the model's output limit and `MAX_TOKENS_CAP`.
   - History is trimmed oldest-first to fit `CONTEXT_LIMIT` minus the reply
     budget, then optionally to `MAX_INPUT_CHARS`.
6. **Upstream** (`callUpstream`). Keys rotate (`KEY_STRATEGY=rotate|first`),
   failover on 401/402/403/408/409/425/429/5xx, `Retry-After` is honoured, and
   a failing key cools down. Client aborts propagate.
7. **Respond**.
   - Non-stream: JSON is normalised; `reasoning_content` is stripped unless
     `INCLUDE_REASONING=1`; `usage` is passed through.
   - Stream: upstream SSE is re-emitted as clean OpenAI chunks - one role
     chunk, content deltas, exactly one finish chunk (with `usage` when the
     upstream sent it), exactly one `data: [DONE]`, and `: keep-alive`
     comments while the upstream is quiet. A stream that idle-times out is
     aborted; a mid-stream upstream error becomes a standard error frame.

## The local OpenCode adapter

`scripts/opencode-local-adapter.mjs` exposes OpenCode's `*-free` models as a
plain OpenAI endpoint on `127.0.0.1:3100`.

Why it exists: the free allowance is per chat session, and direct HTTP calls
to the public inference endpoint are rejected. The adapter starts a private
`opencode serve` with an empty config home (or pairs with an external service
when isolation is disabled), creates a **fresh session per chat request** in a
sandbox directory, calls the session generate route, and deletes the session
afterwards. Quota failures are retried with another fresh session. The empty
config home keeps a personal global `AGENTS.md`, custom agents and plugins out
of roleplay output.

Two modes:

- `serve` (default) - starts a private isolated OpenCode server through the
  bundled CLI; `OPENCODE_SERVE_ISOLATE_CONFIG=0` uses the running service on
  `127.0.0.1:28894` with pairing instead.
- `cli` - spawns `opencode run --format json` per request. This is the
  Termux/phone mode; nothing has to stay running besides the adapter.

The prompt it builds is a novelist frame: the character card and settings,
the conversation with role labels, a private deep-thinking planning block,
writing-style rules, adaptive length guidance, and a full adult (default) or
SFW content policy. Refusal-shaped drafts and flinched drafts (fade-to-black,
skipped or tame when the user or scene is explicit) get up to two retries on
the same model. Each model is called with its deepest reasoning variant
(`max`/`xhigh`/`high`). `max_tokens` is a ceiling, never a target.

## Honest limits

- The local app API takes one text prompt per generation: native message
  roles and sampling parameters (temperature, top_p, penalties) cannot be
  forwarded through it. Prompt craft, retries, length control and cleanup are
  the levers there.
- The adapter depends on the OpenCode app's internal service API; an app
  update can move it.
- The rate limiter is in-memory and best-effort on serverless platforms.
- Serverless hosts cap function duration; long roleplay streams prefer the
  Worker or a Node host.
- `CONTEXT_LIMIT` and the per-model limits are local estimates; the upstream
  is the final judge.
