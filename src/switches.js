// On/off switches, remembered in this browser:
//  - "voice": Yaver speaks its replies, and you can talk to it by clicking the
//    core or pressing Space (one turn at a time, the mic stops by itself). On
//    unless turned off.
//  - "wake": always listen for "Yaver" (the microphone stays on). Off unless
//    turned on: a new key, so the old always-on default never turns it on.
//  - "hands": the camera that follows your hands in the studio. On unless
//    turned off.
const KEYS = { voice: "yaver-voice-on", wake: "yaver-wake-on", hands: "yaver-hands-on" };
const DEFAULT_ON = { voice: true, wake: false, hands: true };

export function isOn(name) {
  try {
    const v = localStorage.getItem(KEYS[name]);
    return v === null ? DEFAULT_ON[name] : v !== "0";
  } catch { return DEFAULT_ON[name]; }
}

export function setOn(name, on) {
  try { localStorage.setItem(KEYS[name], on ? "1" : "0"); } catch {}
  window.dispatchEvent(new CustomEvent("yaver-switch", { detail: { name, on } }));
}

// Calls fn(on) whenever that switch is flipped.
export function onSwitch(name, fn) {
  window.addEventListener("yaver-switch", (e) => { if (e.detail.name === name) fn(e.detail.on); });
}

// Wires up a switch button: shows its state and flips it on click.
export function switchButton(button, name) {
  const show = (on) => {
    button.setAttribute("aria-pressed", String(on));
    button.querySelector("b").textContent = on ? "On" : "Off";
  };
  show(isOn(name));
  onSwitch(name, show);
  button.addEventListener("click", () => setOn(name, !isOn(name)));
}
