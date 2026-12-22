// The home screen's Monolith display: the clock, the system status panel,
// the status line and Yaver's core (core.js). It only reads what the assistant already shows (its state, the
// Voice and Hand camera switches, the network), so it never changes how
// anything works.

import "./core.js?v=36";

const $ = (id) => document.getElementById(id);
const yaver = $("yaver");
const started = Date.now();

const CORE = { idle: "Standby", listening: "Listening", thinking: "Processing", speaking: "Speaking" };
const TICKER = { idle: "Standing by", listening: "Listening", thinking: "Processing request", speaking: "Responding" };

function row(name, text, level = "ok") {
  const el = document.querySelector(`[data-sys="${name}"]`);
  if (!el) return;
  el.dataset.level = level;
  el.querySelector("dd").textContent = text;
}

function pressed(id) {
  return $(id)?.getAttribute("aria-pressed") !== "false";
}

function update() {
  const state = yaver?.dataset.state || "idle";
  const voiceOn = yaver?.dataset.voice !== "off" && pressed("switch-voice");
  row("core", CORE[state] || state, state === "idle" ? "ok" : "live");
  // The mic is never always-on unless he turns on "Always listen".
  const always = voiceOn && yaver?.dataset.wake === "on";
  row("voice", !voiceOn ? "Off" : always ? "Always listening" : "Tap to talk", voiceOn ? "ok" : "off");
  const vision = pressed("switch-hands");
  row("vision", vision ? "On" : "Off", vision ? "ok" : "off");
  row("link", navigator.onLine ? "Online" : "Offline", navigator.onLine ? "ok" : "off");
  const ticker = $("home-ticker");
  if (ticker) {
    ticker.textContent = navigator.onLine || state !== "idle" ? TICKER[state] || state : "Offline mode";
    ticker.dataset.state = state;
  }
  document.body.dataset.core = state;
  const orb = $("yaver-orb");
  if (orb) orb.dataset.label = (voiceOn ? CORE[state] || state : "Voice off").toUpperCase();
}

const pad = (n) => String(n).padStart(2, "0");

function tick() {
  const now = new Date();
  const time = $("home-time");
  if (time) time.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const date = $("home-date");
  if (date) date.textContent = now.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }).toUpperCase();
  const up = Math.floor((Date.now() - started) / 1000);
  const h = Math.floor(up / 3600);
  row("uptime", `${h ? pad(h) + ":" : ""}${pad(Math.floor(up / 60) % 60)}:${pad(up % 60)}`);
}

if (yaver) new MutationObserver(update).observe(yaver, { attributes: true, attributeFilter: ["data-state", "data-voice", "data-wake"] });
for (const id of ["switch-voice", "switch-wake", "switch-hands"]) {
  const el = $(id);
  if (el) new MutationObserver(update).observe(el, { attributes: true, attributeFilter: ["aria-pressed"] });
}
window.addEventListener("online", update);
window.addEventListener("offline", update);
update();
tick();
setInterval(tick, 1000);
