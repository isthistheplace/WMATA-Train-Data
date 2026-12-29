"""Prints live NYC Subway or Metro-North information for one station. No API key.

Usage: python3 scripts/ny_now.py subway|mnr STATION [TOWARD] [LINE]
TOWARD is any station further along the trip, or uptown/downtown (subway), or
inbound/outbound (Metro-North). Blank means both directions.
LINE narrows subway stations that share a name, such as 86 St.
Needs gtfs-realtime-bindings.
"""
import csv
import io
import json
import re
import sys
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")
BASE = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/"
SYSTEMS = {
    "subway": {
        "name": "NYC Subway",
        "static": "https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip",
        "feeds": ["nyct%2Fgtfs" + s for s in ("", "-ace", "-bdfm", "-g", "-jz", "-nqrw", "-l", "-si")],
        "alerts": "camsys%2Fsubway-alerts.json",
    },
    "mnr": {
        "name": "Metro-North",
        "static": "https://rrgtfsfeeds.s3.amazonaws.com/gtfsmnr.zip",
        "feeds": ["mnr%2Fgtfs-mnr"],
        "alerts": "camsys%2Fmnr-alerts.json",
    },
}


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "transit-now"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read()


def plain(text):
    words = {"street": "st", "square": "sq", "avenue": "av", "ave": "av", "terminal": ""}
    parts = re.findall(r"[a-z0-9]+", (text or "").lower())
    parts = [re.sub(r"(?<=\d)(st|nd|rd|th)$", "", words.get(p, p)) for p in parts]
    return "".join(parts)


class Static:
    def __init__(self, blob):
        self.zip = zipfile.ZipFile(io.BytesIO(blob))

    def rows(self, name):
        if name not in self.zip.namelist():
            return []
        return csv.DictReader(io.TextIOWrapper(self.zip.open(name), "utf-8-sig"))


def station_lines(static, system):
    """Parent station id -> set of route names that are scheduled to stop there."""
    routes = {r["route_id"]: r.get("route_short_name") or r.get("route_long_name") for r in static.rows("routes.txt")}
    trip_route = {t["trip_id"]: routes.get(t["route_id"], t["route_id"]) for t in static.rows("trips.txt")}
    lines = {}
    for s in static.rows("stop_times.txt"):
        stop = s["stop_id"][:-1] if system == "subway" else s["stop_id"]
        lines.setdefault(stop, set()).add(trip_route.get(s["trip_id"], "?"))
    return lines


def find_station(static, system, query, lines, line="", many=False):
    """Returns (name, set of stop ids). Exits with the choices if the name is unclear.

    many=True accepts every station of that name, which suits a place further along a trip."""
    stops = {s["stop_id"]: s["stop_name"] for s in static.rows("stops.txt")
             if system == "mnr" or s.get("location_type") == "1"}
    q = plain(query)
    if not q:
        sys.exit("No station given.")
    hits = [i for i, n in stops.items() if q == plain(n)]
    hits = hits or [i for i, n in stops.items() if plain(n).startswith(q)]
    hits = hits or [i for i, n in stops.items() if q in plain(n)]
    if line:
        hits = [i for i in hits if line.upper() in {x.upper() for x in lines.get(i, ())}]
    if not hits:
        sys.exit(f"'{query}' matches no station" + (f" on the {line}." if line else "."))
    # Platforms joined by a free transfer count as one station.
    group = {i: {i} for i in stops}
    for t in static.rows("transfers.txt"):
        a, b = t["from_stop_id"], t["to_stop_id"]
        if system == "subway" and a in group and b in group and group[a] is not group[b]:
            group[a] |= group[b]
            for x in group[b]:
                group[x] = group[a]
    groups = []
    for i in hits:
        if group[i] not in groups:
            groups.append(group[i])
    if len(groups) > 1 and many and len({stops[i] for i in hits}) == 1:
        return stops[hits[0]], set().union(*groups)
    if len(groups) > 1:
        choices = "; ".join(
            f"{stops[min(g & set(hits))]} [{' '.join(sorted(set().union(*(lines.get(i, set()) for i in g))))}]"
            for g in groups)
        sys.exit(f"'{query}' matches more than one station: {choices}. Give a fuller name or a LINE.")
    ids = set(groups[0])
    return stops[hits[0]], ids


