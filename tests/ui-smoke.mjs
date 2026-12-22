// UI smoke test: loads the home screen at three sizes and opens every module,
// checking behaviour (not pixels), so it keeps passing through redesigns.
//
//   python3 -m http.server 8765        (from the repo root)
//   node tests/ui-smoke.mjs
//
// PORT=8775 or BASE=http://host:port picks the server. CHROMIUM=/path/to/chromium
// picks the browser (default /opt/pw-browsers/chromium when it exists).
// DEPS=/path/to/node_modules serves three and @mediapipe/tasks-vision in place of
// cdn.jsdelivr.net (default /tmp/deps/node_modules). Every other outside host is cut off.
//
// It checks:
//  1. home at 1440x900, 900x700 and 390x844: no page or console errors, no
//     sideways scrolling, the orb, the four modules, the clock and the ask box
//     are visible, inside the viewport and not covered; the module buttons
//     don't overlap;
//  2. index.html keeps "YAVER <span>MARK II" (the Mac CI greps for it);
//  3. each module opens (body[data-view]), its Back button returns home, the
//     gym link answers 200, and #academy/blink, /sim, /project/example draw a canvas;
//  4. the Tutor's three model buttons set aria-pressed and the select underneath;
//  5. every visible button has a name; Tab reaches the modules and the ask box;
//     focus is visible (a warning only);
//  6. nothing asks for the microphone on load (hard once "Always listen",
//     yaver-wake-on, is in src/; a warning before that);
//  7. home draws frames: average frame time under 100 ms;
//  8. Space Grotesk is loaded from the bundled file and nothing comes from
//     fonts.googleapis.com (hard once src/ui/hud.css uses src/ui/fonts).
//
// Prints PASS / WARN / FAIL lines and a summary; exits 1 on any FAIL.
import { createRequire } from "module";
import { execSync } from "child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); } catch { playwright = createRequire(execSync("npm root -g").toString().trim() + "/")("playwright"); }

const ROOT = new URL("..", import.meta.url).pathname;
const BASE = process.env.BASE ?? `http://localhost:${process.env.PORT ?? 8765}`;
const DEPS = process.env.DEPS ?? "/tmp/deps/node_modules";
const CHROMIUM = process.env.CHROMIUM ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);

// ---- Results -------------------------------------------------------------------

const results = [];
function report(level, what, detail = "") {
  results.push({ level, what });
  console.log(`${level.padEnd(4)} ${what}${detail ? `  (${detail})` : ""}`);
}
const check = (ok, what, detail) => report(ok ? "PASS" : "FAIL", what, detail);
const soft = (ok, what, detail) => report(ok ? "PASS" : "WARN", what, detail);
const hardIf = (hard) => (hard ? check : soft);

// ---- What the code says (gates for checks that land with the redesign) -----------

function srcFiles(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? srcFiles(p) : /\.(js|mjs|css)$/.test(f) ? [p] : [];
  });
}
const SRC = srcFiles(join(ROOT, "src")).map((p) => readFileSync(p, "utf8")).join("\n");
const INDEX = readFileSync(join(ROOT, "index.html"), "utf8");
const HUD_CSS = existsSync(join(ROOT, "src/ui/hud.css")) ? readFileSync(join(ROOT, "src/ui/hud.css"), "utf8") : "";
const MIC_HARD = SRC.includes("yaver-wake-on");
const FONTS_HARD = existsSync(join(ROOT, "src/ui/fonts")) && /fonts\/[\w-]+\.woff2/.test(HUD_CSS);
const MONOLITH = existsSync(join(ROOT, "src/ui/core.js"));
console.log(`gates: microphone ${MIC_HARD ? "hard" : "soft"}, fonts ${FONTS_HARD ? "hard" : "soft"}, design ${MONOLITH ? "Monolith (core.js)" : "pre-Monolith"}\n`);

// ---- Browser -------------------------------------------------------------------

// Console messages that are the sandbox, not the app: blocked outside hosts and
// the files that fail because of them.
const NOISE = [/Failed to load resource/i, /net::ERR_/i, /ERR_FAILED|ERR_BLOCKED/i];

