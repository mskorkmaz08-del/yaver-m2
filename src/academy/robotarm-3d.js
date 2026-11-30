// The robot arm built in 3D on a real breadboard, from the kit's own part
// models: a stepper turns the base, one servo lifts the shoulder, one bends
// the elbow (or works a gripper); a joystick and a knob drive them. Every
// wire end carries the name of the pin it goes to. Played by the project
// player (project.js), like Mini Yaver's build.
import { KINDS } from "./project-parts.js?v=28";

const SKETCH = "https://github.com/mskorkmaz08-del/yaver-m2/blob/main/robot-arm/RobotArm3/RobotArm3.ino";

// parts: [id, type, label, value, why, tag]. The tag is the short name on
// the pin labels.
const PARTS = [
  ["BB", "breadboard", "Breadboard", "", "Its + and − rails share 5V and GND with every part.", "BB"],
  ["STEP", "stepper", "28BYJ-48 stepper + ULN2003 board (the base)", "", "Turns the whole arm around, in 4096 tiny half-steps a turn. Its gears make it strong and hold it still.", "BASE"],
  ["S1", "servo", "Servo 1 (the shoulder)", "", "Sits on the stepper's shaft and lifts the arm up and down.", "SHOULDER"],
  ["S2", "servo", "Servo 2 (the elbow or gripper)", "", "At the end of the first arm piece: bends the second piece, or opens and closes a gripper.", "ELBOW"],
  ["JOY", "joystick", "Joystick (base and shoulder)", "", "Left/right turns the base, up/down lifts the shoulder; press it to remember a position.", "JOY"],
  ["KNOB", "potentiometer", "10K knob (the elbow)", "10k", "The elbow follows wherever you turn it.", "KNOB"],
];

// The build steps: [from, to, colour, why].
const BUILD = [
  { title: "Power rails", parts: ["BB"],
    text: "Uno **5V → + rail** (red), **GND → − rail** (black). Every \"+\" and \"−\" after this means these rails. (Later, with everything moving, power the rails from 4 AA batteries or a 5V module instead, and keep a wire from its − to the Uno's GND.)",
    wires: [["BOARD.5V", "BB.+", "red", ""], ["BOARD.GND", "BB.-", "black", ""]] },
  { title: "The base: stepper", parts: ["STEP"],
    text: "The stepper's white plug goes into the ULN2003 board. Then **IN1 → D8**, **IN2 → D9**, **IN3 → D10**, **IN4 → D11**, the board's **+ → +** and **− → −**. The Uno switches the four coils in turn, and each switch is half a step.",
    wires: [["STEP.IN1", "BOARD.D8", "orange", "Coil 1."], ["STEP.IN2", "BOARD.D9", "yellow", "Coil 2."], ["STEP.IN3", "BOARD.D10", "green", "Coil 3."], ["STEP.IN4", "BOARD.D11", "blue", "Coil 4."],
      ["STEP.+", "BB.+", "red", "The motor's power: the most hungry part."], ["STEP.-", "BB.-", "black", ""]] },
  { title: "The shoulder: servo 1", parts: ["S1"],
    text: "**Orange → D5**, **red → +**, **brown → −**. The Servo library sends it an angle 50 times a second, and it turns there and holds.",
    wires: [["S1.SIG", "BOARD.D5", "orange", "The angle."], ["S1.V+", "BB.+", "red", ""], ["S1.GND", "BB.-", "black", ""]] },
  { title: "The elbow: servo 2", parts: ["S2"],
    text: "The same three wires: **orange → D6**, **red → +**, **brown → −**. As a gripper, fix one flat stick to its body and another to its horn.",
    wires: [["S2.SIG", "BOARD.D6", "orange", "The angle."], ["S2.V+", "BB.+", "red", ""], ["S2.GND", "BB.-", "black", ""]] },
  { title: "The joystick", parts: ["JOY"],
    text: "**VRx → A0** (left/right), **VRy → A1** (up/down), **SW → D2** (the press), **+5V → +**, **GND → −**. Each axis is two knobs inside: the middle reads about 512, pushed all the way 0 or 1023.",
    wires: [["JOY.VRx", "BOARD.A0", "purple", "Left / right: the base."], ["JOY.VRy", "BOARD.A1", "white", "Up / down: the shoulder."], ["JOY.SW", "BOARD.D2", "grey", "Pressed = LOW."],
      ["JOY.+5V", "BB.+", "red", ""], ["JOY.GND", "BB.-", "black", ""]] },
  { title: "The elbow knob", parts: ["KNOB"],
    text: "The 10K knob: its outer legs to **+** and **−**, the middle leg (**W**) to **A2**. Turning it slides the middle leg from 0 V to 5 V, and the elbow follows.",
    wires: [["KNOB.1", "BB.-", "black", ""], ["KNOB.2", "BB.+", "red", ""], ["KNOB.W", "BOARD.A2", "yellow", "The elbow's position."]] },
];

