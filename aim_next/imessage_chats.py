from __future__ import annotations

"""Owner consent for a single Messages thread and a single membership."""

import hashlib
import json
import re

from . import imessage_intake as intake
from .contract import Refusal, StoreError, _identifier, _json, _revision
from .delivery import _now_ms
from .imessage_intake import _metadata, require
from .imessage_reply import _display
from .operation_records import operation_fingerprint, record_operation

CHAT = "imessage-chat:"
ASK = "imessage-chat-ask:"
CARD = "imessage-chat-card:"
HELLO = "imessage-chat-hello:"
ACTIVE = "imessage-chat-active:"
EPOCH = "imessage-chat-epoch"
THREAD = "imessage-chat-thread:"
MEMBERSHIP = "imessage-chat-membership:"
BUSY = "imessage-chat-busy:"
PAIR = "imessage-chat-pair:"
RETRY = ("reader_not_ready", "write_failed")
FAILURES = (*RETRY, "candidate_gone", "digest_mismatch", "not_enrolled", "too_many_members")
OPTIONS = ["Read this chat", "Not now"]
DISMISS = ["Dismiss"]


def _put(db, key, value):
    if value is None:
        db.execute("DELETE FROM metadata WHERE key=?", (key,))
    else:
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (key, _json(value)))


def _hash(value):
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def _member(handle):
    return "m-" + _hash(handle)[:12]


def _masked(handle):
    if handle.startswith("+"):
        if len(handle) <= 3:
            return "+ ··· ····"
        return ("+1 " if handle.startswith("+1") and len(handle) > 4 else "+ ") + "··· ··" + handle[-2:]
    return "···@···"


def _direct(store, db, binding):
    direct = _metadata(db, intake.REPLIES)
    require(binding and direct and direct["binding"] == binding)
    person = direct["person"]
    require(store._actor(db, person)["kind"] == "human")
    store._topic(db, person, binding["topic"])
    return direct


def _owner(chat, direct):
    member = _member(direct["recipient"])
    require(chat["alias"] != direct["alias"] and member in chat["members"]
            and chat["members"][member]["person"] == direct["person"])
    return direct["person"]


def _chat(db, alias):
    require(isinstance(alias, str) and re.fullmatch(r"g-[0-9a-f]{12}", alias))
    chat = _metadata(db, CHAT + alias)
    require(chat and chat["alias"] == alias and alias == "g-" + chat["digest"][:12])
    return chat


def _agent(store, db, binding):
    name = store._actor(db, binding["assistant"])["name"]
    return name if _display(name) == name else "Your assistant"


def _pair(chat):
    return PAIR + _hash("\n".join(sorted(chat["members"]))) + ":"


def ambiguous(db, chat):
    prefix = _pair(chat)
    return db.execute("SELECT 1 FROM metadata WHERE key>=? AND key<? AND key<>? LIMIT 1",
                      (prefix, prefix + "~", prefix + chat["alias"])).fetchone() is not None


def _memberships(guid):
    return MEMBERSHIP + _hash(guid) + ":"


def _transition(store, db, person, chat, displaced=None):
    """All memberships of one thread share a consent boundary, even after Stop."""
    _save(db, chat)
    prefix = _memberships(chat["guid"])
    rows = db.execute("SELECT value FROM metadata WHERE key>=? AND key<?", (prefix, prefix + "~"))
    for value, in rows.fetchall():
        alias = json.loads(value)
        if alias == chat["alias"]:
            continue
        other = _chat(db, alias)
        require(other["guid"] == chat["guid"])
        if alias != displaced:
            # A swap already advanced its predecessor. For all other siblings,
            # invalidate even when the predecessor is unchanged or already null.
            other["seq"] += 1
            if chat["state"] in ("applied", "stopping"):
                other["replaces"] = chat["alias"] if chat["state"] == "applied" else None
            # A sibling revision must not start a new activation epoch.
            _put(db, CHAT + alias, other)
        store._change(db, "actor", person, "imessage_chat", alias, other["seq"])
    store._change(db, "actor", person, "imessage_chat", chat["alias"], chat["seq"])


def _save(db, chat):
    alias = chat["alias"]
    _put(db, CHAT + alias, chat)
    _put(db, _memberships(chat["guid"]) + alias, alias)
    if chat["state"] == "applied":
        epoch = (_metadata(db, EPOCH) or 0) + 1
        _put(db, EPOCH, epoch)
        _put(db, ACTIVE + alias, epoch)
        _put(db, _pair(chat) + alias, True)
        _put(db, THREAD + chat["guid"], alias)
    else:
        _put(db, ACTIVE + alias, None)
        if _metadata(db, THREAD + chat["guid"]) == alias:
            _put(db, THREAD + chat["guid"], None)