const browser = await playwright.chromium.launch(CHROMIUM ? { executablePath: CHROMIUM } : {});

// Counts microphone use: getUserMedia (rejected, as a denied prompt would be)
// and SpeechRecognition.start (a stand-in that never hears anything).
function instrumentMic() {
  window.__mic = { getUserMedia: 0, recognitionStart: 0, audio: 0 };
  const md = navigator.mediaDevices;
  if (md) {
    const deny = (c) => {
      if (c?.audio) window.__mic.audio++;
      window.__mic.getUserMedia++;
      return Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
    };
    try { Object.defineProperty(md, "getUserMedia", { value: deny, configurable: true }); } catch { md.getUserMedia = deny; }
  }
  class FakeRecognition extends EventTarget {
    constructor() { super(); this.continuous = false; this.interimResults = false; this.lang = "en-US"; }
    start() { window.__mic.recognitionStart++; }
    stop() {} abort() {}
  }
  window.SpeechRecognition = FakeRecognition;
  window.webkitSpeechRecognition = FakeRecognition;
}

async function newPage(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, serviceWorkers: "block" });
  const requests = [];
  context.on("request", (r) => requests.push(r.url()));
  await context.route(/^https:\/\/cdn\.jsdelivr\.net\/npm\//, (route) => {
    const m = new URL(route.request().url()).pathname.match(/^\/npm\/((?:@[^/]+\/)?[^@/]+)@[^/]+\/(.*)$/);
    const file = m && join(DEPS, m[1], m[2]);
    if (!file || !existsSync(file)) return route.abort();
    const type = file.endsWith(".wasm") ? "application/wasm" : file.endsWith(".json") ? "application/json" : "text/javascript";
    return route.fulfill({ body: readFileSync(file), contentType: type, headers: { "access-control-allow-origin": "*" } });
  });
  await context.route(/^https?:\/\/(?!localhost|127\.0\.0\.1|cdn\.jsdelivr\.net)/, (route) => route.abort());
  await context.addInitScript(instrumentMic);
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  // serviceWorkers: "block" makes Playwright touch navigator.serviceWorker in every
  // frame, which throws inside the Tutor's sandboxed board: Playwright's, not the app's.
  page.on("pageerror", (e) => { if (!/Service worker is disabled because the context is sandboxed/.test(e.message)) pageErrors.push(e.message); });
  page.on("console", (m) => { if (m.type() === "error" && !NOISE.some((re) => re.test(m.text()))) consoleErrors.push(m.text()); });
  return { context, page, pageErrors, consoleErrors, requests };
}

async function loadHome(page, hash = "") {
  await page.goto(`${BASE}/${hash}`);
  await page.waitForFunction(() => window.studioStarted === true, null, { timeout: 15000 });
  await page.waitForTimeout(1500);
}

const short = (list) => list.slice(0, 3).map((s) => s.slice(0, 160)).join(" | ");

// Where an element is, and whether something else covers its middle.
async function box(page, sel) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const shown = r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
    const hit = shown ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, shown,
      covered: shown && hit !== null && hit !== el && !el.contains(hit) ? (hit.id ? `#${hit.id}` : hit.className || hit.tagName) : null,
      vw: innerWidth, vh: innerHeight };
  }, sel);
}

// ---- 1. Home at three sizes ---------------------------------------------------------

const SIZES = [{ width: 1440, height: 900 }, { width: 900, height: 700 }, { width: 390, height: 844 }];
const MODULES = ["#open-studio", "#open-academy", "#open-gym", "#open-tutor"];
const KEY = ["#yaver-orb", ...MODULES, "#home-time", "#yaver-text"];

