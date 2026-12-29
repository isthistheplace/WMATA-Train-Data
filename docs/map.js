"use strict";
// The map: every line, with pan and zoom. Trains slide between updates.
const NS = "http://www.w3.org/2000/svg";
const el = (name, attrs, parent) => { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); if (parent) parent.append(n); return n; };
const svg = $("svg"), KX = Math.cos(38.95 * Math.PI / 180);
const cam = { k: 0, x: 0, y: 0 }; // screen = base * k + (x, y); base is in degrees, north up
const base = s => [s.lon * KX, -s.lat];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let only = null, W = 0, H = 0, dirty = false; // only: the one line shown
const parts = { lines: {}, stops: new Map(), trains: new Map() };
const layers = ["lines", "stops", "names", "cars"].reduce((o, n) => (o[n] = el("g", {}, svg), o), {});

for (const l in LINES) parts.lines[l] = el("path", { class: "track", stroke: LINES[l].color }, layers.lines);
for (const s of STATIONS.values()) {
  const g = el("g", { class: "stop" }, layers.stops);
  el("circle", { r: 16, class: "hit" }, g);
  const dot = el("circle", { r: s.lines.length > 1 && s.codes.length > 1 ? 5.5 : 4 }, g), text = el("text", { class: "name" }, layers.names);
  text.textContent = s.short;
  g.addEventListener("click", () => { if (!moved) location.hash = s.id; });
  parts.stops.set(s.id, { s, g, dot, text, wide: 0 });
}
// Lines that share track run side by side. Shared track has the same direction on every line's list.
const LANES = new Map();
for (const l in LINES) LINES[l].stops.forEach((id, i, a) => { if (i) { const k = a[i - 1] + a[i]; LANES.set(k, [...(LANES.get(k) || []), l]); } });
const px = id => { const [x, y] = base(STATIONS.get(id)); return [x * cam.k + cam.x, y * cam.k + cam.y]; };
const thick = () => Math.max(3, Math.min(7, cam.k / 900));
function segment(line, i) { // from stop i to stop i + 1, moved to its lane
  const a = LINES[line].stops[i], b = LINES[line].stops[i + 1], p = px(a), q = px(b);
  const share = only ? [only] : LANES.get(a + b), lane = (Math.max(0, share.indexOf(line)) - (share.length - 1) / 2) * thick() * 1.05;
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, nx = -(q[1] - p[1]) / len * lane, ny = (q[0] - p[0]) / len * lane;
  return { p: [p[0] + nx, p[1] + ny], q: [q[0] + nx, q[1] + ny] };
}
function fit(ids, pad = 40) {
  const pts = ids.map(id => base(STATIONS.get(id))), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), top = 64;
  cam.k = Math.min(9000, (W - 2 * pad) / (x1 - x0 || .01), (H - top - pad) / (y1 - y0 || .01));
  cam.x = W / 2 - (x0 + x1) / 2 * cam.k; cam.y = (top + H - pad) / 2 - (y0 + y1) / 2 * cam.k;
  redraw();
}
function around(id) { // the stops near a station
  const [x, y] = base(STATIONS.get(id));
  const near = [...STATIONS.values()].map(s => { const [a, b] = base(s); return [Math.hypot(a - x, b - y), s.id]; }).sort((a, b) => a[0] - b[0]).slice(0, 16).map(n => n[1]);
  fit(near, 60);
}
const visible = s => !only || s.lines.includes(only);
function redraw() { if (!dirty) { dirty = true; requestAnimationFrame(draw); } }
function draw() {
  dirty = false;
  if (!cam.k) return;
  for (const l in LINES) {
    const p = parts.lines[l];
    p.classList.toggle("off", !!only && only !== l);
    if (only && only !== l) continue;
    let d = "";
    for (let i = 0; i < LINES[l].stops.length - 1; i++) { const { p: a, q: b } = segment(l, i); d += `${i ? "L" : "M"}${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`; }
    p.setAttribute("d", d); p.setAttribute("stroke-width", thick());
  }
  // Names: the most useful first, each in the first free place beside its dot
  const used = [[0, 0, W, 52]], rank = s => (s.id === view.station ? 0 : view.favorites.includes(s.id) ? 1 : s.codes.length > 1 ? 2 : LINES[s.lines[0]].stops.at(-1) === s.id || LINES[s.lines[0]].stops[0] === s.id ? 3 : 4);
  const shown = [...parts.stops.values()].filter(n => {
    const [x, y] = px(n.s.id), ok = visible(n.s) && x > -20 && y > -20 && x < W + 20 && y < H + 20;
    n.x = x; n.y = y; n.g.classList.toggle("off", !ok); n.text.classList.add("off");
    if (ok) { n.g.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`); used.push([x - 6, y - 6, x + 6, y + 6]); }
    return ok;
  }).sort((a, b) => rank(a.s) - rank(b.s));
  for (const n of shown) {
    const main = rank(n.s) < 2; n.g.classList.toggle("main", main); n.text.classList.toggle("main", main);
    const w = n.s.short.length * (main ? 8.6 : 6.7), gap = 12;
    for (const [dx, dy, anchor, x0] of [[gap, 4, "start", 0], [-gap, 4, "end", -w], [gap - 4, -9, "start", 0], [gap - 4, 18, "start", 0], [4 - gap, -9, "end", -w], [4 - gap, 18, "end", -w], [0, 24, "middle", -w / 2], [0, -14, "middle", -w / 2]]) {
      const box = [n.x + dx + x0, n.y + dy - 11, n.x + dx + x0 + w, n.y + dy + 4];
      if (box[0] < 4 || box[2] > W - 4 || box[3] > H - 4 || used.some(u => box[0] < u[2] && box[2] > u[0] && box[1] < u[3] && box[3] > u[1])) continue;
      used.push(box); n.text.classList.remove("off");
      n.text.setAttribute("x", (n.x + dx).toFixed(1)); n.text.setAttribute("y", (n.y + dy).toFixed(1)); n.text.setAttribute("text-anchor", anchor);
      break;
    }
  }
  parts.trains.forEach(place);
}
function place(t) {
  if (!cam.k) return;
  const i = Math.min(LINES[t.on].stops.length - 2, Math.max(0, Math.floor(t.at))), f = t.at - i, { p: a, q: b } = segment(t.on, i);
  const size = (t.next ? 1.15 : .85) * Math.max(.55, Math.min(1, cam.k / 3500)), angle = Math.atan2(b[1] - a[1], b[0] - a[0]) + (t.dir < 0 ? Math.PI : 0), off = 7 * size;
  const x = a[0] + (b[0] - a[0]) * f - Math.sin(angle) * off, y = a[1] + (b[1] - a[1]) * f + Math.cos(angle) * off;
  t.g.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(angle * 180 / Math.PI).toFixed(1)}) scale(${size.toFixed(2)})`);
}
function paintMap() {
  const next = new Set();
  const focus = view.station || view.favorites[0];
  if (focus) for (const g of state.arrivals?.get(focus) || []) { const t = nearest(focus, g.dir, g.lines); if (t) next.add(t.id); }
  const list = state.trains.filter(t => !only || t.line === only || t.on === only), ids = new Set(list.map(t => t.id));
  parts.trains.forEach((t, id) => { if (!ids.has(id)) { cancelAnimationFrame(t.frame); t.g.remove(); parts.trains.delete(id); } });
  for (const t of list) {
    let m = parts.trains.get(t.id);
    if (!m) {
      const g = el("g", {}, layers.cars);
      el("rect", { x: -13, y: -7, width: 26, height: 14, rx: 6 }, g); el("path", { d: "M1 -3 L4.5 0 L1 3" }, g);
      m = { g, at: t.at, to: t.at }; parts.trains.set(t.id, m);
    }
    const jump = m.on !== t.on;
    m.on = t.on; m.dir = t.dir; m.next = next.has(t.id);
    m.g.setAttribute("class", m.next ? "train next" : "train");
    if (m.next) layers.cars.append(m.g);
    if (m.to === t.at && !jump) { place(m); continue; }
    cancelAnimationFrame(m.frame); m.to = t.at;
    if (jump || calm.matches || Math.abs(t.at - m.at) > 1.5) { m.at = t.at; place(m); continue; }
    const from = m.at, began = performance.now();
    const step = now => {
      const p = Math.min(1, Math.max(0, (now - began) / 2500)), e = p * p * (3 - 2 * p);
      m.at = from + (t.at - from) * e; place(m);
      if (p < 1) m.frame = requestAnimationFrame(step);
    };
    m.frame = requestAnimationFrame(step);
  }
}

// ---- Pan and zoom ----
const fingers = new Map();
let moved = false;
function zoomAt(x, y, by) {
  const k = Math.min(20000, Math.max(300, cam.k * by)), r = k / cam.k;
  cam.x = x - (x - cam.x) * r; cam.y = y - (y - cam.y) * r; cam.k = k; redraw();
}
svg.addEventListener("pointerdown", e => { if (!fingers.size) moved = false; fingers.set(e.pointerId, [e.offsetX, e.offsetY, e.offsetX, e.offsetY]); });
svg.addEventListener("pointermove", e => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  const r = svg.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  if (!moved && Math.hypot(x - f[2], y - f[3]) < 6) return;
  if (!moved) { moved = true; for (const id of fingers.keys()) try { svg.setPointerCapture(id); } catch { /* finger already up */ } }
  if (fingers.size === 2) {
    const other = [...fingers].find(([id]) => id !== e.pointerId)[1];
    zoomAt(other[0], other[1], Math.hypot(x - other[0], y - other[1]) / (Math.hypot(f[0] - other[0], f[1] - other[1]) || 1));
  } else { cam.x += x - f[0]; cam.y += y - f[1]; redraw(); }
  f[0] = x; f[1] = y;
});
for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, e => fingers.delete(e.pointerId));
svg.addEventListener("wheel", e => { e.preventDefault(); zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * (e.ctrlKey ? .01 : .0015))); }, { passive: false });
$("in").addEventListener("click", () => zoomAt(W / 2, H / 2, 1.5));
$("out").addEventListener("click", () => zoomAt(W / 2, H / 2, 1 / 1.5));
new ResizeObserver(() => {
  const w = svg.clientWidth, h = svg.clientHeight;
  if (!w || !h) return;
  const first = !cam.k; cam.x += (w - W) / 2; cam.y += (h - H) / 2; W = w; H = h;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  if (first) around(view.station || view.favorites[0] || "A01"); else redraw();
}).observe($("map"));
