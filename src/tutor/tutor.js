// The Tutor room: a virtual classroom with no fixed lessons. Mustafa asks
// anything (typed, said to Yaver, or by clicking something on the board);
// the tutor (Claude, or Gemini without a Claude key) shows the answer on a
// big board, says a sentence or two, and suggests what to ask next. Every
// follow-up works on what's shown: the board is expanded or changed in place,
// and the lesson goes wherever his questions take it.
//
// The board is a page the AI writes. It runs in a sandboxed frame with no
// access to this app, its keys or its storage; it can only send two kinds of
// message back: "ask this" and "he's pointing at that".
import { askTutor, applyEdits, earlySay, tutorBrain, macBridge, BRIDGE_CMD, MAC_APP_URL } from "./brain.js?v=35";
import { claudeKey, saveClaudeKey, forgetClaudeKey, CLAUDE_MODELS, claudeModel, setClaudeModel } from "../assistant/claude.js?v=35";

const STORE = "yaver-tutor";
// Running inside the Yaver Mark II Mac app (mac/YaverMarkII.swift)?
const inApp = Boolean(window.yaverMacApp && window.webkit?.messageHandlers?.yaverMac);
const KEEP = 14; // questions (with their boards) kept in a lesson

// Where to start when the board is empty: robotics first, anything goes.
export const STARTERS = [
  "How does a servo motor know where to stop?",
  "Show me how a robot arm's joints move",
  "What's inside an ESP32?",
  "How does a robot see with a camera?",
  "How does a stepper motor take a step?",
  "What is inverse kinematics?",
  "How does a neural network recognise a hand?",
  "How do gears trade speed for strength?",
];

// Put in front of every board: Three.js for 3D, and the two helpers.
const FRAME_HEAD = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/"}}</script>
<script>(function(){
var send=function(t,x){parent.postMessage({yaver:t,text:String(x==null?"":x).slice(0,400)},"*");};
window.yaver={ask:function(q){send("ask",q);},focus:function(p){send("focus",p);}};
window.alert=window.confirm=window.prompt=function(){};
window.addEventListener("error",function(e){if(e.message)send("error",e.message+(e.lineno?" (line "+e.lineno+")":""));});
window.addEventListener("unhandledrejection",function(e){var r=e.reason;send("error",(r&&r.message)||String(r));});
})();</script>`;

export function frameDoc(html) {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + FRAME_HEAD);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${FRAME_HEAD}</head>`);
  return `<!doctype html><html><head>${FRAME_HEAD}</head><body>${html}</body></html>`;
}

// ---- State -----------------------------------------------------------------------

// A lesson: the questions asked, each with what the tutor said and the board
// after it. The board on show is the last one.
let lesson = load();
let focus = "";      // what he last clicked on the board
let job = null;      // { controller, question } while the tutor is working
let speak = () => {};
let goHome = () => {};
let built = false;
let el = null;

function load() {
  try {
    const l = JSON.parse(localStorage.getItem(STORE));
    if (l && Array.isArray(l.questions)) return l;
  } catch {}
  return { questions: [] };
}
function save() {
  // Boards are big: if storage is full, keep fewer of the old ones.
  for (let keep = KEEP; keep >= 1; keep = Math.floor(keep / 2)) {
    try {
      lesson.questions = lesson.questions.slice(-KEEP);
      const slim = { questions: lesson.questions.map((t, i, all) => (i >= all.length - keep ? t : { ...t, board: null })) };
      localStorage.setItem(STORE, JSON.stringify(slim));
      return;
    } catch {}
  }
}
const current = () => lesson.questions.at(-1) ?? null;
const currentBoard = () => {
  for (let i = lesson.questions.length - 1; i >= 0; i--) if (lesson.questions[i].board) return lesson.questions[i].board;
  return null;
};

// ---- Building the room -------------------------------------------------------------

