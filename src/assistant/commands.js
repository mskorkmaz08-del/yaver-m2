// Voice commands for the 3D studio, handled right away without asking the
// language model: "add two red cubes", "delete it", "make it bigger",
// "paint it green", "zoom in", "clear everything". Returns what Yaver should
// say, or null when the sentence isn't a studio command.

export const COLOR_NAMES = {
  red: "#ff6b6b", blue: "#4cc9ff", "light blue": "#8fe3ff", "dark blue": "#2f6bff", navy: "#1d3b8f",
  yellow: "#ffd166", gold: "#f5c542", orange: "#ff9f43", green: "#06d6a0", lime: "#a3e635",
  purple: "#c77dff", violet: "#9b5de5", pink: "#ff8fab", white: "#f1f1f1", black: "#2b2f36",
  grey: "#9aa5b1", gray: "#9aa5b1", silver: "#c0c7d1", brown: "#a0522d", cyan: "#22d3ee", teal: "#14b8a6",
};

const NUMBERS = { a: 1, an: 1, one: 1, another: 1, two: 2, three: 3, four: 4, five: 5, six: 6, couple: 2, few: 3 };

// Spoken names for each shape, plus plurals and near-misses.
const SHAPE_WORDS = {
  cube: ["cube", "cubes", "box", "boxes", "block", "blocks"],
  sphere: ["sphere", "spheres", "ball", "balls", "orb", "orbs"],
  cylinder: ["cylinder", "cylinders", "tube", "tubes", "can", "cans"],
  cone: ["cone", "cones"],
  torus: ["torus", "tori", "donut", "donuts", "doughnut", "doughnuts", "ring", "rings"],
  pyramid: ["pyramid", "pyramids"],
  capsule: ["capsule", "capsules", "pill", "pills"],
  gem: ["gem", "gems", "crystal", "crystals"],
  diamond: ["diamond", "diamonds"],
  knot: ["knot", "knots"],
};

function findShape(text) {
  for (const [shape, words] of Object.entries(SHAPE_WORDS)) {
    if (words.some((w) => new RegExp(`\\b${w}\\b`).test(text))) return shape;
  }
  return null;
}

function findColor(text) {
  // Longest names first, so "light blue" wins over "blue".
  const names = Object.keys(COLOR_NAMES).sort((a, b) => b.length - a.length);
  const name = names.find((n) => new RegExp(`\\b${n}\\b`).test(text));
  return name ? { name, hex: COLOR_NAMES[name] } : null;
}

function findCount(text) {
  const m = text.match(/\b(\d+|a|an|one|another|two|three|four|five|six|couple|few)\b/);
  if (!m) return 1;
  const n = /\d/.test(m[1]) ? Number(m[1]) : NUMBERS[m[1]];
  return Math.min(Math.max(n || 1, 1), 12);
}

const plural = (n, shape) => (n === 1 ? `a ${shape}` : `${n} ${shape === "torus" ? "tori" : shape + "s"}`);

