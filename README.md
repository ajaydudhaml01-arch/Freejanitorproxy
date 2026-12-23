# FreeProxy — OpenAI-compatible proxy for JanitorAI

An OpenAI-compatible proxy for **JanitorAI** and any other client that can talk to a custom `/v1/chat/completions` endpoint. It works with any OpenAI-compatible upstream: OpenCode, Gemini, OpenRouter, TokenReply, or a local server.

> Proxy provided by **SAMMAAX** — [JanitorAI profile](https://janitorai.com/profiles/af70bb4b-7cc9-4150-be06-3ddb6e31e4a4_profile-of-sammaax)

This is a v2 rewrite of [WyvernCW/FreeProxy](https://github.com/WyvernCW/FreeProxy). The original Vercel and Worker handlers forwarded every request to a temporary `trycloudflare.com` tunnel (that tunnel is gone), and every variant carried stale model IDs. v2 talks to OpenCode directly from every adapter, with key failover and a proper SSE implementation.

The included setup runs **OpenCode's free models through the OpenCode desktop app on this PC** — no paid provider and no external API key. A small local adapter (`scripts/opencode-local-adapter.mjs`) turns the app's free-model service into an OpenAI endpoint for JanitorAI.

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) - request flow, file map, the local adapter, honest limits
- [docs/DEPLOY.md](docs/DEPLOY.md) - every deployment target and the full environment reference
- [docs/MOBILE.md](docs/MOBILE.md) - Android + Termux setup end to end

## What changed

- **OpenCode free models, working.** OpenCode blocks direct calls to `*-free` models (`403`/`429`), but the desktop app has its own free allowance. The included adapter asks the app for a fresh session per chat request, so JanitorAI gets full-context, long replies from `deepseek-v4.1-flash-free` at zero cost.
- **No tunnel dependency.** Node, Vercel, Netlify and Cloudflare Workers all call the configured upstream API directly.
- **Current model IDs**, plus live discovery from the upstream `/v1/models` endpoint.
- **JanitorAI URL handling.** Accepts `/v1/chat/completions`, `/chat/completions`, a bare `/v1`, and even the double `/v1/chat/completions/chat/completions` that happens when the "Add /chat/completions" button is pressed twice.
- **Correct streaming.** Emits a role chunk, content chunks, a finish chunk, usage when available, and exactly one `data: [DONE]`. Sends SSE keep-alives while a reasoning model is quiet.
- **Reasoning is hidden by default.** DeepSeek-style `reasoning_content` is stripped so JanitorAI does not render chain-of-thought (or Chinese thinking text) as the reply.
- **Context trimming.** Old messages are dropped to fit the model context window instead of returning a 400.
- **Key failover.** Rotates keys, retries on 401/402/403/429/5xx, honours `Retry-After`, and cools down a rate-limited key.
- **Error passthrough.** A 400/401/404/429 from upstream is returned as that status, not flattened into a useless 502.
- **Access control.** Optional `PROXY_ACCESS_KEY`, CORS allow-list, per-IP rate limiting, body-size limits and upstream timeouts.
- **Tests.** `npm test` runs the proxy against a mock upstream, including a real Node HTTP streaming test.

## Quick start (local, OpenCode free models)

Requirements: the **OpenCode desktop app** installed and signed in (the adapter uses its bundled OpenCode CLI and free-model account), and Node 20+.

```bash
npm run v:install   # one-time: installs the bundled V persona into OpenCode
npm run start:all   # starts the adapter (:3100) and the proxy (:3000)
```

Or run them in separate terminals:

```bash
npm run adapter   # terminal 1: local OpenCode free-model bridge on :3100
node server.mjs   # terminal 2: Janitor proxy on :3000
```

Terminal 1 prints:

```
[adapter] listening on http://127.0.0.1:3100
[adapter] serve: private isolated server via ... (starts on first request)
[adapter] default model: deepseek-v4.1-flash-free
```

No `npm install` is required for the Node server; it uses only built-in Node APIs. In `serve` mode the adapter starts its own private `opencode serve` on a local port with an empty config home, so a personal `AGENTS.md`, custom agents or plugins installed in OpenCode cannot leak into Janitor replies. The private server's access password (or an external service's pairing token) is obtained automatically from the bundled CLI, so there is nothing to paste. Set `OPENCODE_SERVE_ISOLATE_CONFIG=0` to use an already-running service at `OPENCODE_LOCAL_URL` instead.