function build() {
  if (built) return;
  built = true;
  const root = document.getElementById("tutor");
  root.innerHTML = `
    <aside class="tu-side hud">
      <div class="tu-head">
        <button class="go-home tu-home" title="Back to Yaver (Esc)" aria-label="Back to Yaver"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg></button>
        <div class="brand">YAVER <span>TUTOR</span></div>
        <button class="tu-brain" type="button" title="Which AI is teaching"></button>
      </div>
      <form class="tu-key" hidden>
        <div class="tu-inapp" hidden>
          <p><b>Use Claude with your Claude plan</b> (Pro is enough, nothing extra to pay). Claude runs inside this app.</p>
          <p>Click <b>Set up Claude</b>: a Terminal window installs Claude Code if it's missing, and your browser opens to sign in. You don't type anything.</p>
          <div class="tu-key-actions"><button type="button" class="tu-setup-app">Set up Claude</button><button type="button" class="tu-check">Check again</button><button type="button" class="tu-link tu-key-close">Close</button></div>
          <p class="tu-mac-note"></p>
        </div>
        <div class="tu-web">
        <p><b>Use Claude with your Claude plan</b> (Pro is enough, nothing extra to pay), through the <b>Yaver Mark II app</b> for the Mac. Once:</p>
        <ol>
          <li><a class="tu-download" href="" download>Download the Mac app</a>, double-click the file in Downloads, and drag <b>Yaver Mark II</b> into <b>Applications</b>.</li>
          <li>Open it. The first time, macOS says it can't check the app: open <b>System Settings → Privacy &amp; Security</b>, scroll down and click <b>Open Anyway</b>.</li>
          <li>In the app, click <b>Set up Claude</b> if it asks: a Terminal window installs Claude Code and your browser opens to sign in. You don't type anything.</li>
          <li>From then on, open Yaver from the app. Come back here and click <b>Check again</b>.</li>
        </ol>
        <p class="tu-mac-note"></p>
        <div class="tu-key-actions"><button type="button" class="tu-check">Check again</button><button type="button" class="tu-link tu-key-close">Close</button></div>
        <details class="tu-api">
          <summary>Or Mark One's Yaver bridge (Terminal)</summary>
          <p>With Claude Code signed in, paste this line into Terminal: <code class="tu-cmd"></code><button type="button" class="tu-copy">Copy the line</button></p>
        </details>
        </div>
        <details class="tu-api tu-api-key">
          <summary>Or use an Anthropic API key (paid per use)</summary>
          <p>Paste a key from <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com</a>; it stays in this browser and only goes to Anthropic. A board costs a few cents.</p>
          <div class="tu-key-row"><input type="password" name="key" placeholder="sk-ant-…" autocomplete="off" spellcheck="false"><button type="submit">Save</button></div>
          <p class="tu-key-note"></p>
          <button type="button" class="tu-link tu-key-forget">Forget the API key</button>
        </details>
      </form>
      <h1 class="tu-title"></h1>
      <p class="tu-say"></p>
      <div class="tu-status" hidden><span class="tu-spin"></span><span class="tu-status-text"></span><button type="button" class="tu-link tu-stop">Stop</button></div>
      <div class="tu-chips"></div>
      <ol class="tu-trail"></ol>
      <div class="tu-bottom">
        <div class="tu-focus" hidden>Pointing at <b></b> <button type="button" class="tu-link tu-focus-clear" aria-label="Clear">×</button></div>
        <form class="tu-ask"><input name="q" autocomplete="off" placeholder="Ask your tutor anything…"><button type="submit">Ask</button></form>
        <div class="tu-tools">
          <button type="button" class="tu-link tu-undo">Undo last step</button>
          <button type="button" class="tu-link tu-new">New lesson</button>
          <div class="tu-model" title="Which Claude model teaches (on your Mac or with an API key)"><span class="tu-model-name">Claude</span><div class="tu-seg" role="group" aria-label="Claude model"></div><select name="model" aria-label="Claude model"></select></div>
        </div>
      </div>
    </aside>
    <main class="tu-stage">
      <iframe class="tu-frame" title="The tutor's board" sandbox="allow-scripts"></iframe>
      <div class="tu-empty">
        <div class="tu-empty-in">
          <h2>What shall we learn today, sir?</h2>
          <p>Ask anything, by voice or in the box. Your tutor shows it here, and you take it from there: ask about any part, ask for more, or change it.</p>
          <div class="tu-starters"></div>
        </div>
      </div>
    </main>`;
  const $ = (s) => root.querySelector(s);
  el = {
    root, frame: $(".tu-frame"), empty: $(".tu-empty"), starters: $(".tu-starters"),
    title: $(".tu-title"), say: $(".tu-say"), status: $(".tu-status"), statusText: $(".tu-status-text"),
    chips: $(".tu-chips"), trail: $(".tu-trail"), focus: $(".tu-focus"), focusName: $(".tu-focus b"),
    ask: $(".tu-ask"), input: $(".tu-ask input"), brain: $(".tu-brain"), key: $(".tu-key"), keyNote: $(".tu-key-note"),
    macNote: inApp ? $(".tu-inapp .tu-mac-note") : $(".tu-web .tu-mac-note"),
    undo: $(".tu-undo"), fresh: $(".tu-new"),
  };
  for (const q of STARTERS) el.starters.append(chip(q));
  $(".tu-home").addEventListener("click", () => goHome());
  el.ask.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = el.input.value.trim();
    if (!q) return;
    el.input.value = "";
    ask(q);
  });
  $(".tu-stop").addEventListener("click", () => stop());
  $(".tu-focus-clear").addEventListener("click", () => setFocus(""));
  el.undo.addEventListener("click", () => undo());
  el.fresh.addEventListener("click", () => newLesson());
  const pick = $(".tu-model select");
  for (const m of CLAUDE_MODELS) pick.append(new Option(m.label, m.id));
  pick.value = claudeModel().id;
  pick.title = claudeModel().note;
  // The choice shows as three buttons; the select underneath keeps the value.
  const seg = $(".tu-seg");
  seg.innerHTML = CLAUDE_MODELS.map((m) => `<button type="button" data-model="${m.id}" title="${m.note}">${m.label}</button>`).join("");
  const showPick = () => { for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.model === pick.value)); };
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("[data-model]");
    if (!b) return;
    pick.value = b.dataset.model;
    pick.dispatchEvent(new Event("change"));
  });
  pick.addEventListener("change", () => { setClaudeModel(pick.value); pick.title = claudeModel().note; showPick(); });
  showPick();
  el.brain.addEventListener("click", () => { el.key.hidden = !el.key.hidden; showKey(); });
  $(".tu-cmd").textContent = BRIDGE_CMD;
  $(".tu-download").href = MAC_APP_URL;
  $(".tu-copy").addEventListener("click", async (e) => {
    try { await navigator.clipboard.writeText(BRIDGE_CMD); e.target.textContent = "Copied. Now paste it into Terminal"; }
    catch { e.target.textContent = "Select the line above and press Cmd+C"; }
  });
  root.querySelectorAll(".tu-check").forEach((b) => b.addEventListener("click", () => checkMac()));
  root.querySelectorAll(".tu-key-close").forEach((b) => b.addEventListener("click", () => { el.key.hidden = true; }));
  // Inside the Mac app: Claude runs in the app, set up with one click.
  $(".tu-inapp").hidden = !inApp;
  $(".tu-web").hidden = inApp;
  $(".tu-setup-app").addEventListener("click", () => {
    window.webkit?.messageHandlers?.yaverMac?.postMessage("setupClaude");
    el.macNote.textContent = "Follow the Terminal window and the browser, then come back here.";
  });
  window.addEventListener("yaver-claude-ready", () => checkMac());
  $(".tu-key-forget").addEventListener("click", () => { forgetClaudeKey(); showKey(); showBrain(); });
  el.key.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = el.key.querySelector("input");
    try {
      saveClaudeKey(input.value);
      input.value = "";
      el.key.hidden = true;
      showBrain();
      if (pendingQuestion) { const q = pendingQuestion; pendingQuestion = null; ask(q); }
    } catch (err) {
      el.keyNote.textContent = err.message;
    }
  });

  // Messages from the board: only from the frame on show.
  window.addEventListener("message", (e) => {
    if (!el || e.source !== el.frame.contentWindow || !e.data || typeof e.data.yaver !== "string") return;
    const text = String(e.data.text || "").trim();
    if (e.data.yaver === "ask" && text) ask(text);
    else if (e.data.yaver === "focus") setFocus(text);
    else if (e.data.yaver === "error" && text) boardErrors.push(text);
  });

  showAll();
}

