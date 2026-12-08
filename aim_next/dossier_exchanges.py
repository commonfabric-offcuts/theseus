from __future__ import annotations

"""Shared labels on agent replies and the exchanges derived from a dossier."""

from .contract import Refusal, _identifier


def label(value):
    if not isinstance(value, str) or value.splitlines() != [value] or not 1 <= len(value.strip()) <= 40:
        raise Refusal("INVALID_ARGUMENT", "An exchange label is one line of 1 to 40 characters")
    return value.strip()


def write_value(store, db, actor, snapshot, args):
    if "exchange" not in args:
        if "continues" in args:
            raise Refusal("INVALID_ARGUMENT", "A continuation needs an exchange label")
        return None
    if store._actor_kind(db, actor) != "agent" or not snapshot.get("reply_to") or snapshot.get("whisper"):
        raise Refusal("INVALID_ARGUMENT", "Only an agent's public reply can label an exchange")
    value = {"label": label(args["exchange"])}
    if "continues" in args:
        value["continues"] = _identifier(args["continues"], "continues")
    return value


def check_continuation(store, db, actor, message, previous):
    from .stacks import StackRoots

    problem = "Name a readable exchange member in another dossier"
    try:
        source = store._message_access(db, actor, previous)
        store._topic(db, actor, source["topic_id"])
    except Refusal as error:
        if error.code != "FORBIDDEN":
            raise
        raise Refusal("INVALID_CONTINUATION", problem) from None
    roots = StackRoots(db, actor)
    old_root = roots.root(previous)
    if source["private_to"] or old_root == previous or old_root == roots.root(message):
        raise Refusal("INVALID_CONTINUATION", problem)
