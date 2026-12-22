# Mobile (Android + Termux)

The whole stack can run on the phone: the OpenCode adapter, the proxy and the
Cloudflare tunnel. The laptop is only needed to download the installer (or to
copy the file over), never afterward.

## What runs where

```
JanitorAI  --->  https://<phone>.trycloudflare.com   (cloudflared, on the phone)
                        |
                        v
              proxy :3000  (server.mjs, on the phone)
                        |
                        v
              adapter :3100  (opencode run, on the phone)
                        |
                        v
              OpenCode for Termux (your account)
```

## Requirements

- Android 8+, arm64.
- **Termux from F-Droid** (not the Play Store build).
- ~1 GB free space.
- Optional: Termux:Widget for home-screen start/stop, Termux:API for
  notifications.

## Install the proxy stack

The laptop proxy serves the installer at `/install.sh` while it runs. On the
phone:

```sh
curl -fL --retry 3 -o ~/janitor-install.sh https://YOUR-TUNNEL.trycloudflare.com/install.sh
wc -c ~/janitor-install.sh      # must match the size shown by npm run mobile:build
bash ~/janitor-install.sh
```

Downloading first matters: a dropped connection cannot run a half file.
If the laptop is off, copy `mobile/janitor-mobile.sh` to the phone (USB, Drive,
Telegram) and run `bash ~/storage/downloads/janitor-mobile.sh`.

The installer sets up Node.js, cloudflared, OpenCode for Termux, the proxy and
a random API key, then creates the Termux:Widget shortcuts.

## Install chain-forge V (optional)

V is an OpenCode persona/plugin kit. If you have one, the proxy can serve a
self-contained installer:

```sh
curl -fL --retry 3 -o ~/v-install.sh https://YOUR-TUNNEL.trycloudflare.com/v-install.sh
bash ~/v-install.sh              # --force to overwrite AGENTS.md, --revert to undo
```

That route only exists when `mobile/v-install.sh` was built (`node
scripts/build-v-kit.mjs` with `V_KIT_DIR` pointing at a kit). V's config is
global, so it also loads for the proxy's roleplay CLI child. If roleplay
replies start sounding like V instead of the character, run
`bash ~/v-install.sh --revert`.

## Connect your OpenCode account (once)

```sh
janitor login
```

Open the printed URL, approve the code, come back. The credential stays on
the phone.

## Start and stop

```sh
janitor start      # adapter + proxy + tunnel
janitor status     # processes, health, current URL
janitor settings   # Proxy URL, model, API key, model list
janitor models     # every model id the proxy currently exposes
janitor url        # just the tunnel URL
janitor stop
janitor restart
janitor logs adapter|proxy|tunnel
```

`janitor start` prints the free model list read live from `/v1/models`, so a
new model shows up without editing the script.

## JanitorAI settings

Paste what `janitor settings` prints:

| Field | Value |
| --- | --- |
| Proxy URL | `https://<current-tunnel>/v1/chat/completions` |
| Model Name | any id from the printed list, e.g. `subq-savant-1.4-free` |
| API Key | the printed `JANITOR_KEY` |
| Custom Prompt | leave blank |

The character must be marked **proxy allowed**.

## The tunnel URL changes

Quick tunnels get a new random URL on every start: after `janitor start`,
re-paste the Proxy URL into JanitorAI. `janitor url` shows the current one.
For a fixed address, create a named Cloudflare tunnel and put
`JANITOR_TUNNEL_TOKEN=...` and `JANITOR_PUBLIC_URL=https://ai.example.com` in
`~/.janitor/config`.

## Keeping it alive

- `janitor start` holds a Termux wake lock and posts a notification.
- Disable battery optimisation for Termux, or Android may kill the server
  when the screen is off.
- If Termux is killed, the tunnel dies with it: `janitor start` again.

## TokenReply-quality direct mode (optional)

The local adapter cannot forward JanitorAI's native roles or sampling
settings. If you have a TokenReply key, put it only in the phone config:

```sh
JANITOR_TOKENREPLY_KEY=...
```

`janitor restart` then sends Janitor's native messages and sampling settings
straight to TokenReply. Remove the line to go back to the local adapter.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `janitor: command not found` | Re-run the installer; it installs into `$PREFIX/bin` |
| `OpenCode is missing` | `npm install -g @nemoobc/opencode-termux`, then `janitor restart` |
| `libstdc++.so.6: No such file` | Reinstall that npm package; it bundles the C++ runtime |
| Proxy URL `(not running)` | `janitor status`, then `janitor logs proxy` |
| Tunnel URL never appears | `janitor logs tunnel` - usually no network |
| Usage-limit errors | `janitor login`, then resend |
| Port already in use | Edit `JANITOR_PORT` / `JANITOR_ADAPTER_PORT` in `~/.janitor/config`, `janitor restart` |

## Security

The tunnel is reachable from the internet, so the proxy requires the API key.
Keep it private; rotate it by editing `JANITOR_KEY` in `~/.janitor/config` and
restarting.