function chip(q) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "tu-chip";
  b.textContent = q;
  b.addEventListener("click", () => ask(q));
  return b;
}

// ---- Showing ---------------------------------------------------------------------

let shownHtml = null;
let boardErrors = [];
let repairTimer = 0;

function showBoard() {
  const board = currentBoard();
  el.empty.hidden = Boolean(board);
  el.frame.hidden = !board;
  if (!board) { shownHtml = null; el.frame.removeAttribute("srcdoc"); return; }
  if (board.html === shownHtml) return;
  shownHtml = board.html;
  boardErrors = [];
  el.frame.srcdoc = frameDoc(board.html);
}

function showAll() {
  if (!el) return;
  const t = current();
  const board = currentBoard();
  el.title.textContent = board?.title || (t ? "" : "Your tutor");
  el.say.textContent = t?.say || (t ? "" : "Ask me anything. I'll show it on the board, and we'll work on it together.");
  el.chips.replaceChildren(...(t?.suggestions?.length ? t.suggestions : t ? [] : []).map(chip));
  el.trail.replaceChildren(...lesson.questions.map((q, i) => {
    const li = document.createElement("li");
    li.textContent = q.q;
    li.title = "Go back to this step";
    if (i === lesson.questions.length - 1) li.className = "now";
    else li.addEventListener("click", () => backTo(i));
    return li;
  }));
  el.trail.hidden = lesson.questions.length < 2;
  el.undo.hidden = !lesson.questions.length;
  el.fresh.hidden = !lesson.questions.length;
  showBoard();
  showBrain();
}

