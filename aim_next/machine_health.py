from __future__ import annotations

"""Host disk and power samples taken by the running instance."""

import json
import os
import re
import subprocess
import sys

from . import host_work

GB = 10 ** 9
DEFAULT_DISK_FLOOR_BYTES = 50 * GB
LOW_BATTERY_PERCENT = 30
SAMPLE_SECONDS = 60
STALE_MS = 3 * SAMPLE_SECONDS * 1000
DISK_HISTORY_SAMPLES = 120
DISK_HISTORY_MS = DISK_HISTORY_SAMPLES * SAMPLE_SECONDS * 1000
STATE_KEY = "health.machine"
TOPIC_ID = re.compile(r"t-[0-9a-f]{32}")


def _disk_settings(directory):
    """Read the disk floor and optional cleanup topic from instance settings."""
    try:
        config = json.loads((directory / "machine-health.json").read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        config = {}
    if not isinstance(config, dict):
        config = {}
    floor = DEFAULT_DISK_FLOOR_BYTES
    gb = config.get("disk_floor_gb")
    if type(gb) in (int, float) and 0 < gb <= 1_000_000:
        floor = int(gb * GB) or floor
    topic = config.get("disk_cleanup_topic")
    if not isinstance(topic, str) or not TOPIC_ID.fullmatch(topic):
        topic = None
    return floor, topic


def mac_power():
    try:
        result = subprocess.run(
            ["/usr/bin/pmset", "-g", "batt"], check=True, capture_output=True,
            encoding="utf-8", errors="replace", timeout=0.5,
        )
    except (OSError, subprocess.SubprocessError):
        return None, None, None
    lines = result.stdout.splitlines()
    sources = {"Now drawing from 'AC Power'": "ac",
               "Now drawing from 'Battery Power'": "battery"}
    source = sources.get(lines[0].strip()) if lines else None
    percent = charging = None
    for line in lines[1:]:
        if "-InternalBattery-" in line and (value := re.search(r"\b(\d{1,3})%", line)):
            percent = int(value[1])
            fields = line.split(";")
            charging = fields[1].strip() == "charging" if len(fields) > 1 else None
            break
    return source, percent if percent is not None and percent <= 100 else None, charging


def sample(directory):
    free, deferred = None, False
    try:
        with host_work.idle_disk():
            filesystem = os.statvfs(directory)
            free = filesystem.f_bavail * filesystem.f_frsize
    except BlockingIOError:
        deferred = True
    except OSError:
        pass
    source, percent, charging = mac_power() if sys.platform == "darwin" else (None, None, None)
    floor, topic = _disk_settings(directory)
    return dict(disk_free_bytes=free, disk_floor_bytes=floor, disk_deferred=deferred,
                disk_cleanup_topic=topic, power_source=source, battery_percent=percent, charging=charging)


def free_gb(byte_count):
    return f"{byte_count // (GB // 10) / 10:.1f}"


def floor_gb(byte_count):
    return f"{(byte_count + GB // 10 - 1) // (GB // 10) / 10:g}"


def _deferred_disk_stale(machine, now):
    last_disk = machine.get("last_disk")
    return last_disk is None or now - last_disk[1] > STALE_MS


def disk_warning(machine, now=None, *, include_cleanup=False):
    free = machine.get("disk_free_bytes")
    floor = machine.get("disk_floor_bytes", DEFAULT_DISK_FLOOR_BYTES)
    if now is None:
        stale = machine.get("sample_stale")
    elif machine.get("disk_deferred"):
        stale = _deferred_disk_stale(machine, now)
    else:
        stale = now - machine.get("sample_ms", now) > STALE_MS
    if not stale and free is not None and free < floor:
        warning = f"The Mac has {free_gb(free)} GB free, under its {floor_gb(floor)} GB floor"
        topic = machine.get("disk_cleanup_topic")
        if include_cleanup and isinstance(topic, str) and TOPIC_ID.fullmatch(topic):
            warning += f" ([test-file cleanup](?topic={topic}))"
        return warning + "."
    return None


def read(db):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (STATE_KEY,)).fetchone()
    return json.loads(row[0]) if row else {}


def record(db, now, sample):
    """Keep transitions and the latest readings together. A gap does not rearm an alert."""
    state = read(db)
    if now <= state.get("sample_ms", -1):
        return False, {}
    deferred = bool(sample.get("disk_deferred"))
    disk = None if deferred else sample["disk_free_bytes"]
    floor = sample["disk_floor_bytes"]
    source = sample["power_source"]
    percent = sample["battery_percent"]
    alerts = {}
    rate = None
    previous_disk = state.get("last_disk")
    if disk is not None:
        if previous_disk:
            old_free, old_ms = previous_disk
            if now - old_ms <= STALE_MS:
                rate = round(max(0, old_free - disk) / GB * 60_000 / (now - old_ms), 2)
            if old_free >= floor > disk:
                alerts["disk"] = disk_warning(sample)
        state["last_disk"] = [disk, now]
        history = state.get("disk_history", [[previous_disk[1], previous_disk[0]]] if previous_disk else [])
        state["disk_history"] = ([point for point in history if point[0] >= now - DISK_HISTORY_MS]
                                 + [[now, disk]])[-DISK_HISTORY_SAMPLES:]
    if source is not None:
        if state.get("last_source") == "ac" and source == "battery":
            charge = f" at {percent}%" if percent is not None else ""
            alerts["power"] = f"The Mac switched to battery power{charge}."
        state["last_source"] = source
    if percent is not None:
        if state.get("last_percent", -1) >= LOW_BATTERY_PERCENT > percent:
            alerts["battery"] = f"The Mac battery fell below {LOW_BATTERY_PERCENT}% (now {percent}%)."
        state["last_percent"] = percent
    visible_disk = previous_disk[0] if deferred and previous_disk else disk
    state.update(sample, sample_ms=now, disk_drop_gb_per_min=rate, disk_deferred=deferred)
    state["disk_free_bytes"] = visible_disk
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (STATE_KEY, json.dumps(state, separators=(",", ":"))))
    return True, alerts


def view(db, now):
    state = read(db)
    visible = {key: value for key, value in state.items()
               if not key.startswith("last_") and key != "disk_cleanup_topic"}
    visible.setdefault("disk_floor_bytes", DEFAULT_DISK_FLOOR_BYTES)
    visible["disk_history"] = [point for point in state.get("disk_history", ()) if point[0] >= now - DISK_HISTORY_MS]
    visible["battery_floor_percent"] = LOW_BATTERY_PERCENT
    if "sample_ms" in state:
        visible["sample_stale"] = now - state["sample_ms"] > STALE_MS
    if state.get("disk_deferred"):
        visible["disk_sample_stale"] = _deferred_disk_stale(state, now)
    # Sample commits leave board content unchanged. Only Health needs this refresh.
    visible["refresh_in_ms"] = SAMPLE_SECONDS * 1000
    return visible
