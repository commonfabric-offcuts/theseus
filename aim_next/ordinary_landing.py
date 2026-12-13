"""The current offer for a piece whose ordinary landing evidence agrees."""
from __future__ import annotations

import hashlib
import re
import shlex
from heapq import merge
from pathlib import PurePosixPath

from .agent_roles import audit_holders, role_holders
from .contract import Refusal, _json
from .delivery import _now_ms
from .health import HEALTH_ACTOR
from .judgment import SHA
from .message_edit import current_words
from .release_options import current_merge_gate, group_status, read_plan, source_snapshot


VERDICT = re.compile(
    r"^\([^\n)]+\)\s+(?P<status>ship|hold)\s*(?:[—–-]\s*)?item "
    r"(?P<items>[1-9][0-9]*(?:(?:\s+and\s+|,\s*)[1-9][0-9]*)?), "
    r"round (?P<round>[0-9]+) at (?P<backtick>`?)(?P<head>[0-9a-f]{40})(?P=backtick)\.?\s*$", re.I)
OFFER_KEY = "ordinary_landing_offer.v1:"


def independent_auditors(holders, freezer, recipient):
    return [actor for actor in holders if actor not in (freezer, recipient)]


def audit_decision(body):
    line = next((line.strip() for line in (body or "").splitlines()
                 if line.strip() and not line.lstrip().startswith(">")), "")
    match = VERDICT.fullmatch(line)
    if match is None:
        return None
    items = re.findall(r"[0-9]+", match["items"])
    round_number = match["round"].lstrip("0") or "0"
    if len(round_number) > 19 or any(len(number) > 19 for number in items):
        return None
    numbers = frozenset(map(int, items))
    if len(numbers) != len(items):
        return None
    return match["status"].lower(), match["head"].lower(), int(round_number), numbers


def audit_messages(db, topic, authors, since):
    """Merge the indexed streams so agreement is decided by message order."""
    streams = [
        db.execute(
            "SELECT m.id,m.seq,m.sent_ms FROM messages m INDEXED BY public_actor_writing "
            "WHERE m.topic_id=? AND m.author_id=? AND m.private_to IS NULL AND m.sent_ms>=? "
            "AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id AND r.kind='unsent') "
            "ORDER BY m.seq DESC", (topic, author, since))
        for author in authors
    ]
    return merge(*streams, key=lambda row: row["seq"], reverse=True)


def _build_actor(db, workspace):
    holders = role_holders(db, workspace["id"], "build")
    coordinator = workspace["coordinator_id"]
    if coordinator in holders:
        return coordinator
    if len(holders) == 1:
        return holders[0]
    return None


def _audit_verdict(db, piece, members, freeze, carry, authors, approval):
    if not authors:
        return None
    review = db.execute("SELECT round FROM pipeline_stage_entries WHERE seq=? AND piece_id=?",
                        (approval["seq"], piece["id"])).fetchone()
    if review is None:
        return None
    heads = {freeze["head_commit"], carry}
    wanted = set(members)
    found = {}
    for row in audit_messages(db, piece["topic_id"], authors, freeze["at_ms"]):
        words, revision, _ = current_words(db, row["id"], plain=True)
        decision = audit_decision(words)
        if decision is None:
            continue
        status, head, round_number, numbers = decision
        if head not in heads or round_number != review["round"] or not numbers <= wanted:
            continue
        audit = {"message_id": row["id"], "revision": revision}
        if len(members) == 1:
            return status, audit
        for number in numbers:
            found.setdefault(number, (status, audit, head))
        if len(found) == len(members):
            break
    if any(status == "hold" for status, _, _ in found.values()):
        return "hold", None
    if len(found) != len(members) or len({head for _, _, head in found.values()}) != 1:
        return None
    return "ship", [dict(found[number][1], item=number) for number in members]


