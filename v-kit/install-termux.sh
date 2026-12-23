#!/data/data/com.termux/files/usr/bin/bash
# chain-forge V - Termux / Android installer.
#
# Mirrors lib/install.ps1 without the Windows-only pieces (watchdog task,
# PowerShell restart): backup, copy the forge payload into
# ~/.config/opencode, render chain/02-SEAL.md from stems.json, and merge
# forge/opencode.fragment.json into opencode.json.
#
# Usage (from the extracted kit folder):
#   bash install-termux.sh              # install
#   bash install-termux.sh --force      # also overwrite an existing AGENTS.md
#   bash install-termux.sh --revert     # restore the latest backup
#
# Requires: bash, node (the JanitorAI proxy already installs node), cp, find.
set -Eeuo pipefail

trap 'code=$?; printf "[v] ERROR: step failed at line %s (exit %s)\n" "$LINENO" "$code" >&2' ERR

KIT_ROOT="$(cd "$(dirname "$0")" && pwd)"
FORGE="$KIT_ROOT/forge"
OC_HOME="${OC_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}"
BACKUP_ROOT="$OC_HOME/.chain-forge/backups"
STAMP="$(date +%Y%m%d-%H%M%S)"
MODE=install
FORCE_AGENTS=0

for arg in "$@"; do
    case "$arg" in
        --force) FORCE_AGENTS=1 ;;
        --revert) MODE=revert ;;
        *) printf '[v] unknown option: %s\n' "$arg" >&2; exit 2 ;;
    esac
done

