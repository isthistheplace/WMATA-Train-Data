// Cloudflare Worker behind the website. It adds the WMATA key, which is stored as the
// Worker's WMATA_API_KEY secret, so visitors don't need one. It answers only this
// website: WMATA's terms don't allow an open data service for others.
const SITE = "https://isthistheplace.github.io";
const FEEDS = { // path: [WMATA path, seconds to reuse an answer]
  "/positions": ["TrainPositions/TrainPositions?contentType=json", 7],
  "/arrivals": ["StationPrediction.svc/json/GetPrediction/All", 15],
  "/alerts": ["Incidents.svc/json/Incidents", 60],
  "/elevators": ["Incidents.svc/json/ElevatorIncidents", 300],
  "/routes": ["TrainPositions/StandardRoutes?contentType=json", 86400],
};
const recent = new Map(); // path -> { until, body }

async function load(path, key) {
  const r = await fetch("https://api.wmata.com/" + path, { headers: { api_key: key }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error("WMATA answered " + r.status);
  return r.text();
}
function reply(status, body, seconds) {
  return new Response(body, { status, headers: {
    "Content-Type": "application/json", "Access-Control-Allow-Origin": SITE, "Vary": "Origin",
    "Cache-Control": seconds ? "private, max-age=" + Math.min(seconds, 3600) : "no-store", "X-Content-Type-Options": "nosniff",
  } });
}
const problem = (status, error) => reply(status, JSON.stringify({ error }));

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.headers.get("Origin") !== SITE) return problem(403, "This server only answers its own website.");
    if (request.method !== "GET") return problem(405, "Only GET is allowed.");
    const station = pathname.match(/^\/times\/([A-Z]\d\d)$/);
    const feed = station ? ["Rail.svc/json/jStationTimes?StationCode=" + station[1], 3600] : Object.hasOwn(FEEDS, pathname) ? FEEDS[pathname] : null;
    if (!feed) return problem(404, "Not found.");
    if (env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
      if (!success) return problem(429, "Too many requests.");
    }
    const key = (env.WMATA_API_KEY || "").trim();
    if (!key) return problem(503, "The WMATA_API_KEY secret is missing.");

    const [path, seconds] = feed;
    try {
      let hit = recent.get(path);
      if (!hit || hit.until < Date.now()) {
        hit = { body: await load(path, key), until: Date.now() + seconds * 1000 };
        recent.set(path, hit);
      }
      return reply(200, hit.body, seconds > 60 ? seconds : 0);
    } catch (e) {
      console.error(path, e.message);
      return problem(502, "WMATA is having trouble.");
    }
  },
};
