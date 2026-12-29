"use strict";
// Data: WMATA calls, and the logic that works out where trains are.
const API = "https://api.wmata.com/";
const POSITIONS_MS = 10000, ARRIVALS_MS = 20000, ALERTS_MS = 90000, STALE_MS = 45000, ROUTE_MS = 7 * 86400000;

const STATIONS = new Map(Object.entries(STATION_ROWS).map(([id, [name, short, lat, lon, more]]) =>
  [id, { id, name, short, lat, lon, codes: [id, ...more], lines: Object.keys(LINES).filter(l => LINES[l].stops.includes(id)) }]));
const HOME_OF = new Map([...STATIONS.values()].flatMap(s => s.codes.map(c => [c, s.id]))); // platform code -> station
const stopIndex = (line, code) => LINES[line].stops.indexOf(HOME_OF.get(code) || "");

const $ = id => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: lasts until the page closes */ } },
  remove(k) { try { localStorage.removeItem(k); } catch { /* nothing saved */ } },
  json(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
};
const state = {
  key: store.get("wmata-key") || "", demo: new URLSearchParams(location.search).has("demo"),
  circuits: null, trains: [], arrivals: null, alerts: null, alertsFailed: false,
  positionsAt: 0, arrivalsAt: 0, problem: "", times: new Map(), outages: null,
};
const saved = store.json("favorites");
const view = { tab: "trains", station: null, favorites: Array.isArray(saved) ? saved.filter(id => STATIONS.has(id)) : ["B35"], query: "", near: null, nearNote: "" };
let session = 0, timers = [];