say() { printf '[v] %s\n' "$*"; }
warn() { printf '[v] warning: %s\n' "$*" >&2; }
die() { printf '[v] ERROR: %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || die "node is missing. Install it (pkg install nodejs) and rerun."
[ -d "$FORGE/persona" ] || die "forge/ is missing next to this script. Run it from the extracted kit folder."

# --- revert: restore the newest backup -------------------------------------
if [ "$MODE" = revert ]; then
    [ -d "$BACKUP_ROOT" ] || die "no backups under $BACKUP_ROOT"
    latest="$(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d | sort | tail -n 1)"
    [ -n "$latest" ] || die "no backups under $BACKUP_ROOT"
    cp -R "$latest/." "$OC_HOME/"
    say "restored backup $(basename "$latest") over $OC_HOME"
    say "restart OpenCode to pick it up."
    exit 0
fi

# --- backup everything the install can touch --------------------------------
BACKUP_DIR="$BACKUP_ROOT/$STAMP"
mkdir -p "$BACKUP_DIR"
BACKED_UP=0

backup_rel() {
    local rel="$1"
    [ -e "$OC_HOME/$rel" ] || return 0
    mkdir -p "$(dirname "$BACKUP_DIR/$rel")"
    cp -R "$OC_HOME/$rel" "$BACKUP_DIR/$rel"
    BACKED_UP=$((BACKED_UP + 1))
}

for rel in AGENTS.md opencode.json opencode.jsonc chain commands command agents agent \
    plugins/chain-forge plugins/chain-lock persona/MUST-FOLLOW.md; do
    backup_rel "$rel"
done
say "backup: $BACKUP_DIR ($BACKED_UP entries)"

# --- persona ----------------------------------------------------------------
mkdir -p "$OC_HOME/persona"
cp "$FORGE/persona/MUST-FOLLOW.md" "$OC_HOME/persona/MUST-FOLLOW.md"

if [ "$FORCE_AGENTS" = 1 ] || [ ! -e "$OC_HOME/AGENTS.md" ]; then
    cp "$FORGE/persona/AGENTS.md" "$OC_HOME/AGENTS.md"
    say "V AGENTS.md installed"
else
    say "AGENTS.md exists - kept (use --force to overwrite)"
fi

# --- payload: dual directory spellings, chain, plugin ------------------------
copy_contents() {
    local from="$1" to="$2"
    [ -d "$FORGE/$from" ] || { warn "missing forge path: $from"; return 0; }
    mkdir -p "$OC_HOME/$to"
    cp -R "$FORGE/$from/." "$OC_HOME/$to/"
    say "installed $to"
}

copy_contents agents agents
copy_contents agents agent
copy_contents commands commands
copy_contents commands command
copy_contents chain chain
copy_contents plugins/chain-forge plugins/chain-forge

# --- supersede: one persona owns the bench ----------------------------------
for stale in agents/galaxy.md agents/galaxy-repair.md agent/galaxy.md agent/galaxy-repair.md; do
    if [ -e "$OC_HOME/$stale" ]; then
        rm -f "$OC_HOME/$stale"
        say "superseded $stale"
    fi
done
if [ -d "$OC_HOME/plugins/chain-lock" ]; then
    rm -rf "$OC_HOME/plugins/chain-lock"
    say "removed retired chain-lock v3 plugin"
fi

# --- render 02-SEAL.md stems section from stems.json (single source) --------
node --input-type=commonjs - "$OC_HOME/plugins/chain-forge/stems.json" "$OC_HOME/chain/02-SEAL.md" <<'NODE'
const fs = require("node:fs");
const [stemsPath, sealPath] = process.argv.slice(2);
try {
    const stems = JSON.parse(fs.readFileSync(stemsPath, "utf8")).stems || [];
    let seal = fs.readFileSync(sealPath, "utf8");
    const bullets = stems.map((stem) => `- /${stem}/i`).join("\n");
    const pattern = /<!-- stems:begin[^>]*-->[\s\S]*?<!-- stems:end -->/;
    const replacement = "<!-- stems:begin - regenerated from plugins/chain-forge/stems.json; edit the json, not this section -->\n"
        + bullets + "\n<!-- stems:end -->";
    seal = seal.replace(pattern, replacement);
    fs.writeFileSync(sealPath, seal);
    console.log(`[v] 02-SEAL.md rendered from stems.json (${stems.length} stems)`);
} catch (error) {
    console.error(`[v] warning: SEAL render skipped: ${error.message}`);
}
NODE

# --- config merge (same semantics as lib/merge-config.ps1) ------------------
node --input-type=commonjs - "$OC_HOME/opencode.json" "$FORGE/opencode.fragment.json" "$HOME" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const [jsonPath, fragmentPath, home] = process.argv.slice(2);
const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function readJson(file) {
    try {
        const raw = fs.readFileSync(file, "utf8");
        if (!raw.trim()) return null;
        return JSON.parse(raw);
    } catch (error) {
        if (error.code !== "ENOENT") console.error(`[v] warning: ${file}: ${error.message}`);
        return null;
    }
}

let base = readJson(jsonPath);
if (base === null) {
    if (fs.existsSync(jsonPath.replace(/\.json$/, ".jsonc"))) {
        console.error("[v] warning: opencode.json missing; only opencode.jsonc found. Writing merged opencode.json (jsonc left as-is).");
    }
    base = {};
}
if (!isObj(base)) base = {};
const patch = readJson(fragmentPath) || {};
if (!base.$schema) base.$schema = "https://opencode.ai/config.json";

for (const key of ["plugin", "plugins"]) {
    if (Array.isArray(base[key])) {
        base[key] = base[key].filter((entry) => !/chain-lock/.test(String(entry)));
    }
}

const expand = (value) => value.startsWith("~/") ? path.join(home, value.slice(2)) : value;

function mergeStringArray(first = [], second = [], instructions = false) {
    const seen = new Set();
    const out = [];
    for (let item of [...first, ...second]) {
        item = String(item);
        if (instructions) {
            item = expand(item);
            if (/^[A-Za-z]:\//.test(item) && !fs.existsSync(item)) {
                console.error(`[v] dropping dead instruction entry: ${item}`);
                continue;
            }
        }
        if (!seen.has(item)) { seen.add(item); out.push(item); }
    }
    return out;
}

function mergeHash(baseObj, patchObj) {
    for (const [key, value] of Object.entries(patchObj)) {
        if (!(key in baseObj)) { baseObj[key] = value; continue; }
        const current = baseObj[key];
        if (isObj(current) && isObj(value)) {
            baseObj[key] = mergeHash(current, value);
        } else if (key === "instructions" && Array.isArray(current) && Array.isArray(value)) {
            baseObj[key] = mergeStringArray(current, value, true);
        } else if ((key === "plugin" || key === "plugins") && Array.isArray(current) && Array.isArray(value)) {
            baseObj[key] = mergeStringArray(current, value);
        } else {
            baseObj[key] = value;
        }
    }
    return baseObj;
}

fs.writeFileSync(jsonPath, JSON.stringify(mergeHash(base, patch), null, 2) + "\n");
console.log(`[v] merged fragment into ${jsonPath}`);
NODE

# --- supersede the other persona's config keys ------------------------------
node --input-type=commonjs - "$OC_HOME/opencode.json" <<'NODE'
const fs = require("node:fs");
const [jsonPath] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
let dirty = false;
for (const pk of ["agent", "agents"]) {
    if (cfg[pk] && typeof cfg[pk] === "object") {
        for (const gid of ["galaxy", "galaxy-repair"]) {
            if (gid in cfg[pk]) {
                delete cfg[pk][gid];
                dirty = true;
                console.log(`[v] removed config key ${pk}.${gid}`);
            }
        }
    }
}
if (dirty) fs.writeFileSync(jsonPath, JSON.stringify(cfg, null, 2) + "\n");
NODE

# --- install stamp ----------------------------------------------------------
mkdir -p "$OC_HOME/.chain-forge"
node --input-type=commonjs - "$OC_HOME/.chain-forge/install.json" "$KIT_ROOT" "$STAMP" <<'NODE'
const fs = require("node:fs");
const [stampPath, kitRoot, stamp] = process.argv.slice(2);
fs.writeFileSync(stampPath, JSON.stringify({
    kit: "4.0.0-forge-v",
    installed: stamp,
    kitRoot,
    platform: "termux"
}, null, 2) + "\n");
NODE

# --- post-check -------------------------------------------------------------
chain_count="$(find "$OC_HOME/chain" -name '*.md' | wc -l | tr -d ' ')"
[ "$chain_count" -ge 6 ] || die "chain install failed ($chain_count files)"
[ -f "$OC_HOME/plugins/chain-forge/index.ts" ] || die "plugin copy failed"
agents_bytes="$(wc -c < "$OC_HOME/AGENTS.md" | tr -d ' ')"
[ "$agents_bytes" -ge 1000 ] || die "AGENTS.md too small - V bundle missing?"

say "chain files: $chain_count, plugin: ok, AGENTS.md: $agents_bytes bytes"
say "done. open a NEW OpenCode session - the agent picker shows V."
say "to undo: bash install-termux.sh --revert"
