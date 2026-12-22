// The academy's 3D stage: a workbench scene with studio lighting, an orbit
// camera that glides between poses, floating labels with leader lines, and
// picking. Units are centimetres, so parts are modelled at their real size.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { tween, ease, stopTweens } from "./anim.js?v=35";

const tmp = new THREE.Vector3();

// Picture quality, best first: pixels drawn per screen point, and how often
// shadows are redrawn (every nth frame; 0 turns them off).
const QUALITY = [
  { ratio: 1.5, shadowEvery: 2 },
  { ratio: 1.2, shadowEvery: 2 },
  { ratio: 1, shadowEvery: 3 },
  { ratio: 0.8, shadowEvery: 0 },
];

// True if the object and everything it sits in are visible.
function shown(obj) {
  for (let o = obj; o; o = o.parent) if (!o.visible) return false;
  return true;
}

export class Stage {
  constructor(container) {
    this.container = container;
    // 1.5 pixels per point at most: full Retina resolution is more than
    // twice the work for a difference you can barely see.
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.quality = 0;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, QUALITY[0].ratio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Shadows are redrawn every other frame (see render()), not every frame.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#000000");
    this.scene.fog = new THREE.Fog("#000000", 90, 260);
    // A soft studio room reflected in metal pins, chips and solder.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
    // The pose the camera is at, and the one it glides toward.
    this.pose = { x: 0, y: 2, z: 0, theta: 0.5, phi: 1.0, radius: 30 };

    this.scene.add(new THREE.HemisphereLight("#f1efe9", "#1a1a1a", 0.55));
    const key = new THREE.DirectionalLight("#ffffff", 2.2);
    key.position.set(30, 60, 40);
    key.castShadow = true;
    this.key = key;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 200 });
    key.shadow.bias = -0.0004;
    this.scene.add(key);
    const rim = new THREE.DirectionalLight("#f1efe9", 0.6);
    rim.position.set(-40, 25, -50);
    this.scene.add(rim);

    this.bench = makeBench();
    this.scene.add(this.bench);

    this.root = new THREE.Group(); // everything a lesson or the simulator adds
    this.scene.add(this.root);

    this.raycaster = new THREE.Raycaster();
    this.labels = new Labels(container.parentElement.querySelector(".ac-labels"), this);

    window.addEventListener("resize", () => this.resize());
    this.resize();
    this.applyPose();
  }

  resize() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.applyShift();
    this.labels.resize(w, h);
  }

  // Panels cover the left and right of the screen: `left` and `right` are
  // the pixels they take. The view's centre slides into the free space
  // between them, so what the camera looks at isn't hidden behind a panel.
  setInsets(left, right) {
    const target = (left - right) / 2;
    this.shiftGoal = target;
  }

  applyShift() {
    const w = this.width || window.innerWidth;
    const h = this.height || window.innerHeight;
    const d = Math.round((this.shift ?? 0) * 2);
    // The camera renders a wider picture and shows the part of it that puts
    // its centre in the free space.
    this.camera.aspect = (w + Math.abs(d)) / h;
    if (Math.abs(d) < 1) this.camera.clearViewOffset();
    else this.camera.setViewOffset(w + Math.abs(d), h, d < 0 ? Math.abs(d) : 0, 0, w, h);
    this.camera.updateProjectionMatrix();
  }

  get width() { return this.renderer.domElement.clientWidth; }
  get height() { return this.renderer.domElement.clientHeight; }

  // ---- Camera ---------------------------------------------------------------

  applyPose() {
    const { x, y, z, theta, phi, radius } = this.pose;
    this.camera.position.set(
      x + radius * Math.sin(phi) * Math.sin(theta),
      y + radius * Math.cos(phi),
      z + radius * Math.sin(phi) * Math.cos(theta),
    );
    this.camera.lookAt(x, y, z);
    // The nearest thing drawn moves out with the camera: depth is far more
    // exact that way, so surfaces that almost touch don't flicker.
    const near = THREE.MathUtils.clamp(radius * 0.04, 0.1, 4);
    if (Math.abs(near - this.camera.near) > near * 0.1) { this.camera.near = near; this.camera.updateProjectionMatrix(); }
  }

  // Glides to a pose: { target: [x, y, z], theta, phi, radius }. Any field
  // left out stays as it is.
  flyTo({ target, theta, phi, radius }, ms = 1400) {
    const to = {};
    if (target) Object.assign(to, { x: target[0], y: target[1], z: target[2] });
    if (theta !== undefined) {
      // Turn the short way round.
      let t = theta;
      while (t - this.pose.theta > Math.PI) t -= Math.PI * 2;
      while (t - this.pose.theta < -Math.PI) t += Math.PI * 2;
      to.theta = t;
    }
    if (phi !== undefined) to.phi = phi;
    if (radius !== undefined) to.radius = radius;
    return tween(this.pose, to, { ms, curve: ease.inOut });
  }

  orbitBy(dTheta, dPhi) {
    this.pose.theta += dTheta;
    this.pose.phi = THREE.MathUtils.clamp(this.pose.phi + dPhi, 0.08, Math.PI / 2 - 0.03);
  }

  // Zooms by `f` (below 1 is closer). With a screen point, the thing under
  // it stays under it, so you zoom into exactly what you point at.
  zoomBy(f, sx, sy) {
    const r0 = this.pose.radius;
    const r1 = THREE.MathUtils.clamp(r0 * f, 2.5, 260);
    if (sx !== undefined) {
      stopTweens(this.pose);
      const hit = this.pick(sx, sy, [this.root]);
      const p = hit?.point ?? this.onPlane(sx, sy, 0);
      if (p) {
        const k = 1 - r1 / r0;
        this.pose.x += (p.x - this.pose.x) * k;
        this.pose.y += (p.y - this.pose.y) * k;
        this.pose.z += (p.z - this.pose.z) * k;
      }
    }
    this.pose.radius = r1;
  }

  // Slides the view across the bench by screen pixels: what was under the
  // pointer stays under it, at any zoom or angle.
  panBy(dx, dy) {
    stopTweens(this.pose);
    const { theta, phi, radius } = this.pose;
    const k = (2 * radius * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / (this.height || window.innerHeight);
    const fwd = k / Math.max(Math.cos(phi), 0.35);
    this.pose.x -= Math.cos(theta) * dx * k + Math.sin(theta) * dy * fwd;
    this.pose.z -= -Math.sin(theta) * dx * k + Math.cos(theta) * dy * fwd;
  }

  // Glides to frame an object: its middle, close enough to fill the view.
  flyToObject(obj, ms = 700) {
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    return this.flyTo({ target: [c.x, c.y, c.z], radius: THREE.MathUtils.clamp(Math.max(size.x, size.y, size.z) * 2.4 + 3, 4, 120) }, ms);
  }

  // ---- Screen <-> world -------------------------------------------------------

  ndc(sx, sy) {
    return new THREE.Vector2((sx / this.width) * 2 - 1, -(sy / this.height) * 2 + 1);
  }

  project(v) {
    const p = tmp.copy(v).project(this.camera);
    return { x: (p.x + 1) / 2 * this.width, y: (1 - p.y) / 2 * this.height, front: p.z < 1 };
  }

  // The closest mesh under a screen point, among `objects` (and their
  // children). `test(mesh)` can skip meshes.
  pick(sx, sy, objects = [this.root], test = null) {
    this.raycaster.setFromCamera(this.ndc(sx, sy), this.camera);
    for (const hit of this.raycaster.intersectObjects(objects, true)) {
      if (hit.object.userData.noPick || !shown(hit.object)) continue;
      if (!test || test(hit.object, hit)) return hit;
    }
    return null;
  }

  // Where a screen point meets the horizontal plane at height y.
  onPlane(sx, sy, y) {
    this.raycaster.setFromCamera(this.ndc(sx, sy), this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -y);
    return this.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
  }

  render() {
    const goal = this.shiftGoal ?? 0;
    if (Math.abs(goal - (this.shift ?? 0)) > 0.5) {
      this.shift = (this.shift ?? 0) + (goal - (this.shift ?? 0)) * 0.12;
      this.applyShift();
    }
    this.applyPose();
    this.labels.update();
    const q = QUALITY[this.quality];
    this.frame = (this.frame ?? 0) + 1;
    if (q.shadowEvery && this.frame % q.shadowEvery === 0) this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);
    this.adapt();
  }

  // Watches how long frames take. If this computer can't keep up, the picture
  // gets a little softer (fewer pixels, then simpler shadows) until it can.
  // If two steps in a row don't help, the limit isn't the drawing: they are
  // undone and the picture is left alone.
  adapt() {
    const now = performance.now();
    const gap = now - (this.lastRender ?? now);
    this.lastRender = now;
    if (gap <= 0 || gap > 250 || this.adaptDone) { this.gaps = []; return; } // a pause, not a slow frame
    (this.gaps ??= []).push(gap);
    if (this.gaps.length < 90) return;
    const avg = this.gaps.reduce((x, y) => x + y, 0) / this.gaps.length;
    this.gaps = [];
    const t = this.trial;
    if (t) {
      if (avg < t.avg * 0.9) this.trial = null; // it helped: keep it
      else if (++t.steps >= 2 || this.quality === QUALITY.length - 1) { this.setQuality(t.from); this.adaptDone = true; return; }
    }
    if (avg <= 22) { this.trial = null; return; }
    // Next level down that changes anything on this screen.
    const dpr = window.devicePixelRatio;
    const same = (a, b) => Math.min(dpr, a.ratio) === Math.min(dpr, b.ratio) && a.shadowEvery === b.shadowEvery;
    let next = this.quality + 1;
    while (next < QUALITY.length - 1 && same(QUALITY[next], QUALITY[this.quality])) next++;
    if (next >= QUALITY.length) { this.adaptDone = true; return; }
    this.trial ??= { from: this.quality, avg, steps: 0 };
    this.setQuality(next);
  }

  setQuality(level) {
    this.quality = level;
    const q = QUALITY[level];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, q.ratio));
    this.renderer.setSize(this.width || window.innerWidth, this.height || window.innerHeight);
    this.key.castShadow = Boolean(q.shadowEvery);
    this.renderer.shadowMap.needsUpdate = true;
  }

  clear() {
    this.renderer.shadowMap.needsUpdate = true;
    this.labels.clear();
    for (const child of [...this.root.children]) {
      this.root.remove(child);
      dispose(child);
    }
  }
}

