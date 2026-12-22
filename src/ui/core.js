// Yaver's core: a black hole with a ring of light (an accretion disc) round
// it, drawn on canvas. It is drawn in three places:
//  - home: big, centred behind his (invisible) orb button;
//  - every other screen: small, inside the orb button in the corner;
//  - the Tutor room's empty board: above "What shall we learn today?".
// It shows what Yaver is doing: slow when idle, red and quicker while
// listening, swirling while thinking, rippling in time while speaking, dim
// grey when his voice is off. Only what's on screen is drawn, and nothing
// at all while the page is hidden.

const yaver = document.getElementById("yaver");
const orb = document.getElementById("yaver-orb");
const still = matchMedia("(prefers-reduced-motion: reduce)");
const TAU = Math.PI * 2;

// Particles on a tilted disc. r is the distance from the centre as a share of R.
function disc(n) {
  return Array.from({ length: n }, () => ({
    r: 0.42 + Math.random() ** 2 * 0.5,
    a: Math.random() * TAU,
    v: 0.2 + Math.random() * 0.6,
  }));
}

// One shared mood, eased every frame.
const mood = { listen: 0, swirl: 0, talk: 0, off: 0, hover: 0, spin: 0 };
let hoverTarget = 0;
orb?.addEventListener("pointerenter", () => (hoverTarget = 1));
orb?.addEventListener("pointerleave", () => (hoverTarget = 0));
const ease = (a, b, k) => a + (b - a) * k;

