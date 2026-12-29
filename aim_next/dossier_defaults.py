"""Personal topic defaults for new dossiers. Only current choices leave Core."""

import json

from .contract import Refusal, _json, _revision


VIEWS = ("cards", "chat")


def _key(actor, topic):
    # IDs may contain ':' and '%'. Only the first component needs escaping.
    reader = actor.replace("%", "%25").replace(":", "%3A")
    return "dossier-defaults:" + reader + ":" + topic


def _read(db, actor, topic):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (_key(actor, topic),)).fetchone()
    if row is None:
        return {"revision": 0, "initial": "cards", "view": "cards", "count": 7, "history": []}
    return json.loads(row[0])


def preferences(db, actor, topic, context):
    """Share one lookup across positions and the feed in this authorized snapshot."""
    cache = context.setdefault("dossier_defaults", {})
    key = actor, topic
    if key not in cache:
        cache[key] = _read(db, actor, topic)
    return cache[key]


def public(value):
    return {"default_revision": value["revision"], "default_view": value["view"], "reply_count": value["count"]}


def resolve(value, seq):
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


def save(db, actor, topic, args, expected):
    if not args or set(args) - {"view", "count"}:
        raise Refusal("INVALID_ARGUMENT", "Choose a default view or reply count")
    if "view" in args and args["view"] not in VIEWS:
        raise Refusal("INVALID_ARGUMENT", "Choose cards or chat for new dossiers")
    if "count" in args and (type(args["count"]) is not int or args["count"] not in (5, 7, 15, 30)):
        raise Refusal("INVALID_ARGUMENT", "Choose 5, 7, 15 or 30 replies")
    value = _read(db, actor, topic)
    _revision(expected, "default_revision", value["revision"])
    if all(value[field] == choice for field, choice in args.items()):
        return dict(public(value), changed=False)
    if "view" in args and args["view"] != value["view"]:
        history = value["history"]
        after = _boundary(db, topic)
        if history and history[-1]["after_seq"] >= after:
            history[-1]["view"] = args["view"]
        else:
            history.append({"after_seq": after, "view": args["view"]})
    value.update(args)
    value["revision"] += 1
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (_key(actor, topic), _json(value)))
    return dict(public(value), changed=True)