> **Why an adapter?** OpenCode's `*-free` models only work inside the OpenCode app: direct HTTP calls to the public inference endpoint return `429 FreeUsageLimitError`, and the app's own `/api/*` service requires an authenticated token. The adapter talks to the local service through the bundled CLI, creates a fresh session for each chat request (the free allowance is per session), and deletes it afterwards. If a request lands on a busy node and gets `503 Free usage limit reached`, the adapter retries with another fresh session before giving up.

### Other keyless / local upstreams

The proxy is provider-neutral. Any OpenAI-compatible backend works; for example a local Ollama model:

```env
ALLOW_NO_KEY=1
OPENCODE_URL=http://127.0.0.1:11434/v1/chat/completions
DEFAULT_MODEL=llama3.1:8b
MODELS=llama3.1:8b
LIVE_MODELS=0
```

A local model needs no key and is private, but your PC must stay on and Janitor still needs a tunnel or a deployed proxy to reach it.

The server starts on `http://localhost:3000`:

```bash
curl http://localhost:3000/v1/models
```

### Expose localhost to JanitorAI

JanitorAI calls the proxy from its own servers, so `localhost` will not work. Use a tunnel while testing:

```powershell
# Install cloudflared first: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
cloudflared tunnel --url http://localhost:3000
```

On Windows you can also run `tunnel.bat` or `tunnel.ps1`. Cloudflare prints a temporary `https://...trycloudflare.com` URL; paste it with `/v1/chat/completions` appended into Janitor:

```
https://random-words.trycloudflare.com/v1/chat/completions
```

Quick tunnels get a new URL every time they restart. For a stable address, deploy to one of the hosts below or use a named Cloudflare tunnel.

## Run it on an Android phone

The whole stack can run on the phone itself, so the laptop can stay off. The
phone build uses OpenCode's **CLI mode** (`opencode run` per request) through
the native Termux package, plus cloudflared and the same proxy.

1. Install **Termux from F-Droid** (not the Play Store) on an arm64 phone.
2. With this laptop's proxy running, open Termux, download the installer, and
   run it (download first so a dropped connection cannot run a partial file):

   ```sh
   curl -fL --retry 3 -o ~/janitor-install.sh https://YOUR-TUNNEL.trycloudflare.com/install.sh
   wc -c ~/janitor-install.sh    # expected: the size printed by npm run mobile:build
   bash ~/janitor-install.sh
   ```

   Wait for `[janitor] Installed.` No laptop? Copy `mobile/janitor-mobile.sh`
   to the phone and run it there.
3. Connect the phone to your OpenCode account once, then start it:

   ```sh
   janitor login    # open the printed URL, approve the code
   janitor start
   janitor settings
   ```

4. Paste the printed Proxy URL, model and API key into JanitorAI.

`janitor start` runs the adapter, proxy and tunnel; `janitor stop` ends them.
Termux:Widget shortcuts are created for one-tap start/stop. Quick-tunnel URLs
change on every start, so update Janitor's Proxy URL each time (or configure a
named Cloudflare tunnel for a fixed URL). Full details:
[`mobile/README.md`](mobile/README.md).

## Full-context mode and adaptive replies

The proxy ships in full-context mode: `MAX_INPUT_CHARS=0`, `CONTEXT_LIMIT=200000`, `MAX_TOKENS=4096`, `MAX_TOKENS_CAP=8192`. The whole character card, persona, system prompt, chat history, temperature, top_p, stop sequences, penalties and seed are forwarded.

The local adapter treats `max_tokens` as a **ceiling, not a target**. Replies adapt to the moment: a simple exchange can be 1-2 short paragraphs, a normal beat is usually 2-3 paragraphs, and only a major scene or an explicit request for detail goes longer (up to about 1200 words). A 40,000-character card with three codes buried in it has been verified end to end: all three codes were present and the card was not truncated.

