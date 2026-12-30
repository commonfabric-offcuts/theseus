from __future__ import annotations

"""Quiet Messages feedback. Never publish a wake or store the target body."""

import hashlib
import json

from . import imessage_intake as intake
from . import imessage_chats as chats
from . import imessage_reply as reply
from .imessage_chats import _put
from .imessage_intake import _metadata, require

KIND = "imessage.feedback"
WINDOW = 120_000


def _scope(db, route):
    if "group" not in route:
        return route["alias"]
    alias = route["group"]
    epoch = _metadata(db, chats.ACTIVE + alias)
    require(epoch)
    return f"{alias}:{epoch}"


def index_reply(db, route, guid, record):
    """A range seek by route, body digest and reserve time. Break same-ms ties in reserve order."""
    digest = record["text_digest"]
    if not digest:
        return None
    seq = (_metadata(db, "imsg-match-seq") or 0) + 1
    _put(db, "imsg-match-seq", seq)
    key = f"imsg-match:{_scope(db, route)}:{digest}:{record['at_ms']:019d}:{seq:019d}"
    _put(db, f"imsg-order:{guid}:{record['n']}", seq)
    _put(db, key, [guid, record["n"], seq])
    return key


def _candidates(db, scope, digest, anchor):
    prefix = f"imsg-match:{scope}:{digest}:"
    rows = db.execute("SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 2",
                      (prefix + f"{max(0, anchor - WINDOW):019d}:", prefix + f"{anchor:019d}:~"))
    found = []
    for value, in rows:
        guid, n, seq = json.loads(value)
        record = _metadata(db, f"{reply.SEND}{guid}:{n}")
        if (record and record.get("text_digest") == digest
                and record["at_ms"] <= anchor <= record["at_ms"] + WINDOW):
            found.append(dict(guid=guid, n=n, at_ms=record["at_ms"], seq=seq))
    return found


def _read_receipt(db, scope, event):
    matches = _candidates(db, scope, event["digest"], event["sent_ms"])
    if not matches:
        return
    key = "imsg-read:" + scope
    previous = _metadata(db, key)
    first = matches[0]
    if previous and ((first["at_ms"], first["seq"]) < (previous["at_ms"], previous["seq"])
                     or event["read_ms"] < previous["read_ms"]):
        return
    _put(db, key, dict(first, read_ms=event["read_ms"]))


def _reaction(db, scope, event, order):
    target = event["target_guid"]
    sender = event["from"] or event["alias"]
    key = f"imsg-reaction:{target}:{sender}"
    previous = _metadata(db, key)
    version = [event["generation"], order]
    # An older add may arrive after a removal of a different reaction.
    # Keep the newest add and each matching removal independently. Removing
    # an add never restores the reaction that it originally replaced.
    latest = previous["add"] if previous else []
    if version <= latest:
        return
    symbol = hashlib.sha256((event["emoji"] or "").encode()).hexdigest()
    removal = f"imsg-remove:{target}:{sender}:{event['reaction']}:{symbol}"
    removed = _metadata(db, removal) or []
    old = previous and previous["item"]
    if event["removed"]:
        if version <= removed:
            return
        _put(db, removal, version)
        if old and (old["reaction"], old["emoji"]) != (event["reaction"], event["emoji"]):
            return
    if old:
        _put(db, previous["shown"], None)
        _put(db, previous["recent"], None)
    state = dict(add=latest if event["removed"] else version, item=None)
    if not event["removed"] and version > removed:
        item = dict(reaction=event["reaction"], emoji=event["emoji"], sender=sender, target_guid=target)
        if event["target_from_me"]:
            matches = _candidates(db, scope, event["target_digest"], event["target_sent_ms"])
            if len(matches) == 1:
                item.update(reply_to=matches[0]["guid"], n=matches[0]["n"])
            else:
                item["target"] = "Unidentified target"
        else:
            # A quiet event can arrive before the assistant has read the text.
            # Check the inbound pin at projection time, without opening that file.
            item["reply_to"] = target
        owner = item.get("reply_to", "unassigned")
        suffix = f"{order:019d}:{target}:{sender}"
        shown = f"imsg-shown:{scope}:{owner}:{suffix}"
        recent = f"imsg-recent:{scope}:{suffix}"
        _put(db, shown, key)
        _put(db, recent, key)
        state.update(item=item, shown=shown, recent=recent)
    _put(db, key, state)


