"use strict";
const API = "https://api.wmata.com/";
const POSITIONS_MS = 10000, ARRIVALS_MS = 20000, STALE_MS = 45000, ROUTE_MS = 7 * 86400000;
// code, name, latitude, longitude, label side near NoMa, label side on the full line ("" = no label)
const STATIONS = [
  ["A15", "Shady Grove", 39.1199, -77.1646, "", "r"], ["A14", "Rockville", 39.0843, -77.1461, "", "r"],
  ["A13", "Twinbrook", 39.0624, -77.1210, "", "l"], ["A12", "North Bethesda", 39.0482, -77.1131, "", "l"],
  ["A11", "Grosvenor-Strathmore", 39.0294, -77.1039, "", ""], ["A10", "Medical Center", 38.9999, -77.0971, "", "l"],
  ["A09", "Bethesda", 38.9844, -77.0941, "", "l"], ["A08", "Friendship Heights", 38.9602, -77.0859, "", "l"],
  ["A07", "Tenleytown-AU", 38.9479, -77.0797, "", ""], ["A06", "Van Ness-UDC", 38.9433, -77.0635, "r", ""],
  ["A05", "Cleveland Park", 38.9347, -77.0582, "r", ""], ["A04", "Woodley Park", 38.9250, -77.0523, "r", ""],
  ["A03", "Dupont Circle", 38.9096, -77.0434, "r", "l"], ["A02", "Farragut North", 38.9032, -77.0397, "l", ""],
  ["A01", "Metro Center", 38.8983, -77.0281, "u", "d"], ["B01", "Gallery Place", 38.8983, -77.0219, "dl", ""],
  ["B02", "Judiciary Square", 38.8961, -77.0166, "dr", ""], ["B03", "Union Station", 38.8978, -77.0074, "r", ""],
  ["B35", "NoMa", 38.9070, -77.0031, "l", "r"], ["B04", "Rhode Island Ave", 38.9210, -76.9959, "l", ""],
  ["B05", "Brookland-CUA", 38.9332, -76.9945, "l", ""], ["B06", "Fort Totten", 38.9518, -77.0022, "l", "r"],
  ["B07", "Takoma", 38.9757, -77.0178, "", "r"], ["B08", "Silver Spring", 38.9938, -77.0313, "", "r"],
  ["B09", "Forest Glen", 39.0154, -77.0430, "", "r"], ["B10", "Wheaton", 39.0382, -77.0508, "", "r"],
  ["B11", "Glenmont", 39.0617, -77.0536, "", "r"],
].map(([code, name, lat, lon, near, full]) => ({ code, name, lat, lon, near, full }));
const INDEX = new Map(STATIONS.map((s, i) => [s.code, i]));
const HOME = INDEX.get("B35"), LAST = STATIONS.length - 1;
const BOUNDS = { near: [38.8935, 38.954, -77.060, -76.989], full: [38.893, 39.123, -77.168, -76.990] };

const $ = id => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: lasts until the page closes */ } },
  remove(k) { try { localStorage.removeItem(k); } catch { /* nothing saved */ } },
};
let key = store.get("wmata-key") || "", demo = new URLSearchParams(location.search).has("demo");
let view = "near", circuits = null, trains = [], arrivals = null, positionsAt = 0, arrivalsAt = 0, problem = "", session = 0;
let timers = [];

