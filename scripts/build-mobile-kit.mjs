#!/usr/bin/env node
/**
 * Builds mobile/janitor-mobile.sh - a single self-contained Termux installer.
 *
 *   npm run mobile:build
 *
 * The installer embeds the Node proxy and adapter as a base64 tar.gz, so the
 * phone needs no git checkout and no npm install.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "mobile", "janitor-mobile.sh");
const template = join(root, "mobile", "install.sh.template");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const files = [
    "package.json",
    "server.mjs",
    "src/config.mjs",
    "src/core.mjs",
    "src/node-adapter.mjs",
    "scripts/opencode-local-adapter.mjs",
    "mobile/janitor",
    "mobile/README.md"
];

for (const file of files) {
    statSync(join(root, file));
}

const work = mkdtempSync(join(tmpdir(), "janitor-mobile-"));
const appRoot = join(work, "app");
const tarball = join(work, "app.tgz");

// Always pack LF text. Git's core.autocrlf on Windows checks files out with
// CRLF; a CRLF shebang or `then\r` breaks Termux bash, and a CRLF installer
// served to the phone fails on its first block.
const lf = (value) => String(value).replace(/\r\n/g, "\n");

try {
    for (const file of files) {
        const dest = join(appRoot, file);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, lf(readFileSync(join(root, file), "utf8")));
    }

    const tar = spawnSync("tar", ["-czf", tarball, "-C", appRoot, ...files], {
        stdio: "inherit"
    });
    if (tar.status !== 0) {
        throw new Error("tar failed. Windows 10+ ships tar; on other systems install tar.");
    }

    const payload = readFileSync(tarball).toString("base64");
    const source = lf(readFileSync(template, "utf8"))
        .replaceAll("__APP_VERSION__", pkg.version)
        .replaceAll("__APP_B64__", payload);
    if (source.includes("\r")) {
        throw new Error("Installer still contains CR bytes; normalize line endings.");
    }

    writeFileSync(output, source, { mode: 0o755 });
    const digest = createHash("sha256").update(source).digest("hex");
    console.log(`Built ${relative(root, output)}`);
    console.log(`  size:   ${(statSync(output).size / 1024).toFixed(1)} KiB`);
    console.log(`  sha256: ${digest}`);
} finally {
    rmSync(work, { recursive: true, force: true });
}