export function dispose(obj) {
  obj.traverse((o) => {
    o.geometry?.dispose();
    for (const m of [].concat(o.material ?? [])) {
      if (m.userData?.shared) continue;
      m.map?.dispose();
      m.dispose();
    }
  });
}

// The bench: a black slab with a hairline bone-white centimetre grid and two
// signal-red axis lines, to match Mark II's Monolith look.
function makeBench() {
  const c = document.createElement("canvas");
  c.width = c.height = 1024;
  const g = c.getContext("2d");
  g.fillStyle = "#050505";
  g.fillRect(0, 0, 1024, 1024);
  for (let i = 0; i <= 64; i++) {
    const p = i * 16;
    g.strokeStyle = i % 10 === 0 ? "rgba(241,239,233,0.32)" : i % 5 === 0 ? "rgba(241,239,233,0.16)" : "rgba(241,239,233,0.06)";
    g.lineWidth = i % 10 === 0 ? 2 : 1;
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, 1024); g.stroke();
    g.beginPath(); g.moveTo(0, p); g.lineTo(1024, p); g.stroke();
  }
  // Two red accent lines along the near and left edges of the mat.
  g.strokeStyle = "rgba(255,59,31,0.85)";
  g.lineWidth = 3;
  g.beginPath(); g.moveTo(0, 1008); g.lineTo(1024, 1008); g.stroke();
  g.beginPath(); g.moveTo(16, 0); g.lineTo(16, 1024); g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  // The grid lines carry a little light of their own so they read in the dark.
  const mat = new THREE.MeshStandardMaterial({ map: tex, color: "#2a2a2a", emissive: "#ffffff", emissiveMap: tex, emissiveIntensity: 0.4, roughness: 0.6, metalness: 0.1 });
  const mat3 = new THREE.Mesh(new THREE.BoxGeometry(64, 0.4, 64), mat);
  mat3.position.y = -0.2;
  mat3.receiveShadow = true;
  mat3.userData.noPick = true;
  const group = new THREE.Group();
  group.add(mat3);
  // A dim desk around the mat.
  const desk = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshBasicMaterial({ color: "#000000" }));
  desk.rotation.x = -Math.PI / 2;
  desk.position.y = -0.41;
  desk.receiveShadow = true;
  desk.userData.noPick = true;
  group.add(desk);
  return group;
}