`NSFW_FILTER=0` (the default) turns on a full adult-roleplay policy: all characters are adults, explicit sex, nudity and direct language are allowed when the scene calls for them, and replies are not scanned or censored. The adapter tells the model to name bodies and acts with plain explicit words, never fade to black or skip an intimate beat, and to match the user's explicitness. Set `NSFW_FILTER=1` to inject a safe-for-work policy and filter explicit drafts instead. When the model breaks character to refuse, the provider returns a content-filter error, or a draft fades to black or turns euphemistic, the adapter retries the **same model** up to `OPENCODE_REFUSAL_RETRIES` times (default 2) with a stronger in-character instruction; it never switches models. Set `OPENCODE_REFUSAL_RETRY=0` to disable that retry.

Thinking deeper is on by default too: `OPENCODE_DEEP_THINKING=1` adds a private planning block (card, voice, beat, senses, blocking, explicit word choice) and `OPENCODE_REASONING_VARIANT=auto` requests each model's deepest reasoning variant (`max` on DeepSeek V4.1 Flash and Subq Savant, `xhigh` on Nemotron Super VL, `high` on HY4 Flash). Set `OPENCODE_DEEP_THINKING=0` or `OPENCODE_REASONING_VARIANT=off` to turn it off.

For another backend, keep the same limits or raise them:

```env
ALLOW_NO_KEY=0
MAX_INPUT_CHARS=0
CONTEXT_LIMIT=200000
MAX_TOKENS=8192
MAX_TOKENS_CAP=32768
```

`UPSTREAM_URL` and `UPSTREAM_KEY_1` are aliases for `OPENCODE_URL` and `OPENCODE_KEY_1`.

### Gemini 3.8 Flash (free key)

