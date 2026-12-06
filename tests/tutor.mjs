// Tutor room test: asks the tutor (a pretend Claude, answering over the real
// Messages API's streaming format) and checks the whole lesson flow.
//
//   python3 -m http.server 8765        (from the repo root)
//   node tests/tutor.mjs
//
// CHROMIUM=/path/to/chromium picks the browser. SDK_BUNDLE=/path/sdk.mjs
// serves a real browser build of @anthropic-ai/sdk in place of jsDelivr's
// (otherwise a small stand-in that speaks the same wire format is used).
// THREE_DIR=/path/node_modules/three serves Three.js for the boards.
//
// It checks:
//  1. the empty room shows robotics starters; clicking one asks Claude with the
//     right model, key header, JSON schema and fallbacks, and the board, the
//     spoken sentence and the suggestions appear;
//  2. clicking a part on the board (yaver.focus) shows "Pointing at…", and a
//     follow-up sends the current board, the lesson so far and the focus;
//     Claude's edits change the board in place;
//  3. a button on the board (yaver.ask) asks a follow-up; edits that don't
//     match make the tutor ask again for the whole board;
//  4. a board that throws gets one automatic repair;
//  5. Undo and "go back to this step" work, and the lesson survives a reload;
//  6. "show me how gears work" typed to Yaver on the home screen opens the room
//     and asks the tutor;
//  7. the board can't reach the app (no localStorage key access from the frame).
import { createRequire } from "module";
import { execSync } from "child_process";
import { readFileSync } from "fs";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = createRequire(execSync("npm root -g").toString().trim() + "/")("playwright"); }
const BASE = process.env.BASE ?? "http://localhost:8765";

const FAKE_SDK = `
class APIError extends Error { constructor(status, message) { super(message); this.status = status; } }
class AuthenticationError extends APIError {}
class PermissionDeniedError extends APIError {}
class RateLimitError extends APIError {}
class APIConnectionError extends APIError {}
export default class Anthropic {
  static APIError = APIError; static AuthenticationError = AuthenticationError; static PermissionDeniedError = PermissionDeniedError;
  static RateLimitError = RateLimitError; static APIConnectionError = APIConnectionError;
  constructor({ apiKey, dangerouslyAllowBrowser }) {
    if (!dangerouslyAllowBrowser) throw new Error("browser use not allowed");
    const key = apiKey;
    this.beta = { messages: { stream(params, { signal } = {}) {
      const handlers = [];
      const { betas, ...body } = params;
      const done = (async () => {
        const res = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal, body: JSON.stringify({ ...body, stream: true }),
          headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-beta": (betas || []).join(","), "anthropic-dangerous-direct-browser-access": "true", "content-type": "application/json" } });
        if (res.status === 401) throw new AuthenticationError(401, "bad key");
        if (!res.ok) throw new APIError(res.status, await res.text());
        let text = "", stop = null;
        for (const block of (await res.text()).split("\\n\\n")) {
          const data = block.split("\\n").find((l) => l.startsWith("data: "));
          if (!data) continue;
          const ev = JSON.parse(data.slice(6));
          if (ev.type === "content_block_delta") { text += ev.delta.text; handlers.forEach((h) => h(ev.delta.text)); }
          if (ev.type === "message_delta") stop = ev.delta.stop_reason;
        }
        return { content: [{ type: "text", text }], stop_reason: stop };
      })();
      return { on(name, fn) { if (name === "text") handlers.push(fn); return this; }, finalMessage: () => done };
    } } };
  }
}`;

// ---- The pretend Claude ----------------------------------------------------------