// The top of the real sketch: the pins the code uses. Each step lights the
// lines for its pins.
const PIN_MAP = `const uint8_t STEP_PINS[4] = {8, 9, 10, 11};  // ULN2003 IN1..IN4 (the base)
const uint8_t PIN_SHOULDER = 5;   // servo 1, orange wire
const uint8_t PIN_ELBOW = 6;      // servo 2, orange wire
const uint8_t PIN_X = A0;         // joystick VRx: turn the base
const uint8_t PIN_Y = A1;         // joystick VRy: lift the shoulder
const uint8_t PIN_KNOB = A2;      // the knob's middle leg: the elbow
const uint8_t PIN_BUTTON = 2;     // joystick SW: remember / play back`;

const STEP_LINES = [[], ["STEP_PINS"], ["PIN_SHOULDER"], ["PIN_ELBOW"], ["PIN_X", "PIN_Y", "PIN_BUTTON"], ["PIN_KNOB"]];

let cached = null;
export function armPlan() {
  if (cached) return cached;
  const types = new Map(PARTS.map(([id, type]) => [id, type]));
  const end = (s) => {
    const i = s.indexOf(".");
    const part = s.slice(0, i), pin = s.slice(i + 1);
    if (part !== "BOARD" && !(KINDS[types.get(part)] ?? []).includes(pin)) throw new Error(`Robot arm: no pin ${s}`);
    return { part, pin };
  };
  const codeLines = PIN_MAP.split("\n");
  const wires = [];
  const steps = BUILD.map((b, k) => ({
    title: b.title, text: b.text, parts: b.parts, code_lines: [],
    wires: b.wires.map(([from, to, color, why]) => { wires.push({ from: end(from), to: end(to), color, why }); return wires.length - 1; }),
    pinLines: STEP_LINES[k].flatMap((h) => codeLines.flatMap((l, i) => (l.includes(h) ? [i + 1] : []))),
  }));
  cached = {
    title: "Robot arm in 3D",
    summary: "A 3-joint robot arm from your kit: the **stepper** turns the base, **servo 1** lifts the shoulder, **servo 2** bends the elbow (or works a gripper). The **joystick** drives the base and shoulder, the **knob** the elbow, and pressing the joystick remembers positions to play back. **Every wire end is labelled with its pin.** Step through the build; click any part to see what it's for, and drag to turn the view.",
    board: "uno",
    parts: PARTS.map(([id, type, label, value, why, tag]) => ({ id, type, label, value, why, tag, pins: KINDS[type] })),
    wires, steps, stages: [], tips: [], warnings: ["The stepper and two servos together need more than USB gives: if the Uno restarts or the servos shake, power the + rail from 4 AA batteries or a 5V module (its − to the Uno's GND)."],
    code: PIN_MAP,
    mini: {
      name: "Robot arm",
      home: "robot-arm",
      next: "menu",
      nextLabel: "Academy ▶",
      done: `<p>All six parts wired. Each wire runs on its own path, up from its plug, along, and straight down, so no two touch. Turn the view to follow any wire: each end is labelled.</p>
        <h4>Put the arm together</h4><ol><li>Fix the stepper to something heavy, shaft up.</li><li>Fix servo 1 lying on its side on the stepper's shaft (a horn and some hot glue or tape).</li><li>A first arm piece (a ruler or stiff cardboard) on servo 1's horn, servo 2 at its far end, a second piece on servo 2's horn.</li></ol>
        <h4>The code</h4><p><a class="ac-btn" href="${SKETCH}" target="_blank" rel="noopener">RobotArm3.ino</a> Open it in the Arduino IDE and upload. Push the joystick to move, turn the knob for the elbow; <b>press</b> the joystick to remember a position, <b>hold 1 s</b> to play them back, <b>hold 3 s</b> to forget them.</p>
        <p class="tip">The Serial Monitor (115200) shows the base, shoulder and elbow angles live: use them to set the limits at the top of the sketch.</p>`,
    },
    pinTags: true,
  };
  return cached;
}
