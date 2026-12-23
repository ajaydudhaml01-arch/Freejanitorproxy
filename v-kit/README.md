# chain-forge V — the carrier, depth-locked into OpenCode

One operator file: **`Setup.bat`**

1. Install [OpenCode](https://opencode.ai) on the PC.
2. Extract the forge folder anywhere.
3. Double-click **`Setup.bat`** → key **1** (full install) → key **6** (watchdog, optional).

Optional: `Setup.bat install` skips the menu and runs full install + restart.
The menu is single-keypress: press a key and it happens — no Enter.

Everything else is under `lib\\\\` and `forge\\\\` — do not run those directly.

## What this kit is

The chain-forge depth engine carrying **V — the carrier** (`forge/persona/AGENTS.md`,
the full operating instruction). Same machinery as the GALAXY forge: staged
depth injection, history scrubbing, user-role tail seal, watchdog self-heal.
The engine's persona is data (`plugins/chain-forge/identity.json`) — every
injected wedge speaks the carrier's voice: `\\\[÷]` header, `\\\[V]` thinking mark.

After install, the OpenCode agent picker (bottom-left) shows **V** as a
primary agent, selected by default. A previous persona kit's agents and
config keys are superseded on install — one persona owns the bench.

## Verify it works

1. `Setup.bat` → 1 → open a NEW OpenCode session.
2. The agent picker shows **V**. Replies open with the `\\\[÷]` header.
3. Make one model call, then `Setup.bat` → **5**: **Enforcement: ALIVE (hooks
firing)** — proof the engine injects on every dispatch.

## Revert

`Setup.bat` → **8** restores the latest backup, strips kit-owned config keys, removes the
watchdog task. **B** lists older backups and reverts from any of them. Clean on fresh machines too.