async function showBrain() {
  const brain = await tutorBrain();
  lastMac = brain === "mac" ? "ready" : lastMac === "ready" ? "none" : lastMac;
  el.brain.textContent = brain === "mac" ? "Claude · your Mac" : brain === "claude" ? "Claude · API key" : brain === "gemini" ? "Gemini · connect Claude" : "Connect Claude";
  el.brain.title = brain === "mac" ? "Claude Code on this Mac, on your Claude plan" : "Which AI is teaching: click to connect Claude";
  el.brain.dataset.brain = brain === "mac" || brain === "claude" ? "claude" : brain || "none";
  return brain;
}

function showKey() {
  el.keyNote.textContent = claudeKey() ? "An API key is saved. Paste a new one to replace it." : "";
  el.key.querySelector(".tu-key-forget").hidden = !claudeKey();
}

// "Check again": looks for the bridge on this Mac.
async function checkMac(quiet = false) {
  if (!quiet) el.macNote.textContent = "Looking for Claude on this Mac…";
  const state = await macBridge(true);
  lastMac = state;
  el.macNote.textContent = state === "ready" ? "Connected: Claude on your Mac is your tutor now."
    : state === "old" ? "Found Mark One's bridge, but it's an older version. Open the Yaver Mark II app instead (or paste the Terminal line once more), then Check again."
    : quiet ? "" : inApp ? "Claude isn't ready yet. Click Set up Claude and sign in, then Check again." : "Not found yet. Is the Yaver Mark II app open? Open it from Applications, then Check again.";
  showBrain();
  if (state === "ready") {
    setTimeout(() => { if (macState() === "ready") el.key.hidden = true; }, 1500);
    if (pendingQuestion) { const q = pendingQuestion; pendingQuestion = null; ask(q); }
  }
  return state;
}
let lastMac = "none";
const macState = () => lastMac;

function setFocus(name) {
  focus = name.slice(0, 120);
  if (!el) return;
  el.focus.hidden = !focus;
  el.focusName.textContent = focus;
}

function setStatus(text) {
  el.status.hidden = !text;
  el.statusText.textContent = text || "";
  el.root.classList.toggle("busy", Boolean(text));
}

// ---- Asking ----------------------------------------------------------------------

let pendingQuestion = null; // asked before a key was added