def landing_live_base(db, cache):
    if "offer_base" not in cache:
        current = db.execute("SELECT commit_sha FROM releases ORDER BY number DESC LIMIT 1").fetchone()
        cache["offer_base"] = current[0] if current else None
    return cache["offer_base"]


def comparison_passed(reading, now_ms):
    comparison = reading.get("node_comparison")
    return bool(comparison and comparison["status"] == "passed" and comparison["expires_ms"] > now_ms
                and all(comparison[key] == reading.get(key) for key in ("carry_commit", "base_commit")))


def _ordinary_member_state(store, db, workspace, piece, freeze, reading, members, stage, cache, *,
                           comparison_at_ms=None, require_comparison=True):
    allowed_sizes = (1, 2) if require_comparison else (1,)
    if (not freeze or freeze["judged"] or not reading or len(members) not in allowed_sizes or not stage
            or reading["path"] != "ordinary" or reading["needs_checking_again"]):
        return None
    carry = reading.get("carry_commit")
    if not isinstance(carry, str) or SHA.fullmatch(carry) is None:
        return None
    observation = reading["observation"]
    if observation["approval"] is None:
        return None
    if require_comparison:
        if comparison_at_ms is None:
            comparison_at_ms = _now_ms()
        if not comparison_passed(reading, comparison_at_ms):
            return None
    if "offers_enabled" not in cache:
        cache["offers_enabled"] = db.execute("SELECT 1 FROM pipelines WHERE workspace_id=? AND enabled=1 AND ships_in_releases=1",
                                              (workspace["id"],)).fetchone() is not None
    if not cache["offers_enabled"]:
        return None
    base = store._build_base_view(db, workspace, piece["id"], stage, cache)
    if base and (base["waiting_for_live"] or base["needs_recheck"]):
        return {"status": "held", "reason": "a stacked prerequisite is waiting for Live or rechecking"}
    if reading["base_commit"] != landing_live_base(db, cache):
        return None
    item = members[0]
    routes = cache.setdefault("offer_roles", {})
    workspace_id = workspace["id"]
    if workspace_id not in routes:
        routes[workspace_id] = (_build_actor(db, workspace), audit_holders(db, workspace_id))
    recipient, holders = routes[workspace_id]
    if not recipient:
        return None
    authors = independent_auditors(holders, freeze["by"], recipient)
    verdict, audit = _audit_verdict(db, piece, members, freeze, carry, authors,
                                    observation["approval"]) or (None, None)
    if verdict == "hold":
        return {"status": "held", "reason": "an Audit hold"}
    if store._held(db, workspace["id"], "piece", piece["id"]):
        return {"status": "held", "reason": "a holding Ask"}
    if verdict != "ship" or stage["stage_id"] != "wait":
        return None
    offer = {"item": item, "head": carry, "base": reading["base_commit"], "recipient": recipient}
    if not require_comparison:
        return dict(offer, status="batch_ready", audit=audit)
    identity = [piece["id"], offer]
    if len(members) == 2:
        offer["items"] = members
        identity.append(audit)
    key = OFFER_KEY + hashlib.sha256(_json(identity).encode()).hexdigest()
    sent = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    return dict(offer, status="ready", key=key, audit=audit, message_id=sent[0] if sent else None)


def offer_state(store, db, workspace, piece, freeze, reading, members, stage, cache, *, comparison_at_ms=None):
    return _ordinary_member_state(store, db, workspace, piece, freeze, reading, members, stage, cache,
                                  comparison_at_ms=comparison_at_ms, require_comparison=True)


def group_member_state(store, db, workspace, piece, freeze, reading, members, stage, cache):
    return _ordinary_member_state(store, db, workspace, piece, freeze, reading, members, stage, cache,
                                  require_comparison=False)