// ---- Data ----
class ApiError extends Error { constructor(status) { super("HTTP " + status); this.status = status; } }
async function api(path) {
  if (demo) return sample(path);
  const r = await fetch(API + path, { headers: { api_key: key }, cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new ApiError(r.status);
  return r.json();
}
// Gives each track circuit a place on the line: 17.5 is halfway between stations 17 and 18.
function indexCircuits(routes) {
  const map = {};
  for (const route of routes.filter(r => r.LineCode === "RD")) {
    const list = [...route.TrackCircuits].sort((a, b) => a.SeqNum - b.SeqNum);
    const stops = list.map((c, i) => ({ i, at: INDEX.get(c.StationCode) })).filter(s => s.at !== undefined);
    if (stops.length < 2) continue;
    let k = 0;
    list.forEach((c, i) => {
      while (k < stops.length - 2 && i > stops[k + 1].i) k++;
      const a = stops[k], b = stops[k + 1], f = Math.min(1, Math.max(0, (i - a.i) / (b.i - a.i)));
      map[c.CircuitId] = a.at + (b.at - a.at) * f;
    });
  }
  if (!Object.keys(map).length) throw new Error("No Red Line track data");
  return map;
}
async function loadCircuits() {
  if (circuits) return;
  if (!demo) {
    try {
      const saved = JSON.parse(store.get("circuits") || "null");
      if (saved && Date.now() - saved.at < ROUTE_MS) { circuits = saved.map; return; }
    } catch { /* load it again */ }
  }
  const data = await api("TrainPositions/StandardRoutes?contentType=json");
  circuits = indexCircuits(data.StandardRoutes || []);
  if (!demo) store.set("circuits", JSON.stringify({ at: Date.now(), map: circuits }));
}
function readTrains(list) {
  return list.filter(t => t.LineCode === "RD" && t.ServiceType === "Normal" && circuits[t.CircuitId] !== undefined).map(t => {
    const at = circuits[t.CircuitId], end = INDEX.get(t.DestinationStationCode);
    const dir = end !== undefined && Math.abs(end - at) > 0.5 ? Math.sign(end - at) : t.DirectionNum === 1 ? 1 : -1;
    return { id: String(t.TrainId), at, dir, end };
  });
}
function readArrivals(list) {
  const out = { "1": [], "-1": [] };
  for (const t of list) {
    if (t.Line !== "RD" || !t.Min || t.Min === "---") continue;
    const end = INDEX.get(t.DestinationCode);
    const dir = end !== undefined && end !== HOME ? Math.sign(end - HOME) : t.Group === "1" ? 1 : -1;
    out[dir].push({ min: t.Min, name: t.DestinationName || t.Destination || "" });
  }
  const order = m => m === "BRD" ? -2 : m === "ARR" ? -1 : Number(m);
  for (const d of ["1", "-1"]) out[d].sort((a, b) => order(a.min) - order(b.min));
  return out;
}
// The closest train that has yet to leave NoMa and runs at least that far
function nearest(dir) {
  return trains.filter(t => t.dir === dir && (HOME - t.at) * dir > -0.04 && (t.end === undefined || (t.end - HOME) * dir >= 0))
    .sort((a, b) => Math.abs(HOME - a.at) - Math.abs(HOME - b.at))[0];
}
const whereIs = t => {
  const i = Math.round(t.at);
  if (Math.abs(t.at - i) < 0.06) return "At " + STATIONS[i].name;
  const from = t.dir > 0 ? Math.floor(t.at) : Math.ceil(t.at);
  return "Between " + STATIONS[from].name + " and " + STATIONS[from + t.dir].name;
};

function explain(e) {
  if (e.status === 401 || e.status === 403) return "WMATA rejected this key";
  if (e.status === 429) return "Too many requests, retrying";
  if (e.status) return "WMATA is having trouble";
  return navigator.onLine === false ? "You’re offline" : "Can’t reach WMATA";
}
async function run(task, mine) {
  try { await task(); if (mine === session) problem = ""; }
  catch (e) {
    if (mine !== session) return;
    problem = explain(e);
    if (e.status === 401 || e.status === 403) { stop(); openDialog(problem + ". Check it and try again."); }
  }
  if (mine === session) paint();
}
const loadPositions = mine => run(async () => {
  await loadCircuits();
  const data = await api("TrainPositions/TrainPositions?contentType=json");
  if (mine !== session) return;
  trains = readTrains(data.TrainPositions || []); positionsAt = Date.now();
}, mine);
const loadArrivals = mine => run(async () => {
  const data = await api("StationPrediction.svc/json/GetPrediction/B35");
  if (mine !== session) return;
  arrivals = readArrivals(data.Trains || []); arrivalsAt = Date.now();
}, mine);
function stop() { timers.forEach(clearInterval); timers = []; session++; }
function start() {
  stop();
  if (document.hidden || (!key && !demo)) return;
  const mine = session;
  loadPositions(mine); loadArrivals(mine);
  timers = [setInterval(() => loadPositions(mine), POSITIONS_MS), setInterval(() => loadArrivals(mine), ARRIVALS_MS), setInterval(paintStatus, 1000)];
}
function reset() { trains = []; arrivals = null; circuits = null; positionsAt = arrivalsAt = 0; problem = ""; shown.forEach(s => s.g.remove()); shown.clear(); }

// ---- Map ----
const NS = "http://www.w3.org/2000/svg";
const el = (name, attrs, parent) => { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); if (parent) parent.append(n); return n; };
let points = [], layer = null, zoom = 1;
const shown = new Map(); // train id -> { g, at, dir }
function drawMap() {
  const svg = $("svg"), W = svg.clientWidth, H = svg.clientHeight;
  if (!W || !H) return;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const [south, north, west, east] = BOUNDS[view], kx = Math.cos(38.95 * Math.PI / 180);
  const top = 64, bottom = 34, side = 28, w = (east - west) * kx, h = north - south;
  const s = Math.min((W - 2 * side) / w, (H - top - bottom) / h);
  const x0 = (W - w * s) / 2, y0 = top + (H - top - bottom - h * s) / 2;
  points = STATIONS.map(p => [x0 + (p.lon - west) * kx * s, y0 + (north - p.lat) * s]);
  zoom = view === "near" ? 1 : 0.72;
  svg.replaceChildren();
  el("polyline", { class: "track", points: points.map(p => p.join()).join(" "), "stroke-width": view === "near" ? 8 : 5 }, svg);
  STATIONS.forEach((st, i) => {
    const [x, y] = points[i], home = i === HOME;
    el("circle", { class: home ? "stop home" : "stop", cx: x, cy: y, r: (home ? 7 : 4.5) * (home ? 1 : zoom) }, svg);
    const pos = st[view];
    if (!pos) return;
    const gap = view === "near" ? 20 : 14;
    const [dx, dy, anchor] = { r: [gap, 5, "start"], l: [-gap, 5, "end"], u: [8, -20, "middle"], d: [0, 26, "middle"], dl: [4, 30, "end"], dr: [-2, 30, "start"] }[pos];
    el("text", { class: home ? "name main" : "name", x: x + dx, y: y + dy, "text-anchor": anchor }, svg).textContent = st.name;
  });
  layer = el("g", {}, svg);
  shown.forEach(s => { layer.append(s.g); place(s); });
}
function place(s) {
  const i = Math.min(LAST - 1, Math.max(0, Math.floor(s.at))), f = s.at - i, a = points[i], b = points[i + 1];
  if (!a) return;
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) + (s.dir < 0 ? Math.PI : 0), off = 8 * zoom; // each direction keeps to its right
  const x = a[0] + (b[0] - a[0]) * f - Math.sin(angle) * off, y = a[1] + (b[1] - a[1]) * f + Math.cos(angle) * off;
  s.g.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(angle * 180 / Math.PI).toFixed(1)}) scale(${zoom})`);
}
const calm = matchMedia("(prefers-reduced-motion: reduce)");
function paintTrains() {
  if (!layer) return;
  const next = new Set([nearest(1), nearest(-1)].filter(Boolean).map(t => t.id)), ids = new Set(trains.map(t => t.id));
  shown.forEach((s, id) => { if (!ids.has(id)) { cancelAnimationFrame(s.frame); s.g.remove(); shown.delete(id); } });
  for (const t of trains) {
    let s = shown.get(t.id);
    if (!s) {
      const g = el("g", {}, layer);
      el("rect", { x: -13, y: -7, width: 26, height: 14, rx: 6 }, g); el("path", { d: "M1 -3 L4.5 0 L1 3" }, g);
      s = { g, at: t.at, to: t.at, dir: t.dir }; shown.set(t.id, s);
    }
    s.g.setAttribute("class", next.has(t.id) ? "train next" : "train");
    if (next.has(t.id)) layer.append(s.g);
    s.dir = t.dir;
    if (s.to === t.at) { place(s); continue; }
    cancelAnimationFrame(s.frame); s.to = t.at;
    if (calm.matches || Math.abs(t.at - s.at) > 1.5) { s.at = t.at; place(s); continue; }
    const from = s.at, began = performance.now();
    const step = now => {
      const p = Math.min(1, Math.max(0, (now - began) / 2500)), e = p * p * (3 - 2 * p);
      s.at = from + (t.at - from) * e; place(s);
      if (p < 1) s.frame = requestAnimationFrame(step);
    };
    s.frame = requestAnimationFrame(step);
  }
}

// ---- Words ----
const say = m => m === "BRD" ? "Boarding" : m === "ARR" ? "Arriving" : m + " min";
function paintRow(id, dir, fallback) {
  const list = arrivals ? arrivals[dir] : [], first = list[0], t = nearest(dir);
  const part = (cls, text) => { const d = document.createElement("div"); d.className = cls; d.textContent = text; return d; };
  const later = list.slice(1, 3).map(a => a.min).filter(m => /^\d+$/.test(m));
  $(id).replaceChildren(
    part("dest", "To " + (first && first.name || fallback)),
    part("time", first ? say(first.min) : "–"),
    part("where", t ? "Nearest train: " + whereIs(t).replace(/^./, c => c.toLowerCase()) : positionsAt ? "No train on its way yet" : "Finding trains"),
    part("then", later.length ? "then " + later.join(", ") + " min" : first || !arrivals ? "" : "No times listed"));
}
function paintStatus() {
  const s = $("status"), oldest = Math.min(positionsAt, arrivalsAt), age = Date.now() - oldest, stale = oldest > 0 && age > STALE_MS;
  document.body.classList.toggle("stale", stale);
  s.classList.toggle("warn", stale || !!problem || demo);
  const text = demo ? "Sample trains, not real" : problem ? problem : !key ? "Add a key to start" : !oldest ? "Loading"
    : stale ? "Last updated " + new Date(oldest).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Live";
  if (s.textContent !== text) s.textContent = text;
}
function paint() { paintTrains(); paintRow("east", 1, "Glenmont"); paintRow("west", -1, "Shady Grove"); paintStatus(); }

// ---- Sample data, in WMATA's shape, so that it takes the same path as the real thing ----
const PER = 12; // circuits between two stations
function sample(path) {
  const id = (track, n) => track * 1000 + n;
  if (path.includes("StandardRoutes")) return { StandardRoutes: [1, 2].map(track => ({ LineCode: "RD", TrackNum: track,
    TrackCircuits: Array.from({ length: LAST * PER + 1 }, (_, n) => ({ SeqNum: n, CircuitId: id(track, n), StationCode: n % PER ? null : STATIONS[n / PER].code })) })) };
  const total = LAST * PER, now = Date.now() / 12000, gap = 44, list = [];
  for (let k = 0; k * gap < total; k++) for (const dir of [1, 2]) {
    const n = Math.floor((now + k * gap + dir * 17) % (Math.ceil(total / gap) * gap));
    if (n <= total) list.push({ TrainId: `${dir}-${k}`, LineCode: "RD", ServiceType: "Normal", DirectionNum: dir, CircuitId: id(dir, dir === 1 ? n : total - n), DestinationStationCode: dir === 1 ? "B11" : "A15", n: dir === 1 ? n : total - n });
  }
  if (path.includes("TrainPositions/TrainPositions")) return { TrainPositions: list };
  return { Trains: list.map(t => ({ t, away: (HOME * PER - t.n) * (t.DirectionNum === 1 ? 1 : -1) })).filter(x => x.away >= 0).sort((a, b) => a.away - b.away)
    .map(({ t, away }) => ({ Line: "RD", Group: String(t.DirectionNum), DestinationCode: t.DestinationStationCode, DestinationName: t.DirectionNum === 1 ? "Glenmont" : "Shady Grove", Min: away === 0 ? "BRD" : away < 5 ? "ARR" : String(Math.round(away / 5)) })) };
}

// ---- Controls ----
function openDialog(message = "") {
  $("error").textContent = message; $("key").value = ""; $("forget").hidden = !key;
  if (!$("dialog").open) $("dialog").showModal();
}
$("settings").addEventListener("click", () => openDialog());
$("form").addEventListener("submit", e => {
  e.preventDefault();
  const value = $("key").value.trim();
  if (!/^[\w-]{16,128}$/.test(value)) { $("error").textContent = "That doesn’t look like a WMATA key."; return; }
  stop(); reset(); key = value; demo = false; store.set("wmata-key", key);
  $("dialog").close(); paint(); start();
});
$("demo").addEventListener("click", () => { stop(); reset(); demo = true; $("dialog").close(); start(); });
$("forget").addEventListener("click", () => { stop(); reset(); key = ""; demo = false; store.remove("wmata-key"); store.remove("circuits"); paint(); openDialog("Key removed."); });
document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => {
  view = b.dataset.view;
  document.querySelectorAll("[data-view]").forEach(o => o.setAttribute("aria-pressed", String(o === b)));
  drawMap(); paintTrains();
}));
document.addEventListener("visibilitychange", () => document.hidden ? stop() : start());
new ResizeObserver(() => { drawMap(); paintTrains(); }).observe($("map"));
drawMap(); paint();
if (key || demo) start(); else openDialog();
