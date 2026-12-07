// Yaver's hologram: a turning sphere of points. It is drawn in three places:
//  - home: big, around his (invisible) orb button, on a full-screen canvas;
//  - every other screen: small, inside the orb button in the corner;
//  - the Tutor room's empty board: above "What shall we learn today?".
// It follows the mouse and shows what Yaver is doing: slow and blue when
// idle, green and open while listening, swirling while thinking, rippling
// while speaking, grey when his voice is off. Nothing is drawn while hidden.

const big = document.getElementById("holo-cloud");
const yaver = document.getElementById("yaver");
const orb = document.getElementById("yaver-orb");

const COLOURS = {
  idle: [127, 231, 255],
  listening: [90, 255, 190],
  thinking: [180, 200, 255],
  speaking: [150, 240, 255],
  off: [120, 140, 160],
};

function spherePoints(n) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = i * 2.39996;
    pts.push([Math.cos(t) * r, y, Math.sin(t) * r]);
  }
  return pts;
}
const POINTS = { big: spherePoints(1600), mid: spherePoints(1100), small: spherePoints(420) };

// One shared mood, eased every frame.
const mood = { col: [...COLOURS.idle], swirl: 0, open: 0, talk: 0, hover: 0, yaw: 0, pitch: 0, mx: 0, my: 0 };
let hoverTarget = 0;
const still = matchMedia("(prefers-reduced-motion: reduce)");
const ease = (a, b, k) => a + (b - a) * k;

addEventListener("pointermove", (e) => {
  mood.mx = e.clientX / innerWidth - 0.5;
  mood.my = e.clientY / innerHeight - 0.5;
});
orb?.addEventListener("pointerenter", () => (hoverTarget = 1));
orb?.addEventListener("pointerleave", () => (hoverTarget = 0));

function fit(canvas, w, h) {
  const k = Math.min(devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(h * k)) {
    canvas.width = Math.round(w * k);
    canvas.height = Math.round(h * k);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(k, 0, 0, k, 0, 0);
  return ctx;
}

// Draws one sphere centred at (ox, oy) with radius R.
function sphere(ctx, pts, ox, oy, R, t, opts = {}) {
  const motion = still.matches ? 0 : 1;
  const a = mood.yaw + mood.mx * 1.1 * motion;
  const cy = Math.cos(a), sy = Math.sin(a), cx = Math.cos(mood.pitch), sx = Math.sin(mood.pitch);
  const [r, g, b] = mood.col.map(Math.round);
  const dot = opts.dot ?? 1.5;
  const project = (px, py, pz) => {
    const X = px * cy - pz * sy;
    const Z1 = px * sy + pz * cy;
    const Y = py * cx - Z1 * sx;
    const Z = py * sx + Z1 * cx;
    const s = 2.6 / (2.6 + Z);
    return [ox + X * R * s, oy + Y * R * s, Z, s];
  };
  ctx.globalCompositeOperation = "lighter";
  for (const p of pts) {
    let [px, py, pz] = p;
    let f = 1 + Math.sin(py * 6 + t * 2.5) * 0.02 * motion;
    f += mood.swirl * Math.sin(px * 9 + t * 8) * 0.07 * motion;
    f += mood.talk * Math.max(0, Math.sin(py * 10 - t * 12)) * 0.09 * motion;
    const [X, Y, Z, s] = project(px * f, py * f, pz * f);
    const alpha = (0.16 + (1 - (Z + 1) / 2) * 0.72) * (0.85 + mood.hover * 0.3);
    ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
    ctx.fillRect(X, Y, dot * s, dot * s);
  }
  if (opts.ring !== false) {
    ctx.strokeStyle = `rgba(${r},${g},${b},${0.45 + mood.talk * 0.3})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 180; i++) {
      const q = (i / 180) * Math.PI * 2;
      const wobble = Math.sin(i / 7 + t * 1.6) * 0.02 * motion;
      const [X, Y] = project(Math.cos(q) * 1.32, wobble, Math.sin(q) * 1.32);
      if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
    }
    ctx.stroke();
  }
  const heart = R * (0.42 + mood.talk * Math.max(0, Math.sin(t * 14)) * 0.08);
  const glow = ctx.createRadialGradient(ox, oy, 0, ox, oy, heart);
  glow.addColorStop(0, `rgba(255,255,255,${0.6 + mood.swirl * 0.3 + mood.hover * 0.2})`);
  glow.addColorStop(0.3, `rgba(${r},${g},${b},0.38)`);
  glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(ox, oy, heart, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
}

// The small one lives inside the orb button.
let small = null;
if (orb) {
  small = document.createElement("canvas");
  small.className = "orb-holo";
  small.setAttribute("aria-hidden", "true");
  orb.prepend(small);
}

// The Tutor's one is added to its empty board once the room exists.
let tutorCanvas = null;
function tutorSpot() {
  if (!tutorCanvas || !tutorCanvas.isConnected) {
    const host = document.querySelector("#tutor .tu-empty-in");
    if (!host) return null;
    tutorCanvas = document.createElement("canvas");
    tutorCanvas.className = "tu-holo";
    tutorCanvas.setAttribute("aria-hidden", "true");
    host.prepend(tutorCanvas);
  }
  return tutorCanvas.getClientRects().length ? tutorCanvas : null;
}

function frame(ms) {
  requestAnimationFrame(frame);
  if (document.hidden || !yaver) return;
  const view = document.body.dataset.view;
  const state = yaver.dataset.state || "idle";
  const off = yaver.dataset.voice === "off";
  const target = COLOURS[off ? "off" : state] || COLOURS.idle;
  for (let i = 0; i < 3; i++) mood.col[i] = ease(mood.col[i], target[i], 0.06);
  mood.swirl = ease(mood.swirl, state === "thinking" ? 1 : 0, 0.05);
  mood.open = ease(mood.open, state === "listening" ? 1 : 0, 0.06);
  mood.talk = ease(mood.talk, state === "speaking" ? 1 : 0, 0.08);
  mood.hover = ease(mood.hover, hoverTarget, 0.1);
  const motion = still.matches ? 0 : 1;
  mood.yaw += (0.0025 + mood.swirl * 0.03) * motion;
  mood.pitch = ease(mood.pitch, mood.my * 0.7 * motion, 0.05);
  const t = ms / 1000;

  if (view === "home" && big && orb) {
    const ctx = fit(big, innerWidth, innerHeight);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    const box = orb.getBoundingClientRect();
    sphere(ctx, POINTS.big, box.left + box.width / 2, box.top + box.height / 2, box.width * 0.78 * (1 + mood.open * 0.08), t);
  } else if (small) {
    const size = small.clientWidth;
    if (size) {
      const ctx = fit(small, size, size);
      ctx.clearRect(0, 0, size, size);
      sphere(ctx, POINTS.small, size / 2, size / 2, size * 0.27 * (1 + mood.open * 0.08), t, { dot: 1.3 });
    }
  }

  if (view === "tutor") {
    const c = tutorSpot();
    if (c) {
      const w = c.clientWidth, h = c.clientHeight;
      const ctx = fit(c, w, h);
      ctx.clearRect(0, 0, w, h);
      sphere(ctx, POINTS.mid, w / 2, h / 2, h * 0.3, t);
    }
  }
}
requestAnimationFrame(frame);