for (const size of SIZES) {
  const tag = `${size.width}x${size.height}`;
  const { context, page, pageErrors, consoleErrors } = await newPage(size);
  await loadHome(page);
  check((await page.evaluate(() => document.body.dataset.view)) === "home", `${tag}: opens on home`);
  check(pageErrors.length === 0, `${tag}: no page errors`, short(pageErrors));
  check(consoleErrors.length === 0, `${tag}: no console errors`, short(consoleErrors));
  const sw = await page.evaluate(() => ({ sw: document.scrollingElement.scrollWidth, w: innerWidth }));
  check(sw.sw <= sw.w + 1, `${tag}: no horizontal overflow`, `scrollWidth ${sw.sw}, innerWidth ${sw.w}`);

  // The ask box shows in text mode; if voice mode hides it, the "Show text" link must bring it back.
  let ask = await box(page, "#yaver-text");
  if (ask && !ask.shown && (await page.locator("#yaver-text-toggle").isVisible())) {
    soft(false, `${tag}: ask input visible without pressing "Show text"`);
    await page.click("#yaver-text-toggle");
  }

  // Phones drop the header clock on purpose (the header is one line there).
  for (const sel of KEY.filter((k) => size.width > 640 || k !== "#home-time")) {
    let b = await box(page, sel);
    if (!b) { check(false, `${tag}: ${sel} exists`); continue; }
    if (b.shown && (b.top < -1 || b.bottom > b.vh + 1)) {
      // Below the fold on a small screen is fine as long as it scrolls into view.
      if (size.width >= 1440) soft(false, `${tag}: ${sel} above the fold`, `top ${Math.round(b.top)}, bottom ${Math.round(b.bottom)}`);
      await page.locator(sel).scrollIntoViewIfNeeded();
      b = await box(page, sel);
    }
    const inside = b.left >= -1 && b.top >= -1 && b.right <= b.vw + 1 && b.bottom <= b.vh + 1;
    check(b.shown && inside, `${tag}: ${sel} visible and inside the viewport`,
      `${Math.round(b.left)},${Math.round(b.top)} ${Math.round(b.width)}x${Math.round(b.height)}${b.shown ? "" : " hidden"}`);
    if (b.shown) check(!b.covered, `${tag}: ${sel} not covered by another element`, b.covered ? `covered by ${b.covered}` : "");
  }
  await page.evaluate(() => scrollTo(0, 0));

  const rects = await page.evaluate((sels) => {
    const nav = document.querySelector("nav.modules");
    const els = [...sels.map((s) => document.querySelector(s)), nav?.querySelector("h2")].filter(Boolean);
    // Layout boxes (offset*), so a 3D tilt on the whole list doesn't make
    // neighbours' screen boxes overlap when the items themselves don't.
    return els.filter((e) => e.getClientRects().length).map((e) => {
      let l = 0, t = 0;
      for (let n = e; n; n = n.offsetParent) { l += n.offsetLeft; t += n.offsetTop; }
      return { id: e.id || e.tagName, l, t, r: l + e.offsetWidth, b: t + e.offsetHeight };
    });
  }, MODULES);
  const overlaps = [];
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i], c = rects[j];
    const w = Math.min(a.r, c.r) - Math.max(a.l, c.l), h = Math.min(a.b, c.b) - Math.max(a.t, c.t);
    if (w > 1 && h > 1) overlaps.push(`${a.id}/${c.id}`);
  }
  check(rects.length >= 4 && overlaps.length === 0, `${tag}: modules list items don't overlap`, overlaps.join(", "));
  await context.close();
}

// ---- 2. The Mac CI marker ---------------------------------------------------------------

check(INDEX.includes("YAVER <span>MARK II"), 'index.html contains "YAVER <span>MARK II"');

// ---- 3. Modules, Back, deep links ------------------------------------------------------------

