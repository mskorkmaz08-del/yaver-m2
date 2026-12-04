// The Tutor's brain. Mustafa asks anything; Claude answers by building a
// "board" (a small web page: a 3D scene, a diagram or explanation panels)
// that the Tutor room shows, plus a sentence or two Yaver says out loud.
// Each follow-up question gets the board as it is now, so Claude can expand
// or change what's shown instead of starting over.
//
// Which Claude, in order:
// 1. "mac": Claude Code on this Mac, signed in to his Claude subscription,
//    through the Yaver Mark II Mac app (mac/YaverMarkII.swift, port 8788) or
//    Mark One's Yaver bridge (bridge/yaver-bridge.mjs in the yaver repo, port
//    8787). Nothing to pay beyond the plan he has.
// 2. "claude": the Anthropic API with a key pasted once (paid per use).
// 3. "gemini": the free Gemini key Yaver already has.
import { claudeKey, CLAUDE_MODEL, CLAUDE_SDK } from "../assistant/claude.js?v=31";
import { geminiSettings } from "../assistant/keys.js?v=31";
import { pickChatModel } from "../assistant/gemini.js?v=31";

// ---- Claude on this Mac (the Yaver bridge) ------------------------------------------

// The one Terminal line that installs the bridge (it then starts with the Mac).
export const BRIDGE_CMD = "mkdir -p ~/yaver-bridge && curl -fsSL -o ~/yaver-bridge/yaver-bridge.mjs https://raw.githubusercontent.com/mskorkmaz08-del/yaver/main/bridge/yaver-bridge.mjs && node ~/yaver-bridge/yaver-bridge.mjs --install";
// The Mac app first, then Mark One's bridge.
export const MAC_APP_URL = "https://github.com/mskorkmaz08-del/yaver-m2/releases/download/mac-latest/Yaver-Mark-II-Mac.zip";
const BRIDGES = ["http://127.0.0.1:8788", "http://127.0.0.1:8787", "http://localhost:8788", "http://localhost:8787"];
const MAC_MODEL = "sonnet"; // Claude Code's current Sonnet: quick, and kind to the plan's limits

let mac = null;           // { url, token } once paired
let macState = { at: 0, state: "none" }; // "ready" | "old" (bridge without /ask) | "none"

// Finds the bridge on this Mac and checks it can draw boards. Remembered for
// 30 seconds (10 when it wasn't there), so asking stays quick.
export async function macBridge(force = false) {
  if (!force && Date.now() - macState.at < (macState.state === "none" ? 10000 : 30000)) return macState.state;
  let state = "none";
  for (const host of mac ? [mac.url, ...BRIDGES] : BRIDGES) {
    try {
      if (!mac || mac.url !== host) {
        const res = await fetch(`${host}/pair`, { signal: AbortSignal.timeout(1200) });
        if (!res.ok) continue;
        const { token } = await res.json();
        if (!token) continue;
        mac = { url: host, token };
      }
      const health = await fetch(`${host}/health`, { headers: { Authorization: `Bearer ${mac.token}` }, signal: AbortSignal.timeout(1500) });
      if (health.status === 401) { mac = null; continue; }
      if (!health.ok) continue;
      state = (await health.json()).ask ? "ready" : "old";
      break;
    } catch { if (mac?.url === host) mac = null; }
  }
  macState = { at: Date.now(), state };
  return state;
}

// Which brain draws: "mac", "claude", "gemini" or null (nothing set up).
export async function tutorBrain() {
  if ((await macBridge()) === "ready") return "mac";
  if (claudeKey()) return "claude";
  return (await geminiSettings()).geminiKey ? "gemini" : null;
}

