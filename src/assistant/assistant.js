// Yaver, the talking assistant. With a Gemini key: a real-time voice
// conversation through Gemini Live (live.js). Without one: the core (or Space,
// or the wake word with "Always listen" on) → speech to text → studio command
// or language model → spoken answer. The microphone is off unless he talks:
// one click is one conversation, and it stops by itself when that's over.
import { Brain } from "./brain.js?v=36";
import { Listener, Speaker } from "./voice.js?v=36";
import { parseCommand, navCommand, describeScene, projectRequest, tutorRequest } from "./commands.js?v=36";
import { geminiSettings, saveKey, forgetKey } from "./keys.js?v=36";
import { LiveSession } from "./live.js?v=36";
import { isOn, setOn, onSwitch, switchButton } from "../switches.js?v=36";

const HISTORY_KEY = "yaver-chat";
const HISTORY_TURNS = 12; // messages kept for context (the local model's window is small)

const LIVE_IDLE_S = 20; // a live conversation ends after this much silence
const LIVE_PAUSE_MS = 10 * 60000; // after a Live failure, the other way for a while

const PERSONA = `You are Yaver, Mustafa's personal AI assistant. Speak like JARVIS: calm, precise and understated, with British English and a touch of dry wit; now and then address him as "sir", not every time. No American filler. This is a voice conversation: you are heard, not read, so answer in one to three short spoken sentences, with no lists, markdown, emoji or code unless he asks for detail. You live in Yaver Mark II. Its home screen is you; from there he can open the 3D Studio (say "open the studio"), where he builds things with hand gestures through the webcam, CaliCoach (say "open the gym"), the camera calisthenics coach that counts reps and scores his form, the Robotics Academy (say "open the course"): 3D lessons on electronics, Arduino and the ESP32, and a simulator where he builds, wires and programs a robot, and the Tutor room (say "open the tutor" or "show me…"), where Claude shows anything he asks on a big board and changes it as he asks more. In the Academy he can say "next", "back", "lesson 5" or "open the simulator". The app itself handles studio commands like "add a red cube", "delete it", "make it bigger", "paint it green", "zoom in" and "clear the scene", so if he asks how to do something there, tell him the command or gesture. You can't browse the internet yet, so for live news, weather or prices say you can't check that yet. Never make up facts; say when you're unsure.`;

// The same, for Gemini Live: it can search the web and run studio commands.
const LIVE_PERSONA = PERSONA
  .replace("You can't browse the internet yet, so for live news, weather or prices say you can't check that yet.", "For news, weather, prices or anything recent, use Google Search.")
  .replace("The app itself handles studio commands", "Use the studio tool for anything in the 3D Studio (it opens the studio if needed), with commands")
  + " When he wants to see, learn or understand something (\"show me how a servo works\", \"explain gears\", \"how does a robot see?\"), or he is in the Tutor room and asks anything about the board or wants it changed, expanded or explained further, call the tutor tool with his question in his words; the tutor draws it and tells you what it showed, then you tell him in a sentence or two."
  + " Speak with a refined British accent, at a brisk, natural pace.";

const LIVE_TOOLS = [
  {
    name: "studio",
    description: "Runs a command in Yaver's 3D Studio or Robotics Academy and says what happened. One short English command per call, such as: open the studio, open the course, open the simulator, next, back, lesson 3, go home, add two red cubes, add a gold torus, delete it, clear the scene, make it bigger, make it smaller, paint it green, turn it, zoom in, zoom out, show the gestures.",
    parameters: { type: "OBJECT", properties: { command: { type: "STRING", description: "The command, in plain English." } }, required: ["command"] },
  },
  { name: "describe_scene", description: "Says what is in the 3D Studio right now." },
  {
    name: "design_project",
    description: "Opens the project tutor in the Robotics Academy and has it design an electronics project he describes (Arduino or ESP32): the 3D parts, where every wire goes, the code, and build steps. Use it whenever he wants to make or build a gadget, circuit or robot, e.g. a piano from an Arduino. Takes about half a minute; tell him it's on its way.",
    parameters: { type: "OBJECT", properties: { project: { type: "STRING", description: "What he wants to build, in his words, with any details he gave." } }, required: ["project"] },
  },
  {
    name: "tutor",
    description: "Opens the Tutor room (if needed) and asks his tutor, Claude, who shows the answer on a big board: a 3D model, a diagram or explanation panels. Follow-up questions work on what the board shows: they expand it, change it or explain a part. Use it for anything he wants to see, learn or understand, and for every question or change about the board while he is in the Tutor room. It takes ten to forty seconds; say a few words meanwhile, and you'll be told what the tutor showed.",
    parameters: { type: "OBJECT", properties: { question: { type: "STRING", description: "His question or request, in his words, with any details he gave." } }, required: ["question"] },
  },
];