// ---- Labels -------------------------------------------------------------------

// HTML labels pinned to 3D points, with a thin leader line from the point
// to the label. They hide when their point turns away from the camera.
class Labels {
  constructor(el, stage) {
    this.el = el;
    this.stage = stage;
    this.canvas = el.querySelector("canvas");
    this.ctx = this.canvas.getContext("2d");
    this.items = new Set();
  }

  resize(w, h) {
    const r = Math.min(window.devicePixelRatio, 2);
    this.canvas.width = w * r;
    this.canvas.height = h * r;
    this.ctx.setTransform(r, 0, 0, r, 0, 0);
    this.drawnKey = null;
  }

  // `anchor` is an Object3D (its origin, plus `offset` in its own space) or a
  // Vector3. `dx`, `dy` move the label away from the point, in pixels.
  // `auto` labels are centred over their point and lifted as far as needed
  // so they never cover each other (pin names in a row of header pins).
  add(anchor, html, { dx = 40, dy = -40, cls = "", offset = null, auto = false } = {}) {
    const el = document.createElement("div");
    el.className = `ac-label ${cls}`;
    el.innerHTML = html;
    this.el.appendChild(el);
    const item = { anchor, offset, el, dx, dy, shown: 0, size: null, auto };
    this.items.add(item);
    requestAnimationFrame(() => el.classList.add("in"));
    return {
      el,
      set: (h) => { el.innerHTML = h; item.size = null; },
      remove: () => this.remove(item),
    };
  }