const PROMPT = `You are Yaver's tutor. Mustafa is a curious beginner, especially into robotics, electronics, Arduino, ESP32 and AI, who is building his own robot arm (Raspberry Pi 5 brain, ESP32-S3 driving servos). He stands in a virtual room with you and asks anything. There are no fixed lessons: each lesson starts from his question and goes wherever his follow-up questions take it.

You answer by SHOWING. You build a "board": one self-contained HTML page that the app displays full size next to a side panel, and you say one to three short sentences out loud. The board does the teaching; the spoken part points him at it.

REPLY: JSON with these fields, in this order:
- "say": what Yaver says aloud. One to three short spoken sentences, calm British English with a touch of JARVIS. No markdown, lists, code or emoji. Point at the board ("on the left you can see…").
- "title": the board's title, at most six words.
- "suggestions": three short follow-up questions he could ask next, in his voice (e.g. "What happens if the gear is smaller?"). They should go deeper into what is shown; when it fits, make one of them connect the topic to robotics or his robot arm.
- "edits": a list of {"find", "replace"} changes to the current board (see FOLLOW-UPS). Empty for a new board.
- "html": the whole board as a complete HTML document, or "" when you use edits or change nothing.

THE BOARD:
- A complete document (<!doctype html>…). It fills the whole frame (about 900 × 700 px, but make it resize with the window) and must not scroll unless it is a long text panel. Dark theme: background #07090f, text #d8e6f5, muted #7f93ab, accent #4cc9ff, with #ffd166, #06d6a0, #ff6b6b and #c77dff for highlights. System UI font.
- Pick what explains best:
  * a 3D scene with Three.js for anything physical: machines, mechanisms, robots, parts, molecules, planets, the body. Write <script type="module"> and import from "three" and "three/addons/…" (e.g. import { OrbitControls } from "three/addons/controls/OrbitControls.js"); the import map is already there, so never write one. Build models from simple shapes (boxes, cylinders, spheres, tori, extrusions), lit nicely, with OrbitControls, a gentle animation where motion teaches something (gears turning, current flowing, a servo sweeping), and HTML labels or a legend for the parts.
  * SVG for diagrams: circuits, flows, timelines, graphs, cutaways, maps of ideas.
  * HTML panels for comparisons, step-by-step explanations, formulas and short code.
  * Mix them: e.g. a 3D model with a small explanation card in a corner.
- Make it interactive where it helps: sliders that change a value and show the effect, buttons that step through stages, parts that light up when clicked.
- Name parts. Give every important element a stable id or data-part name so later edits can find it.
- Two helpers are built in: yaver.ask("question") asks you a follow-up as if he said it, and yaver.focus("part name") tells you what he is pointing at. When he clicks a part, call yaver.focus with its name; add a small "Ask about this" link or button that calls yaver.ask where it invites a deeper look.
- No network: no fetch, no images or fonts from the web, no other libraries (Three.js only). No alert, confirm or prompt. No localStorage.
- Keep it under about 30,000 characters. Correct facts only; label approximations as such.

FOLLOW-UPS: after the first question you get the current board's HTML, what he asked before, and what he is pointing at, if anything. Answer the new question by working with what is shown:
- To expand or adjust it (add a part, zoom into a detail, add a panel or labels, change a value, animate something), return "edits" and html "". Each "find" must be an exact snippet copied from the current board that appears exactly once in it (include enough surrounding text), and "replace" is its new text. Keep edits few and focused.
- When the change is big, or the board would get crowded, return the whole new board in "html" (keep what still matters, e.g. the model he was looking at) and edits [].
- When he moves to a new topic, start a fresh board in "html".
- When he only asks something the board already shows, answer in "say", optionally highlight it with an edit, or change nothing.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["say", "title", "suggestions", "edits", "html"],
  properties: {
    say: { type: "string" },
    title: { type: "string" },
    suggestions: { type: "array", items: { type: "string" } },
    edits: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["find", "replace"],
        properties: { find: { type: "string" }, replace: { type: "string" } },
      },
    },
    html: { type: "string" },
  },
};

// What the brain is told: the question, the lesson so far and the board as
// it is now. `lesson` is { questions: [{ q, say }], board: { html, title } | null }.
function userText(question, { lesson, focus, problem, redo }) {
  const parts = [];
  if (lesson.board?.html) {
    const asked = lesson.questions.slice(-10).map((t, i) => `${i + 1}. He asked: ${t.q}\n   You said: ${t.say}`).join("\n");
    if (asked) parts.push(`THE LESSON SO FAR:\n${asked}`);
    parts.push(`THE CURRENT BOARD ("${lesson.board.title}"):\n${lesson.board.html}`);
  }
  if (focus) parts.push(`He is pointing at: ${focus}`);
  if (problem) parts.push(`THE BOARD BROKE when it ran, with this error: ${problem}\nFix it (edits or a whole new board) and keep it showing the same thing. In "say", tell him in a few words that it's fixed.`);
  else parts.push(`${lesson.board?.html ? "NEW QUESTION" : "QUESTION"}: ${question}`);
  if (redo) parts.push("Your last edits for this couldn't be applied (a find wasn't an exact, unique snippet of the board). This time send the whole board in html, with edits [].");
  return parts.join("\n\n");
}

