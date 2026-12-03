#!/usr/bin/python3 -I
from __future__ import annotations

"""Morning forecast: today's National Weather Service forecast for saved places, as one line to send.

Usage:
  tools/morning_forecast.py --places PLACES.json [--send COMMAND [ARG...]]
  tools/morning_forecast.py --square LAT,LON

PLACES.json is a list of {"name": "Cabin (3,100 ft)", "square": "XYZ/12,34"}: a name to show and a Weather Service
forecast square (office/x,y). Never an address. Keep the file out of the repository: a square still places a home
within about a mile and a half. --square prints the square for a point, so places are set up without an address.

The line, at most 650 characters:
  Weather Thu Mar 6. Cabin (3,100 ft): rain showers, high 44, 90% rain, gusts 30 mph; tonight low 36. Berkeley: rain
  showers, high 58, 80% rain; tonight low 47. Tomorrow: Cabin 41, Berkeley 59.
"Today" is each place's first daytime forecast, so a run at 5 AM reads that day and a run at night reads the next.
A place whose forecast can't be read says "unavailable" in its slot; when none can, the line is
"Forecast unavailable" so a morning never passes in silence.

--send: the rest of the arguments are a command, and the line is passed to it as its last argument
(for example --send ~/.local/bin/signal-fyi.sh). Exit 0 when sent or printed, 1 when the send fails, 2 on bad usage
or a bad places file. Home: Theseus Design. Built by designer for Tony (#5075, sized in #5080).
"""

import json
import re
import subprocess
import sys
import urllib.request
from datetime import datetime

API = "https://api.weather.gov"
AGENT = "morning-forecast (Theseus tool)"
SQUARE = re.compile(r"^[A-Z]{3}/\d{1,4},\d{1,4}$")
LIMIT = 650
USAGE = ("Usage: tools/morning_forecast.py --places PLACES.json [--send COMMAND [ARG...]]\n"
         "       tools/morning_forecast.py --square LAT,LON")


class Refused(Exception):
    pass


def get_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept": "application/geo+json"})
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.load(response)


def read_places(path: str) -> list:
    try:
        with open(path, encoding="utf-8") as f:
            places = json.load(f)
    except (OSError, ValueError) as error:
        raise Refused(f"Can't read the places file: {error}")
    if not isinstance(places, list) or not places:
        raise Refused("The places file must be a list of {name, square}")
    for place in places:
        if not isinstance(place, dict) or set(place) != {"name", "square"}:
            raise Refused("Each place has exactly a name and a square")
        name, square = place["name"], place["square"]
        if not isinstance(name, str) or not 0 < len(name.strip()) <= 40:
            raise Refused("A place's name is 1 to 40 characters")
        if not isinstance(square, str) or not SQUARE.match(square):
            raise Refused(f"{name}: a square is like XYZ/12,34 (an office and x,y), never an address")
    return places


def periods(square: str, get=get_json) -> list:
    return get(f"{API}/gridpoints/{square}/forecast")["properties"]["periods"]


def gusts(words: str) -> str:
    found = re.search(r"gusts as high as (\d+) mph", words or "")
    return f", gusts {found.group(1)} mph" if found else ""


def rain(period: dict) -> str:
    value = (period.get("probabilityOfPrecipitation") or {}).get("value")
    if value is None:
        return ""
    return f", {value}% rain" if value else ", dry"


def place_part(name: str, items: list):
    """One place's words, its first daytime period (today) and its next daytime temperature (tomorrow)."""
    day = next(p for p in items if p["isDaytime"])
    night = next((p for p in items if not p["isDaytime"] and p["startTime"] > day["startTime"]), None)
    later = next((p for p in items if p["isDaytime"] and p["startTime"] > day["startTime"]), None)
    words = f"{name}: {day['shortForecast'].lower()}, high {day['temperature']}{rain(day)}{gusts(day['detailedForecast'])}"
    if night:
        words += f"; tonight low {night['temperature']}"
    return words, day, later["temperature"] if later else None


def compose(places: list, get=get_json) -> str:
    parts, tomorrow, first = [], [], None
    for place in places:
        try:
            words, day, later = place_part(place["name"], periods(place["square"], get))
        except Exception:
            parts.append(f"{place['name']}: unavailable")
            continue
        parts.append(words)
        first = first or day
        if later is not None:
            tomorrow.append(f"{place['name'].split(' (')[0]} {later}")
    if first is None:
        return "Forecast unavailable"
    line = datetime.fromisoformat(first["startTime"]).strftime("Weather %a %b ") + str(
        datetime.fromisoformat(first["startTime"]).day) + ". " + ". ".join(parts) + "."
    if tomorrow:
        line += " Tomorrow: " + ", ".join(tomorrow) + "."
    return line if len(line) <= LIMIT else line[:LIMIT - 1] + "…"


def square_for(point: str, get=get_json) -> str:
    try:
        lat, lon = (float(part) for part in point.split(","))
    except ValueError:
        raise Refused("A point is LAT,LON, like 40.00,-100.00")
    props = get(f"{API}/points/{lat:.4f},{lon:.4f}")["properties"]
    return f"{props['gridId']}/{props['gridX']},{props['gridY']}"


def main(argv: list, get=get_json, run=subprocess.run, out=sys.stdout, err=sys.stderr) -> int:
    try:
        if len(argv) == 2 and argv[0] == "--square":
            print(square_for(argv[1], get), file=out)
            return 0
        if len(argv) < 2 or argv[0] != "--places" or (len(argv) > 2 and (argv[2] != "--send" or len(argv) < 4)):
            raise Refused(USAGE)
        line = compose(read_places(argv[1]), get)
    except Refused as error:
        print(error, file=err)
        return 2
    print(line, file=out)
    if len(argv) > 2:
        sent = run([*argv[3:], line], capture_output=True, text=True)
        if sent.returncode != 0:
            print(f"Not sent: {(sent.stderr or sent.stdout).strip()}", file=err)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
