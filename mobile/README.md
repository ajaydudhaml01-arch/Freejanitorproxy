# JanitorAI on your Android phone

This kit runs the whole stack **on the phone**: the OpenCode free-model
adapter, the Janitor proxy and the public Cloudflare tunnel. The laptop is
needed once to download the installer (or to copy it over), and never again.

It is a Termux app with home-screen shortcuts, not a Play Store APK. That is
deliberate: Android apps cannot ship a Node.js server and the OpenCode runtime
without bundling a 200 MB custom build, while Termux runs both natively.

## What you need

- Android 8 or newer, **arm64** (every current phone).
- [Termux from F-Droid](https://f-droid.org/en/packages/com.termux/) - not the
  Play Store build, which is outdated.
- About 1 GB of free space.
- Optional: [Termux:Widget](https://f-droid.org/en/packages/com.termux.widget/)
  for home-screen start/stop buttons, and
  [Termux:API](https://f-droid.org/en/packages/com.termux.api/) for notifications.

## Install (once)

The laptop's proxy serves the installer at `/install.sh`. On the phone, open
Termux and download it first (this avoids running a half-downloaded script):

```sh
curl -fL --retry 3 -o ~/janitor-install.sh https://YOUR-TUNNEL.trycloudflare.com/install.sh
wc -c ~/janitor-install.sh    # should match the size shown by mobile:build
bash ~/janitor-install.sh
```

Wait for `[janitor] Installed.` before running `janitor login`. If the size is
smaller than expected, the download was cut off; run the `curl` line again.

If the laptop is off, copy `mobile/janitor-mobile.sh` to the phone (Drive, USB,
Telegram) and run:

```sh
termux-setup-storage
bash ~/storage/downloads/janitor-mobile.sh
```

The installer sets up Node.js, cloudflared, OpenCode for Termux, the proxy and
a random API key, then creates two Termux:Widget shortcuts.

### Connect your OpenCode account (once)

Free models belong to your OpenCode account, so the phone signs in once:

```sh
janitor login
```

It prints a URL and a short code (for example `https://opencode.ai/console/device?...`).
Open that URL in Chrome, sign in, approve the code, and come back to Termux.
The credential is stored on the phone; you do not need to log in again.

## Start and stop

```sh
janitor start      # adapter + proxy + tunnel
janitor status     # processes, health, current URL
janitor settings   # Proxy URL, model and API key to paste into JanitorAI
janitor models     # every model id the proxy currently exposes
janitor url        # just the tunnel URL
janitor stop
janitor restart
janitor logs adapter|proxy|tunnel
```

The first start takes 10-20 seconds while the tunnel comes up.

If you installed Termux:Widget, add the **JanitorAI Start** and
**JanitorAI Stop** widgets to your home screen and treat them as the app
buttons.

## JanitorAI settings

`janitor start` prints a block like this:

```
Proxy URL : https://something.trycloudflare.com/v1/chat/completions
Model     : deepseek-v4.1-flash-free
API key   : <random key>
NSFW filter: off
Refusal retry: on (same model, 2 retries)
Thinking  : deep (variant auto)
```

Paste the three JanitorAI values into its custom API settings.

## NSFW and reply length

- **Full explicit adult content is allowed by default.** `JANITOR_NSFW_FILTER=0`
  tells the adapter to use a full adult-roleplay policy instead of a
  safe-for-work one: explicit acts, bodies and direct words are allowed when the
  scene calls for them, and replies are not scanned or censored.
- **Refusals and flinches are retried on the same model.** If the model breaks
  character to refuse or warn, fades to black, skips an intimate beat, or turns
  euphemistic, the adapter retries the same model up to
  `JANITOR_REFUSAL_RETRIES` times (default 2) with a stronger in-character
  instruction. The same retry covers upstream content-filter errors. It never
  switches to another model. If every retry still refuses, it returns a neutral
  scene-hold line instead of a lecture. Set `JANITOR_REFUSAL_RETRY=0` in
  `~/.janitor/config` to turn this off.
- **Deep thinking is on by default.** `JANITOR_DEEP_THINKING=1` adds a private
  planning block (card details, voice, beat, senses, physical blocking, explicit
  word choice) and `JANITOR_REASONING_VARIANT=auto` requests each model's
  deepest reasoning variant (`max` on DeepSeek V4.1 Flash and Subq Savant,
  `xhigh` on Nemotron Super VL, `high` on HY4 Flash). Set
  `JANITOR_DEEP_THINKING=0` or `JANITOR_REASONING_VARIANT=off` to disable.
- **Replies are adaptive.** `max_tokens` is a hard ceiling, not a target. A
  simple exchange can be 1-2 short paragraphs, a normal beat is usually 2-3
  paragraphs, and only a major scene (or an explicit request for detail) goes
  longer, up to about 1200 words. This is the TokenReply-style pacing.
- To block explicit content, set `JANITOR_NSFW_FILTER=1` in
  `~/.janitor/config`, then run `janitor restart`. The default is `0`.
- **TokenReply-quality direct mode (optional).** The local OpenCode adapter
  cannot forward JanitorAI's temperature/top_p/etc. or native chat roles, which
  is part of why TokenReply feels better. If you create a free TokenReply
  account and put its key only in the phone config as
  `JANITOR_TOKENREPLY_KEY=...`, `janitor restart` will proxy directly to
  TokenReply using the same default model ID
  (`deepseek-v4.1-flash-free`) and forward extra sampling params. Remove that
  line and restart to go back to the local OpenCode adapter. In direct mode the
  local NSFW/refusal-retry layer is bypassed, so TokenReply/provider rules apply.

Cloudflared is installed from the Termux package repository (`pkg install
cloudflared`); the generic Linux binary from Cloudflare does not run on
Android.

## The tunnel URL changes

Cloudflare quick tunnels get a **new random URL every start**. After each
start, run `janitor settings` (or look at the notification) and update the
Proxy URL in JanitorAI. The API key stays the same.

If you own a domain on Cloudflare, you can use a named tunnel for a fixed URL.
Create the tunnel in the Cloudflare dashboard, then add this to
`~/.janitor/config`:

```sh
JANITOR_TUNNEL_TOKEN=<tunnel token>
JANITOR_PUBLIC_URL=https://ai.example.com
```

Run `janitor restart`. Without a domain, the free quick tunnel is the simplest
option and needs no account.

## Keeping it alive

- While running, `janitor` holds a Termux wake lock and posts a notification.
- Disable battery optimisation for Termux (Android Settings -> Apps -> Termux
  -> Battery -> Unrestricted), otherwise Android may kill the server when the
  screen is off.
- The tunnel dies if Termux is killed; start it again with `janitor start`.

## Limits and expectations

- Only OpenCode free models are used. If a request hits the free allowance, the
  adapter retries up to 4 times with a fresh run; if it still fails, resend.
- Each reply is a fresh `opencode run`, so the first tokens usually take
  5-20 seconds. Short replies finish much faster; long scenes can take 40-60
  seconds.
- The full character card, persona, system prompt and history are sent without
  trimming; `max_tokens` is 8192 with a 32768 cap, but it is treated as a
  ceiling rather than a target.
- Replies are adaptive: simple moments stay short, normal beats are 2-3
  paragraphs, and only major scenes run long.
- Adult content is fully allowed by default (`JANITOR_NSFW_FILTER=0`,
  `JANITOR_DEEP_THINKING=1`, `JANITOR_REASONING_VARIANT=auto`). Set the filter
  to `1` to block explicit content.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `janitor: command not found` | Re-run the installer; it installs into `$PREFIX/bin`. |
| `OpenCode is missing` | Run `npm install -g @nemoobc/opencode-termux`, then `janitor restart`. |
| `libstdc++.so.6: No such file` | The standalone bundle is broken. Run `npm install -g @nemoobc/opencode-termux`; it bundles the C++ runtime. |
| Proxy URL is `(not running)` | `janitor status`, then `janitor logs proxy`. |
| Tunnel URL never appears | `janitor logs tunnel` - usually no network or a Cloudflare outage. |
| Requests fail with usage limit | Run `janitor login` to connect the OpenCode account, then resend. |
| Port already in use | Edit `JANITOR_PORT` / `JANITOR_ADAPTER_PORT` in `~/.janitor/config`, then `janitor restart`. |

Useful checks:

```sh
node --version
opencode-termux --version
cloudflared --version
janitor logs adapter
```

## Security

The tunnel is reachable from the internet, so the proxy requires the API key.
Keep it private. To rotate it, edit `JANITOR_KEY` in `~/.janitor/config` and run
`janitor restart`.