def wake_scope(db):
    # Pin the approval horizon without enumerating private chats in a wake.
    if db.execute("SELECT 1 FROM metadata WHERE key>=? AND key<? LIMIT 1", (ACTIVE, ACTIVE + "~")).fetchone():
        return {"group": True, "chat_epoch": _metadata(db, EPOCH)}
    return {}


def route(db, direct, wake, event):
    chat = _chat(db, event["alias"])
    epoch = _metadata(db, ACTIVE + chat["alias"])
    require(wake.get("group") and chat["state"] == "applied" and epoch and epoch <= wake.get("chat_epoch", 0)
            and event["sent_ms"] > chat["applied_ms"] and chat["by"] == _owner(chat, direct))
    member = chat["members"].get(event.get("from"))
    require(member and member["person"] in (None, direct["person"]))
    return dict(group=chat["alias"], chat=chat["display_name"] or "Group chat",
                sender=member["label"], sender_id=member["person"], person=direct["person"],
                display=direct["display"], ambiguous=ambiguous(db, chat))


def _offer(store, db, binding, topic, chat, person):
    # The topic can have other readers. Keep all chat details in the
    # signed-in owner's projection, including the name and masked numbers.
    assistant = binding["assistant"]
    body = _agent(store, db, binding) + " was added to a group chat."
    options = OPTIONS if len(chat["members"]) == 2 else DISMISS
    question = dict(actor_id=person, text=body, options=options, default=options[0], reason=None)
    args = dict(body=body, intent="ask", addressees=[person],
                ask_wait=dict(root_id=None, cover_revision=0, questions=[question]))
    op = f"imsg-chat-{chat['digest']}-{chat['seq']}"
    result, affected = store._publish(db, assistant, op, topic["id"], store._writing(args), topic=topic,
                                      record_only=True, addressed_only=True, fold_answered=False)
    mid, now = result["message_id"], _now_ms()
    _put(db, ASK + mid, chat["alias"])
    _put(db, CARD + chat["alias"], mid)
    store._ask(db, topic, assistant, mid, now, [person])
    envelope = dict(kind="imessage.chat_offer", operation_id=op, target={"topic_id": topic["id"]}, args=args)
    record_operation(db, assistant, op, operation_fingerprint(envelope), envelope["kind"],
                     store._receipt(envelope, "committed", True, result, affected), now)


def receive(consumer, candidate, check):
    """Called only with a canonical, validated reader candidate. Persist no handles."""
    store = consumer.store
    digest = candidate["digest"]
    alias = "g-" + digest[:12]

    def known(db, binding):
        old = _metadata(db, CHAT + alias)
        if old is None:
            return False
        require(old["digest"] == digest)
        _owner(old, _direct(store, db, binding))
        return _metadata(db, _pair(old) + alias) and not needs_update(db, old)

    def needs_update(db, old):
        if old["state"] in ("approved", "applied", "stopping"):
            return False
        return (old["error"] == "candidate_gone"
                or _metadata(db, THREAD + old["guid"]) != old["replaces"])

    if consumer._read("relay", known):
        return False

    def write(db):
        binding, topic = intake._route(store, db, consumer.actor, "relay")
        direct = _direct(store, db, binding)
        person = direct["person"]
        require(direct["recipient"] in candidate["members"])
        old = _metadata(db, CHAT + alias)
        if old:
            require(old["digest"] == digest)
            _owner(old, direct)
            if needs_update(db, old):
                rediscovered = old["error"] == "candidate_gone"
                old.update(replaces=_metadata(db, THREAD + old["guid"]), seq=old["seq"] + 1)
                if rediscovered:
                    old.update(state="asked", error=None, greet=False, by=None, at_ms=None)
                    _transition(store, db, person, old)
                    _offer(store, db, binding, topic, old, person)
                else:
                    _put(db, CHAT + alias, old)
                    store._change(db, "actor", person, "imessage_chat", alias, old["seq"])
            elif _metadata(db, _pair(old) + alias):
                return False
            _put(db, _pair(old) + alias, True)
            check()
            return True
        members = {}
        for handle in candidate["members"]:
            owner = handle == direct["recipient"]
            key = _member(handle)
            require(key not in members)
            members[key] = dict(person=person if owner else None, label=direct["display"] if owner else _masked(handle))
        name, guid = candidate["display_name"], candidate["guid"]
        chat = dict(v=1, alias=alias, digest=digest, guid=guid,
                    display_name=name if name and _display(name) == name else None,
                    first_seen_ms=candidate["first_seen_ms"], members=members, state="asked", seq=1,
                    by=None, at_ms=None, greet=False, replaces=_metadata(db, THREAD + guid), applied_ms=None, error=None)
        _owner(chat, direct)
        check()
        _transition(store, db, person, chat)
        _put(db, _pair(chat) + alias, True)
        _offer(store, db, binding, topic, chat, person)
        check()
        return True

    return store._operator_write(write, "offered", "private group chat")