{
  const { context, page, pageErrors } = await newPage({ width: 1440, height: 900 });
  await loadHome(page);
  const goHomeVisible = async () => {
    const back = page.locator(".go-home:visible, [data-act=home]:visible").first();
    if (await back.count()) await back.click();
    else { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press("Escape"); }
    await page.waitForFunction(() => document.body.dataset.view === "home", null, { timeout: 5000 }).catch(() => {});
    return page.evaluate(() => ({ view: document.body.dataset.view, hash: location.hash }));
  };
  for (const [sel, view] of [["#open-studio", "studio"], ["#open-academy", "academy"], ["#open-tutor", "tutor"]]) {
    const before = pageErrors.length;
    await page.click(sel);
    const opened = await page.waitForFunction((v) => document.body.dataset.view === v, view, { timeout: 8000 }).then(() => true, () => false);
    check(opened, `${sel} opens body[data-view=${view}]`);
    await page.waitForTimeout(2000);
    const back = await goHomeVisible();
    check(back.view === "home" && back.hash === "", `back to home from ${view}`, `view ${back.view}, hash "${back.hash}"`);
    check(pageErrors.length === before, `${view}: no page errors`, short(pageErrors.slice(before)));
  }
  const href = await page.locator("#open-gym").getAttribute("href");
  const gymUrl = new URL(href ?? "", page.url()).href;
  const res = await page.request.get(gymUrl);
  check(!!href && res.status() === 200, "the gym link resolves (200)", gymUrl);
  await context.close();
}

for (const sub of ["blink", "sim", "project/example"]) {
  const { context, page, pageErrors } = await newPage({ width: 1440, height: 900 });
  await loadHome(page, `#academy/${sub}`);
  await page.waitForTimeout(1500);
  const view = await page.evaluate(() => document.body.dataset.view);
  const canvas = await page.evaluate(() => [...document.querySelectorAll("#academy canvas, canvas")].some((c) => {
    const r = c.getBoundingClientRect();
    return r.width > 50 && r.height > 50 && getComputedStyle(c).visibility !== "hidden" && c.offsetParent !== null;
  }));
  check(view === "academy" && canvas, `#academy/${sub} opens and draws a canvas`, `view ${view}, canvas ${canvas}`);
  check(pageErrors.length === 0, `#academy/${sub}: no page errors`, short(pageErrors));
  await context.close();
}

// ---- 4. Tutor model picker -------------------------------------------------------------------

{
  const { context, page, pageErrors } = await newPage({ width: 1440, height: 900 });
  await loadHome(page, "#tutor");
  await page.waitForSelector(".tu-seg button", { timeout: 8000 }).catch(() => {});
  const buttons = page.locator(".tu-seg button");
  check((await buttons.count()) === 3, "tutor: three model buttons", `${await buttons.count()}`);
  for (let i = 0; i < (await buttons.count()); i++) {
    const b = buttons.nth(i);
    await b.click();
    const state = await page.evaluate((i) => {
      const bs = [...document.querySelectorAll(".tu-seg button")];
      return { pressed: bs.map((x) => x.getAttribute("aria-pressed")), model: bs[i].dataset.model, value: document.querySelector(".tu-model select")?.value };
    }, i);
    const only = state.pressed.every((p, k) => p === String(k === i));
    check(only && state.value === state.model, `tutor: model button ${i + 1} (${state.model}) sets aria-pressed and the select`, `pressed ${state.pressed}, select ${state.value}`);
  }
  check(pageErrors.length === 0, "tutor: no page errors", short(pageErrors));
  await context.close();
}

// ---- 5. Names, keyboard, focus -----------------------------------------------------------------

