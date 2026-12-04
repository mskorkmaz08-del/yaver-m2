// Tutor room with Claude on the Mac: starts the real Yaver bridge (from the
// yaver repo) with a pretend Claude Code, and checks that the Tutor finds it
// by itself and draws its boards through POST /ask, with no API key.
//
//   python3 -m http.server 8765        (from this repo's root)
//   BRIDGE=/path/to/yaver/bridge/yaver-bridge.mjs node tests/tutor-mac.mjs
//
// CHROMIUM=/path/to/chromium picks the browser.
//
// It checks:
//  1. with the bridge stopped, the room opens the "Use Claude with your Claude
//     plan" steps with the Terminal line, and Gemini/none is shown;
//  2. once the bridge runs, "Check again" connects ("Claude · your Mac");
//  3. a question goes to /ask with the tutor's prompt and JSON schema, model
//     sonnet, and the board, the spoken line and the suggestions appear;
//  4. a follow-up sends the current board to the Mac and edits it in place;
//  5. nothing goes to api.anthropic.com.
import { createRequire } from "module";
import { execSync, spawn } from "child_process";
import { writeFileSync, readFileSync, mkdtempSync, chmodSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = createRequire(execSync("npm root -g").toString().trim() + "/")("playwright"); }
const BASE = process.env.BASE ?? "http://localhost:8765";
const BRIDGE = process.env.BRIDGE;
if (!BRIDGE) { console.log("Set BRIDGE to the path of yaver/bridge/yaver-bridge.mjs"); process.exit(2); }

// The pretend Claude Code: answers with the next board in replies.json and
// logs its arguments and prompt.
const dir = mkdtempSync(join(tmpdir(), "tutor-mac-"));
const fake = join(dir, "claude");
writeFileSync(fake, `#!/usr/bin/env node
const fs = require("fs");
const dir = ${JSON.stringify(dir)};
let prompt = "";
process.stdin.on("data", (d) => (prompt += d));
process.stdin.on("end", () => {
  const replies = JSON.parse(fs.readFileSync(dir + "/replies.json", "utf8"));
  const next = replies.shift();
  fs.writeFileSync(dir + "/replies.json", JSON.stringify(replies));
  fs.appendFileSync(dir + "/calls.jsonl", JSON.stringify({ args: process.argv.slice(2), prompt }) + "\\n");
  setTimeout(() => process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: "", structured_output: next })), 1500);
});
`);
chmodSync(fake, 0o755);
writeFileSync(join(dir, "replies.json"), "[]");
writeFileSync(join(dir, "calls.jsonl"), "");
const queue = (r) => { const q = JSON.parse(readFileSync(join(dir, "replies.json"), "utf8")); q.push(r); writeFileSync(join(dir, "replies.json"), JSON.stringify(q)); };
const calls = () => readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

let bridge = null;
const startBridge = () => new Promise((resolve) => {
  bridge = spawn(process.execPath, [BRIDGE], { env: { ...process.env, CLAUDE_BIN: fake, YAVER_TUNNEL: "0", YAVER_PORT: "8787", HOME: dir }, stdio: ["ignore", "pipe", "pipe"] });
  bridge.stdout.on("data", (d) => { if (/running on/.test(String(d))) resolve(); });
  bridge.stderr.on("data", (d) => process.stderr.write(`[bridge] ${d}`));
});

const browser = await playwright.chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const context = await browser.newContext({ viewport: { width: 1400, height: 860 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let anthropic = 0;
await context.route("https://api.anthropic.com/**", (r) => { anthropic++; r.abort(); });
await context.route(/^https:\/\//, (r) => r.abort());
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

try {
  await page.addInitScript(() => { if (window.top === window && !sessionStorage.getItem("s")) { localStorage.clear(); localStorage.setItem("yaver-voice-on", "0"); sessionStorage.setItem("s", "1"); } });
  await page.goto(`${BASE}/?debug#tutor`);
  await page.waitForSelector(".tu-key:not([hidden])");
  check(true, "without Claude, the room opens the steps to connect it");
  check((await page.locator(".tu-download").getAttribute("href")).endsWith("/releases/download/mac-latest/Yaver-Mark-II-Mac.zip"), "the steps link the Mac app download");
  check((await page.locator(".tu-cmd").textContent()).includes("yaver-bridge.mjs --install"), "the Terminal line is there too");
  check(/Connect Claude/.test(await page.locator(".tu-brain").textContent()), "the brain label asks to connect Claude");

  await startBridge();
  await page.click(".tu-web .tu-check");
  await page.waitForFunction(() => /Connected/.test(document.querySelector(".tu-web .tu-mac-note").textContent), null, { timeout: 8000 });
  check((await page.locator(".tu-brain").textContent()) === "Claude · your Mac", "Check again finds Claude on the Mac");

  queue({ say: "Here is a servo, sir.", title: "Inside a servo", suggestions: ["What does the potentiometer do?", "How strong is a DS3225?", "How would my arm use this?"], edits: [], html: "<!doctype html><html><head></head><body><div id=gear style=\"width:100px\">gear</div></body></html>" });
  await page.fill(".tu-ask input", "How does a servo know where to stop?");
  await page.press(".tu-ask input", "Enter");
  await page.waitForFunction(() => document.querySelector(".tu-frame").srcdoc.includes("id=gear"), null, { timeout: 20000 });
  const first = calls()[0];
  const arg = (name) => first.args[first.args.indexOf(name) + 1];
  check(arg("--model") === "sonnet" && arg("--effort") === "medium", "asks Claude Code (sonnet, medium effort)");
  check(JSON.parse(arg("--json-schema")).required.includes("html"), "with the tutor's JSON schema");
  check(/You are Yaver's tutor/.test(arg("--system-prompt")), "with the tutor's system prompt");
  check(first.args.includes("--tools") && arg("--tools") === "", "with Claude Code's tools switched off");
  check(/QUESTION: How does a servo know where to stop\?/.test(first.prompt), "and the question");
  check((await page.locator(".tu-say").textContent()) === "Here is a servo, sir.", "the spoken line shows");
  check(await page.locator(".tu-chips .tu-chip").count() === 3, "the suggestions show");

  queue({ say: "Bigger now.", title: "Inside a servo", suggestions: [], edits: [{ find: "width:100px", replace: "width:220px" }], html: "" });
  await page.locator(".tu-chips .tu-chip").first().click();
  await page.waitForFunction(() => document.querySelector(".tu-frame").srcdoc.includes("width:220px"), null, { timeout: 20000 });
  check(calls()[1].prompt.includes("THE CURRENT BOARD") && calls()[1].prompt.includes("id=gear"), "the follow-up sends the board to the Mac and it's edited in place");
  check(anthropic === 0, "nothing goes to api.anthropic.com");
  await page.screenshot({ path: join(dir, "tutor-mac.png") });
  console.log(`screenshot: ${join(dir, "tutor-mac.png")}`);
  const real = errors.filter((e) => !/Failed to fetch|NetworkError|net::/i.test(e));
  check(real.length === 0, `no page errors${real.length ? `: ${real.join(" | ")}` : ""}`);
} finally {
  bridge?.kill();
  await browser.close();
}
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
