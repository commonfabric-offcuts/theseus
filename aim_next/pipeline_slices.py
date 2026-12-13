from __future__ import annotations

"""Explicit slice links and the completions they derive from release records."""

import json

from .contract import Refusal


PREFIX = "pipeline_slices.v1:"


def read(db, workspace):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (PREFIX + workspace,)).fetchone()
    return {int(number): rule for number, rule in json.loads(row[0]).items()} if row else {}


def write(db, workspace, rules):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (PREFIX + workspace, json.dumps(rules, sort_keys=True)))


def validate(rules):
    # Links describe a hierarchy. A parent cannot eventually contain itself,
    # even when different parents use different ways of completing their slices.
    incoming = {number: 0 for number in rules}
    for rule in rules.values():
        for child in rule["children"]:
            if child in incoming:
                incoming[child] += 1
    ready = [number for number, count in incoming.items() if count == 0]
    while ready:
        for child in rules[ready.pop()]["children"]:
            if child in incoming:
                incoming[child] -= 1
                if not incoming[child]:
                    ready.append(child)
    if any(incoming.values()):
        raise Refusal("INVALID_ARGUMENT", "Slice links cannot form a cycle")


def resolve(rules, releases):
    """Keep actual shipment entries intact and derive only additional completions."""
    if not rules:
        return releases
    completed = dict(releases)
    while True:
        count = len(completed)
        for parent, rule in rules.items():
            children = rule["children"]
            if rule["mode"] == "bundle" and parent in completed:
                for child in children:
                    completed.setdefault(child, {"release": completed[parent]["release"], "bundled_in": parent})
            elif rule["mode"] == "tracking" and parent not in completed and all(child in completed for child in children):
                release = max(completed[child]["release"] for child in children)
                completed[parent] = {"release": release, "tracking_done": True}
        if len(completed) == count:
            return completed
