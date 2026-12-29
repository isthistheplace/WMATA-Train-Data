"""Prints live Metrorail information for one station.

Usage: python3 scripts/metro_now.py STATION [TOWARD]
TOWARD is any station in the direction of travel. Needs WMATA_API_KEY.
"""
import json
import os
import re
import sys
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

LINES = {"RD": "Red", "BL": "Blue", "OR": "Orange", "SV": "Silver", "GR": "Green", "YL": "Yellow"}


def get(path):
    key = os.environ.get("WMATA_API_KEY", "").strip()
    if not key:
        sys.exit("WMATA_API_KEY is not set.")
    req = urllib.request.Request("https://api.wmata.com/" + path, headers={"api_key": key})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.load(resp)


def plain(text):
    return re.sub("[^a-z0-9]", "", (text or "").lower())


def find_station(stations, query):
    """Returns (name, set of platform codes) for a station name or code."""
    q = plain(query)
    if not q:
        sys.exit("No station given.")
    hits = [s for s in stations if q in (plain(s["Code"]), plain(s["Name"]))]
    hits = hits or [s for s in stations if plain(s["Name"]).startswith(q)]
    hits = hits or [s for s in stations if q in plain(s["Name"])]
    names = sorted({s["Name"] for s in hits})
    if len(names) != 1:
        sys.exit(f"'{query}' matches {', '.join(names) if names else 'no station'}.")
    codes = {s["Code"] for s in hits}
    codes |= {s.get("StationTogether1") for s in hits if s.get("StationTogether1")}
    return names[0], codes


def station_named(order, names, short):
    """The code for a shortened name such as 'Shady Grv', or None."""
    letters = plain(short)
    if len(letters) < 4:
        return None
    pattern = ".*".join(letters)
    return next((c for c in order if re.match(pattern, plain(names.get(c)))), None)


def line_maps(routes):
    """For each line: station codes in order, and each track circuit's place among them."""
    maps = {}
    for line in LINES:
        tracks = sorted((r for r in routes if r["LineCode"] == line), key=lambda r: r["TrackNum"])
        if not tracks:
            continue
        ordered = [sorted(t["TrackCircuits"], key=lambda c: c["SeqNum"]) for t in tracks]
        order = [c["StationCode"] for c in ordered[0] if c.get("StationCode")]
        at = {}
        for circuits in ordered:
            stops = [(i, order.index(c["StationCode"])) for i, c in enumerate(circuits)
                     if c.get("StationCode") in order]
            for (i, a), (j, b) in zip(stops, stops[1:]):
                for k in range(i, j + 1):
                    at[circuits[k]["CircuitId"]] = a + (b - a) * (k - i) / (j - i)
        maps[line] = (order, at)
    return maps


def index_of(order, codes):
    return next((i for i, c in enumerate(order) if c in codes), None)


def sign(x):
    return (x > 0) - (x < 0)


def heading(order, here, codes):
    """+1 or -1 for the direction from `here` to any of `codes`, 0 if unknown."""
    there = index_of(order, codes)
    return 0 if there is None else sign(there - here)