def combined_offer(store, db, workspace, release, members, link, cache):
    """Recheck the offered source at the revision Combine transferred."""
    if not link or members != link.get("items", [link["item"]]):
        return None
    merge_commit = link.get("merge_commit")
    allowed_commits = (merge_commit,) if merge_commit else (None, link["head"])
    if release["commit_sha"] not in allowed_commits:
        return None
    source = db.execute("SELECT * FROM pipeline_pieces WHERE id=? AND workspace_id=? AND kind='piece'",
                        (link["source"], workspace["id"])).fetchone()
    entry = db.execute("SELECT * FROM pipeline_stage_entries WHERE seq=? AND piece_id=?",
                       (link["entry"], link["source"])).fetchone()
    observed = link["observation"]
    # Combine ends the one source entry and transfers its members in the
    # same transaction, advancing its revision once. Later source changes
    # must not revive the earlier offer.
    if (source is None or source["version"] != observed["piece_revision"] + 1 or entry is None
            or entry["left_outcome"] != "combined"):
        return None
    from .piece_landing_path import _reading, _shown
    freeze = store._piece_freeze(db, source["id"])
    current = store._landing_path_observation(db, source)
    current["piece_revision"] = observed["piece_revision"]
    if current != observed:
        return None
    reading = _shown(_reading(db, source["id"]), current)
    offer = offer_state(store, db, workspace, source, freeze, reading, members, entry, cache)
    if not offer or offer["status"] == "held":
        return offer
    if offer["key"] != link["key"] or offer["message_id"] != link["message_id"]:
        return None
    if store._held(db, workspace["id"], "release", store._next_release(db)):
        return {"status": "held", "reason": "a holding Ask"}
    if merge_commit:
        offer["merge_commit"] = merge_commit
    return dict(offer, source_piece_id=source["id"])


def group_offer(store, db, workspace, record, sources, cache, *, admitted=False, now_ms=None):
    choice = record["selected"]
    group = record["group"]
    base = landing_live_base(db, cache)
    gate = current_merge_gate(record, base) if admitted else None
    if (not choice or choice["option"] != "group" or choice["group"] != group
            or (admitted and not gate)
            or group_status(group, sources, base, _now_ms() if now_ms is None else now_ms,
                            merge_admitted=admitted) != "ready"
            or store._held(db, workspace["id"], "release", store._next_release(db))):
        return None
    recipient = _build_actor(db, workspace)
    if not recipient:
        return None
    key = OFFER_KEY + hashlib.sha256(_json([workspace["id"], record["revision"], choice]).encode()).hexdigest()
    sent = db.execute("SELECT metadata.value, messages.topic_id FROM metadata "
                      "JOIN messages ON messages.id=metadata.value WHERE metadata.key=?", (key,)).fetchone()
    if gate and (not sent or (gate["message_id"], gate["by"]) != (sent["value"], recipient)):
        return None
    return {"status": "ready", "key": key, "item": choice["items"][0], "items": choice["items"],
            "source_piece_ids": group["piece_ids"], "head": group["candidate_commit"], "base": group["base_commit"],
            "recipient": recipient, "message_id": sent["value"] if sent else None,
            "topic_id": sent["topic_id"] if sent else None, "plan_revision": record["revision"]}


