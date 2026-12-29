"use strict";
// The panels: favorites, stations, alerts and settings.
const h = (tag, props, ...kids) => {
  const n = document.createElement(tag);
  for (const k in props) k.startsWith("on") ? n.addEventListener(k.slice(2), props[k]) : props[k] === false || props[k] == null ? 0 : n.setAttribute(k, props[k] === true ? "" : props[k]);
  n.append(...kids.flat(9).filter(k => k != null && k !== false && k !== ""));
  return n;
};
const badge = l => h("span", { class: "badge " + l, role: "img", "aria-label": LINES[l].name + " Line" }, l);
const badges = lines => h("span", { class: "badges" }, lines.map(badge));
const say = m => m === "BRD" ? "Boarding" : m === "ARR" ? "Arriving" : m + " min";
const clock = t => { const [H, M] = t.split(":").map(Number); return `${H % 12 || 12}:${String(M).padStart(2, "0")} ${H % 24 < 12 ? "am" : "pm"}`; };
const alertsFor = lines => (state.alerts || []).filter(a => a.lines.some(l => lines.includes(l)));

// Redraws only what changed, and keeps the keyboard's place
function swap(box, nodes) {
  const next = h("div", {}, nodes);
  if (box.innerHTML === next.innerHTML) return;
  const key = box.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  box.replaceChildren(...next.childNodes);
  if (key) box.querySelector(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

function stationRow(s, note) {
  return h("a", { class: "item", href: "#" + s.id, "data-k": "s" + s.id }, h("span", { class: "grow" }, s.name, note && h("small", {}, note)), badges(s.lines));
}
function favoriteCard(id) {
  const s = STATIONS.get(id), groups = state.arrivals?.get(id) || [];
  const rows = groups.map(g => {
    const later = g.trains.slice(1, 3).map(t => t.min).filter(m => /^\d+$/.test(m)), t = nearest(id, g.dir, g.lines);
    return h("span", { class: "row" },
      h("span", { class: "dest" }, "To " + g.trains[0].to), h("span", { class: "time" }, say(g.trains[0].min)),
      h("span", { class: "where" }, t ? "Nearest train: " + whereIs(t) : state.positionsAt ? "No train on its way yet" : "Finding trains"),
      h("span", { class: "then" }, later.length ? "then " + later.join(", ") + " min" : ""));
  });
  return h("a", { class: "card", href: "#" + id, "data-k": "f" + id },
    h("span", { class: "cardhead" }, h("strong", {}, s.name), badges(s.lines)),
    rows.length ? rows : h("span", { class: "where" }, state.arrivals ? "No trains listed right now" : "Finding trains"));
}
function homePanel() {
  if (view.query) {
    const w = letters(view.query), hits = [...STATIONS.values()].filter(s => letters(s.name).includes(w)).sort((a, b) => (letters(b.name).startsWith(w) - letters(a.name).startsWith(w)) || a.name.localeCompare(b.name));
    return w && hits.length ? hits.map(s => stationRow(s)) : [h("p", { class: "note" }, "No station matches.")];
  }
  return [
    h("h2", {}, "Favorites"),
    view.favorites.length ? view.favorites.map(favoriteCard) : h("p", { class: "note" }, "Open a station and choose Add to favorites."),
    h("div", { class: "headrow" }, h("h2", {}, "Nearby"), h("button", { type: "button", class: "link", onclick: locate, "data-k": "near" }, view.near ? "Update" : "Use my location")),
    view.nearNote && h("p", { class: "note" }, view.nearNote),
    (view.near || []).map(n => stationRow(STATIONS.get(n.id), `${n.miles < 10 ? n.miles.toFixed(1) : Math.round(n.miles)} mi`)),
  ];
}
function locate() {
  if (!navigator.geolocation) { view.nearNote = "This browser can’t share your location."; return paint(); }
  view.nearNote = "Finding you"; paint();
  navigator.geolocation.getCurrentPosition(({ coords: c }) => {
    const rad = Math.PI / 180;
    view.near = [...STATIONS.values()].map(s => ({ id: s.id, miles: 69.1 * Math.hypot(s.lat - c.latitude, (s.lon - c.longitude) * Math.cos(c.latitude * rad)) })).sort((a, b) => a.miles - b.miles).slice(0, 4);
    view.nearNote = ""; paint();
  }, e => { view.nearNote = e.code === 1 ? "Location is off for this site. Search for a station instead." : "Couldn’t find your location. Try again."; paint(); }, { timeout: 10000, maximumAge: 60000 });
}
function stationPanel(id) {
  const s = STATIONS.get(id), groups = state.arrivals?.get(id) || [], fav = view.favorites.includes(id), alerts = alertsFor(s.lines);
  const times = state.times.get(id + SERVICE_DAY()), out = state.outages?.list.filter(o => s.codes.includes(o.StationCode)) || [];
  return [
    h("a", { class: "back", href: "#", "data-k": "back" }, "‹ Stations"),
    h("div", { class: "title" }, h("h2", {}, s.name), badges(s.lines)),
    h("div", { class: "actions" },
      h("button", { type: "button", class: "chip", "data-k": "fav", "aria-pressed": String(fav), onclick: () => toggleFavorite(id) }, fav ? "★ Favorite" : "☆ Add to favorites"),
      wake.able && h("button", { type: "button", class: "chip", "data-k": "wake", "aria-pressed": String(wake.want), onclick: toggleWake }, wake.want ? "Screen stays on" : "Keep screen on"),
      h("a", { class: "chip", "data-k": "walk", target: "_blank", rel: "noopener", href: `https://maps.apple.com/?daddr=${s.lat},${s.lon}&dirflg=w` }, "Directions")),
    alerts.length > 0 && h("a", { class: "warnrow", href: "#alerts", "data-k": "al" }, `${alerts.length} alert${alerts.length === 1 ? "" : "s"} on ${s.lines.length === 1 ? "this line" : "these lines"}`),
    groups.length ? groups.map(g => {
      const t = nearest(id, g.dir, g.lines);
      return h("section", { class: "group" },
        h("h3", {}, "To " + g.to.join(" or ")),
        t && h("p", { class: "where" }, "Nearest train: " + whereIs(t)),
        g.trains.slice(0, 4).map(t => h("div", { class: "arrival" }, badge(t.line), h("span", { class: "grow" }, t.to, t.cars && h("small", {}, t.cars + " cars")), h("span", { class: "time" }, say(t.min)))));
    }) : h("p", { class: "note" }, state.arrivals ? "No trains listed right now." : "Finding trains"),
    times?.length > 0 && h("section", { class: "group" }, h("h3", {}, "First and last trains today"),
      h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "To"), h("th", { scope: "col" }, "First"), h("th", { scope: "col" }, "Last"))),
        h("tbody", {}, times.map(t => h("tr", {}, h("td", {}, t.to), h("td", {}, t.first ? clock(t.first) : "–"), h("td", {}, t.last ? clock(t.last) : "–")))))),
    out.length > 0 && h("section", { class: "group" }, h("h3", {}, "Out of service"), out.map(o => h("p", { class: "outage" }, o.LocationDescription || o.UnitType,
      Date.parse(o.EstimatedReturnToService) && h("small", {}, "Expected back " + new Date(o.EstimatedReturnToService).toLocaleDateString([], { month: "short", day: "numeric" }))))),
  ];
}
function alertsPanel() {
  const list = state.alerts;
  return [
    h("h2", {}, "Alerts"),
    !list ? h("p", { class: "note" }, state.alertsFailed ? "Couldn’t load alerts. Trying again soon." : state.key || state.demo ? "Loading alerts" : "Add a key to see alerts.") : [
      h("ul", { class: "lines" }, Object.keys(LINES).map(l => { const n = alertsFor([l]).length; return h("li", {}, badge(l), h("span", { class: "grow" }, LINES[l].name), h("span", { class: n ? "bad" : "ok" }, n ? `${n} alert${n === 1 ? "" : "s"}` : "No alerts")); })),
      list.map(a => h("article", { class: "alert" }, a.lines.length > 0 && badges(a.lines), h("p", {}, a.text), a.at && h("small", {}, "Updated " + new Date(a.at).toLocaleDateString([], { month: "short", day: "numeric" })))),
      state.alertsFailed && h("p", { class: "note" }, "Couldn’t refresh. These may be out of date.")],
  ];
}
function toggleFavorite(id) {
  view.favorites = view.favorites.includes(id) ? view.favorites.filter(f => f !== id) : [...view.favorites, id];
  store.set("favorites", JSON.stringify(view.favorites)); paint(); redraw();
}