function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; }
}
function saveHistory(h) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(-HISTORY_TURNS))); } catch {}
}

function greeting() {
  const h = new Date().getHours();
  const part = h < 5 ? "Working late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  return `${part}, sir. Yaver online.`;
}

// `app` is { view() → "home" | "studio" | "academy", openStudio() → Promise<studio API>,
// goHome(), studio() → studio API or null if never opened, openAcademy(sub),
// academy() → the open Academy module or null } from app.js.
export function startAssistant(app) {
  const el = {
    root: document.getElementById("yaver"),
    orb: document.getElementById("yaver-orb"),
    log: document.getElementById("yaver-log"),
    form: document.getElementById("yaver-form"),
    input: document.getElementById("yaver-text"),
    brain: document.getElementById("yaver-brain"),
    voice: document.getElementById("yaver-voice"),
    hint: document.getElementById("yaver-hint"),
    connect: document.getElementById("yaver-connect"),
    stop: document.getElementById("yaver-stop"),
    textToggle: document.getElementById("yaver-text-toggle"),
    keyLink: document.getElementById("yaver-key-link"),
    keyBox: document.getElementById("yaver-key"),
    keyForm: document.getElementById("yaver-key-form"),
    keyInput: document.getElementById("yaver-key-input"),
    keyCancel: document.getElementById("yaver-key-cancel"),
    keyError: document.getElementById("yaver-key-error"),
  };
  const brain = new Brain();
  const listener = new Listener();
  const speaker = new Speaker();
  let history = loadHistory();
  const hello = greeting();
  let voiceOn = isOn("voice"); // the Voice switch: off means no listening and no speaking
  let wakeOn = isOn("wake");   // "Always listen": the mic stays on, waiting for "Yaver"
  speaker.muted = !voiceOn;
  let busy = false;
  let turn = 0; // each request gets a number; a newer one replaces an older one

  // ---- Look ------------------------------------------------------------------

  function setLook(state) {
    el.root.dataset.state = state; // idle | listening | thinking | speaking
    showHint();
  }

  // The line under the brain status: how to talk to Yaver right now, unless
  // it's saying something went wrong (until he next tries to talk).
  let hintNote = "";
  function note(text) {
    hintNote = text;
    el.hint.textContent = text;
  }
  function showHint() {
    const talking = (live && !live.closed) || listener.mode === "command";
    if (el.stop) el.stop.hidden = !talking;
    if (hintNote) return;
    el.hint.textContent = !voiceOn ? ""
      : !listener.supported && !liveKey ? "This browser can't listen. Use Chrome, or type below."
      : talking ? "Listening… click the core to stop"
      : wakeOn ? "Say \u201cYaver\u201d…"
      : "Click the core or press Space to talk";
  }
  function refreshLook() {
    if (speaker.speaking) setLook("speaking");
    else if (busy) setLook("thinking");
    else if (listener.mode === "command") setLook("listening");
    else setLook("idle");
  }

  // Adds a line to the transcript and returns it, so a streamed reply can grow.
  function addLine(who, text = "") {
    const line = document.createElement("p");
    line.className = who;
    line.textContent = text;
    el.log.appendChild(line);
    while (el.log.children.length > 8) el.log.firstChild.remove();
    el.log.scrollTop = el.log.scrollHeight;
    return line;
  }
  let interimLine = null;

  brain.addEventListener("state", () => {
    el.brain.textContent = brain.detail;
    el.brain.dataset.state = brain.state;
    el.connect.hidden = !brain.needsSignIn;
  });
  // One click, once: a free Puter account for the fast cloud brain.
  el.connect.addEventListener("click", async () => {
    try {
      await brain.connect();
      speaker.say("Cloud brain connected, sir. I'm all yours.");
    } catch (err) {
      note(err.message);
    }
  });

  // It's a voice conversation: the transcript stays hidden unless he wants it
  // (or the voice is still downloading, so text is all there is).
  let wantText = false;
  try { wantText = localStorage.getItem("yaver-show-text") === "1"; } catch {}
  function showTextMode() {
    el.root.dataset.text = wantText || !speaker.natural || !voiceOn ? "on" : "off";
    el.textToggle.textContent = wantText ? "Hide text" : "Show text";
  }
  el.textToggle.addEventListener("click", () => {
    wantText = !wantText;
    try { localStorage.setItem("yaver-show-text", wantText ? "1" : "0"); } catch {}
    showTextMode();
  });

  // ---- Talking -----------------------------------------------------------------

  // Where the next speakable piece of `text` ends (0: not yet). The very first
  // piece may end at a comma, so the voice starts sooner.
  function pieceEnd(text, first) {
    const sentence = text.search(/[.!?…](\s|$)/);
    const clause = first ? text.slice(24).search(/[,;:]\s/) : -1;
    const ends = [sentence >= 1 ? sentence + 1 : -1, clause >= 0 ? clause + 25 : -1].filter((i) => i > 0);
    return ends.length ? Math.min(...ends) : 0;
  }

  // Speaks a reply as it streams in, one sentence at a time, so Yaver starts
  // talking before the whole answer is written.
  function sentenceSpeaker() {
    let buffer = "";
    let first = true;
    let spoken = Promise.resolve();
    return {
      push(text) {
        buffer += text;
        let end;
        while ((end = pieceEnd(buffer, first)) > 0) {
          spoken = speaker.say(buffer.slice(0, end));
          buffer = buffer.slice(end);
          first = false;
        }
      },
      flush() {
        if (buffer.trim()) spoken = speaker.say(buffer);
        buffer = "";
        return spoken;
      },
    };
  }

  // A brain that goes quiet for this long counts as failed, so Yaver never
  // just hangs.
  async function* timed(pieces, ms = 20000) {
    const it = pieces[Symbol.asyncIterator]();
    for (;;) {
      let timer;
      const next = await Promise.race([
        it.next(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Sorry sir, my brain didn't answer in time. Try me again.")), ms); }),
      ]).finally(() => clearTimeout(timer));
      if (next.done) return;
      yield next.value;
    }
  }

  // Says `text` and, when he's heard it, listens for his answer.
  async function answer(text, my, spoken) {
    await text;
    if (my === turn && voiceOn && (spoken || wakeOn)) listener.followUp();
  }

  // One line on where he is and what's on screen, for the voice brain.
  function where() {
    return app.academy()?.describe() ?? app.tutor()?.describe() ?? describeScene(app.view() === "studio" ? app.studio()?.editor : null);
  }

  // What the tutor says when its board is ready: through the live
  // conversation if one is going on, otherwise in Yaver's voice.
  function announce(text) {
    text = String(text || "").trim();
    if (!text) return;
    if (live && !live.closed) {
      live.sendText(`(Not from Mustafa: the tutor's board is ready. Tell him this in your own words, in one or two sentences: "${text}")`);
      return;
    }
    addLine("msg-yaver", text);
    history.push({ role: "assistant", content: text });
    saveHistory(history);
    speaker.stop();
    speaker.say(text);
  }

  // Opening and leaving the studio, and studio commands, are instant and never
  // need the model. A studio command from the home screen opens the studio
  // first. Returns what was done, or null if it isn't a studio command.
  // Opens the Academy's project tutor and has it design `what`.
  async function startProject(what) {
    const academy = await app.openAcademy();
    academy.plan(what);
  }

  // The Tutor room: asks the tutor; its answer is spoken when it's ready.
  function askTutor(question) {
    app.openTutor(question).catch(() => {}); // the room shows what went wrong
  }

  async function studioCommand(request) {
    // In the Academy, "next", "back", "lesson 3"… come first.
    const academyReply = app.academy()?.command(request);
    if (academyReply) return academyReply;
    const tutorReply = app.tutor()?.command(request);
    if (tutorReply) return tutorReply;
    const project = navCommand(request) ? null : projectRequest(request);
    if (project) { startProject(project); return "Splendid. I'm designing it now: give me about half a minute, and the plan will appear in the Academy."; }
    // Something to learn goes to the Tutor room (unless it's a studio command
    // like "show the gestures").
    const show = tutorRequest(request);
    if (show && !parseCommand(request)) { askTutor(show); return app.tutor() ? "Right away, sir." : "Let me show you, sir."; }
    const nav = navCommand(request);
    // In the Tutor room, everything that isn't a way out goes to the tutor.
    if (app.tutor() && !nav) { askTutor(request); return "Right away, sir."; }
    if (nav === "tutor") { app.openTutor(); return "Opening the Tutor room. Ask me anything, sir."; }
    const action = nav ? null : parseCommand(request);
    if (nav === "studio") { const was = app.view(); app.openStudio(); return was === "studio" ? "We're already in the studio, sir." : "Opening the studio."; }
    if (nav === "academy") { app.openAcademy(); return "Opening the Robotics Academy."; }
    if (nav === "sim") { app.openAcademy("sim"); return "Opening the robot simulator."; }
    if (nav === "home") { app.goHome(); return "Back to the home screen."; }
    if (nav === "gym") { setTimeout(() => { location.href = "gym/"; }, 1200); return "Opening CaliCoach. Get the whole body in the picture, sir."; }
    if (action) return action(app.view() === "studio" ? app.studio() : await app.openStudio());
    return null;
  }

  // `spoken`: he said it (so Yaver listens for his reply afterwards); typed
  // requests never switch the microphone on.
  async function handle(request, spoken = false) {
    request = request.trim();
    if (!request) return;
    if (liveOn()) { talkLive(request); return; }
    // A new request replaces whatever Yaver was still saying or thinking.
    const my = ++turn;
    speaker.stop();
    if (interimLine) { interimLine.remove(); interimLine = null; }
    addLine("msg-you", request);

    const done = await studioCommand(request);
    if (done) {
      busy = false;
      addLine("msg-yaver", done);
      history.push({ role: "user", content: request }, { role: "assistant", content: done });
      saveHistory(history);
      refreshLook();
      answer(speaker.say(done), my, spoken);
      return;
    }

    busy = true;
    refreshLook();
    const line = addLine("msg-yaver", "…");
    const voice = sentenceSpeaker();
    let reply = "";
    const messages = [
      { role: "system", content: `${PERSONA}\nIt is now ${new Date().toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}. ${where()}` },
      ...history.slice(-HISTORY_TURNS),
      { role: "user", content: request },
    ];
    try {
      for await (const piece of timed(brain.reply(messages))) {
        if (my !== turn) return; // he asked something else meanwhile
        reply += piece;
        line.textContent = reply;
        el.log.scrollTop = el.log.scrollHeight;
        voice.push(piece);
      }
      reply = reply.trim() || "I'm afraid I have nothing to say to that, sir.";
      line.textContent = reply;
      history.push({ role: "user", content: request }, { role: "assistant", content: reply });
      saveHistory(history);
    } catch (err) {
      if (my !== turn) return;
      console.warn(err);
      // Keep what was already said; otherwise say what went wrong.
      if (!reply.trim()) {
        reply = err.message || "Something went wrong in my head, sir.";
        line.textContent = reply;
        line.classList.add("error");
        voice.push(reply);
      }
    }
    if (my !== turn) return;
    busy = false;
    refreshLook();
    answer(voice.flush(), my, spoken);
  }

  // ---- Gemini Live -------------------------------------------------------------

  let liveKey = "";
  let liveVoice = "Charon";
  let livePausedUntil = 0;
  let live = null;      // the current LiveSession
  let liveLines = { you: null, yaver: null };
  const liveOn = () => voiceOn && Boolean(liveKey) && Date.now() > livePausedUntil;

  function liveSystem() {
    const now = new Date().toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    const recent = history.slice(-8).map((m) => `${m.role === "user" ? "Mustafa" : "Yaver"}: ${m.content}`).join("\n");
    return `${LIVE_PERSONA}\nIt is now ${now}. ${where()}${recent ? `\nYour last exchange:\n${recent}` : ""}`;
  }

  // Grows the transcript line for whoever is talking.
  function liveLine(who, text) {
    const other = who === "you" ? "yaver" : "you";
    if (liveLines[other]) { remember(other, liveLines[other].textContent); liveLines[other] = null; }
    liveLines[who] ??= addLine(who === "you" ? "msg-you" : "msg-yaver");
    liveLines[who].textContent += text;
    el.log.scrollTop = el.log.scrollHeight;
  }
  function remember(who, text) {
    text = text.trim();
    if (!text) return;
    history.push({ role: who === "you" ? "user" : "assistant", content: text });
    saveHistory(history);
  }

  // Starts a conversation (or adds to the one going on). `text` is what he
  // already said to wake Yaver, if anything.
  async function talkLive(text = "") {
    speaker.stop();
    if (interimLine) { interimLine.remove(); interimLine = null; }
    if (live && !live.closed) {
      if (text) { liveLine("you", text); live.sendText(text); }
      return;
    }
    listener.pause(true); // the conversation uses the microphone itself
    const session = new LiveSession({
      key: liveKey,
      voice: liveVoice,
      system: liveSystem(),
      tools: {
        declarations: LIVE_TOOLS,
        run: async (name, args) => {
          if (name === "describe_scene") return describeScene(app.studio()?.editor ?? null) || "The studio is empty.";
          if (name === "design_project") { startProject(String(args.project || "")); return "The project tutor is designing it now; the plan appears on screen in about half a minute."; }
          if (name === "tutor") { askTutor(String(args.question || "")); return "The tutor is drawing it on the board now. Say only a few words meanwhile; you'll be told what it shows."; }
          return (await studioCommand(String(args.command || ""))) ?? "That isn't a studio command I know. Try: add, delete, clear, bigger, smaller, paint, turn, zoom.";
        },
      },
    });
    live = session;
    if (text) { liveLine("you", text); session.sendText(text); }
    session.addEventListener("open", () => { hintNote = ""; setLook("listening"); });
    session.addEventListener("speaking", () => setLook("speaking"));
    session.addEventListener("quiet", () => { if (live === session) setLook("listening"); });
    session.addEventListener("heard", (e) => liveLine("you", e.detail));
    session.addEventListener("said", (e) => liveLine("yaver", e.detail));
    session.addEventListener("turn", () => {
      for (const who of ["you", "yaver"]) if (liveLines[who]) { remember(who, liveLines[who].textContent); liveLines[who] = null; }
    });
    session.addEventListener("close", (e) => {
      if (live !== session) return;
      live = null;
      for (const who of ["you", "yaver"]) if (liveLines[who]) { remember(who, liveLines[who].textContent); liveLines[who] = null; }
      if (e.detail && e.detail !== "idle" && e.detail !== "stopped") note(`Gemini Live: ${e.detail}`);
      listener.setMode("wake"); // without "Always listen", the mic goes off
      listener.pause(false);
      setLook("idle");
    });
    setLook("thinking");
    try {
      await session.start();
    } catch (err) {
      if (live !== session) return;
      console.warn("Gemini Live failed", err);
      session.close("stopped");
      const msg = String(err.message || err);
      if (/api key/i.test(msg)) {
        // Refused key: offer the key box again (Mark One's own key is left alone).
        forgetKey();
        liveKey = "";
        el.keyLink.hidden = false;
        note("Google refused the Gemini key. Click \"Add free Gemini key\" and paste it again.");
      } else {
        note(/permission|denied|notallowed/i.test(msg)
          ? "Microphone blocked: allow it in the address bar."
          : `Gemini Live isn't available right now (${msg}), using my other brains for a while.`);
      }
      livePausedUntil = Date.now() + LIVE_PAUSE_MS;
      if (text) handle(text, true);
    }
  }

  // A conversation nobody is talking in ends by itself (it uses free quota).
  setInterval(() => {
    if (live && !live.closed && live.ready && live.idleSeconds > LIVE_IDLE_S) live.close("idle");
  }, 1000);

  // ---- Listening ---------------------------------------------------------------

  listener.addEventListener("mode", () => {
    if (live) return;
    // "Yaver…": start the live conversation right away; it hears the rest.
    if (listener.mode === "command" && liveOn()) { talkLive(); return; }
    if (listener.mode === "command") speaker.stop(); // talking over Yaver interrupts it
    refreshLook();
  });
  listener.addEventListener("interim", (e) => {
    if (!e.detail) return;
    interimLine ??= addLine("msg-you interim");
    interimLine.textContent = e.detail;
  });
  listener.addEventListener("utterance", (e) => handle(e.detail, true));
  listener.addEventListener("blocked", () => {
    note("Microphone blocked: allow it in the address bar, or type below.");
    listener.setMode("wake");
  });

  // Pause the microphone while Yaver speaks, so it doesn't hear itself.
  speaker.addEventListener("start", () => { listener.pause(true); refreshLook(); });
  speaker.addEventListener("end", () => { if (!live) { listener.pause(false); refreshLook(); } });

  // ---- Voice status ------------------------------------------------------------

  function showVoice(pct) {
    el.voice.textContent = speaker.natural ? `Voice: ${speaker.voiceName}`
      : speaker.loading ? `Voice: downloading once${pct == null ? "…" : ` ${pct}%`} (text replies until then)`
      : "Voice: built-in (the natural voice couldn't load)";
  }
  speaker.addEventListener("progress", (e) => { if (speaker.loading) showVoice(e.detail); });
  speaker.addEventListener("failed", () => { showVoice(); showTextMode(); });
  showVoice();
  showTextMode();
  // The voice may not be ready when the greeting comes: say hello once it is.
  let voiced = false;
  let greetedAloud = false;
  speaker.addEventListener("ready", () => {
    showVoice();
    showTextMode();
    if (voiced) return;
    voiced = true;
    if (!greetedAloud && !speaker.speaking && !live) speaker.say(hello);
  });
  // With a Gemini key: Gemini Live for conversations and Google's voice for
  // the rest. Without: Kokoro on this computer, and the key box.
  geminiSettings().then(({ geminiKey, ttsVoice }) => {
    liveVoice = ttsVoice || "Charon";
    el.keyLink.hidden = Boolean(geminiKey);
    if (geminiKey) {
      liveKey = geminiKey;
      speaker.useGemini(geminiKey, liveVoice);
      el.voice.textContent = `Voice: Gemini Live "${liveVoice}"`;
    } else {
      speaker.loadKokoro();
    }
  });

  // ---- Gemini key, pasted once -------------------------------------------------

  el.keyLink.addEventListener("click", () => { el.keyBox.hidden = false; el.keyInput.focus(); });
  el.keyCancel.addEventListener("click", () => { el.keyBox.hidden = true; });
  el.keyForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    el.keyError.textContent = "Checking…";
    try {
      await saveKey(el.keyInput.value);
      el.keyError.textContent = "Saved. Restarting…";
      setTimeout(() => location.reload(), 400);
    } catch (err) {
      el.keyError.textContent = err.message;
    }
  });

  // Sound may only start after a click or key press.
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, () => speaker.unlock(), { capture: true });

  // The Voice switch. Off: the microphone is released and Yaver stays silent
  // (typing still works, with written answers). On (the usual): Yaver speaks
  // its replies, and the microphone is on only while he talks to it.
  // "Always listen" (off unless he turns it on) keeps the microphone on,
  // waiting for "Yaver".
  switchButton(document.getElementById("switch-voice"), "voice");
  const wakeSwitch = document.getElementById("switch-wake");
  if (wakeSwitch) switchButton(wakeSwitch, "wake");
  switchButton(document.getElementById("switch-hands"), "hands");
  function showVoiceSwitch() {
    el.root.dataset.voice = voiceOn ? "on" : "off"; // whether the mic may be used
    el.root.dataset.wake = voiceOn && wakeOn ? "on" : "off"; // whether it's always on
    el.input.placeholder = !voiceOn ? "Voice is off: type here"
      : wakeOn ? 'Say "Yaver…", press Space, or type' : "Click the core to talk, or type";
    el.orb.title = !voiceOn ? "Voice is off: click to turn it on"
      : wakeOn ? 'Talk to Yaver (or say "Yaver", or press Space)' : "Talk to Yaver (or press Space)";
    showTextMode();
    showHint();
  }
  // Starts or stops the microphone to match the switches.
  function applyListening() {
    if (voiceOn && wakeOn) listener.setAlways(true);
    else if (listener.always || !voiceOn) {
      listener.setAlways(false);
      if (!voiceOn) listener.stop();
      listener.setMode("wake");
    }
  }
  onSwitch("voice", (on) => {
    voiceOn = on;
    speaker.muted = !on;
    if (!on) {
      live?.close("stopped");
      speaker.stop();
      setLook("idle");
    }
    applyListening();
    showVoiceSwitch();
  });
  onSwitch("wake", (on) => {
    wakeOn = on;
    hintNote = "";
    if (on && !voiceOn) { setOn("voice", true); return; } // the voice switch applies both
    applyListening();
    showVoiceSwitch();
  });
  showVoiceSwitch();

  // One click (or Space) is one conversation; a second click ends it.
  function talkNow() {
    hintNote = "";
    if (liveOn()) talkLive();
    else listener.listenNow();
    showHint();
  }
  function stopTalking() {
    live?.close("stopped");
    speaker.stop();
    turn++; // no follow-up listening for an answer still coming
    listener.cancel();
    refreshLook();
  }
  el.stop?.addEventListener("click", stopTalking);

  el.orb.addEventListener("click", () => {
    if (!voiceOn) { setOn("voice", true); return; }
    if (live) { live.close("stopped"); return; } // ends the conversation
    if (speaker.speaking) { speaker.stop(); return; }
    if (listener.mode === "command") { stopTalking(); return; }
    talkNow();
  });
  el.form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = el.input.value;
    el.input.value = "";
    handle(text);
  });

  // Space to talk (when not typing); Space again stops.
  window.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.repeat || e.target === el.input || e.target === el.keyInput || e.target.closest?.("input, textarea")) return;
    e.preventDefault();
    if (!voiceOn) return;
    if (live || listener.mode === "command") { stopTalking(); return; }
    talkNow();
  });

  // ---- Start -----------------------------------------------------------------

  // The microphone stays off until he talks, unless "Always listen" is on.
  applyListening();
  showHint();
  brain.init();

  addLine("msg-yaver", hello);
  setLook("idle");
  // Chrome only lets a page speak after a click or key press; if the greeting
  // is refused, the speaker says it on the first one.
  greetedAloud = !speaker.loading;
  speaker.say(hello);

  return { brain, listener, speaker, handle, announce };
}