def forget_absent(consumer, seen, check):
    """Only a complete scan can clear a vanished twin. Active policies outlive their files."""
    def missing(db):
        for key, in db.execute("SELECT key FROM metadata WHERE key>=? AND key<?", (PAIR, PAIR + "~")):
            alias = key.rsplit(":", 1)[1]
            if alias not in seen and not _metadata(db, ACTIVE + alias):
                chat = _chat(db, alias)
                if chat["state"] not in ("approved", "stopping"):
                    yield key

    if not consumer._read("relay", lambda db, binding: any(missing(db))):
        return

    def write(db):
        intake._route(consumer.store, db, consumer.actor, "relay")
        for key in list(missing(db)):
            _put(db, key, None)
        check()
        return True

    consumer.store._operator_write(write, "updated", "private group chats")


def _projection(db, chat, direct):
    person = _owner(chat, direct)
    row = {key: chat[key] for key in ("alias", "digest", "seq", "display_name", "first_seen_ms",
                                       "state", "at_ms", "applied_ms", "error")}
    row["members"] = sorted((dict(label=m["label"], owner=m["person"] == person)
                             for m in chat["members"].values()), key=lambda m: not m["owner"])
    hello = _metadata(db, HELLO + chat["alias"])
    status = hello and hello["status"]
    if status == "sending" and _now_ms() >= hello["until_ms"]:
        status = "uncertain"
    row.update(ambiguous=ambiguous(db, chat), changed=bool(chat["replaces"]),
               greeting=status, ask_id=_metadata(db, CARD + chat["alias"]))
    return row


def view(store, db, actor, args):
    require(store.person_actor == actor and store._outside_access is None and len(args) <= 1)
    binding = _metadata(db, intake.BINDING)
    if not binding or (_metadata(db, intake.REPLIES) or {}).get("person") != actor:
        return {"instance_id": store.instance_id, "chats": [], "agent": None}
    direct = _direct(store, db, binding)
    intake.active_topic(store, db, binding)
    result = dict(instance_id=store.instance_id, agent=_agent(store, db, binding))
    if "ask_id" in args:
        alias = _metadata(db, ASK + _identifier(args["ask_id"]))
        chats = [_chat(db, alias)]
    else:
        after = args.get("after", "")
        require(isinstance(after, str) and (not after or re.fullmatch(r"g-[0-9a-f]{12}", after)))
        chats = [json.loads(row[0]) for row in db.execute(
            "SELECT value FROM metadata WHERE key>? AND key<? ORDER BY key LIMIT 33", (CHAT + after, CHAT + "~"))]
        if len(chats) > 32:
            result["after"] = chats[31]["alias"]
    result["chats"] = [_projection(db, chat, direct) for chat in chats[:32]]
    return result


def change(store, db, actor, envelope):
    args, target = envelope["args"], envelope["target"]
    require(store.person_actor == actor and store._outside_access is None and "for_actor" not in envelope
            and target.keys() == {"alias", "digest"} and args.keys() == {"action", "greet"}
            and type(args["greet"]) is bool)
    binding = _metadata(db, intake.BINDING)
    direct = _direct(store, db, binding)
    intake.active_topic(store, db, binding)
    chat = _chat(db, target["alias"])
    require(_owner(chat, direct) == actor and target["digest"] == chat["digest"])
    _revision(envelope["expected"], "chat_seq", chat["seq"])
    action, greet, state = args["action"], args["greet"], chat["state"]
    alias, guid = chat["alias"], chat["guid"]
    require(not greet or action == "approve" and not ambiguous(db, chat))
    if action == "decline":
        require(state == "asked")
        new_state = "declined"
    else:
        require(not _metadata(db, BUSY + guid))
        active = _metadata(db, THREAD + guid)
        if action == "approve":
            require(len(chat["members"]) == 2 and (state in ("asked", "stopped", "declined")
                    or state == "failed" and chat["error"] in RETRY))
            require(active == chat["replaces"])
            if active:
                predecessor = _chat(db, active)
                require(predecessor["state"] == "applied" and predecessor["guid"] == guid
                        and predecessor["by"] == actor)
            new_state = "approved"
        else:
            require(action == "stop" and state == "applied" and active == alias)
            chat["replaces"] = None
            new_state = "stopping"
        _put(db, BUSY + guid, alias)

    affected = []
    if state == "asked":
        mid = _metadata(db, CARD + alias)
        require(mid and _metadata(db, ASK + mid) == alias)
        if db.execute("SELECT 1 FROM ask_cover_links WHERE ask_id=? AND actor_id=? AND active=1",
                      (mid, actor)).fetchone():
            choice = dict(envelope, target={"message_id": mid}, expected={"message_revision": 1}, args={"greet": greet})
            ordinal = 1 if action == "decline" and len(chat["members"]) == 2 else 0
            _, affected = store._answer_linked_choice(db, actor, choice, ordinal)
    chat.update(seq=chat["seq"] + 1, state=new_state, by=actor, at_ms=_now_ms(), greet=greet,
                error=None, applied_ms=None)
    _put(db, HELLO + alias, None)
    _transition(store, db, actor, chat)
    return {"state": new_state, "seq": chat["seq"]}, affected


