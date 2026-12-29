"""Prints live Amtrak times from Amtraker, an unofficial community API. No key.

Usage: python3 scripts/amtrak_now.py STATION [TOWARD]
       python3 scripts/amtrak_now.py --train NUMBER
STATION and TOWARD are station codes (NYP, WAS) or names.
"""
import json
import re
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

URL = "https://api-v3.amtraker.com/v3/trains"


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "transit-now"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.load(resp)


def plain(text):
    return re.sub("[^a-z0-9]", "", (text or "").lower())


def find_station(trains, query):
    """Returns (name, code). Only stations that some listed train serves can be found."""
    stations = {s["code"]: s.get("name", s["code"]) for t in trains for s in t.get("stations", [])}
    q = plain(query)
    if q.upper() in stations:
        return stations[q.upper()], q.upper()
    hits = [c for c, n in stations.items() if q and q == plain(n)]
    hits = hits or [c for c, n in stations.items() if q and plain(n).startswith(q)]
    hits = hits or [c for c, n in stations.items() if q and q in plain(n)]
    if len(hits) != 1:
        listed = ", ".join(sorted(f"{stations[c]} ({c})" for c in hits)) or "no station in the live list"
        sys.exit(f"'{query}' matches {listed}. Use the station code.")
    return stations[hits[0]], hits[0]


def parse(stamp):
    return datetime.fromisoformat(stamp.replace("Z", "+00:00")) if stamp else None


def times(stop):
    """(scheduled, expected) departure for a stop, or arrival at the end of the line."""
    planned = parse(stop.get("schDep") or stop.get("schArr"))
    if stop.get("dep"):
        return planned, parse(stop["dep"])
    arrives = parse(stop.get("arr"))
    if not stop.get("schDep"):
        return planned, arrives or planned
    # An early arrival does not mean an early departure.
    return planned, max(arrives, planned) if arrives and planned else planned


def describe(planned, actual):
    late = int((actual - planned).total_seconds() // 60)
    state = "on time" if -2 < late < 2 else f"{abs(late)} min {'late' if late > 0 else 'early'}"
    was = "" if state == "on time" else f" (scheduled {planned:%-I:%M %p})"
    return f"{actual:%a %-I:%M %p} local, {state}{was}"


def messages(train):
    return [f"    alert: {' '.join(a['message'].split())}" for a in train.get("alerts", []) if a.get("message")]


def station_report(trains, origin, toward, now):
    name, code = find_station(trains, origin)
    target = find_station(trains, toward) if toward else None
    found = []
    for t in trains:
        stops = t.get("stations", [])
        for n, s in enumerate(stops):
            if s.get("code") != code or s.get("status") == "Departed":
                continue
            planned, actual = times(s)
            if not actual or not now - timedelta(minutes=2) <= actual <= now + timedelta(hours=12):
                continue
            later = [x.get("code") for x in stops[n + 1:]]
            if not later or (target and target[1] not in later):
                continue
            mins = max(0, int((actual - now).total_seconds() // 60))
            row = (f"  in {mins} min, {describe(planned, actual)}: {t.get('routeName')} {t.get('trainNum')}"
                   f" to {t.get('destName')}")
            found.append((actual, "\n".join([row] + messages(t))))
    head = [f"{name} ({code}), Amtrak" + (f", toward {target[0]}" if target else "")]
    return head, ["DEPARTURES, next 12 hours"] + ([r for _, r in sorted(found)[:8]] or ["  none listed"])


def train_report(trains, number):
    mine = [t for t in trains if str(t.get("trainNum")) == str(number)]
    if not mine:
        return [f"Amtrak train {number}"], ["  not in the live list right now"]
    body = []
    for t in mine:
        body.append(f"{t.get('routeName')} {t.get('trainNum')}: {t.get('origName')} to {t.get('destName')},"
                    f" {t.get('trainState', 'state unknown')}")
        ahead = [s for s in t.get("stations", []) if s.get("status") != "Departed"]
        for s in ahead[:6]:
            planned, actual = times(s)
            if actual:
                body.append(f"  {s.get('name')} ({s.get('code')}): {describe(planned, actual)}")
        body += messages(t)
    return [f"Amtrak train {number}"], body


def report(args, get=fetch, now=None):
    now = now or datetime.now(timezone.utc)
    trains = [t for group in get(URL).values() for t in group]
    if not trains:
        sys.exit("Amtraker returned no trains.")
    if args and args[0] == "--train":
        head, body = train_report(trains, args[1])
    else:
        args = list(args) + ["", ""]
        head, body = station_report(trains, args[0], args[1].strip(), now)
    stamp = "Looked up " + now.astimezone(ZoneInfo("America/New_York")).strftime("%a %b %d, %-I:%M %p %Z") + ". Source: Amtraker (unofficial)."
    return "\n".join(head + [stamp, ""] + body)


if __name__ == "__main__":
    print(report(sys.argv[1:]))