class ApiError extends Error { constructor(status) { super("HTTP " + status); this.status = status; } }
async function api(path) {
  if (state.demo) return sample(path);
  const r = await fetch(API + path, { headers: { api_key: state.key }, cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new ApiError(r.status);
  return r.json();
}

// ---- Train places ----
// For each line, gives every track circuit a place: 17.5 is halfway between stops 17 and 18.
function indexCircuits(routes) {
  const out = {};
  for (const route of routes) {
    if (!LINES[route.LineCode]) continue;
    const map = out[route.LineCode] ||= {};
    const list = [...route.TrackCircuits].sort((a, b) => a.SeqNum - b.SeqNum);
    const stops = list.map((c, i) => ({ i, at: c.StationCode ? stopIndex(route.LineCode, c.StationCode) : -1 })).filter(s => s.at >= 0);
    if (stops.length < 2) continue;
    let k = 0;
    list.forEach((c, i) => {
      while (k < stops.length - 2 && i > stops[k + 1].i) k++;
      const a = stops[k], b = stops[k + 1], f = Math.min(1, Math.max(0, (i - a.i) / (b.i - a.i)));
      map[c.CircuitId] = +(a.at + (b.at - a.at) * f).toFixed(3);
    });
  }
  if (!Object.keys(out).length) throw new Error("No track data");
  return out;
}
async function loadCircuits() {
  if (state.circuits) return;
  const saved = state.demo ? null : store.json("circuits2");
  if (saved && Date.now() - saved.at < ROUTE_MS) { state.circuits = saved.map; return; }
  const data = await api("TrainPositions/StandardRoutes?contentType=json");
  state.circuits = indexCircuits(data.StandardRoutes || []);
  if (!state.demo) { store.remove("circuits"); store.set("circuits2", JSON.stringify({ at: Date.now(), map: state.circuits })); }
}
function readTrains(list) {
  const out = [];
  for (const t of list) {
    if (!LINES[t.LineCode] || t.ServiceType !== "Normal") continue;
    // A train off its usual route is drawn on another line that uses the same track
    const on = [t.LineCode, ...Object.keys(LINES)].find(l => state.circuits[l]?.[t.CircuitId] !== undefined);
    if (!on) continue;
    const at = state.circuits[on][t.CircuitId], end = t.DestinationStationCode ? stopIndex(on, t.DestinationStationCode) : -1;
    const dir = end >= 0 && Math.abs(end - at) > 0.5 ? Math.sign(end - at) : t.DirectionNum === 1 ? 1 : -1;
    out.push({ id: String(t.TrainId), line: t.LineCode, on, at, dir, end });
  }
  return out;
}
// The closest train that has yet to leave the station and runs at least that far
function nearest(id, dir, lines) {
  let best = null, gap = Infinity;
  for (const t of state.trains) {
    if (t.dir !== dir || !lines.includes(t.line)) continue;
    const here = LINES[t.on].stops.indexOf(id), g = (here - t.at) * dir;
    if (here < 0 || g <= -0.04 || g >= gap || (t.end >= 0 && (t.end - here) * dir < 0)) continue;
    best = t; gap = g;
  }
  return best && { ...best, stops: Math.ceil(gap - 0.06) };
}
function whereIs(t) {
  const name = i => STATIONS.get(LINES[t.on].stops[i]).short, i = Math.round(t.at);
  const place = Math.abs(t.at - i) < 0.06 ? "at " + name(i)
    : (from => "between " + name(from) + " and " + name(from + t.dir))(t.dir > 0 ? Math.floor(t.at) : Math.ceil(t.at));
  return t.stops > 0 ? `${place}, ${t.stops} stop${t.stops === 1 ? "" : "s"} away` : place;
}

// ---- Arrivals ----
// WMATA shortens names ("Shady Grv", "NewCrlton") and often leaves the code out. Finds the station meant.
const letters = s => s.toLowerCase().replace(/[^a-z]/g, "");
function within(small, big) { let i = 0; for (const c of big) if (c === small[i]) i++; return i === small.length; }
const known = new Map();
function destination(line, name) {
  const k = line + name;
  if (known.has(k)) return known.get(k);
  const w = letters(name), hits = w.length < 4 ? [] : LINES[line].stops.map(id => STATIONS.get(id)).filter(s => within(w, letters(s.name)));
  const hit = hits.find(s => letters(s.name)[0] === w[0]) || (hits.length === 1 ? hits[0] : null);
  known.set(k, hit ? hit.id : null);
  return known.get(k);
}
const order = m => m === "BRD" ? -2 : m === "ARR" ? -1 : Number(m);
// station -> groups of trains going the same way. The platform side (Group) can't tell: when
// trains single track, one side serves both directions.
function readArrivals(list) {
  const out = new Map();
  for (const t of list) {
    const id = HOME_OF.get(t.LocationCode);
    if (!id || !LINES[t.Line] || !/^(BRD|ARR|\d+)$/.test(t.Min || "")) continue;
    const name = t.DestinationName || t.Destination || "", end = HOME_OF.get(t.DestinationCode) || destination(t.Line, name);
    const a = LINES[t.Line].stops.indexOf(id), b = end ? LINES[t.Line].stops.indexOf(end) : -1;
    if (end === id) continue; // ends here
    const dir = a >= 0 && b >= 0 ? Math.sign(b - a) : t.Group === "1" ? 1 : -1;
    const groups = out.get(id) || out.set(id, new Map()).get(id), k = t.LocationCode + (dir > 0 ? "1" : "2");
    const g = groups.get(k) || groups.set(k, { key: k, dir, trains: [] }).get(k);
    g.trains.push({ line: t.Line, min: t.Min, cars: /^\d$/.test(t.Car || "") ? t.Car : "", to: end ? STATIONS.get(end).short : name || "Unknown" });
  }
  for (const [id, groups] of out) out.set(id, [...groups.values()].sort((a, b) => a.key < b.key ? -1 : 1).map(g => {
    g.trains.sort((a, b) => order(a.min) - order(b.min));
    g.to = [...new Set(g.trains.map(t => t.to))].slice(0, 3); g.lines = [...new Set(g.trains.map(t => t.line))];
    return g;
  }));
  return out;
}
const readAlerts = list => list.map(i => ({
  lines: String(i.LinesAffected || "").split(/[;\s]+/).filter(l => LINES[l]), text: String(i.Description || "").trim(), at: Date.parse(i.DateUpdated),
})).filter(i => i.text);

// ---- Station details ----
const SERVICE_DAY = () => new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "America/New_York" }).format(Date.now() - 3 * 3600000);
async function loadStation(id) {
  const mine = session, s = STATIONS.get(id), day = SERVICE_DAY();
  if (!state.key && !state.demo) return;
  const jobs = [];
  if (!state.times.has(id + day)) jobs.push((async () => {
    const all = await Promise.all(s.codes.map(c => api("Rail.svc/json/jStationTimes?StationCode=" + c)));
    const first = {}, last = {};
    for (const st of all.flatMap(d => d.StationTimes || [])) {
      for (const t of st[day]?.FirstTrains || []) first[t.DestinationStation] = t.Time;
      for (const t of st[day]?.LastTrains || []) last[t.DestinationStation] = t.Time;
    }
    const rows = [...new Set([...Object.keys(first), ...Object.keys(last)])].filter(c => HOME_OF.has(c))
      .map(c => ({ to: STATIONS.get(HOME_OF.get(c)).short, first: first[c], last: last[c] }));
    if (mine === session) state.times.set(id + day, rows);
  })());
  if (!state.outages || Date.now() - state.outages.at > 600000) jobs.push((async () => {
    const d = await api("Incidents.svc/json/ElevatorIncidents");
    if (mine === session) state.outages = { at: Date.now(), list: d.ElevatorIncidents || [] };
  })());
  await Promise.allSettled(jobs);
  if (jobs.length && mine === session) paint();
}

