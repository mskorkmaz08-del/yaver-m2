// Yaver's hologram on the home screen: a turning sphere of points drawn
// around his orb. It follows the mouse, and shows what Yaver is doing:
// slow and blue when idle, green and open while listening, swirling while
// thinking, rippling while speaking, grey when his voice is off. It only
// draws while the home screen is showing.

const canvas = document.getElementById("holo-cloud");
const yaver = document.getElementById("yaver");
const orb = document.getElementById("yaver-orb");

if (canvas && yaver && orb) {
  const ctx = canvas.getContext("2d");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let w = 0, h = 0;

  function size() {
    const k = Math.min(devicePixelRatio || 1, 2);
    w = innerWidth;
    h = innerHeight;
    canvas.width = w * k;
    canvas.height = h * k;
    ctx.setTransform(k, 0, 0, k, 0, 0);
  }
  size();
  addEventListener("resize", size);

  // Points spread evenly over a sphere (a Fibonacci spiral), and a ring.
  const N = 1600;
  const pts = [];
  for (let i = 0; i < N; i++) {
    const y = 1 - (i / (N - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = i * 2.39996;
    pts.push([Math.cos(t) * r, y, Math.sin(t) * r]);
  }
  const RING = 220;

  // Colours for each state, blended smoothly from one to the next.
  const COLOURS = {
    idle: [127, 231, 255],
    listening: [90, 255, 190],
    thinking: [180, 200, 255],
    speaking: [150, 240, 255],
    off: [120, 140, 160],
  };
  const col = [...COLOURS.idle];
  let swirl = 0, open = 0, talk = 0, hover = 0;
  let mx = 0, my = 0, yaw = 0, pitch = 0;

  addEventListener("pointermove", (e) => {
    mx = e.clientX / w - 0.5;
    my = e.clientY / h - 0.5;
  });
  orb.addEventListener("pointerenter", () => (hover = 1));
  orb.addEventListener("pointerleave", () => (hover = 0));

  let hoverGlow = 0;
  const ease = (from, to, k) => from + (to - from) * k;

  function frame(ms) {
    requestAnimationFrame(frame);
    if (document.body.dataset.view !== "home" || document.hidden || !w) return;

    const state = yaver.dataset.state || "idle";
    const off = yaver.dataset.voice === "off";
    const target = COLOURS[off ? "off" : state] || COLOURS.idle;
    for (let i = 0; i < 3; i++) col[i] = ease(col[i], target[i], 0.06);
    swirl = ease(swirl, state === "thinking" ? 1 : 0, 0.05);
    open = ease(open, state === "listening" ? 1 : 0, 0.06);
    talk = ease(talk, state === "speaking" ? 1 : 0, 0.08);
    hoverGlow = ease(hoverGlow, hover, 0.1);

    const motion = still.matches ? 0 : 1;
    yaw += (0.0025 + swirl * 0.03) * motion;
    pitch = ease(pitch, my * 0.7 * motion, 0.05);
    const a = yaw + mx * 1.1 * motion;
    const cy = Math.cos(a), sy = Math.sin(a), cx = Math.cos(pitch), sx = Math.sin(pitch);

    // Centre the sphere on Yaver's orb, wherever the layout puts it.
    const box = orb.getBoundingClientRect();
    const ox = box.left + box.width / 2, oy = box.top + box.height / 2;
    const R = box.width * 0.78 * (1 + open * 0.08);
    const [r, g, b] = col.map(Math.round);
    const t = ms / 1000;

    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";

    const project = (px, py, pz) => {
      const X = px * cy - pz * sy;
      const Z1 = px * sy + pz * cy;
      const Y = py * cx - Z1 * sx;
      const Z = py * sx + Z1 * cx;
      const s = 2.6 / (2.6 + Z);
      return [ox + X * R * s, oy + Y * R * s, Z, s];
    };

    for (let i = 0; i < N; i++) {
      let [px, py, pz] = pts[i];
      // Breathing, a swirl while thinking, and ripples from the poles while speaking.
      let f = 1 + Math.sin(py * 6 + t * 2.5) * 0.02 * motion;
      f += swirl * Math.sin(px * 9 + t * 8) * 0.07 * motion;
      f += talk * Math.max(0, Math.sin(py * 10 - t * 12)) * 0.09 * motion;
      px *= f; py *= f; pz *= f;
      const [X, Y, Z, s] = project(px, py, pz);
      const alpha = (0.14 + (1 - (Z + 1) / 2) * 0.72) * (0.85 + hoverGlow * 0.3);
      ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
      const d = 1.5 * s;
      ctx.fillRect(X, Y, d, d);
    }

    // The tilted ring around the middle.
    ctx.strokeStyle = `rgba(${r},${g},${b},${0.45 + talk * 0.3})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= RING; i++) {
      const q = (i / RING) * Math.PI * 2;
      const wobble = Math.sin(i / 8 + t * 1.6) * 0.02 * motion;
      const [X, Y] = project(Math.cos(q) * 1.32, wobble, Math.sin(q) * 1.32);
      if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
    }
    ctx.stroke();

    // The bright heart.
    const heart = R * (0.42 + talk * Math.max(0, Math.sin(t * 14)) * 0.08);
    const glow = ctx.createRadialGradient(ox, oy, 0, ox, oy, heart);
    glow.addColorStop(0, `rgba(255,255,255,${0.6 + swirl * 0.3 + hoverGlow * 0.2})`);
    glow.addColorStop(0.3, `rgba(${r},${g},${b},0.38)`);
    glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(ox, oy, heart, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalCompositeOperation = "source-over";
  }
  requestAnimationFrame(frame);
}
