from __future__ import annotations

"""Reader-wide settings and per-topic choices. Histories stay inside Core."""

import json

from .contract import Refusal, _json, _revision


VIEWS = ("cards", "chat")


def _reader(actor):
    return actor.replace("%", "%25").replace(":", "%3A")


def _key(actor, topic):
    return "dossier-defaults:" + _reader(actor) + ":" + topic


def settings_key(actor):
    return "dossier-settings:" + _reader(actor)


def _settings(db, actor):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (settings_key(actor),)).fetchone()
    if row is None:
        return {"revision": 0, "initial": "cards", "view": "cards", "count": 7, "history": []}
    return json.loads(row[0])


def settings(db, actor):
    value = _settings(db, actor)
    return {field: value[field] for field in ("revision", "view", "count")}


def _read(db, actor, topic):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (_key(actor, topic),)).fetchone()
    if row is None:
        return {"revision": 0, "initial": None, "view": None, "count": None, "history": []}
    value = json.loads(row[0])
    # Old rows start at Cards. Normalize only in memory until the next actual
    # write. A null initial value distinguishes new, explicit Cards and 7.
    if value["initial"] == "cards":
        value["initial"] = None
        if value["view"] == "cards":
            value["view"] = None
        if value["count"] == 7:
            value["count"] = None
        for entry in value["history"]:
            if entry["view"] == "cards":
                entry["view"] = None
    return value


def preferences(db, actor, topic, context):
    """Share one settings lookup across all topic positions in this snapshot."""
    readers = context.setdefault("dossier_settings", {})
    if actor not in readers:
        readers[actor] = _settings(db, actor)
    cache = context.setdefault("dossier_defaults", {})
    key = actor, topic
    if key not in cache:
        cache[key] = _read(db, actor, topic), readers[actor]
    return cache[key]


def _effective(value, reader):
    return {"default_revision": value["revision"], "default_view": value["view"] or reader["view"],
            "reply_count": value["count"] or reader["count"]}


def public(preferences):
    value, reader = preferences
    return dict(_effective(value, reader), settings_revision=reader["revision"],
                dossier_overrides={"view": value["view"], "count": value["count"]})


def resolve(preferences, seq):
    value, reader = preferences
    return _at(value, seq) or _at(reader, seq)


def _at(value, seq):
    # Find the last change strictly before this root, even for a page of late replies.
    history = value["history"]
    low, high = 0, len(history)
    while low < high:
        mid = (low + high) // 2
        if history[mid]["after_seq"] < seq:
            low = mid + 1
        else:
            high = mid
    return history[low - 1]["view"] if low else value["initial"]


def _boundary(db, topic):
    # Moving the newest dossier can lower the current maximum. Include departed
    # members too, so moving them back cannot give them a later default. Both
    # maxima are internal and are sampled only when the default mode changes.
    return db.execute(
        "SELECT max(coalesce((SELECT max(seq) FROM messages WHERE topic_id=?),0), "
        "coalesce((SELECT max(m.seq) FROM dossier_moves d "
        "CROSS JOIN dossier_move_members p ON p.move_id=d.id "
        "CROSS JOIN messages m ON m.id=p.message_id WHERE d.from_topic_id=?),0))",
        (topic, topic)).fetchone()[0]


def _validate(args, *, nullable):
    if not args or set(args) - {"view", "count"}:
        raise Refusal("INVALID_ARGUMENT", "Choose a default view or reply count")
    if "view" in args and not (nullable and args["view"] is None) and args["view"] not in VIEWS:
        raise Refusal("INVALID_ARGUMENT", "Choose cards or chat for new dossiers")
    if "count" in args and not (nullable and args["count"] is None):
        if type(args["count"]) is not int or args["count"] not in (5, 7, 15, 30):
            raise Refusal("INVALID_ARGUMENT", "Choose 5, 7, 15 or 30 replies")


def _save(db, key, value, args, topic=None):
    if all(value[field] == choice for field, choice in args.items()):
        return False
    if "view" in args and args["view"] != value["view"]:
        history = value["history"]
        after = (_boundary(db, topic) if topic is not None else
                 db.execute("SELECT coalesce(max(seq),0) FROM messages").fetchone()[0])
        if history and history[-1]["after_seq"] >= after:
            history[-1]["view"] = args["view"]
        else:
            history.append({"after_seq": after, "view": args["view"]})
    value.update(args)
    value["revision"] += 1
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, _json(value)))
    return True


def save(db, actor, topic, args, expected):
    _validate(args, nullable=True)
    value = _read(db, actor, topic)
    _revision(expected, "default_revision", value["revision"])
    changed = _save(db, _key(actor, topic), value, args, topic)
    return dict(_effective(value, _settings(db, actor)), changed=changed)


def save_settings(db, actor, args, expected):
    _validate(args, nullable=False)
    value = _settings(db, actor)
    _revision(expected, "settings_revision", value["revision"])
    changed = _save(db, settings_key(actor), value, args)
    return {"revision": value["revision"], "view": value["view"], "count": value["count"], "changed": changed}