// Asks the tutor. Returns { say } when the board is ready (or throws).
export async function ask(question, { problem = "" } = {}) {
  build();
  question = question.trim();
  if (!question && !problem) return null;
  stop();
  clearTimeout(repairTimer);
  const controller = new AbortController();
  const my = (job = { controller, question });
  const brain = await tutorBrain();
  if (!brain) {
    pendingQuestion = question;
    el.key.hidden = false;
    showKey();
    setStatus("");
    el.say.textContent = "Connect Claude first (the steps are above), and I'll show you that right away.";
    return { say: "I need to be connected to Claude first, sir. The steps are on the left." };
  }
  const who = brain === "mac" ? "Claude on your Mac" : brain === "claude" ? "Claude" : "Gemini";
  const asked = focus;
  setFocus("");
  if (!problem) {
    el.say.textContent = "";
    el.title.textContent = question;
    el.chips.replaceChildren();
  }
  setStatus(problem ? `${who} is fixing a glitch on the board…` : `${who} is thinking…`);
  // Claude on the Mac answers all at once: count the seconds meanwhile.
  const t0 = Date.now();
  const ticker = brain === "mac" ? setInterval(() => {
    if (my === job) setStatus(`${who} is ${problem ? "fixing the board" : "drawing the board"}… ${Math.round((Date.now() - t0) / 1000)} s`);
  }, 1000) : 0;
  let spoke = false;
  const onText = (soFar) => {
    if (my !== job) return;
    if (!spoke) {
      const say = earlySay(soFar);
      if (say) { spoke = true; el.say.textContent = say; if (!problem) speak(say); }
    }
    setStatus(`${who} is drawing the board… ${Math.round(soFar.length / 100) / 10}k`);
  };
  try {
    let reply = await askTutor(question, { lesson: { questions: lesson.questions, board: currentBoard() }, focus: asked, problem, onText, signal: controller.signal });
    if (my !== job) return null;
    let html = reply.html;
    if (!html && reply.edits.length) {
      try {
        html = applyEdits(currentBoard()?.html ?? "", reply.edits);
      } catch {
        setStatus(`${who} is redrawing the board…`);
        reply = await askTutor(question, { lesson: { questions: lesson.questions, board: currentBoard() }, focus: asked, problem, redo: true, onText: () => {}, signal: controller.signal });
        if (my !== job) return null;
        html = reply.html || (reply.edits.length ? applyEdits(currentBoard()?.html ?? "", reply.edits) : "");
      }
    }
    const board = html ? { html, title: reply.title || currentBoard()?.title || question } : null;
    if (problem && current()) {
      // A repair replaces the board of the step it fixed.
      if (board) current().board = board;
      current().repaired = true;
    } else {
      lesson.questions.push({ q: question, say: reply.say, suggestions: reply.suggestions, board, repaired: false });
      if (!board && reply.title && current()) current().title = reply.title;
    }
    save();
    job = null;
    setStatus("");
    showAll();
    if (!spoke && reply.say && !problem) speak(reply.say);
    if (board) watchForErrors();
    return { say: reply.say };
  } catch (err) {
    if (my !== job) return null;
    job = null;
    setStatus("");
    if (controller.signal.aborted) { showAll(); return null; }
    console.warn(err);
    showAll();
    el.say.textContent = err.message || "Something went wrong. Try again.";
    el.say.classList.add("error");
    setTimeout(() => el.say.classList.remove("error"), 6000);
    if (err.needKey) { el.key.hidden = false; showKey(); }
    throw err;
  } finally {
    clearInterval(ticker);
  }
}

// A board that throws an error when it runs gets one repair.
function watchForErrors() {
  clearTimeout(repairTimer);
  const step = current();
  repairTimer = setTimeout(() => {
    if (job || step !== current() || step.repaired || !boardErrors.length) return;
    const problem = [...new Set(boardErrors)].slice(0, 3).join("; ");
    ask("", { problem }).catch(() => {});
  }, 4000);
}

function stop() {
  if (!job) return;
  job.controller.abort();
  job = null;
  setStatus("");
}

function undo() {
  if (!lesson.questions.length) return;
  stop();
  lesson.questions.pop();
  save();
  showAll();
}

function backTo(i) {
  stop();
  lesson.questions = lesson.questions.slice(0, i + 1);
  save();
  showAll();
}

function newLesson() {
  stop();
  lesson = { questions: [] };
  setFocus("");
  save();
  showAll();
}

// ---- For app.js and the assistant ------------------------------------------------------

export function setHome(fn) { goHome = fn; }
export function setSpeak(fn) { speak = fn; }
// The first time the room opens without Claude, the steps to connect it show.
let offered = false;
export async function resume() {
  build();
  showAll();
  if (offered) return;
  offered = true;
  const brain = await showBrain();
  if (brain !== "mac" && brain !== "claude") { el.key.hidden = false; showKey(); checkMac(true); }
}
export function pause() {}

// Voice commands while the room is open. Returns what to say, or null.
export function command(raw) {
  const text = raw.toLowerCase().replace(/[.,!?]/g, " ").trim();
  if (/\b(new lesson|start (a )?new lesson|start over|clear the board|new board|fresh board)\b/.test(text)) { newLesson(); return "A clean board. What shall we look at, sir?"; }
  if (/\b(undo( that)?|go back a step|previous board|step back)\b/.test(text)) { undo(); return "Back one step."; }
  if (/^(stop|cancel|never mind)\b/.test(text) && job) { stop(); return "Stopped."; }
  return null;
}

// One line describing the room, for Yaver's voice brain.
export function describe() {
  const board = currentBoard();
  if (job) return `He is in the Tutor room; the tutor is drawing a board for "${job.question}".`;
  if (!board) return "He is in the Tutor room, an open virtual classroom where the tutor shows anything he asks on a big board. The board is empty.";
  return `He is in the Tutor room. The board shows "${board.title}"; the tutor last said: "${current()?.say ?? ""}".${focus ? ` He is pointing at ${focus}.` : ""}`;
}

// For automated checks.
if (new URLSearchParams(location.search).has("debug")) window.__tutor = { lesson: () => lesson, frameDoc, ask };