// Pulls the spoken sentence out of a reply that is still being written, so
// Yaver can say it before the board is finished.
export function earlySay(partial) {
  const m = partial.match(/^\s*\{\s*"say"\s*:\s*("(?:[^"\\]|\\.)*")/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

// Asks for a board. `onText(soFar)` sees the reply as it streams in (Claude
// only). Returns { say, title, suggestions, edits, html, brain }.
export async function askTutor(question, { lesson, focus = "", problem = "", redo = false, onText = () => {}, signal } = {}) {
  const brain = await tutorBrain();
  if (!brain) throw Object.assign(new Error("The tutor needs an AI key first."), { needKey: true });
  const text = userText(question, { lesson, focus, problem, redo });
  const raw = brain === "mac" ? await askMac(text, signal)
    : brain === "claude" ? await askClaude(text, onText, signal)
    : await askGemini(text, signal);
  const reply = parseReply(raw);
  reply.brain = brain;
  return reply;
}

async function askMac(text, signal) {
  let res;
  try {
    res = await fetch(`${mac.url}/ask`, {
      method: "POST",
      headers: { Authorization: `Bearer ${mac.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ system: PROMPT, prompt: text, schema: SCHEMA, model: MAC_MODEL, effort: "medium" }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(320000)].filter(Boolean)),
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    macState.at = 0;
    throw new Error("Couldn't reach Claude on your Mac. Is the Yaver bridge running?");
  }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = String(out.error || `the bridge answered ${res.status}`);
    if (/login|log in|auth|credential/i.test(msg)) throw new Error("Claude Code on the Mac isn't signed in. In Terminal run claude, type /login, then /exit.");
    if (/limit|usage/i.test(msg)) throw new Error("Your Claude plan's usage limit is reached for now. It resets in a few hours.");
    throw new Error(`Claude on your Mac: ${msg}`);
  }
  return typeof out.result === "string" ? out.result : JSON.stringify(out.result ?? {});
}

async function askClaude(text, onText, signal) {
  let Anthropic;
  try {
    ({ default: Anthropic } = await import(CLAUDE_SDK));
  } catch {
    throw new Error("Couldn't load Claude's library. Check the internet connection.");
  }
  const client = new Anthropic({ apiKey: claudeKey(), dangerouslyAllowBrowser: true });
  let message;
  try {
    const stream = client.beta.messages.stream({
      model: CLAUDE_MODEL,
      max_tokens: 64000,
      system: PROMPT,
      messages: [{ role: "user", content: text }],
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    }, { signal });
    let soFar = "";
    stream.on("text", (delta) => { soFar += delta; onText(soFar); });
    message = await stream.finalMessage();
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err instanceof Anthropic.AuthenticationError) throw new Error("Anthropic didn't accept the Claude key. Check it at console.anthropic.com.");
    if (err instanceof Anthropic.PermissionDeniedError) throw new Error("The Claude key can't use this model. Check the key's workspace at console.anthropic.com.");
    if (err instanceof Anthropic.RateLimitError) throw new Error("Claude is busy right now. Try again in a minute.");
    if (err instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach Claude. Check the internet connection.");
    if (err instanceof Anthropic.APIError) {
      if (/credit balance/i.test(err.message)) throw new Error("The Anthropic account is out of credit. Add some at console.anthropic.com (Plans & Billing).");
      throw new Error(`Claude answered ${err.status ?? "with an error"}: ${err.message}`);
    }
    throw err;
  }
  if (message.stop_reason === "refusal") throw new Error("Claude declined to show that one. Try asking it another way.");
  if (message.stop_reason === "max_tokens") throw new Error("The board came out too big. Ask for something a little simpler.");
  return message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
}

async function askGemini(text, signal) {
  const { geminiKey, geminiModel } = await geminiSettings();
  const model = await pickChatModel(geminiKey, geminiModel);
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": geminiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: PROMPT }] },
      contents: [{ role: "user", parts: [{ text }] }],
      generationConfig: { temperature: 0.5, maxOutputTokens: 32768, responseMimeType: "application/json" },
    }),
    signal,
  });
  if (!res.ok) throw new Error(res.status === 429 ? "Gemini is busy (free limit reached). Try again in a minute." : `Gemini answered ${res.status}.`);
  const data = await res.json();
  const out = (data.candidates?.[0]?.content?.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join("");
  if (!out) throw new Error("Gemini sent an empty answer. Try again.");
  return out;
}

function parseReply(text) {
  const t = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  let data = null;
  try { data = JSON.parse(t); } catch {
    const a = t.indexOf("{"), b = t.lastIndexOf("}");
    if (a >= 0 && b > a) { try { data = JSON.parse(t.slice(a, b + 1)); } catch {} }
  }
  if (!data || typeof data !== "object") throw new Error("The answer came back garbled. Try again.");
  const str = (v) => (typeof v === "string" ? v : "");
  return {
    say: str(data.say).trim(),
    title: str(data.title).trim(),
    suggestions: (Array.isArray(data.suggestions) ? data.suggestions : []).map(str).map((s) => s.trim()).filter(Boolean).slice(0, 4),
    edits: (Array.isArray(data.edits) ? data.edits : []).filter((e) => e && typeof e.find === "string" && typeof e.replace === "string" && e.find),
    html: str(data.html).trim(),
  };
}

// Applies edits to `html`. Returns the new HTML, or throws naming the first
// edit whose text isn't found exactly once.
export function applyEdits(html, edits) {
  for (const { find, replace } of edits) {
    const at = html.indexOf(find);
    if (at < 0 || html.indexOf(find, at + 1) >= 0) {
      throw Object.assign(new Error(`edit not found exactly once: ${find.slice(0, 80)}`), { badEdit: true });
    }
    html = html.slice(0, at) + replace + html.slice(at + find.length);
  }
  return html;
}
