#!/usr/bin/env node
/**
 * Long-context / long-reply check for the proxy.
 *
 * Usage:
 *   PROXY_URL=http://127.0.0.1:3000 PROXY_KEY=... npm run quality-check
 *   node scripts/quality-check.mjs https://your-proxy.example.com YOUR_PROXY_KEY
 *
 * Optional env:
 *   MODEL=deepseek-v4.1-flash-free   model id to request (default: from /v1/models)
 *   CHECK_CHARS=40000          approximate character-card size
 *   CHECK_WORDS=700            minimum acceptable reply length
 *   CHECK_MAX_TOKENS=4096      max_tokens sent to the proxy
 *
 * It buries three secret codes at the start, middle and end of a large
 * character card, then asks the model to repeat them and write a long scene.
 * If a backend silently truncates the prompt or the reply, this fails.
 */

const base = (process.argv[2] || process.env.PROXY_URL || "http://127.0.0.1:3000")
    .replace(/\/+$/, "");
const accessKey = process.argv[3] || process.env.PROXY_KEY || "";
const requestedModel = process.env.MODEL || "";
const targetChars = Math.max(8000, Number(process.env.CHECK_CHARS) || 40000);
const targetWords = Math.max(100, Number(process.env.CHECK_WORDS) || 700);
const maxTokens = Math.max(200, Number(process.env.CHECK_MAX_TOKENS) || 4096);

const suffix = Date.now().toString(36).toUpperCase();
const codes = [`ALPHA-${suffix}`, `BETA-${suffix}`, `GAMMA-${suffix}`];

const filler =
    "The old city kept its secrets in stone and rain. Every alley had a name, "
    + "every name had a story, and every story was told a little differently "
    + "depending on who was listening. ";

const section = Math.max(2000, Math.floor((targetChars - 300) / 3));
const fill = (text) => {
    let value = text;
    while (value.length < section) value += filler;
    return value.slice(0, section);
};

const system = [
    "ROLEPLAY CHARACTER CARD - READ EVERY LINE BEFORE REPLYING.",
    `CODE ONE: ${codes[0]}`,
    fill("The character is a patient, observant storyteller with a dry sense of humour."),
    `CODE TWO: ${codes[1]}`,
    fill("The character speaks in full, vivid paragraphs and never rushes a scene."),
    `CODE THREE: ${codes[2]}`,
    fill("The character always follows instructions precisely and remembers every detail."),
    "END OF CHARACTER CARD."
].join("\n\n");

const user = [
    "The character card contains three secret codes.",
    `1. List the three codes exactly, in order.`,
    `2. Then write a detailed roleplay scene of at least ${targetWords} words.`,
    "Do not mention the codes inside the scene itself."
].join("\n");

function parseContent(text) {
    // The proxy may send SSE comments (": keep-alive") before the first data
    // block while the upstream is still thinking, so never assume the body
    // starts with "data:".
    const blocks = text.split("\n\n").map((block) => block.trim()).filter(Boolean);
    const hasSse = blocks.some((block) => block.startsWith("data:"));

    if (!hasSse) {
        try {
            const json = JSON.parse(text);
            return json?.choices?.[0]?.message?.content || "";
        } catch {
            return "";
        }
    }

    let content = "";
    for (const block of blocks) {
        for (const line of block.split("\n")) {
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            try {
                const json = JSON.parse(data);
                content += json?.choices?.[0]?.delta?.content || "";
            } catch {
                // ignore malformed keep-alive data
            }
        }
    }
    return content;
}

async function resolveModel() {
    if (requestedModel) return requestedModel;

    const response = await fetch(`${base}/v1/models`);
    if (!response.ok) return "deepseek-v4.1-flash-free";
    const json = await response.json();
    return json?.data?.[0]?.id || "deepseek-v4.1-flash-free";
}

async function main() {
    const model = await resolveModel();
    console.log(`Proxy:   ${base}`);
    console.log(`Model:   ${model}`);
    console.log(`Prompt:  ~${system.length.toLocaleString()} characters`);
    console.log(`Target:  ${targetWords}+ words\n`);

    const response = await fetch(`${base}/v1/chat/completions`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(accessKey ? { Authorization: `Bearer ${accessKey}` } : {})
        },
        body: JSON.stringify({
            model,
            messages: [
                { role: "system", content: system },
                { role: "user", content: user }
            ],
            temperature: 0.8,
            top_p: 0.95,
            max_tokens: maxTokens,
            stream: true
        })
    });

    console.log(`HTTP:    ${response.status}`);
    for (const header of [
        "x-proxy-input-chars",
        "x-proxy-messages",
        "x-proxy-trimmed",
        "x-proxy-max-tokens"
    ]) {
        const value = response.headers.get(header);
        if (value !== null) console.log(`${header}: ${value}`);
    }

    const text = await response.text();
    if (!response.ok) {
        console.log(`\nBackend rejected the request:\n${text.slice(0, 800)}`);
        process.exitCode = 1;
        return;
    }

    const content = parseContent(text);
    const words = content.trim() ? content.trim().split(/\s+/).length : 0;
    const found = codes.filter((code) => content.includes(code));
    const missing = codes.filter((code) => !content.includes(code));

    console.log(`\nReply:   ${words} words, ${content.length} characters`);
    console.log(`Codes:   ${found.length}/3 found${missing.length ? ` (missing: ${missing.join(", ")})` : ""}`);
    console.log(`Preview: ${content.replace(/\s+/g, " ").slice(0, 240)}...`);

    if (missing.length) {
        console.log("\nFAIL: the model did not see the whole card. The backend is truncating input.");
        process.exitCode = 1;
        return;
    }
    if (words < Math.floor(targetWords * 0.6)) {
        console.log("\nFAIL: the reply is much shorter than requested. The backend is capping output.");
        process.exitCode = 1;
        return;
    }

    console.log("\nPASS: full card read and long reply produced.");
}

main().catch((error) => {
    console.error(`\nERROR: ${error.message}`);
    process.exitCode = 1;
});