def when_text(t, now):
    mins = int((t - now.timestamp()) // 60)
    return ("now" if mins <= 0 else f"{mins} min") + datetime.fromtimestamp(t, NY).strftime(" (%-I:%M %p)")


def parse_feed(blob):
    from google.transit import gtfs_realtime_pb2
    feed = gtfs_realtime_pb2.FeedMessage()
    feed.ParseFromString(blob)
    return feed


def stop_time(update):
    return (update.departure.time or update.arrival.time) or None


def subway_arrivals(feeds, ids, names, routes, target, want, now):
    """want is 'N', 'S' or ''; target is a set of parent ids the train must reach later."""
    positions = {}
    for feed in feeds:
        for e in feed.entity:
            if e.HasField("vehicle") and e.vehicle.stop_id:
                verb = {0: "arriving at", 1: "at", 2: "heading to"}[e.vehicle.current_status]
                at = e.vehicle.stop_id[:-1]
                positions[e.vehicle.trip.trip_id] = (at, f"{verb} {names.get(at, at)}")
    found = []
    for feed in feeds:
        for e in feed.entity:
            if not e.HasField("trip_update"):
                continue
            tu = e.trip_update
            ups = list(tu.stop_time_update)
            for n, u in enumerate(ups):
                parent, side = u.stop_id[:-1], u.stop_id[-1:]
                t = stop_time(u)
                if parent not in ids or not t or t < now.timestamp() - 30 or (want and side != want):
                    continue
                later = [x.stop_id[:-1] for x in ups[n + 1:]]
                if not later or (target and not target & set(later)):
                    continue
                way = {"N": "uptown", "S": "downtown"}.get(side, side)
                at, where = positions.get(tu.trip.trip_id, ("", "no position reported yet"))
                if at not in ids and at in later:
                    continue  # already past this station
                found.append((t, f"  {when_text(t, now)}: {routes.get(tu.trip.route_id, tu.trip.route_id)} to {names.get(later[-1], later[-1])}"
                                 f" ({way}), {where}"))
                break
    return [text for _, text in sorted(found)[:10]]


def service_time(day, hms):
    h, m, s = (int(x) for x in hms.split(":"))
    noon = datetime(day.year, day.month, day.day, 12, tzinfo=NY)
    return (noon - timedelta(hours=12) + timedelta(hours=h, minutes=m, seconds=s)).timestamp()


def active_services(static, day):
    stamp, weekday = day.strftime("%Y%m%d"), day.strftime("%A").lower()
    on = {c["service_id"] for c in static.rows("calendar.txt")
          if c["start_date"] <= stamp <= c["end_date"] and c[weekday] == "1"}
    for c in static.rows("calendar_dates.txt"):
        if c["date"] == stamp:
            (on.add if c["exception_type"] == "1" else on.discard)(c["service_id"])
    return on


def mnr_arrivals(static, feeds, ids, names, target, want, now):
    """Scheduled departures for the next few hours, with live times where the feed has them."""
    grand_central = {i for i, n in names.items() if plain(n) == "grandcentral"}
    trips = {t["trip_id"]: t for t in static.rows("trips.txt")}
    times = {}
    for s in static.rows("stop_times.txt"):
        times.setdefault(s["trip_id"], []).append(s)
    live = {}
    for feed in feeds:
        for e in feed.entity:
            if e.HasField("trip_update"):
                for key in (e.trip_update.trip.trip_id, e.id):
                    if key:
                        live.setdefault(key, e.trip_update)
    found = []
    for day in (now.date() - timedelta(days=1), now.date()):
        on = active_services(static, day)
        for tid, trip in trips.items():
            if trip["service_id"] not in on:
                continue
            seq = sorted(times.get(tid, []), key=lambda s: int(s["stop_sequence"]))
            for n, s in enumerate(seq[:-1]):
                if s["stop_id"] not in ids:
                    continue
                later = {x["stop_id"] for x in seq[n + 1:]}
                if target and not target & later:
                    continue
                if want == "inbound" and not later & grand_central:
                    continue
                if want == "outbound" and later & grand_central:
                    continue
                planned = service_time(day, s["departure_time"])
                actual, cancelled, note = planned, False, "scheduled only"
                number = trip.get("trip_short_name", "")
                tu = live.get(tid) or live.get(number)
                if tu and abs(planned - now.timestamp()) < 12 * 3600:
                    cancelled = tu.trip.schedule_relationship == 3
                    for u in tu.stop_time_update:
                        t = stop_time(u)
                        if u.stop_id == s["stop_id"] and t and abs(t - planned) < 4 * 3600:
                            late = int((t - planned) // 60)
                            actual, note = t, "live, on time" if late < 1 else f"live, {late} min late"
                if cancelled:
                    note = "CANCELLED"
                if not now.timestamp() - 30 <= actual <= now.timestamp() + 3 * 3600:
                    continue
                track = f", scheduled track {s['track']}" if s.get("track") else ""
                found.append((actual, f"  {when_text(actual, now)}: train {number} to {trip['trip_headsign']},"
                                      f" {note}{track}"))
    return [text for _, text in sorted(found)[:8]]


def text_of(field):
    rows = (field or {}).get("translation", [])
    en = [r["text"] for r in rows if r.get("language") == "en"] or [r.get("text", "") for r in rows]
    return " ".join((en[0] if en else "").split())


def alert_lines(payload, my_routes, routes_by_id, ids, now):
    rows = []
    for e in payload.get("entity", []):
        a = e.get("alert", {})
        periods = a.get("active_period") or [{}]
        if not any(int(p.get("start", 0)) <= now.timestamp() <= int(p.get("end") or 1e12) for p in periods):
            continue
        informed = a.get("informed_entity", [])
        routes = {i["route_id"] for i in informed if i.get("route_id")}
        here = any(str(i.get("stop_id", ""))[:3] in ids or i.get("stop_id") in ids for i in informed)
        if not here and not routes & my_routes:
            continue
        rows.append((not here, f"  [{'THIS STATION' if here else 'your lines'}: {', '.join(sorted(routes_by_id.get(r, r) for r in routes)) or '-'}] "
                               f"{text_of(a.get('header_text'))}"))
    return [text for _, text in sorted(rows)[:8]]


def report(system, query, toward="", line="", get=fetch, parse=parse_feed, now=None):
    cfg = SYSTEMS.get(system)
    if not cfg:
        sys.exit("System must be subway or mnr.")
    now = now or datetime.now(NY)
    static = Static(get(cfg["static"]))
    lines = station_lines(static, system)
    names = {s["stop_id"]: s["stop_name"] for s in static.rows("stops.txt")}
    name, ids = find_station(static, system, query, lines, line)

    target, want, label = set(), "", ""
    word = plain(toward)
    if system == "subway" and word in ("uptown", "north", "northbound"):
        want, label = "N", "uptown"
    elif system == "subway" and word in ("downtown", "south", "southbound"):
        want, label = "S", "downtown"
    elif system == "mnr" and word in ("inbound", "outbound"):
        want = label = word
    elif word:
        label, target = find_station(static, system, toward, lines, many=True)
        target = target - ids

    routes = {r["route_id"]: r.get("route_short_name") or r.get("route_long_name") for r in static.rows("routes.txt")}
    mine = set().union(*(lines.get(i, set()) for i in ids))
    out = [f"{name} ({cfg['name']}: {', '.join(sorted(mine))})" + (f", toward {label}" if label else ""),
           "As of " + now.strftime("%a %b %d, %-I:%M:%S %p %Z")]

    def section(title, build):
        out.extend(["", title])
        try:
            out.extend(build() or ["  none listed"])
        except Exception as e:  # one broken feed should not hide the others
            out.append(f"  unavailable ({type(e).__name__}: {e})")

    def live_feeds():
        def one(path):
            try:
                return parse(get(BASE + path))
            except Exception as e:
                return e
        with ThreadPoolExecutor(8) as pool:
            got = list(pool.map(one, cfg["feeds"]))
        ok = [f for f in got if not isinstance(f, Exception)]
        for path, f in zip(cfg["feeds"], got):
            if isinstance(f, Exception):
                out.append(f"  (feed {path.replace('%2F', '/')} unavailable: {type(f).__name__}; trains may be missing)")
        if not ok:
            raise RuntimeError("no live feed answered")
        return ok

    if system == "subway":
        section("ARRIVALS (MTA live predictions)",
                lambda: subway_arrivals(live_feeds(), ids, names, routes, target, want, now))
    else:
        def trains():
            try:
                feeds = live_feeds()
            except Exception as e:
                out.append(f"  (live times unavailable: {e}; showing the schedule)")
                feeds = []
            return mnr_arrivals(static, feeds, ids, names, target, want, now)
        section("DEPARTURES, next 3 hours", trains)

    def alerts():
        my_routes = {i for i, name in routes.items() if name in mine}
        return alert_lines(json.loads(get(BASE + cfg["alerts"])), my_routes, routes, ids, now)

    section("SERVICE ALERTS", alerts)
    return "\n".join(out)


if __name__ == "__main__":
    args = sys.argv[1:] + ["", "", "", ""]
    print(report(args[0].strip().lower(), args[1], args[2].strip(), args[3].strip()))