// "I want to make a piano from an Arduino": a project for the Academy's
// project tutor. Returns what to build, or null.
const HARDWARE = /\b(arduino|esp ?32|circuit|electronics?|breadboard|sensor|leds?|buzzer|servo|motor|robot|gadget|project|microcontroller|button|piano|alarm|light|lamp|thermometer|radar|clock)\b/;
export function projectRequest(raw) {
  const text = raw.toLowerCase().trim();
  const m = text.match(/\b(?:i (?:want|would like|wanna|'d like) to|i'?m going to|help me|let'?s|can you help me|how (?:do|can|could|would) i|teach me (?:how )?to|show me how to|plan|design)\s+(?:make|build|create|do)\s+(.+)/)
    || text.match(/\b(?:make|build|design) (?:me )?(an? .+?\b(?:with|from|using|on) (?:an? )?(?:arduino|esp ?32).*)/)
    || text.match(/\bnew project:?\s+(.+)/);
  if (!m || !HARDWARE.test(text)) return null;
  return m[1].replace(/[.?!]+$/, "").trim() || null;
}

// "Show me how a servo works", "explain gears", "how does a robot see?":
// something to learn, for the Tutor room. Returns the question, or null.
const APP_WORDS = /\b(studio|editor|academy|course|lessons?|simulator|gym|calicoach|workout|gestures|hand controls|help|home screen|tutor|scene)\b/;
export function tutorRequest(raw) {
  const text = raw.toLowerCase().trim().replace(/^(hey |ok |okay )?(yaver|yawer)[,!.]?\s*/, "");
  if (APP_WORDS.test(text)) return null;
  const m = /^(?:can you |could you |please )*(show me|draw|visuali[sz]e|illustrate|diagram|sketch|explain|teach me about|tell me about|how (?:does|do|did) (?!you\b|i\b)|what(?:'s| is) inside|what does .+ look like|why (?:does|do) (?!you\b))/.exec(text);
  if (!m) return null;
  return raw.trim().replace(/^(hey |ok |okay )?(yaver|yawer)[,!.]?\s*/i, "").replace(/[.!]+$/, "") || null;
}

// Opening and leaving the 3D studio.
export function navCommand(raw) {
  const text = raw.toLowerCase();
  if (/\b(open|start|launch|enter|show|go to|take me to|switch to|begin)\b.*\b(tutor|tutor room|classroom|whiteboard)\b/.test(text)) return "tutor";
  // The Robotics Academy first, so "the robotics lab" isn't taken for the studio.
  if (/\b(open|start|launch|show|go to|take me to|switch to|run|begin)\b.*\b(simulator|robot builder)\b|\blet'?s build (a|my|the|our) robot\b/.test(text)) return "sim";
  if (/\b(open|start|launch|enter|show|go to|take me to|switch to|begin|continue)\b.*\b(academy|course|lessons?|robotics|tutorials?|arduino|esp32|electronics)\b|\bteach me\b/.test(text)) return "academy";
  if (/\b(open|start|launch|enter|show|go to|take me to|switch to)\b.*\b(gym|calicoach|cali coach|coach|workout|training|calisthenics)\b|\blet'?s (train|work out|workout)\b/.test(text)) return "gym";
  if (/\b(open|start|launch|enter|show|go to|take me to|switch to)\b.*\b(studio|editor|3d|workshop|lab)\b|\blet'?s (build|create|make something)\b/.test(text)) return "studio";
  if (/\b(close|exit|leave|quit)\b.*\b(studio|editor|3d|academy|course|simulator|tutor|classroom)\b|\b(go|come) (back|home)\b|\bhome screen\b/.test(text)) return "home";
  return null;
}

// Works out which studio command a sentence is, without running it yet, so
// the studio can be opened first if it's closed. Returns a function that
// takes the studio ({ editor, addShape(shape, color, i, n), setHelpOpen(open) })
// and returns what Yaver should say, or null when it isn't a studio command.
export function parseCommand(raw) {
  const text = raw.toLowerCase().replace(/[.,!?]/g, " ").replace(/\s+/g, " ").trim();
  const shape = findShape(text);
  const color = findColor(text);
  const target = (editor) => editor.selected || editor.objects[editor.objects.length - 1] || null;

  // Add shapes.
  if (shape && /\b(add|create|make|spawn|put|place|give me|build|drop|i want|i need|new)\b/.test(text) &&
      !/\b(delete|remove|destroy|get rid)\b/.test(text)) {
    const n = findCount(text);
    return (studio) => {
      for (let i = 0; i < n; i++) studio.addShape(shape, color?.hex, i, n);
      return `${n === 1 ? "Here's" : "Here are"} ${plural(n, shape)}${color ? `, in ${color.name}` : ""}.`;
    };
  }

  // Delete.
  if (/\b(delete|remove|destroy|get rid of|trash|bin)\b/.test(text)) {
    if (/\b(everything|all|every|the scene|whole scene)\b/.test(text)) return clearAll;
    return ({ editor }) => {
      let obj = target(editor);
      if (shape) {
        const matches = editor.objects.filter((o) => o.userData.shape === shape);
        obj = matches.includes(editor.selected) ? editor.selected : matches[matches.length - 1];
      }
      if (!obj) return shape ? `There's no ${shape} to delete.` : "There's nothing to delete.";
      const name = obj.userData.shape;
      editor.remove(obj);
      return `${name[0].toUpperCase() + name.slice(1)} deleted.`;
    };
  }
  if (/\b(clear|reset|empty)\b.*\b(scene|everything|all)\b|^(clear|reset) (it|the scene)$/.test(text)) return clearAll;

  // Colour the selected (or newest) object.
  if (color && /\b(colou?r|paint|make|turn|change|set)\b/.test(text)) {
    return ({ editor }) => {
      const obj = target(editor);
      editor.setColor(color.hex, obj);
      return obj ? `Painted ${color.name}.` : `New shapes will be ${color.name}.`;
    };
  }

  // Size.
  const bigger = /\b(bigger|larger|grow|scale (it )?up|enlarge|increase)\b/.test(text);
  const smaller = /\b(smaller|shrink|scale (it )?down|reduce|tinier|decrease)\b/.test(text);
  if (bigger || smaller) {
    const much = /\b(much|lot|way|twice|double|half)\b/.test(text) ? 2 : 1.4;
    return ({ editor }) => {
      const obj = target(editor);
      if (!obj) return "There's nothing to resize.";
      editor.setScale(obj, obj.scale.x * (bigger ? much : 1 / much));
      return bigger ? "Bigger it is." : "Smaller it is.";
    };
  }

  // View.
  if (/\bzoom (in|closer)\b/.test(text)) return ({ editor }) => { editor.zoomBy(0.75); return "Zooming in."; };
  if (/\bzoom out\b/.test(text)) return ({ editor }) => { editor.zoomBy(1.33); return "Zooming out."; };
  if (/\b(rotate|turn|spin|orbit)\b.*\b(view|camera|scene)\b.*\bleft\b|\blook left\b/.test(text)) return ({ editor }) => { editor.orbitBy(-0.6, 0); return "Turning left."; };
  if (/\b(rotate|turn|spin|orbit)\b.*\b(view|camera|scene)\b.*\bright\b|\blook right\b/.test(text)) return ({ editor }) => { editor.orbitBy(0.6, 0); return "Turning right."; };

  // Help panel.
  if (/\b(show|open)\b.*\b(help|gestures|hand controls|tutorial)\b/.test(text)) return (studio) => { studio.setHelpOpen(true); return "Here are the hand controls."; };
  if (/\b(hide|close)\b.*\b(help|gestures|hand controls|tutorial)\b/.test(text)) return (studio) => { studio.setHelpOpen(false); return "Help closed."; };

  return null;
}

function clearAll({ editor }) {
  const n = editor.objects.length;
  for (const o of [...editor.objects]) editor.remove(o);
  return n ? "Scene cleared." : "The scene is already empty.";
}

// One line describing the scene, so the model can talk about it.
export function describeScene(editor) {
  if (!editor) return "The 3D studio is closed; he is on Yaver's home screen.";
  const counts = {};
  for (const o of editor.objects) counts[o.userData.shape] = (counts[o.userData.shape] || 0) + 1;
  const parts = Object.entries(counts).map(([s, n]) => plural(n, s));
  return parts.length ? `He is in the 3D studio. The scene has ${parts.join(", ")}.` : "He is in the 3D studio. The scene is empty.";
}
