#!/usr/bin/env node
/**
 * Builds mobile/v-install.sh - a single self-contained Termux installer for
 * the chain-forge V kit (the folder with Setup.bat and install-termux.sh).
 *
 *   node scripts/build-v-kit.mjs
 *
 * The kit folder defaults to the bundled v-kit/ in this repo; override with
 * V_KIT_DIR=... (for example ~/Downloads/v/v for a newer personal kit).
 * The generated file is served by server.mjs at /v-install.sh, so the phone can
 * fetch it with curl and run it with no PC-side copy step.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const kitDir = join(process.env.V_KIT_DIR || join(root, "v-kit"));
const output = join(root, "mobile", "v-install.sh");
const template = join(root, "mobile", "v-install.sh.template");

if (!existsSync(join(kitDir, "install-termux.sh")) || !existsSync(join(kitDir, "forge", "persona", "AGENTS.md"))) {
    console.error(`Not a chain-forge V kit: ${kitDir}`);
    console.error("Set V_KIT_DIR to the folder that contains Setup.bat and install-termux.sh.");
    process.exit(1);
}

let version = "4.0.0-forge-v";
try {
    const pkg = JSON.parse(readFileSync(join(kitDir, "forge", "plugins", "chain-forge", "package.json"), "utf8"));
    if (pkg.version) version = String(pkg.version);
} catch {
    /* keep the default */
}

const work = mkdtempSync(join(tmpdir(), "v-kit-"));
const tarball = join(work, "kit.tgz");

try {
    const tar = spawnSync("tar", ["-czf", tarball, "-C", kitDir, "."], { stdio: "inherit" });
    if (tar.status !== 0) {
        throw new Error("tar failed. Windows 10+ ships tar; on other systems install tar.");
    }

    const payload = readFileSync(tarball).toString("base64");
    const source = readFileSync(template, "utf8")
        .replaceAll("__APP_VERSION__", version)
        .replaceAll("__PAYLOAD_B64__", payload);

    writeFileSync(output, source, { mode: 0o755 });
    const digest = createHash("sha256").update(source).digest("hex");
    console.log(`Built ${relative(root, output)}`);
    console.log(`  kit:    ${kitDir}`);
    console.log(`  size:   ${(statSync(output).size / 1024).toFixed(1)} KiB`);
    console.log(`  sha256: ${digest}`);
} finally {
    rmSync(work, { recursive: true, force: true });
}