// ---- Polling ----
function explain(e) {
  if (e.status === 401 || e.status === 403) return "WMATA rejected this key";
  if (e.status === 429) return "Too many requests, retrying";
  if (e.status) return "WMATA is having trouble";
  return navigator.onLine === false ? "You’re offline" : "Can’t reach WMATA";
}
async function run(task, mine) {
  try { await task(); if (mine === session) state.problem = ""; }
  catch (e) {
    if (mine !== session) return;
    state.problem = explain(e);
    if (e.status === 401 || e.status === 403) { stop(); openDialog(state.problem + ". Check it and try again."); }
  }
  paint();
}
const loadPositions = mine => run(async () => {
  await loadCircuits();
  const data = await api("TrainPositions/TrainPositions?contentType=json");
  if (mine !== session) return;
  state.trains = readTrains(data.TrainPositions || []); state.positionsAt = Date.now();
}, mine);
const loadArrivals = mine => run(async () => {
  const data = await api("StationPrediction.svc/json/GetPrediction/All");
  if (mine !== session) return;
  state.arrivals = readArrivals(data.Trains || []); state.arrivalsAt = Date.now();
}, mine);
async function loadAlerts(mine) {
  let list = null;
  try { list = readAlerts((await api("Incidents.svc/json/Incidents")).Incidents || []); } catch { /* shown in Alerts */ }
  if (mine !== session) return;
  state.alertsFailed = !list; if (list) state.alerts = list;
  paint();
}
function stop() { timers.forEach(clearInterval); timers = []; session++; }
function start() {
  stop();
  if (document.hidden || (!state.key && !state.demo)) return;
  const mine = session;
  loadPositions(mine); loadArrivals(mine); loadAlerts(mine);
  timers = [setInterval(() => loadPositions(mine), POSITIONS_MS), setInterval(() => loadArrivals(mine), ARRIVALS_MS),
    setInterval(() => loadAlerts(mine), ALERTS_MS), setInterval(paintStatus, 1000)];
  if (view.station) loadStation(view.station);
}
function reset() {
  Object.assign(state, { trains: [], arrivals: null, alerts: null, alertsFailed: false, circuits: null, positionsAt: 0, arrivalsAt: 0, problem: "", outages: null });
  state.times.clear();
}

// ---- Sample data, in WMATA's shape, so that it takes the same path as the real thing ----
const PER = 12; // circuits between two stops
const PLATFORM = { A01: ["OR SV BL", "C01"], B01: ["YL GR", "F01"], B06: ["YL GR", "E06"], D03: ["YL GR", "F03"] }; // transfer stations
const NUM = Object.fromEntries(Object.keys(LINES).map((l, i) => [l, (i + 1) * 10000]));
function sampleTrains() {
  const now = Date.now() / 12000, list = [];
  for (const line in LINES) {
    const stops = LINES[line].stops, total = (stops.length - 1) * PER, gap = line === "RD" ? 44 : 70, loop = Math.ceil(total / gap) * gap;
    for (let k = 0; k * gap < loop; k++) for (const dir of [1, 2]) {
      const n = Math.floor((now + k * gap + dir * 17 + NUM[line] / 700) % loop);
      if (n <= total) list.push({ TrainId: line + dir + k, LineCode: line, ServiceType: "Normal", DirectionNum: dir, n: dir === 1 ? n : total - n,
        CircuitId: NUM[line] + dir * 1000 + (dir === 1 ? n : total - n), DestinationStationCode: dir === 1 ? stops.at(-1) : stops[0] });
    }
  }
  return list;
}
function sample(path) {
  if (path.includes("StandardRoutes")) return { StandardRoutes: Object.keys(LINES).flatMap(line => [1, 2].map(track => ({ LineCode: line, TrackNum: track,
    TrackCircuits: Array.from({ length: (LINES[line].stops.length - 1) * PER + 1 }, (_, n) => ({ SeqNum: n, CircuitId: NUM[line] + track * 1000 + n, StationCode: n % PER ? null : LINES[line].stops[n / PER] })) }))) };
  if (path.includes("TrainPositions/TrainPositions")) return { TrainPositions: sampleTrains() };
  if (path.includes("GetPrediction")) return { Trains: sampleTrains().flatMap(t => LINES[t.LineCode].stops.map((id, i) => {
    const away = (i * PER - t.n) * (t.DirectionNum === 1 ? 1 : -1);
    return away < 0 ? null : { Line: t.LineCode, Car: "8", LocationCode: PLATFORM[id]?.[0].includes(t.LineCode) ? PLATFORM[id][1] : id, Group: String(t.DirectionNum), DestinationCode: t.DestinationStationCode,
      DestinationName: STATIONS.get(t.DestinationStationCode).name, Min: away === 0 ? "BRD" : away < 5 ? "ARR" : String(Math.round(away / 5)) };
  }).filter(Boolean)) };
  if (path.includes("ElevatorIncidents")) return { ElevatorIncidents: [{ UnitType: "ELEVATOR", StationCode: "B35", LocationDescription: "Sample: elevator between street and mezzanine", EstimatedReturnToService: "2030-01-01T23:59:59" }] };
  if (path.includes("Incidents")) return { Incidents: [{ LinesAffected: "RD;", Description: "Sample alert: trains are single tracking between two stations. Expect delays.", DateUpdated: new Date().toISOString() }] };
  const id = path.slice(-3), day = { FirstTrains: [], LastTrains: [] };
  for (const l of STATIONS.get(HOME_OF.get(id)).lines) for (const e of [LINES[l].stops[0], LINES[l].stops.at(-1)]) if (e !== id) {
    day.FirstTrains.push({ Time: "05:15", DestinationStation: e }); day.LastTrains.push({ Time: "00:10", DestinationStation: e });
  }
  return { StationTimes: [Object.fromEntries("Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" ").map(d => [d, day]))] };
}