function fit(canvas, w, h) {
  const k = Math.min(devicePixelRatio || 1, 2);
  const W = Math.round(w * k), H = Math.round(h * k);
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

// The particle colour: hot white-orange near the hole, red further out;
// pure signal red while listening, grey when the voice is off.
function tint(hot, alpha) {
  let r = 255, g = 120 + hot * 120, b = 60 + hot * 150;
  g *= 1 - mood.listen * 0.55;
  b *= 1 - mood.listen * 0.7;
  const grey = 150 + hot * 60;
  r = ease(r, grey, mood.off);
  g = ease(g, grey * 0.97, mood.off);
  b = ease(b, grey * 0.93, mood.off);
  return `rgba(${r | 0},${g | 0},${b | 0},${(alpha * (1 - mood.off * 0.55)).toFixed(3)})`;
}

// Draws one core centred at (m, n) with disc radius R.
function core(ctx, pts, m, n, R, t, dot) {
  const motion = still.matches ? 0 : 1;
  const beat = mood.talk * (0.5 + 0.5 * Math.sin(t * 9)) * motion; // speaking pulse, 0..1
  const glow = 0.5 + mood.listen * 0.35 + mood.swirl * 0.25 + beat * 0.3 + mood.hover * 0.12;
  const warm = (a) => (mood.off > 0.5 ? `rgba(150,146,140,${(a * 0.5).toFixed(3)})` : `rgba(255,${(80 - mood.listen * 40) | 0},${(36 - mood.listen * 20) | 0},${a.toFixed(3)})`);
  const Rh = R * (1 + mood.listen * 0.04 + beat * 0.03);

  // The halo.
  const halo = ctx.createRadialGradient(m, n, Rh * 0.3, m, n, Rh * 1.1);
  halo.addColorStop(0, warm(0));
  halo.addColorStop(0.32, warm(Math.min(1, glow) * (1 - mood.off * 0.6)));
  halo.addColorStop(0.44, warm(0.13 + mood.listen * 0.08));
  halo.addColorStop(1, warm(0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(m, n, Rh * 1.1, 0, TAU);
  ctx.fill();

  // Speaking: rings of light leave the rim in time with the voice.
  if (mood.talk > 0.02 && motion) {
    ctx.lineWidth = 1;
    for (let i = 0; i < 3; i++) {
      const p = (t * 1.4 + i / 3) % 1;
      ctx.strokeStyle = tint(0.6, (1 - p) * 0.55 * mood.talk);
      ctx.beginPath();
      ctx.arc(m, n, R * (0.4 + p * 0.75), 0, TAU);
      ctx.stroke();
    }
  }

  // The disc: the far half (and the light bent up over the top) goes behind
  // the hole, the near half crosses in front of it.
  const ripple = (p) => 1 + mood.talk * 0.045 * Math.sin(p.r * 28 - t * 9) * motion;
  const place = (p) => {
    const rr = p.r * R * ripple(p);
    const X = Math.cos(p.a) * rr, Z = Math.sin(p.a) * rr;
    const Y = Z < 0 ? -Math.sqrt(Math.max(0, rr * rr - X * X)) * 0.62 : Z * 0.18;
    return [X, Y, Z];
  };
  const pass = (front) => {
    ctx.globalCompositeOperation = "lighter";
    for (const p of pts) {
      const [X, Y, Z] = place(p);
      if ((Z >= 0) !== front) continue;
      const hot = 1 - (p.r - 0.42) / 0.5;
      ctx.fillStyle = tint(hot, (Z < 0 ? 0.35 : 0.85) * (0.8 + glow * 0.4));
      ctx.fillRect(m + X, n + Y, dot, dot);
    }
    ctx.globalCompositeOperation = "source-over";
  };
  pass(false);

  // The hole and its thin bright rim.
  const hole = R * 0.36;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.arc(m, n, hole, 0, TAU);
  ctx.fill();
  const rimA = 0.7 + mood.swirl * 0.2 + mood.hover * 0.3 + beat * 0.3;
  ctx.strokeStyle = mood.off > 0.5 ? `rgba(200,196,190,${(rimA * 0.5).toFixed(3)})` : `rgba(255,${(220 - mood.listen * 150) | 0},${(200 - mood.listen * 160) | 0},${Math.min(1, rimA).toFixed(3)})`;
  ctx.lineWidth = Math.max(1, R / 130);
  ctx.beginPath();
  ctx.arc(m, n, R * 0.37, 0, TAU);
  ctx.stroke();
  // Thinking: a bright arc runs round the rim.
  if (mood.swirl > 0.02) {
    ctx.strokeStyle = `rgba(255,240,230,${(mood.swirl * 0.9).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.5, R / 70);
    ctx.beginPath();
    const s = mood.spin * 2.2;
    ctx.arc(m, n, R * 0.37, s, s + 1.1);
    ctx.stroke();
  }

  pass(true);
}

// The big one at home: its own canvas, kept centred on the orb.
const big = document.createElement("canvas");
big.className = "home-core home-only";
big.setAttribute("aria-hidden", "true");
document.body.prepend(big);
const DISC = { big: disc(900), mid: disc(620), small: disc(240) };

// The small one lives inside the orb button.
let small = null;
if (orb) {
  small = document.createElement("canvas");
  small.className = "orb-core";
  small.setAttribute("aria-hidden", "true");
  orb.prepend(small);
}

// The Tutor's one is added to its empty board once the room exists.
let tutorCanvas = null;
export function mountTutorCore() {
  if (!tutorCanvas || !tutorCanvas.isConnected) {
    const host = document.querySelector("#tutor .tu-empty-in");
    if (!host) return null;
    tutorCanvas = document.createElement("canvas");
    tutorCanvas.className = "tu-core";
    tutorCanvas.setAttribute("aria-hidden", "true");
    host.prepend(tutorCanvas);
  }
  return tutorCanvas.getClientRects().length ? tutorCanvas : null;
}

let last = 0;
function frame(ms) {
  requestAnimationFrame(frame);
  if (document.hidden || !yaver) return;
  const dt = Math.min(0.05, last ? (ms - last) / 1000 : 0.016);
  last = ms;
  const t = ms / 1000;
  const view = document.body.dataset.view;
  const state = yaver.dataset.state || "idle";
  mood.off = ease(mood.off, yaver.dataset.voice === "off" ? 1 : 0, 0.06);
  mood.listen = ease(mood.listen, state === "listening" ? 1 : 0, 0.07);
  mood.swirl = ease(mood.swirl, state === "thinking" ? 1 : 0, 0.05);
  mood.talk = ease(mood.talk, state === "speaking" ? 1 : 0, 0.08);
  mood.hover = ease(mood.hover, hoverTarget, 0.1);
  const motion = still.matches ? 0 : 1;
  const speed = (0.35 + mood.listen * 0.7 + mood.swirl * 2.6 + mood.talk * 0.45 + mood.hover * 0.3) * (1 - mood.off * 0.6) * motion;
  mood.spin += dt * 3 * motion;
  for (const set of [DISC.big, DISC.mid, DISC.small]) for (const p of set) p.a += (p.v / p.r) * speed * dt;

  if (view === "home" && orb) {
    // The orb is a third of the core's width; the core fills its canvas.
    const box = orb.getBoundingClientRect();
    if (box.width) {
      const R = box.width * 1.25;
      const S = Math.ceil(R * 2.4);
      const left = `${Math.round(box.left + box.width / 2 - S / 2)}px`, top = `${Math.round(box.top + box.height / 2 - S / 2)}px`;
      if (big.style.left !== left) big.style.left = left;
      if (big.style.top !== top) big.style.top = top;
      if (big.style.width !== `${S}px`) big.style.width = big.style.height = `${S}px`;
      const ctx = fit(big, S, S);
      core(ctx, DISC.big, S / 2, S / 2, R, t, Math.max(1.2, R / 120));
    }
  } else if (small && small.getClientRects().length) {
    const size = small.clientWidth;
    if (size) {
      const ctx = fit(small, size, size);
      core(ctx, DISC.small, size / 2, size / 2, size * 0.36, t, 1.1);
    }
  }

  if (view === "tutor") {
    const c = mountTutorCore();
    if (c) {
      const w = c.clientWidth, h = c.clientHeight;
      if (w && h) {
        const ctx = fit(c, w, h);
        core(ctx, DISC.mid, w / 2, h / 2, Math.min(h * 0.42, w * 0.4), t, 1.4);
      }
    }
  }
}
requestAnimationFrame(frame);