// ---- Keep the screen on ----
const wake = { able: "wakeLock" in navigator, want: false, lock: null };
async function holdWake() { if (wake.want && !document.hidden) try { wake.lock = await navigator.wakeLock.request("screen"); } catch { wake.want = false; paint(); } }
async function toggleWake() { wake.want = !wake.want; if (wake.want) await holdWake(); else { wake.lock?.release(); wake.lock = null; } paint(); }

// ---- Painting ----
function paintStatus() {
  const s = $("status"), oldest = Math.min(state.positionsAt, state.arrivalsAt), stale = oldest > 0 && Date.now() - oldest > STALE_MS;
  document.body.classList.toggle("stale", stale);
  s.classList.toggle("warn", stale || !!state.problem || state.demo);
  const text = state.demo ? "Sample trains, not real" : state.problem ? state.problem : !state.key ? "Add a key to start" : !oldest ? "Loading"
    : stale ? "Last updated " + new Date(oldest).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Live";
  if (s.textContent !== text) s.textContent = text;
}
function paint() {
  swap($("panel"), view.station && !view.query ? stationPanel(view.station) : homePanel());
  swap($("alerts"), alertsPanel());
  paintMap(); paintStatus();
  const n = state.alerts?.length || 0, tab = document.querySelector('[data-tab="alerts"]');
  tab.textContent = n ? `Alerts (${n})` : "Alerts";
}
function route() {
  const id = location.hash.slice(1), was = view.station;
  view.tab = id === "map" || id === "alerts" ? id : "trains";
  if (view.tab === "trains") view.station = STATIONS.has(id) ? id : null;
  if (view.query) { view.query = ""; $("search").value = ""; }
  document.body.dataset.view = view.tab;
  $("alerts").hidden = view.tab !== "alerts"; $("trains").hidden = view.tab === "alerts";
  document.querySelectorAll("[data-tab]").forEach(a => { a.dataset.tab === view.tab ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"); });
  if (view.tab === "trains" && view.station !== was) {
    $("side").scrollTop = 0;
    if (view.station) { loadStation(view.station); if (W && cam.k) { const [x, y] = px(view.station); if (x < 30 || y < 70 || x > W - 30 || y > H - 30 || cam.k < 1500) { if (only && !STATIONS.get(view.station).lines.includes(only)) filter(null); around(view.station); } } }
  }
  paint(); redraw();
}
function filter(line) {
  only = line;
  document.querySelectorAll("#filters button").forEach(b => b.setAttribute("aria-pressed", String((b.dataset.line || null) === only)));
}
for (const l of [null, ...Object.keys(LINES)]) $("filters").append(h("button", { type: "button", "data-line": l || "", "aria-pressed": String(!l), "aria-label": l ? LINES[l].name + " Line" : "All lines", class: l || "all",
  onclick: () => { filter(l); fit(l ? LINES[l].stops : [...STATIONS.keys()]); paintMap(); } }, l || "All"));

// ---- Controls ----
function openDialog(message = "") {
  $("error").textContent = message; $("key").value = ""; $("forget").hidden = !state.key;
  if (!$("dialog").open) $("dialog").showModal();
}
$("settings").addEventListener("click", () => openDialog());
$("form").addEventListener("submit", e => {
  e.preventDefault();
  const value = $("key").value.trim();
  if (!/^[\w-]{16,128}$/.test(value)) { $("error").textContent = "That doesn’t look like a WMATA key."; return; }
  stop(); reset(); state.key = value; state.demo = false; store.set("wmata-key", value);
  $("dialog").close(); paint(); start();
});
$("demo").addEventListener("click", () => { stop(); reset(); state.demo = true; $("dialog").close(); start(); });
$("forget").addEventListener("click", () => { stop(); reset(); state.key = ""; state.demo = false; store.remove("wmata-key"); store.remove("circuits2"); paint(); openDialog("Key removed."); });
$("search").addEventListener("input", e => { view.query = e.target.value.trim(); $("side").scrollTop = 0; paint(); });
document.addEventListener("visibilitychange", () => { document.hidden ? stop() : (start(), holdWake()); });
window.addEventListener("hashchange", route);
route();
if (state.key || state.demo) start(); else openDialog();