1M-token context, 65k output, strong roleplay quality. Create a free key at
[aistudio.google.com/apikey](https://aistudio.google.com/apikey):

```env
UPSTREAM_URL=https://generativelanguage.googleapis.com/v1beta/openai/chat/completions
UPSTREAM_KEY_1=...
DEFAULT_MODEL=gemini-3.8-flash
MODELS=gemini-3.8-flash
LIVE_MODELS=0
REASONING_EFFORT=low
```

`REASONING_EFFORT=low` keeps Gemini's thinking from eating the whole reply
budget. The free tier has daily request limits. Free-tier prompts may be used to
improve Google products; use a paid project if that matters.

### OpenRouter free models

1M-token context, 65k output, 50 requests/day free (1,000/day after a one-time
$10 credit purchase). Create a key at
[openrouter.ai/settings/keys](https://openrouter.ai/settings/keys):

```env
UPSTREAM_URL=https://openrouter.ai/api/v1/chat/completions
UPSTREAM_KEY_1=sk-or-v1-...
DEFAULT_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free
MODELS=nvidia/nemotron-3-ultra-550b-a55b:free
LIVE_MODELS=0
```

### TokenReply

If you already have a TokenReply key, point the proxy at their endpoint:

```env
UPSTREAM_URL=https://api.tokenreply.com/v1/chat/completions
UPSTREAM_KEY_1=...
DEFAULT_MODEL=gemini-3-flash
MODELS=gemini-3-flash
LIVE_MODELS=0
```

### Verify it really reads everything

`npm run quality-check` buries three secret codes at the start, middle and end
of a ~40,000-character card, asks the model to repeat them, and requests a long
scene. It fails if the backend truncates the prompt or the reply.

```bash
PROXY_URL=https://your-proxy.example.com PROXY_KEY=your-proxy-key npm run quality-check
```

The response headers `X-Proxy-Input-Chars`, `X-Proxy-Messages`, `X-Proxy-Trimmed`
and `X-Proxy-Max-Tokens` show exactly what the proxy forwarded.

## JanitorAI setup

Open a chat → gear icon → **API Settings** → **Proxy** → **Add Configuration**:

| Field | Value |
| --- | --- |
| Config Name | Anything, e.g. `opencode` |
| Model Name | `deepseek-v4.1-flash-free` (or another free id from `/v1/models`) |
| Proxy URL | Full endpoint: `https://your-proxy.example.com/v1/chat/completions` |
| API Key | Any non-empty string, or your `PROXY_ACCESS_KEY` if you set one |
| Custom Prompt | Leave blank; the character card is already sent |

JanitorAI only lets characters that are marked **proxy allowed** use a custom proxy. If the proxy option is missing, pick a different character or enable it on a character you own.

If you paste `https://your-proxy.example.com/v1` and Janitor appends `/chat/completions`, that is fine. If you paste the full endpoint and press **Add /chat/completions** again, that is also fine.

## Models: free vs paid

OpenCode's free models are usable through the local adapter in this repo. Direct HTTP calls to the public inference endpoint with a free id return `429 FreeUsageLimitError`; the adapter avoids that by going through the local OpenCode app and using one fresh session per request.

The free ids currently advertised are listed here for reference:

| Model ID | Context | Notes |
| --- | --- | --- |
| `deepseek-v4.1-flash-free` | 200K | Best character-card adherence of the free set |
| `mimo-v2.6-flash-free` | 200K | Fast, multimodal input |
| `nemotron-3.5-lightning-free` | 262K | Large context |
| `nemotron-3.5-super-vl-free` | 1M | Vision-language |
| `hy4-flash-free` | 1M | Fast, large context |
| `seaglass-alpha-free` | 1M | Large context |
| `iceman-free` | 262K | General chat/reasoning |
| `flint-40b-free` | 262K | General chat |
| `big-pickle` | 200K | Reasoning model |

The adapter's own list (`FREE_MODELS` in `scripts/opencode-local-adapter.mjs`) is the live source. With `LIVE_MODELS=1` and no pinned `MODELS`, every id added there shows up in `/v1/models` automatically, so a new free model needs no proxy edit.

### Paid setup for JanitorAI

1. Add a small credit balance in the Console under **Billing**.
2. Set these values in `.env`:

```env
OPENCODE_KEY_1=oc_sk_...
OPENCODE_URL=https://opencode.ai/inference/openai/v1/chat/completions
DEFAULT_MODEL=deepseek-v4.1-flash
INCLUDE_PAID=1
```

3. Restart the proxy. `GET /v1/models` will now include paid chat models. Select `deepseek-v4.1-flash` in Janitor.

`deepseek-v4.1-flash` was priced at $0.12 input / $0.48 output per 1M tokens when this was written. Check the Console for current pricing. If you prefer a fixed monthly plan, OpenCode Go starts at $10/month; Go expects an `x-opencode-session` header, which this proxy does not send yet, so use pay-as-you-go unless you add that header.

Old ids from the v1 README are mapped automatically:

```
mimo-v2.5-free          -> mimo-v2.6-flash-free
deepseek-v4-flash-free  -> deepseek-v4.1-flash-free
nemotron-3-ultra-free   -> nemotron-3.5-lightning-free
north-mini-code-free    -> deepseek-v4.1-flash-free
```

Unknown ids are normally passed through to OpenCode, so a model released after this README still works if you type its id. Set `STRICT_MODELS=1` to reject anything outside the list instead.

## Deployment

### Cloudflare Worker (recommended for streaming)

```bash
npx wrangler secret put OPENCODE_KEY_1
npx wrangler deploy
```

`wrangler.toml` points at `worker.js`, which imports the shared core. Add `OPENCODE_KEY_2`, `PROXY_ACCESS_KEY`, etc. as secrets or vars in the dashboard. Workers do not have the aggressive function-duration limits that Vercel/Netlify do, so they are a good fit for long roleplay replies. The free Workers plan still has a small CPU-time allowance; a paid Workers plan or a Node host removes that limit.

The local OpenCode adapter listens on `127.0.0.1`, so a Cloudflare Worker cannot reach it. Use a Worker only with a remote upstream (a paid OpenCode Console key, Gemini, OpenRouter, TokenReply) or keep the Node server plus tunnel setup for the free local models.

### Vercel

```bash
npx vercel --prod
```

Add environment variables in the Vercel dashboard:

```
OPENCODE_KEY_1=oc_sk_...
OPENCODE_URL=https://opencode.ai/inference/openai/v1/chat/completions
DEFAULT_MODEL=deepseek-v4.1-flash
INCLUDE_PAID=1
```

`vercel.json` requests `maxDuration: 60`, the Hobby plan maximum. On Pro you can raise it to `300` in `vercel.json` and `api/v1/chat/completions.js`. Long roleplay replies can still outlive a serverless function; use a Worker or a Node host if that happens.

### Netlify

Set the environment variables in **Site settings → Environment variables**, then deploy. `netlify.toml` rewrites `/v1/*` to the function. Netlify functions have their own duration limits; for long responses use a Worker or Node.

### Railway / Render / Fly.io / VPS

Run:

```bash
node server.mjs
```

Set the same environment variables in the dashboard. `proxy-railway.mjs` and `proxy.mjs` are kept as thin compatibility shims that import `server.mjs`.

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| POST | `/v1/chat/completions` | OpenAI-compatible chat completions, streaming or JSON |
| POST | `/chat/completions` | Alias used by some Janitor guides |
| GET | `/v1/models` | Model list |
| GET | `/v1`, `/health` or `/healthz` | Health/config summary |

Example:

```bash
curl https://your-proxy.example.com/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-v4.1-flash",
    "messages": [{"role": "user", "content": "Hello!"}],
    "stream": true
  }'
```

## Configuration

Copy `.env.example` to `.env`. All variables are optional except a key.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENCODE_KEY_1` … `OPENCODE_KEY_20` | — | OpenCode API keys, rotated and failed over between |
| `OPENCODE_KEYS` | — | Comma-separated key list alternative |
| `OPENCODE_URL` | `https://opencode.ai/zen/v1/chat/completions` | Upstream chat endpoint; the included setup uses `http://127.0.0.1:3100/v1/chat/completions` (the local adapter) |
| `ALLOW_NO_KEY` | `0` | Allow a keyless upstream; required for the local adapter and Ollama/LM Studio |
| `DEFAULT_MODEL` | `deepseek-v4.1-flash-free` | Used for aliases/unknown models |
| `MODELS` | bundled free list | Explicit comma-separated allow-list; also disables live refresh |
| `LIVE_MODELS` | `1` | Refresh `/v1/models` from upstream every 5 minutes (ignored when `MODELS` is set) |
| `INCLUDE_PAID` | `0` | Include paid chat models in the live model list |
| `STRICT_MODELS` | `0` | Reject unknown ids instead of passing them through |
| `KEY_STRATEGY` | `rotate` | `rotate` spreads load, `first` always tries key 1 first |
| `INCLUDE_REASONING` | `0` | Forward `reasoning_content` to the client |
| `FALLBACK_TO_REASONING` | `0` | Use reasoning as the reply if `content` is empty |
| `FORCE_ENGLISH_REASONING` | `0` | Add an English-only reasoning instruction |
| `NSFW_FILTER` | `0` | `0` = full explicit adult roleplay policy; `1` = SFW policy and reply filter |
| `OPENCODE_REFUSAL_RETRY` | `1` | Retry refusals and sanitized drafts on the same model |
| `OPENCODE_REFUSAL_RETRIES` | `2` | Retries per refusal/flinch on the same model (1-3) |
| `OPENCODE_DEEP_THINKING` | `1` | Private planning block that pushes the roleplay model to think deeper |
| `OPENCODE_REASONING_VARIANT` | `auto` | Deepest reasoning variant per model (`auto`/`off` or a named level) |
| `OPENCODE_SERVE_ISOLATE_CONFIG` | `1` | Serve mode starts a private isolated OpenCode server (`0` = use `OPENCODE_LOCAL_URL`) |
| `PROXY_ACCESS_KEY` | — | Require this as the Janitor API key |
| `ALLOWED_ORIGINS` | `*` | Comma-separated CORS origins |
| `RATE_LIMIT_PER_MIN` | `120` | Per-IP request limit; `0` disables |
| `MAX_BODY_MB` | `8` | Request body limit |
| `MAX_TOKENS` | `8192` | Default reply length (includes reasoning tokens) |
| `MAX_TOKENS_CAP` | `32768` | Hard cap on requested reply length |
| `CONTEXT_LIMIT` | `200000` | Input context budget for trimming |
| `UPSTREAM_TIMEOUT_MS` | `60000` | Time to wait for response headers |
| `STREAM_IDLE_TIMEOUT_MS` | `180000` | Time to wait for the next stream byte |
| `LOG_LEVEL` | `error` | `silent`, `error`, `warn`, `info`, `debug` |
| `CHUB_KEY_1` … | — | Optional Chub keys for `mythomax` |
| `CHUB_URL` | `https://gateway.chub.ai/v1/chat/completions` | Optional Chub endpoint |
| `CHUB_MODEL` | `mobile` | Upstream model name sent to Chub |

## Troubleshooting

**`503 Free usage limit reached` / `429 Free usage limit reached`**

This comes from OpenCode, not the proxy. OpenCode's free allowance is per chat session, so the adapter creates a fresh session for every request and retries up to four times on a busy/quota node. If Janitor still shows this, wait a minute and retry, or pick a different free model in Janitor. The adapter never bills anything and never falls back to a paid model.

**`400 Model is unavailable`**

The model was retired or renamed. Open `/v1/models` and copy a current id. Legacy ids are mapped automatically.

**`401` / "Upstream rejected the API key"**

`OPENCODE_KEY_1` is missing, expired or has a typo. Keys are server-side only; never put one in Janitor's API key field (use `PROXY_ACCESS_KEY` there if you configured it).

**`404` from Janitor**

Use the full URL ending in `/v1/chat/completions`. The proxy also accepts `/v1` or `/chat/completions`, but a wrong domain or missing route will 404.

**The reply stops halfway**

Your host is enforcing a function timeout. Move to a Cloudflare Worker or a persistent Node host (Railway/Render/Fly/VPS), or raise the function duration limit on your plan.

**Janitor shows Chinese reasoning**

Reasoning is stripped by default. If you set `INCLUDE_REASONING=1` for debugging, that is expected; set it back to `0` for normal chats.

**`PROXY_ACCESS_KEY` is set but Janitor says 401**

Put the same value in Janitor's **API Key** field, with no leading/trailing spaces.

## Security notes

- Keep API keys in environment variables. Do not commit `.env`.
- If you deploy a public proxy, set `PROXY_ACCESS_KEY`; otherwise anyone who finds the URL can spend your key quota.
- The per-IP rate limiter is in-memory and best-effort on serverless platforms. For serious exposure, put Cloudflare/WAF in front.
- Request bodies and prompts are not logged. `LOG_LEVEL=error` only logs status/model information.
- This proxy does not bypass model safety filters or upstream rate limits. Use your own keys and follow OpenCode's terms.

## Tests

```bash
npm test
```

The tests start a mock OpenCode server and cover model listing, CORS, health, explicit `MODELS`, non-stream normalisation, legacy id mapping, streaming SSE, reasoning handling, key failover, 401/400 passthrough, context trimming, access-key protection, URL aliases and the real Node HTTP adapter. A second file covers the local adapter's model mapping, prompt construction, length targeting, stop-sequence handling and CLI JSON parsing.

## Project layout

```
src/config.mjs        env parsing, model catalog, limits
src/core.mjs          OpenAI-compatible core (Web APIs only)
src/node-adapter.mjs  Node http <-> Fetch adapter
server.mjs            standalone Node server
scripts/opencode-local-adapter.mjs  local OpenCode free-model bridge (serve + cli modes)
scripts/install-v-kit.mjs          installs the bundled V kit into OpenCode
scripts/build-v-kit.mjs           builds the Termux V installer from v-kit/
v-kit/                            chain-forge V kit (persona, chain, plugin, installers)
scripts/start-all.mjs               starts adapter + proxy together
scripts/quality-check.mjs           long-context / long-reply check
scripts/build-mobile-kit.mjs       builds the Termux installer
mobile/janitor                     phone start/stop/status script
mobile/install.sh.template         Termux installer template
api/                  Vercel handlers
netlify/functions/    Netlify handler
worker.js             Cloudflare Worker entry
test/                 mock upstream + node:test suite
```

The `firebase-functions/`, `valtown-val.ts` and `supabase/` files are v1 single-file leftovers. Their model lists are current, but they do not get the v2 streaming, reasoning filtering, key failover or trimming improvements. Use the Node/Vercel/Netlify/Worker entry points above.

## License

MIT. See [LICENSE](LICENSE).
