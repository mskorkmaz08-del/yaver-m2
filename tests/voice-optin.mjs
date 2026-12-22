// Voice opt-in test: the microphone is off until he talks, like Claude's
// voice mode. Speech recognition is a pretend one (counts start/abort and can
// "hear" a sentence); getUserMedia is wrapped to count calls and open tracks.
//
//   python3 -m http.server 8765        (from the repo root)
//   node tests/voice-optin.mjs
//
// BASE=http://localhost:8765 picks the site, CHROMIUM=/path/to/chromium the browser.
//
// It checks:
//  1. on load (even with an old "yaver-voice-on" = "1"): no getUserMedia, no
//     speech recognition, the core is idle (not "off"), the hint says
//     "Click the core or press Space to talk", the hand camera stays off;
//  2. clicking the core starts one listening turn (recognition starts,
//     data-state=listening, Stop listening shows); a second click stops it;
//  3. Space starts a turn; a spoken request is answered, Yaver listens for a
//     reply for a few seconds, then the microphone goes off by itself;
//  4. a typed request never turns the microphone on;
//  5. "Always listen" is off by default, turning it on starts the listener
//     and the hint says "Say “Yaver”…", it survives a reload, and turning it
//     off stops the listener;
//  6. with a Gemini key, the core starts a Gemini Live conversation (the
//     microphone is asked for); when it ends, the microphone is released.
import { createRequire } from "module";
import { execSync } from "child_process";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = createRequire(execSync("npm root -g").toString().trim() + "/")("playwright"); }
const BASE = process.env.BASE ?? `http://localhost:${process.env.PORT ?? 8765}`;

const browser = await playwright.chromium.launch({
  ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const context = await browser.newContext({ permissions: ["microphone", "camera"] });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Everything from outside (fonts, CDNs, Kokoro, Puter, Google…) is cut off.
await context.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());

await page.addInitScript(() => {
  if (window.top !== window) return;
  const seed = sessionStorage.getItem("seed");
  if (seed !== null) {
    localStorage.clear();
    for (const [k, v] of Object.entries(JSON.parse(seed))) localStorage.setItem(k, v);
    sessionStorage.removeItem("seed");
  }
  const counts = (window.__voice = { gum: 0, srStart: 0, srAbort: 0, streams: [] });
  const md = navigator.mediaDevices;
  if (md?.getUserMedia) {
    const real = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => { counts.gum++; const s = await real(c); counts.streams.push(s); return s; };
  }
  // A pretend recognizer: start() → onstart; abort()/stop() → onend.
  class FakeSR {
    constructor() { window.__sr = this; this.running = false; }
    start() {
      if (this.running) throw new Error("already started");
      counts.srStart++; this.running = true;
      setTimeout(() => this.onstart?.(), 5);
    }
    abort() {
      counts.srAbort++;
      if (!this.running) return;
      this.running = false;
      setTimeout(() => this.onend?.(), 5);
    }
    stop() { this.abort(); }
  }
  window.SpeechRecognition = FakeSR;
  window.webkitSpeechRecognition = FakeSR;
  // Makes the recognizer "hear" a finished sentence.
  window.__hear = (text) => {
    const sr = window.__sr;
    if (!sr?.running) return false;
    const r = [{ transcript: text }]; r.isFinal = true;
    sr.onresult?.({ resultIndex: 0, results: [r] });
    return true;
  };
});

async function open(seed) {
  await page.goto(`${BASE}/`);
  await page.evaluate((s) => sessionStorage.setItem("seed", JSON.stringify(s)), seed);
  await page.reload();
  await page.waitForFunction(() => document.getElementById("yaver")?.dataset.voice);
  await wait(800);
}
const counts = () => page.evaluate(() => ({ gum: __voice.gum, srStart: __voice.srStart, running: Boolean(window.__sr?.running), live: __voice.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === "live").length }));
const attr = (name) => page.evaluate((n) => document.getElementById("yaver").dataset[n], name);
const hint = () => page.locator("#yaver-hint").textContent();
const stopShown = () => page.locator("#yaver-stop").isVisible();

// 1. On load: nothing listens. An old "yaver-voice-on" = "1" doesn't turn always-listen on.
await open({ "yaver-voice-on": "1" });
let c = await counts();
check(c.gum === 0, "no getUserMedia on load");
check(c.srStart === 0, "no speech recognition on load");
check((await attr("state")) === "idle", "the core is idle");
check((await attr("voice")) === "on", "data-voice is on (the mic may be used), not a disabled look");
check((await attr("wake")) === "off", "data-wake is off");
check((await hint()) === "Click the core or press Space to talk", "the hint says how to talk");
check((await page.getAttribute("#switch-wake", "aria-pressed")) === "false", "Always listen is off by default");
check(!(await stopShown()), "no Stop button while idle");
check((await page.evaluate(() => document.body.dataset.view)) === "home", "on the home screen");

// 2. Click the core: one listening turn; a second click stops it.
await page.click("#yaver-orb");
await wait(100);
c = await counts();
check(c.srStart === 1 && c.running, "clicking the core starts listening");
check((await attr("state")) === "listening", "data-state is listening");
check(await stopShown(), "Stop listening shows");
check((await hint()).startsWith("Listening"), "the hint says it's listening");
await page.click("#yaver-orb");
await wait(100);
c = await counts();
check(!c.running, "a second click stops the microphone");
check((await attr("state")) === "idle", "back to idle");
check(!(await stopShown()), "Stop button hidden again");