async function unnamedButtons(page) {
  return page.evaluate(() => {
    const name = (el) => {
      const by = el.getAttribute("aria-labelledby");
      const t = (by ? by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ") : "")
        || el.getAttribute("aria-label") || el.innerText || el.textContent || el.getAttribute("title")
        || [...el.querySelectorAll("img[alt]")].map((i) => i.alt).join(" ");
      return (t || "").trim();
    };
    return [...document.querySelectorAll("button, [role=button], a.hud, input[type=button], input[type=submit]")]
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
      .filter((el) => !name(el) && !(el.value || "").trim())
      .map((el) => el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`);
  });
}

{
  const { context, page } = await newPage({ width: 1440, height: 900 });
  await loadHome(page);
  for (const [hash, view] of [["", "home"], ["#tutor", "tutor"], ["#academy", "academy"]]) {
    if (hash) { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(2000); }
    const bad = await unnamedButtons(page);
    check(bad.length === 0, `${view}: every visible button has an accessible name`, bad.slice(0, 6).join(", "));
  }
  await page.evaluate(() => { history.pushState(null, "", location.pathname); dispatchEvent(new PopStateEvent("popstate")); });
  await page.waitForTimeout(500);

  // Tab from the top of the page; note every stop and whether focus shows.
  await page.evaluate(() => { document.activeElement?.blur(); });
  await page.mouse.click(2, 2).catch(() => {});
  const want = new Set([...MODULES, "#yaver-text"]);
  const reached = new Set();
  const invisible = [];
  for (let i = 0; i < 80 && reached.size < want.size; i++) {
    await page.keyboard.press("Tab");
    const id = await page.evaluate(() => document.activeElement?.id ? `#${document.activeElement.id}` : "");
    if (!want.has(id) || reached.has(id)) continue;
    reached.add(id);
    await page.waitForTimeout(350);
    const shows = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const pick = (s) => ({ o: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0, sh: s.boxShadow, bc: s.borderColor, bg: s.backgroundColor, c: s.color });
      const on = pick(getComputedStyle(el));
      const fv = el.matches(":focus-visible");
      const clone = { ...on };
      el.blur();
      return new Promise((r) => setTimeout(() => {
        const off = pick(getComputedStyle(el));
        el.focus();
        r({ fv, visible: clone.o || clone.sh !== off.sh || clone.bc !== off.bc || clone.bg !== off.bg || clone.c !== off.c });
      }, 350));
    }, id);
    if (!shows.visible) invisible.push(id);
  }
  const missed = [...want].filter((s) => !reached.has(s));
  check(missed.length === 0, "Tab reaches the module buttons and the ask input", missed.length ? `not reached: ${missed.join(", ")}` : "");
  soft(invisible.length === 0, "focus is visible on keyboard focus (:focus-visible)", invisible.length ? `no outline/shadow change on ${invisible.join(", ")}` : "");
  await context.close();
}

// ---- 6. Microphone contract, 7. frames, 8. fonts --------------------------------------------------

{
  const { context, page, requests } = await newPage({ width: 1440, height: 900 });
  await loadHome(page);
  await page.waitForTimeout(1500);
  const mic = await page.evaluate(() => window.__mic);
  hardIf(MIC_HARD)(mic.getUserMedia === 0 && mic.recognitionStart === 0, "nothing asks for the microphone on load",
    `getUserMedia ${mic.getUserMedia} (audio ${mic.audio}), SpeechRecognition.start ${mic.recognitionStart}`);

  const avg = await page.evaluate(() => new Promise((resolve) => {
    let n = 0; const t0 = performance.now();
    const tick = (t) => { n++; if (t - t0 < 2000) requestAnimationFrame(tick); else resolve((t - t0) / Math.max(1, n)); };
    requestAnimationFrame(tick);
  }));
  check(avg <= 100, "home draws frames (average frame time <= 100 ms)", `${avg.toFixed(1)} ms/frame, ${(1000 / avg).toFixed(0)} fps`);

  const font = await page.evaluate(async () => {
    await document.fonts.ready;
    const faces = await document.fonts.load('16px "Space Grotesk"').catch(() => []);
    return { faces: faces.length, check: document.fonts.check('16px "Space Grotesk"'),
      src: [...document.fonts].filter((f) => /Space Grotesk/.test(f.family)).map((f) => f.status) };
  });
  hardIf(FONTS_HARD)(font.faces > 0 && font.check, 'Space Grotesk is loaded (document.fonts)', `faces ${font.faces}, statuses ${font.src.join(",") || "none"}`);
  const google = requests.filter((u) => /fonts\.(googleapis|gstatic)\.com/.test(u));
  hardIf(FONTS_HARD)(google.length === 0, "no request to Google Fonts (the Mac app runs offline)", google.slice(0, 2).join(", "));
  await context.close();
}

await browser.close();

// ---- Summary ------------------------------------------------------------------------------------

const count = (l) => results.filter((r) => r.level === l).length;
console.log(`\nui-smoke: ${count("PASS")} passed, ${count("WARN")} warnings, ${count("FAIL")} failed`);
for (const r of results.filter((r) => r.level !== "PASS")) console.log(`  ${r.level} ${r.what}`);
process.exit(count("FAIL") ? 1 : 0);