def receive(consumer, name):
    consumer.check_relay()
    event, digest, stamp = consumer.spool.feedback(name)
    guid, order = event["guid"], stamp["order"]
    # A reaction has its own GUID. The same outgoing GUID can acquire a
    # later Read timestamp, distinct from an identical retry of this one.
    op = intake.operation_id(consumer.actor, guid)
    if event["v"] == 4:
        op = intake.operation_id(f"{consumer.actor}:read:{event['read_ms']}", guid)

    def payload(binding):
        return dict(binding, source_guid=guid, digest=digest, order=order)

    def recorded(db, binding):
        prior = intake._previous(db, consumer.actor, KIND, payload(binding), op=op)
        if prior and prior["stamp"] != stamp:
            intake.mismatch()
        return prior

    prior = consumer._read("relay", recorded)
    if not prior:
        receipt = consumer.spool.receipt_identity(guid)

        def write(db):
            binding, _ = intake._route(consumer.store, db, consumer.actor, "relay")
            if recorded(db, binding):
                return False
            enrolled = _metadata(db, intake.REPLIES) is not None
            if enrolled:
                direct = chats._direct(consumer.store, db, binding)
                if event.get("from") is None:
                    require(event["alias"] == direct["alias"])
                    route = direct
                else:
                    route = chats.route(db, direct, chats.wake_scope(db), event)
                scope = _scope(db, route)
            require(consumer.spool.stamp(guid, order) == stamp)
            # Intake may be enabled without reply enrollment. A durable skip
            # keeps the bounded reader queue usable without granting access.
            if enrolled:
                if event["v"] == 4:
                    _read_receipt(db, scope, event)
                else:
                    _reaction(db, scope, event, order)
            intake._record(consumer.store, db, consumer.actor, KIND, payload(binding),
                           dict(stamp=stamp, prior_receipt=receipt, skipped=not enrolled), op=op)
            return True

        consumer.store._operator_write(write, "recorded", "private reply feedback")
        prior = consumer._read("relay", recorded)
    require(prior)
    consumer.spool.acknowledge(guid, stamp, prior["prior_receipt"])


def _items(db, prefix, route, limit=False):
    sql = "SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY key DESC"
    rows = db.execute(sql + (" LIMIT 16" if limit else ""), (prefix, prefix + "~"))
    for value, in rows:
        item = _metadata(db, json.loads(value))["item"]
        if item and "reply_to" in item:
            pin = _metadata(db, intake.PIN + item["reply_to"])
            if not pin or pin["quarantined"] or pin.get("alias") != route.get("group", route.get("alias")):
                continue
        if item:
            yield item


def context(db, route):
    scope = _scope(db, route)
    result = {}
    recent = list(_items(db, f"imsg-recent:{scope}:", route, limit=True))
    if recent:
        result["reactions"] = recent
    marker = _metadata(db, "imsg-read:" + scope)
    if marker:
        result.update(read="Read at " + reply._time(marker["read_ms"]),
                      read_through={"reply_to": marker["guid"], "n": marker["n"]})
    return result


def status(db, route, guid, records):
    scope = _scope(db, route)
    prefix = f"imsg-shown:{scope}:"
    extra = {}
    unknown = list(_items(db, prefix + "unassigned:", route, limit=True))
    if unknown:
        extra["unassigned"] = unknown
    by_number = {record["n"]: {} for record in records}
    for item in _items(db, prefix + guid + ":", route):
        container = by_number.get(item["n"]) if "n" in item else extra
        if container is not None:
            container.setdefault("reactions", []).append(item)
    marker = _metadata(db, "imsg-read:" + scope)
    if marker:
        for record in records:
            if record["status"] == "refused":
                continue
            same_time = record["at_ms"] == marker["at_ms"]
            seq = _metadata(db, f"imsg-order:{guid}:{record['n']}") if same_time else None
            if record["at_ms"] < marker["at_ms"] or (seq and seq <= marker["seq"]):
                by_number[record["n"]]["read"] = "Read at " + reply._time(marker["read_ms"])
    return extra, by_number