  remove(item) {
    if (!this.items.delete(item)) return;
    item.el.classList.remove("in");
    setTimeout(() => item.el.remove(), 250);
  }

  clear() {
    for (const item of [...this.items]) this.remove(item);
  }

  update() {
    const { ctx } = this;
    const world = this.world ??= new THREE.Vector3();
    // Measuring makes the browser lay out the page, so a label is measured
    // once (and again if its text changes), all of them before any moves.
    for (const item of this.items) if (!item.size || !item.size[0]) item.size = [item.el.offsetWidth, item.el.offsetHeight];
    const lines = [];
    const autos = [], taken = [];
    for (const item of this.items) {
      if (item.anchor.isObject3D) {
        world.copy(item.offset ?? new THREE.Vector3());
        item.anchor.localToWorld(world);
      } else world.copy(item.anchor);
      const p = this.stage.project(world);
      const visible = p.front && (!item.anchor.isObject3D || isShown(item.anchor));
      const visibility = visible ? "visible" : "hidden";
      if (item.el.style.visibility !== visibility) item.el.style.visibility = visibility;
      if (!visible) continue;
      if (item.auto) { if (!item.el.classList.contains("off")) autos.push({ item, x: p.x, y: p.y }); continue; }
      const lx = p.x + item.dx;
      const ly = p.y + item.dy;
      const [w, h] = item.size;
      const left = item.dx >= 0 ? lx : lx - w;
      const transform = `translate(${left}px, ${ly - h / 2}px)`;
      if (item.el.style.transform !== transform) item.el.style.transform = transform;
      taken.push([left, ly - h / 2, left + w, ly + h / 2]);
      lines.push(Math.round(p.x * 2), Math.round(p.y * 2), Math.round(lx * 2), Math.round(ly * 2));
    }
    // Auto labels, left to right: each takes the lowest free spot above its
    // point (or below, when the top is crowded).
    autos.sort((a, b) => a.x - b.x || a.y - b.y);
    const hits = (r) => taken.some((t) => r[0] < t[2] + 3 && r[2] > t[0] - 3 && r[1] < t[3] + 2 && r[3] > t[1] - 2);
    for (const { item, x, y } of autos) {
      const [w, h] = item.size;
      let ly = y - 22, r;
      for (let k = 0; k < 24; k++) {
        ly = k < 16 ? y - 22 - k * (h + 3) : y + 22 + (k - 16) * (h + 3);
        r = [x - w / 2, ly - h / 2, x + w / 2, ly + h / 2];
        if (!hits(r)) break;
      }
      taken.push(r);
      const transform = `translate(${r[0]}px, ${r[1]}px)`;
      if (item.el.style.transform !== transform) item.el.style.transform = transform;
      lines.push(Math.round(x * 2), Math.round(y * 2), Math.round(x * 2), Math.round((ly + (ly < y ? h / 2 : -h / 2)) * 2));
    }
    // The leader lines are redrawn only when one moved.
    const key = lines.join();
    if (key === this.drawnKey) return;
    this.drawnKey = key;
    ctx.clearRect(0, 0, this.stage.width, this.stage.height);
    ctx.strokeStyle = "rgba(241, 239, 233, 0.6)";
    ctx.fillStyle = "#ff3b1f";
    ctx.lineWidth = 1.2;
    for (let i = 0; i < lines.length; i += 4) {
      const [px, py, lx, ly] = [lines[i] / 2, lines[i + 1] / 2, lines[i + 2] / 2, lines[i + 3] / 2];
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(lx, ly);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function isShown(obj) {
  for (let o = obj; o; o = o.parent) if (!o.visible) return false;
  return true;
}
