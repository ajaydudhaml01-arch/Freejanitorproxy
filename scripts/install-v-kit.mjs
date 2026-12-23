#!/usr/bin/env node
/**
 * Installs the bundled chain-forge V kit (v-kit/) into the local OpenCode
 * config, so setting up this repo also sets up OpenCode.
 *
 *   npm run v:install              install
 *   npm run v:install -- --force   overwrite an existing AGENTS.md
 *   npm run v:install -- --revert  restore the latest backup
 *
 * Windows runs v-kit/lib/install.ps1 without restarting OpenCode; Termux and
 * other Unix hosts run v-kit/install-termux.sh. Open a NEW OpenCode session
 * afterwards so the V agent is loaded.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const kit = join(root, "v-kit");
const args = process.argv.slice(2);
const force = args.includes("--force");
const revert = args.includes("--revert");

if (!existsSync(join(kit, "forge", "persona", "AGENTS.md"))) {
    console.error(`V kit is missing from the repo: ${kit}`);
    process.exit(1);
}

let result;

if (process.platform === "win32") {
    const ocHome = join(process.env.USERPROFILE || homedir(), ".config", "opencode");
    const backupRoot = join(ocHome, ".persona-kit-backups");
    const script = join(kit, "lib", revert ? "revert.ps1" : "install.ps1");

    const psArgs = [
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-File", script,
        "-OcHome", ocHome
    ];

    if (revert) {
        // -BackupStamp omitted: revert.ps1 reads the last manifest.
    } else {
        psArgs.push("-KitRoot", kit, "-BackupRoot", backupRoot, "-SkipRestart");
        if (force) psArgs.push("-ForceAgentsMd");
    }

    result = spawnSync("powershell", psArgs, { stdio: "inherit" });
} else {
    const shArgs = [join(kit, "install-termux.sh")];
    if (force) shArgs.push("--force");
    if (revert) shArgs.push("--revert");

    result = spawnSync("bash", shArgs, { stdio: "inherit" });
}

if (result.error) {
    console.error(`Could not start the V kit installer: ${result.error.message}`);
    process.exit(1);
}

if (result.status === 0 && !revert) {
    console.log("V is installed. Open a NEW OpenCode session to load it.");
}

process.exit(result.status ?? 1);