def pending(consumer):
    def read(db, binding):
        chats = [_chat(db, json.loads(row[0])) for row in db.execute(
            "SELECT value FROM metadata WHERE key>=? AND key<?", (BUSY, BUSY + "~"))]
        if not chats:
            return []
        direct = _direct(consumer.store, db, binding)
        for chat in chats:
            require(chat["state"] in ("approved", "stopping") and chat["by"] == _owner(chat, direct))
        return sorted(chats, key=lambda c: (c["at_ms"], c["alias"]))

    return consumer._read("relay", read)


def settle(consumer, alias, seq, outcome, since=None):
    error = outcome[7:] if outcome.startswith("failed:") else None
    require(type(seq) is int and seq > 0 and
            (outcome == "applied" and type(since) is int and 0 < since <= _now_ms()
             or since is None and (outcome == "stopped" or error in FAILURES)))
    store, greeting = consumer.store, {}

    def write(db):
        binding, _ = intake._route(store, db, consumer.actor, "relay")
        chat = _chat(db, alias)
        if chat["seq"] != seq:
            return False
        person = _owner(chat, _direct(store, db, binding))
        require(chat["by"] == person and _metadata(db, BUSY + chat["guid"]) == alias)
        require(chat["state"] == ("stopping" if outcome == "stopped" else "approved"))
        displaced = None
        if outcome == "applied":
            require(chat["at_ms"] <= since <= _now_ms() and _metadata(db, THREAD + chat["guid"]) == chat["replaces"])
            if chat["replaces"]:
                prior = _chat(db, chat["replaces"])
                require(prior["guid"] == chat["guid"] and prior["state"] == "applied" and prior["by"] == person)
                prior.update(state="stopped", seq=prior["seq"] + 1, at_ms=since, applied_ms=None, greet=False,
                             replaces=None)
                _save(db, prior)
                displaced = prior["alias"]
                chat["replaces"] = None
            if chat["greet"]:
                greeting.update(id=f"hello.{alias}.{seq}", group=alias, attachments=[],
                                text=_agent(store, db, binding) + " is reading this chat from now on.")
                # A crash anywhere after commit is uncertain. Never publish the reservation again.
                from tools.imessage_spool import RECEIPT_TIMEOUT
                _put(db, HELLO + alias, dict(id=greeting["id"], status="sending",
                                            until_ms=_now_ms() + (RECEIPT_TIMEOUT + 5) * 1000))
        chat.update(state="failed" if error else outcome, seq=seq + 1, error=error, applied_ms=since)
        _put(db, BUSY + chat["guid"], None)
        _transition(store, db, person, chat, displaced)
        return True

    changed = store._operator_write(write, "settled", "private group chat")
    if changed and greeting:
        _greet(consumer, greeting, seq + 1)
    return {"settled": changed}


def _greet(consumer, request, seq):
    from tools.imessage_send_mcp import send_imessage
    alias = request["group"]
    status = "refused"

    def inspect(db, binding):
        chat = _chat(db, alias)
        require(chat["seq"] == seq and chat["state"] == "applied" and chat["greet"]
                and chat["by"] == _owner(chat, _direct(consumer.store, db, binding)))
        require(request["text"] == _agent(consumer.store, db, binding) + " is reading this chat from now on.")
        return ambiguous(db, chat)

    generation = None

    def consent():
        nonlocal status
        status = "refused"
        if consumer._read("relay", inspect):
            status = "ambiguous"
            raise Refusal("FORBIDDEN", "Ambiguous chat")
        require(consumer.spool.generation() == generation)
        status = "uncertain"

    try:
        generation = consumer.spool.generation()
        consent()
        result = send_imessage(request, spool=consumer.spool.root, before_publish=consent)
        status = result if result in ("sent", "refused") else "uncertain"
    except (Refusal, StoreError, OSError, ValueError, RecursionError):
        pass

    def save(db):
        intake._route(consumer.store, db, consumer.actor, "relay")
        hello = _metadata(db, HELLO + alias)
        if not hello or hello["id"] != request["id"]:
            return False
        _put(db, HELLO + alias, dict(hello, status=status))
        return True

    consumer.store._operator_write(save, "recorded", "private greeting")