def approaching(trains, line, order, at, here, want, names):
    """Trains on a line that have yet to reach the station, nearest first."""
    live = [t for t in trains if t.get("LineCode") == line and t.get("ServiceType") == "Normal"
            and t.get("CircuitId") in at]
    # Which way DirectionNum 1 runs, learned from trains whose destination is known
    votes = 0
    for t in live:
        end = index_of(order, {t.get("DestinationStationCode")})
        if end is not None:
            d = sign(end - at[t["CircuitId"]])
            votes += d if t.get("DirectionNum") == 1 else -d
    one = 1 if votes >= 0 else -1
    found = []
    for t in live:
        pos = at[t["CircuitId"]]
        end = index_of(order, {t.get("DestinationStationCode")})
        if end is not None and abs(end - pos) > 0.5:
            going = sign(end - pos)
        else:
            going = one if t.get("DirectionNum") == 1 else -one
        gap = (here - pos) * going
        if gap < -0.04 or (want and going != want) or (end is not None and (end - here) * going < 0):
            continue
        near = round(pos)
        if abs(pos - near) < 0.06:
            where = "at " + names.get(order[near], order[near])
        else:
            a = int(pos) if going > 0 else int(pos) + 1
            where = f"between {names.get(order[a], order[a])} and {names.get(order[a + going], order[a + going])}"
        stops = max(0, -int(-(gap - 0.06) // 1))
        dest = names.get(t.get("DestinationStationCode"), "unknown destination")
        found.append((gap, f"to {dest}: {where}, {stops} stop(s) away, {t.get('CarCount') or '?'} cars"))
    return [text for _, text in sorted(found)]


def report(query, toward, fetch=get):
    stations = fetch("Rail.svc/json/jStations")["Stations"]
    names = {s["Code"]: s["Name"] for s in stations}
    name, codes = find_station(stations, query)
    target = find_station(stations, toward) if toward else None
    lines = sorted({s.get(f"LineCode{i}") for s in stations if s["Code"] in codes
                    for i in (1, 2, 3, 4)} - {None, ""})

    out = [f"{name} ({', '.join(LINES.get(x, x) for x in lines)})"
           + (f", toward {target[0]}" if target else ""),
           "As of " + datetime.now(ZoneInfo("America/New_York")).strftime("%a %b %d, %I:%M:%S %p %Z")]

    def section(title, build):
        out.extend(["", title])
        try:
            out.extend(build() or ["  none listed"])
        except Exception as e:  # one broken feed should not hide the others
            out.append(f"  unavailable ({type(e).__name__}: {e})")

    maps = {}

    def load_maps():
        if not maps:
            maps.update(line_maps(fetch("TrainPositions/StandardRoutes?contentType=json")["StandardRoutes"]))
        return maps

    def arrivals():
        rows = fetch("StationPrediction.svc/json/GetPrediction/" + ",".join(sorted(codes)))["Trains"]
        kept = []
        for r in rows:
            note = ""
            if target:
                order = load_maps().get(r.get("Line"), ([], {}))[0]
                here = index_of(order, codes)
                if here is None:
                    continue
                want = heading(order, here, target[1])
                if not want:
                    continue  # this line does not go to the target
                end = r.get("DestinationCode")
                if not end:
                    end = station_named(order, names, r.get("DestinationName"))
                going = heading(order, here, {end})
                if going and going != want:
                    continue
                if not going:
                    note = " (direction unconfirmed)"
            mins = r.get("Min") or "?"
            when = {"BRD": "boarding", "ARR": "arriving", "DLY": "delayed", "---": "no estimate",
                    "": "no estimate", "?": "no estimate"}.get(mins, mins + " min")
            rank = {"BRD": -2, "ARR": -1}.get(mins, int(mins) if mins.isdigit() else 999)
            kept.append((rank, f"  {when}: {LINES.get(r.get('Line'), r.get('Line'))} to "
                               f"{r.get('DestinationName')}, {r.get('Car') or '?'} cars{note}"))
        return [text for _, text in sorted(kept)]

    def nearby():
        trains = fetch("TrainPositions/TrainPositions?contentType=json")["TrainPositions"]
        rows = []
        for line in lines:
            if line not in load_maps():
                continue
            order, at = maps[line]
            here = index_of(order, codes)
            if here is None:
                continue
            want = heading(order, here, target[1]) if target else 0
            if target and not want:
                continue
            for d in ([want] if want else [1, -1]):
                rows += [f"  {LINES[line]} {t}"
                         for t in approaching(trains, line, order, at, here, d, names)[:3]]
        return rows

    def alerts():
        rows = []
        for i in fetch("Incidents.svc/json/Incidents")["Incidents"]:
            hit = [x.strip() for x in (i.get("LinesAffected") or "").split(";") if x.strip()]
            mine = bool(set(hit) & set(lines))
            rows.append((not mine, f"  [{'THIS STATION' if mine else 'elsewhere'}: {', '.join(hit)}] "
                                   f"{i.get('Description')} (updated {i.get('DateUpdated')})"))
        return [text for _, text in sorted(rows)]

    def outages():
        return [f"  {i.get('UnitType', '').title()} out: {i.get('LocationDescription')}"
                for i in fetch("Incidents.svc/json/ElevatorIncidents")["ElevatorIncidents"]
                if i.get("StationCode") in codes]

    section("ARRIVALS (WMATA predictions)", arrivals)
    section("TRAINS ON THE WAY (approximate, from track circuits)", nearby)
    section("SERVICE ALERTS", alerts)
    section("ELEVATOR AND ESCALATOR OUTAGES HERE", outages)
    return "\n".join(out)


if __name__ == "__main__":
    args = sys.argv[1:] + ["", ""]
    print(report(args[0], args[1].strip()))