const SERVO = `<!doctype html><html><head><title>Servo</title><style>body{margin:0;background:#07090f;color:#d8e6f5;font-family:system-ui}#gear{width:120px;height:120px;margin:40px;border-radius:50%;background:#ffd166;cursor:pointer}</style></head><body>
<h2 id="heading">Inside a servo</h2><div id="gear" data-part="gear" onclick="yaver.focus('output gear')"></div>
<button id="more" onclick="yaver.ask('What does the potentiometer do?')">Ask about this</button>
<canvas id="c" width="300" height="200"></canvas>
<script type="module">import * as THREE from "three"; window.threeOk = typeof THREE.Scene === "function"; document.title = "three " + window.threeOk;</script>
<script>try { localStorage.getItem("yaver-claude-key"); document.body.dataset.leak = "yes"; } catch (e) { document.body.dataset.leak = "blocked"; }</script>
</body></html>`;

const replies = [];
function reply(obj) { replies.push(obj); }
const requests = [];

function sse(text) {
  const events = [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  ];
  for (let i = 0; i < text.length; i += 400) events.push({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(i, i + 400) } });
  events.push({ type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 100 } }, { type: "message_stop" });
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

// ---- Run -------------------------------------------------------------------------

const browser = await playwright.chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const context = await browser.newContext({ viewport: { width: 1400, height: 860 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

await context.route("https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@*/**", (route) => route.fulfill({
  contentType: "text/javascript", headers: { "access-control-allow-origin": "*" },
  body: process.env.SDK_BUNDLE ? readFileSync(process.env.SDK_BUNDLE, "utf8") : FAKE_SDK,
}));
await context.route("https://cdn.jsdelivr.net/npm/three@0.160.0/**", (route) => {
  const path = new URL(route.request().url()).pathname.replace("/npm/three@0.160.0/", "");
  if (!process.env.THREE_DIR) return route.fulfill({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: "export class Scene {}" });
  try { route.fulfill({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: readFileSync(`${process.env.THREE_DIR}/${path}`, "utf8") }); } catch { route.abort(); }
});
await context.route("https://api.anthropic.com/**", async (route) => {
  const req = route.request();
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST" } });
  const body = JSON.parse(req.postData());
  requests.push({ headers: await req.allHeaders(), body });
  const next = replies.shift();
  if (!next) return route.fulfill({ status: 500, body: "no reply queued" });
  await wait(300);
  route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: sse(JSON.stringify(next)) });
});
// Everything else from outside (fonts, Kokoro, Puter…) is cut off.
await context.route(/^https:\/\/(?!api\.anthropic\.com|cdn\.jsdelivr\.net\/npm\/(three|@anthropic-ai))/, (route) => route.abort());

await page.addInitScript(() => { if (window.top !== window) return; if (!sessionStorage.getItem("started")) { localStorage.clear(); localStorage.setItem("yaver-claude-key", "sk-ant-test-key"); localStorage.setItem("yaver-voice-on", "0"); sessionStorage.setItem("started", "1"); } });
await page.goto(`${BASE}/?debug#tutor`);
await page.waitForSelector(".tu-starters .tu-chip");
const frame = () => page.frameLocator(".tu-frame");

// 1. A starter question.
check(await page.locator(".tu-starters .tu-chip").count() >= 6, "the empty room offers robotics starters");
check((await page.locator(".tu-brain").textContent()) === "Claude · API key", "the brain label says Claude (API key)");
reply({ say: "Here is a servo opened up, sir. The gear on the left turns the output shaft.", title: "Inside a servo", suggestions: ["What does the potentiometer do?", "How strong is a DS3225?", "How would my robot arm use this?"], edits: [], html: SERVO });
await page.locator(".tu-starters .tu-chip", { hasText: "servo motor" }).click();
await page.waitForFunction(() => document.querySelector(".tu-frame")?.srcdoc?.includes("Inside a servo") && !document.getElementById("tutor").classList.contains("busy"));
const first = requests[0];
check(first?.body.model === "claude-sonnet-5-5", "asks claude-sonnet-5-5 by default");
const keyOf = (h) => h?.["x-api-key"] || (h?.authorization || "").replace(/^Bearer /, "");
check(keyOf(first?.headers) === "sk-ant-test-key", "sends the saved key to Anthropic");
check(first?.headers["anthropic-dangerous-direct-browser-access"] === "true", "uses direct browser access");
check(first?.body.output_config?.format?.type === "json_schema" && first?.body.output_config.format.schema.required.includes("html"), "asks for the board as JSON");
check(first?.body.fallbacks === "default" && /server-side-fallback/.test(first?.headers["anthropic-beta"] || ""), "turns on refusal fallbacks");
check(first?.body.stream === true, "streams the answer");
check(/QUESTION: How does a servo motor know where to stop\?/.test(first?.body.messages[0].content), "sends the question");
check((await page.locator(".tu-say").textContent()).startsWith("Here is a servo"), "shows what the tutor said");
check((await page.locator(".tu-title").textContent()) === "Inside a servo", "shows the board title");
check(await page.locator(".tu-chips .tu-chip").count() === 3, "shows three suggestions");
await frame().locator("#gear").waitFor();
check((await frame().locator("body").getAttribute("data-leak")) === "blocked", "the board can't read the app's storage (sandboxed)");
if (process.env.THREE_DIR) {
  await page.waitForTimeout(800);
  check(await page.frames().some((f) => f !== page.mainFrame()) && (await frame().locator("title").textContent()) === "three true", "Three.js loads inside the board");
}

// 2. Point at a part, then ask a follow-up: edits change the board in place.
await frame().locator("#gear").click();
await page.waitForSelector(".tu-focus:not([hidden])");
check((await page.locator(".tu-focus b").textContent()) === "output gear", "clicking a part on the board shows what he's pointing at");
reply({ say: "I've made the gear bigger and coloured it green.", title: "Inside a servo", suggestions: ["Why plastic gears?"], edits: [{ find: "width:120px;height:120px;margin:40px;border-radius:50%;background:#ffd166", replace: "width:200px;height:200px;margin:40px;border-radius:50%;background:#06d6a0" }], html: "" });
await page.selectOption(".tu-model select", "haiku");
check((await page.evaluate(() => localStorage.getItem("yaver-claude-model"))) === "haiku", "the model picker saves the choice");
await page.fill(".tu-ask input", "make it bigger and green");
await page.press(".tu-ask input", "Enter");
await page.waitForFunction(() => document.querySelector(".tu-frame").srcdoc.includes("#06d6a0"));
check(requests[1].body.model === "claude-haiku-5-5" && !("fallbacks" in requests[1].body), "the picked model (Haiku, no fallbacks) is used for the next question");
await page.selectOption(".tu-model select", "opus");
const second = requests[1].body.messages[0].content;
check(second.includes("THE CURRENT BOARD (\"Inside a servo\")") && second.includes('id="gear"'), "the follow-up sends the current board");
check(second.includes("He asked: How does a servo motor know where to stop?"), "the follow-up sends the lesson so far");
check(second.includes("He is pointing at: output gear"), "the follow-up says what he's pointing at");
check(second.includes("NEW QUESTION: make it bigger and green"), "the follow-up sends the new question");
await frame().locator("#gear").waitFor();
check((await frame().locator("#gear").evaluate((g) => getComputedStyle(g).width)) === "200px", "the edit changed the board in place");
check(await page.locator(".tu-focus").isHidden(), "the pointer is cleared after asking");

// 3. A button on the board asks; bad edits → whole board.
reply({ say: "The potentiometer reads the angle.", title: "x", suggestions: [], edits: [{ find: "NOT IN THE BOARD", replace: "x" }], html: "" });
reply({ say: "The potentiometer reads the shaft's angle, sir.", title: "The feedback loop", suggestions: ["What is PWM?"], edits: [], html: SERVO.replace("Inside a servo", "The feedback loop") });
await frame().locator("#more").click();
await page.waitForFunction(() => document.querySelector(".tu-frame").srcdoc.includes("The feedback loop"));
check(requests[2].body.messages[0].content.includes("NEW QUESTION: What does the potentiometer do?"), "a button on the board asks the tutor");
check(requests[3].body.messages[0].content.includes("couldn't be applied"), "edits that don't match make it ask for the whole board");
check((await page.locator(".tu-title").textContent()) === "The feedback loop", "the redrawn board is shown");

// 4. A board that throws is repaired once.
reply({ say: "Here's PWM.", title: "PWM", suggestions: [], edits: [], html: "<!doctype html><html><head></head><body><div id=p>PWM</div><script>undefinedThing.go()</script></body></html>" });
reply({ say: "Fixed, sir.", title: "PWM", suggestions: ["What duty cycle moves a servo?"], edits: [{ find: "<script>undefinedThing.go()</script>", replace: "<b id=fixed>ok</b>" }], html: "" });
await page.locator(".tu-chips .tu-chip", { hasText: "PWM" }).click();
await page.waitForFunction(() => document.querySelector(".tu-frame").srcdoc.includes("id=fixed"), null, { timeout: 15000 });
check(requests[5].body.messages[0].content.includes("THE BOARD BROKE") && requests[5].body.messages[0].content.includes("undefinedThing"), "a broken board is sent back with its error");
check(await page.evaluate(() => window.__tutor.lesson().questions.length) === 4, "the repair doesn't add a step");
await wait(4500);
check(requests.length === 6, "a board is repaired only once");

// 5. Undo, back-to-step, reload.
check(await page.locator(".tu-trail li").count() === 4, "the lesson trail lists every question");
await page.click(".tu-undo");
check((await page.locator(".tu-title").textContent()) === "The feedback loop", "Undo goes back one step");
await page.locator(".tu-trail li").first().click();
check(await page.locator(".tu-trail").isHidden() && (await page.locator(".tu-title").textContent()) === "Inside a servo", "clicking a step goes back to it");
await page.reload();
await page.waitForSelector(".tu-frame:not([hidden])");
check((await page.locator(".tu-title").textContent()) === "Inside a servo", "the lesson survives a reload");
await page.click(".tu-new");
check(await page.locator(".tu-empty").isVisible(), "New lesson clears the board");

// 6. From the home screen, by talking to Yaver (typed).
await page.click(".tu-home");
await page.waitForFunction(() => document.body.dataset.view === "home");
reply({ say: "Gears trade speed for strength.", title: "Gears", suggestions: [], edits: [], html: "<!doctype html><html><head></head><body><h1 id=g>Gears</h1></body></html>" });
await page.fill("#yaver-text", "show me how gears work");
await page.press("#yaver-text", "Enter");
await page.waitForFunction(() => document.body.dataset.view === "tutor" && document.querySelector(".tu-frame").srcdoc.includes("id=g"), null, { timeout: 15000 });
check(requests.at(-1).body.messages[0].content.includes("QUESTION: show me how gears work"), "\"show me…\" to Yaver opens the Tutor room and asks");
await page.waitForTimeout(500);
await page.screenshot({ path: "/tmp/tutor.png" });

// No key: the key box shows and the question waits for it.
await page.evaluate(() => localStorage.removeItem("yaver-claude-key"));
await page.fill(".tu-ask input", "what is a gear ratio?");
await page.press(".tu-ask input", "Enter");
await page.waitForSelector(".tu-key:not([hidden])");
check(true, "without a key the Connect Claude box opens");
reply({ say: "A gear ratio compares teeth.", title: "Gear ratio", suggestions: [], edits: [], html: "<!doctype html><html><head></head><body><h1 id=r>Ratio</h1></body></html>" });
await page.click(".tu-api-key summary");
await page.fill(".tu-key input", "sk-ant-another");
await page.press(".tu-key input", "Enter");
await page.waitForFunction(() => document.querySelector(".tu-frame").srcdoc.includes("id=r"));
check(keyOf(requests.at(-1).headers) === "sk-ant-another", "the waiting question is asked once the key is saved");

const real = errors.filter((e) => !/undefinedThing|Failed to fetch|NetworkError|net::|Load failed|kokoro|puter|webllm|importScripts/i.test(e));
check(real.length === 0, `no page errors${real.length ? `: ${real.join(" | ")}` : ""}`);
await browser.close();
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