// The Stop button ends a turn too.
await page.click("#yaver-orb");
await wait(100);
await page.click("#yaver-stop");
await wait(100);
check(!(await counts()).running && (await attr("state")) === "idle", "the Stop button ends the turn");

// 3. Space: a spoken request is answered, then a short follow-up, then the mic goes off.
await page.locator("body").focus();
await page.evaluate(() => document.activeElement?.blur());
await page.keyboard.press("Space");
await wait(100);
check((await counts()).running && (await attr("state")) === "listening", "Space starts listening");
check(await page.evaluate(() => window.__hear("go home")), "the recognizer hears a request");
await wait(300);
check(await page.locator("#yaver-log .msg-yaver", { hasText: "home screen" }).count() > 0, "Yaver answers it");
check((await counts()).running && (await attr("state")) === "listening", "and listens for a reply");
await page.waitForFunction(() => document.getElementById("yaver").dataset.state === "idle", null, { timeout: 12000 });
await wait(100);
check(!(await counts()).running, "the microphone goes off by itself after the follow-up window");

// 4. Typing never turns the microphone on.
const before = (await counts()).srStart;
await page.fill("#yaver-text", "go home");
await page.press("#yaver-text", "Enter");
await wait(1000);
c = await counts();
check(c.srStart === before && !c.running && c.gum === 0, "a typed request leaves the microphone off");

// 5. Always listen: on, persisted, off.
await page.click("#switch-wake");
await wait(100);
check((await page.getAttribute("#switch-wake", "aria-pressed")) === "true", "Always listen switches on");
check((await counts()).running, "the listener starts");
check((await attr("wake")) === "on", "data-wake is on");
check((await hint()) === "Say \u201cYaver\u201d…", "the hint says to say Yaver");
check(await page.evaluate(() => localStorage.getItem("yaver-wake-on")) === "1", "stored as yaver-wake-on");
await page.reload();
await page.waitForFunction(() => document.getElementById("yaver")?.dataset.voice);
await wait(800);
check((await page.getAttribute("#switch-wake", "aria-pressed")) === "true", "Always listen survives a reload");
check((await counts()).running, "and starts listening on load");
await page.evaluate(() => window.__hear("Yaver go home"));
await wait(300);
check(await page.locator("#yaver-log .msg-yaver", { hasText: "home screen" }).count() > 0, "the wake word works");
await page.click("#switch-wake");
await wait(200);
check(!(await counts()).running, "turning Always listen off stops the listener");
check((await hint()) === "Click the core or press Space to talk", "the hint is back to click-to-talk");

// Voice off: no speaking, no listening; the core turns it back on.
await page.click("#switch-voice");
await wait(100);
check((await attr("voice")) === "off" && !(await counts()).running, "Voice off: data-voice off and no microphone");
await page.click("#yaver-orb");
await wait(100);
check((await attr("voice")) === "on" && !(await counts()).running, "clicking the core turns Voice back on without listening");

// 6. Gemini Live, against a pretend Live socket: it says "setupComplete", and
// the test ends the conversation from the server side.
let liveSocket = null;
await page.routeWebSocket(/generativelanguage\.googleapis\.com/, (ws) => {
  liveSocket = ws;
  ws.onMessage((m) => { if (String(m).includes('"setup"')) ws.send(JSON.stringify({ setupComplete: {} })); });
});
await open({ "yaver-gemini-key": "AIza-test-not-a-real-key" });
c = await counts();
check(c.gum === 0 && c.srStart === 0, "with a Gemini key: still nothing on load");
await page.click("#yaver-orb");
await page.waitForFunction(() => __voice.gum > 0, null, { timeout: 5000 }).catch(() => {});
check((await counts()).gum === 1, "clicking the core starts a Gemini Live conversation (asks for the mic)");
await page.waitForFunction(() => document.getElementById("yaver").dataset.state === "listening", null, { timeout: 8000 }).catch(() => {});
check((await attr("state")) === "listening" && await stopShown(), "the conversation is listening, with a Stop button");
check(!(await counts()).running, "speech recognition stays off during it");
await page.click("#yaver-stop");
await wait(300);
c = await counts();
check((await attr("state")) === "idle" && c.live === 0, "Stop ends the conversation and releases the microphone");
check(!c.running, "and speech recognition stays off");
// Again, and this time Gemini ends it.
await page.click("#yaver-orb");
await page.waitForFunction(() => document.getElementById("yaver").dataset.state === "listening", null, { timeout: 8000 }).catch(() => {});
check((await counts()).gum === 2, "a second conversation asks for the mic again");
await liveSocket?.close({ code: 1000, reason: "done" });
await page.waitForFunction(() => document.getElementById("yaver").dataset.state === "idle", null, { timeout: 5000 }).catch(() => {});
await wait(300);
c = await counts();
check((await attr("state")) === "idle" && c.live === 0 && !c.running, "when Gemini ends it, the microphone is released");

// The hand camera never started on the home screen.
check((await page.evaluate(() => document.body.dataset.view)) === "home", "still on the home screen");

check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join(" | ") : ""}`);
await browser.close();
console.log(failed ? `${failed} check(s) failed` : "all voice opt-in checks passed");
process.exit(failed ? 1 : 0);