def read_group_sources(store, db, workspace, snapshots, cache, *, admitted_at_ms, transferred=False):
    from .piece_landing_path import _reading, _shown

    sources = {}
    for snapshot in snapshots:
        piece_id = snapshot["piece_id"]
        piece = db.execute("SELECT * FROM pipeline_pieces WHERE id=? AND workspace_id=? AND kind='piece'",
                           (piece_id, workspace["id"])).fetchone()
        entry = db.execute("SELECT * FROM pipeline_stage_entries WHERE seq=? AND piece_id=? AND workspace_id=?",
                           (snapshot["entry"], piece_id, workspace["id"])).fetchone()
        if piece is None or entry is None:
            continue
        observation = store._landing_path_observation(db, piece)
        if transferred:
            if (piece["version"] != snapshot["observation"]["piece_revision"] + 1
                    or entry["left_outcome"] != "combined"):
                continue
            observation["piece_revision"] -= 1
            members = [snapshot["number"]]
        else:
            if entry["left_ms"] is not None:
                continue
            members = store._members(db, piece_id)
        if observation != snapshot["observation"]:
            continue
        freeze = store._piece_freeze(db, piece_id)
        reading = _shown(_reading(db, piece_id), observation)
        # Only expiry uses the old clock. Approval, holds and the comparison itself are current reads.
        if snapshot.get("node_comparison_sha256") is not None:
            offer = offer_state(store, db, workspace, piece, freeze, reading, members, entry, cache,
                                comparison_at_ms=admitted_at_ms)
        else:
            offer = group_member_state(store, db, workspace, piece, freeze, reading, members, entry, cache)
        current = source_snapshot(piece, members, freeze, reading, entry, offer)
        if current is not None:
            sources[piece_id] = current
    return sources


def combined_group_offer(store, db, workspace, release, members, transfer, cache):
    if members != transfer["items"] or release["commit_sha"] != transfer["merge_commit"]:
        return None
    record = read_plan(db, workspace["id"])
    gate = current_merge_gate(record, landing_live_base(db, cache))
    if record["revision"] != transfer["plan_revision"] or not gate:
        return None
    sources = read_group_sources(store, db, workspace, transfer["sources"], cache,
                                 admitted_at_ms=gate["at_ms"], transferred=True)
    if store._held(db, workspace["id"], "release", store._next_release(db)):
        return {"status": "held", "reason": "a holding Ask"}
    offer = group_offer(store, db, workspace, record, sources, cache, admitted=True)
    if not offer or offer["key"] != transfer["key"] or offer["message_id"] != transfer["message_id"]:
        return None
    return dict(offer, merge_commit=transfer["merge_commit"])


def tell_offer(store, db, actor, topic, offer, argv):
    if actor != offer["recipient"]:
        raise Refusal("FORBIDDEN", "The Build recipient records the command for this landing offer")
    folder = "-".join(str(item) for item in offer["items"]) if "source_piece_ids" in offer else str(offer["item"])
    if (not isinstance(argv, list) or len(argv) != 4
            or any(not isinstance(word, str) or any(char in word for char in "\r\n\0`") for word in argv)
            or argv[:2] != ["/usr/bin/python3", "-I"]
            or not all(PurePosixPath(word).is_absolute() and ".." not in PurePosixPath(word).parts for word in argv[2:])
            or PurePosixPath(argv[2]).parts[-3:] != ("tools", "landing", "land_detached.py")
            or PurePosixPath(argv[3]).name != f"{folder}-land"):
        raise Refusal("INVALID_ARGUMENT", "Use the detached landing command for this item")
    if offer["message_id"]:
        return {"message_id": offer["message_id"], "changed": False}, []
    if not store._health_author(db):
        raise Refusal("SYSTEM_AUTHOR_UNAVAILABLE", "The Theseus author is unavailable")
    if "items" in offer:
        items = offer["items"]
        listed = f"{items[0]} and {items[1]}" if len(items) == 2 else ", ".join(str(item) for item in items[:-1]) + f", and {items[-1]}"
        subject = f"Items {listed} are"
    else:
        subject = f"Item {offer['item']} is"
    body = (f"{subject} ready to land. The exact carry is `{offer['head']}` "
            f"on live `{offer['base']}`. The final preflight runs first.\n\n"
            f"```sh\n{shlex.join(argv)}\n```")
    snapshot = {"body": body, "intent": "tell", "addressees": [actor], "attachments": [], "quotes": []}
    result, affected = store._publish(db, HEALTH_ACTOR, offer["key"], topic["id"], snapshot, topic=topic, record_only=True)
    message_id = result["message_id"]
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (offer["key"], message_id))
    return {"message_id": message_id, "changed": True}, affected
