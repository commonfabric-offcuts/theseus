from __future__ import annotations

"""Local private reply intake. Nothing here is a command, view or web route."""

import json
import re

from .contract import Refusal, _identifier, _json
from .delivery import _now_ms
from .health import HEALTH_ACTOR
from .operation_records import committed_result, operation_fingerprint, record_operation
from .outside_agents import record_for as outside_record

BINDING = "imessage-intake:v1"
REPLIES = "imessage-direct:v1"
PIN = "imessage-reply:"
WAKE = "imessage.wake"
PROCESS = "imessage.process"
ALIAS = re.compile(r"[a-z][a-z0-9-]{0,47}")
GUID = re.compile(r"[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}")


def require(ok):
    if not ok:
        raise Refusal("FORBIDDEN", "Private reply intake unavailable")


def mismatch():
    raise Refusal("OPERATION_PAYLOAD_MISMATCH", "Private reply conflicts with the recorded operation")


def check_guid(guid):
    require(isinstance(guid, str) and GUID.fullmatch(guid))


def valid_alias(alias):
    return isinstance(alias, str) and ALIAS.fullmatch(alias) is not None


def operation_id(actor, guid):
    check_guid(guid)
    return "imsg-" + operation_fingerprint([actor, guid])


def _metadata(db, key):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else None


def _route(store, db, actor, role):
    binding = _metadata(db, BINDING)
    require(binding and binding[role] == actor and store._outside_access is None and store._person_access is None)
    return binding, active_topic(store, db, binding)


def active_topic(store, db, binding):
    """Check the participants and topic without authorizing any file access."""
    relay, assistant = binding["relay"], binding["assistant"]
    require(db.execute("SELECT 1 FROM actors WHERE id=? AND kind='agent' AND enabled=0", (relay,)).fetchone())
    require(store._actor(db, assistant)["kind"] == "agent" and outside_record(db, assistant) is None)
    topic = store._topic(db, assistant, binding["topic"])
    require(not topic["archived"] and not topic["replaced_by"] and topic["state"] != "done")
    store._refuse_if_closed(db, assistant, topic["workspace_id"])
    return topic


def configure(store, *, relay, assistant, topic):
    """Local operator only. Never repurpose a seat or retarget a pending delivery."""
    binding = {"relay": _identifier(relay), "assistant": _identifier(assistant), "topic": _identifier(topic)}
    require(relay != HEALTH_ACTOR)

    def write(db):
        old = _metadata(db, BINDING)
        if old is None:
            require(not db.execute("SELECT 1 FROM actors WHERE id=?", (relay,)).fetchone())
            db.execute("INSERT INTO actors(id,kind,name,enabled) VALUES (?, 'agent','Private reply relay',0)", (relay,))
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (BINDING, _json(binding)))
        else:
            require(old == binding)
        _route(store, db, relay, "relay")
        return old is None

    return store._operator_write(write, "configured", "private reply intake")


def _notice(assistant, guid):
    return {"body": guid, "attachments": [], "quotes": [], "addressees": [assistant], "whisper": True}


def mark_wake(db, message, guid):
    """A GUID in an ordinary person's whisper must never change its instructions."""
    author = message["author_id"]
    if isinstance(guid, str) and GUID.fullmatch(guid):
        wake = committed_result(db, author, operation_id(author, guid), WAKE)
        if wake.get("message_id") == message["id"]:
            message["imessage_wake"] = True
            if wake.get("group"):
                message["imessage_mixed"] = True
            elif wake.get("direct"):
                message["imessage_sender"] = _metadata(db, REPLIES)["display"]


def check_notice(store, db, actor, operation, topic_id, snapshot):
    """Second check at the shared publication boundary, even for internal callers."""
    binding, _ = _route(store, db, actor, "relay")
    guid = snapshot.get("body")
    require(operation == operation_id(actor, guid) and topic_id == binding["topic"]
            and snapshot == _notice(binding["assistant"], guid) and snapshot["whisper"] is True)


def _record(store, db, actor, kind, payload, result, affected=None, *, op=None):
    op = op or operation_id(actor, payload["source_guid"])
    envelope = {"operation_id": op, "kind": kind, "args": payload}
    receipt = store._receipt(envelope, "committed", True, result, affected)
    record_operation(db, actor, op, operation_fingerprint(envelope), kind, receipt, _now_ms())


def _previous(db, actor, kind, payload, *, op=None):
    op = op or operation_id(actor, payload["source_guid"])
    row = db.execute("SELECT fingerprint FROM operations WHERE actor_id=? AND id=?", (actor, op)).fetchone()
    if not row:
        return None
    if row[0] != operation_fingerprint({"operation_id": op, "kind": kind, "args": payload}):
        mismatch()
    result = committed_result(db, actor, op, kind)
    require(result)
    return result


def _wake(db, binding, guid):
    return _previous(db, binding["relay"], WAKE, dict(binding, source_guid=guid))


def _decision(db, binding, guid, digest):
    actor = binding["assistant"]
    result = committed_result(db, actor, operation_id(actor, guid), PROCESS)
    if not result:
        return None
    return _previous(db, actor, PROCESS, {"source_guid": guid, "digest": digest, "destination": result["destination"]})


class Intake:
    """Both local entry points use an explicit authority-bound profile."""

    def __init__(self, profile, spool, *, image_ticket=None, images=None):
        self.store = profile.store()
        self.actor = profile.actor_id
        self.spool = spool
        self.image_ticket = image_ticket
        self.images = images

    def _read(self, role, read):
        def query(db):
            binding, _ = _route(self.store, db, self.actor, role)
            return read(db, binding)
        return self.store._passkey_read(query, noun="private reply intake")

    def _checked(self, role, guid, *, publish=False, digest=None, event=None):
        """Return the stamp and, for an event read, its bound route and readiness."""
        from .imessage_reply import event_route

        check_guid(guid)

        def inspect(db, binding):
            wake = _wake(db, binding, guid)
            pin = _metadata(db, PIN + guid)
            require(wake or publish)
            if pin and pin["quarantined"]:
                mismatch()
            stamp = self.spool.stamp(guid)
            if not wake:
                return stamp, wake, False, None
            if stamp["identity"] == wake["stamp"]["identity"]:
                require(stamp["generation"] == wake["stamp"]["generation"])
            current = stamp == wake["stamp"] and (not digest or pin and digest == pin["digest"])
            return stamp, wake, current, read_info(db, binding, wake, pin) if current else None

        def read_info(db, binding, wake, pin):
            if event is None:
                return None
            route = event_route(self.store, db, binding, wake, event)
            return route, bool(pin and pin.get("reply_ready")), bool(wake.get("group"))

        stamp, wake, current, read = self._read(role, inspect)
        if current:
            return stamp, read
        prior_receipt = self.spool.receipt_identity(guid) if not wake else None
        conflict = False

        def write(db):
            nonlocal conflict, read
            binding, topic = _route(self.store, db, self.actor, role)
            previous = _wake(db, binding, guid)
            if not previous:
                require(publish and role == "relay" and digest is None)
                require(self.spool.stamp(guid) == stamp)
                result, affected = self.store._publish(
                    db, self.actor, operation_id(self.actor, guid), topic["id"], _notice(binding["assistant"], guid),
                    topic=topic, record_only=True, private_agent_notice=True)
                require(result["whisper"] and result["delivery"]["queued"] == 1)
                notice = {"stamp": stamp, "prior_receipt": prior_receipt, "message_id": result["message_id"]}
                # Enrollment and wake commits share the same write lock. Never
                # upgrade an old wake, even when both commits share a millisecond.
                if _metadata(db, REPLIES):
                    notice["direct"] = True
                    from .imessage_chats import wake_scope
                    notice.update(wake_scope(db))
                    # Only a pre-existing private bundle can accompany this wake.
                    # The lookup is in-memory and returns no sender or image data.
                    if self.image_ticket is not None:
                        ticket = self.image_ticket(guid, binding["assistant"], stamp)
                        if ticket:
                            notice["image_ticket"] = ticket
                _record(self.store, db, self.actor, WAKE, dict(binding, source_guid=guid), notice, affected)
                return True
            pin = _metadata(db, PIN + guid)
            if pin and pin["quarantined"]:
                mismatch()
            conflict = previous["stamp"] != stamp or bool(pin and digest and pin["digest"] != digest)
            if not conflict:
                read = read_info(db, binding, previous, pin)
                if pin or not digest:
                    return False
            value = {"digest": pin["digest"] if pin else digest, "quarantined": conflict}
            if previous.get("direct") and not conflict:
                value.update(alias=event["alias"], sent_ms=event["sent_ms"])
                if event["v"] == 2:
                    value["v"] = 2
                    value["from"] = event["from"]
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                       (PIN + guid, _json(value)))
            return True

        self.store._operator_write(write, "recorded", "private reply")
        if conflict:
            mismatch()
        return stamp, read

    def _confirm_read(self, guid, stamp, digest, route):
        """A digest pins content even on a refused read. Only a completed read permits replies."""
        from .imessage_reply import event_route

        def confirm(db):
            binding, _ = _route(self.store, db, self.actor, "assistant")
            wake = _wake(db, binding, guid)
            pin = _metadata(db, PIN + guid)
            require(wake and wake.get("direct") and wake["stamp"] == stamp)
            require(pin and not pin["quarantined"] and pin["digest"] == digest)
            require(event_route(self.store, db, binding, wake, pin) == route)
            # Waiting for this lock can itself outlast the lease.
            require(self.spool.stamp(guid) == stamp)
            if pin.get("reply_ready"):
                return False
            pin["reply_ready"] = True
            db.execute("UPDATE metadata SET value=? WHERE key=?", (_json(pin), PIN + guid))
            return True

        self.store._operator_write(confirm, "confirmed", "private reply read")

    def check_relay(self):
        self._read("relay", lambda db, binding: None)

    def receive(self, guid):
        """Only typed quiet files may be opened by the relay. Text stays private."""
        if isinstance(guid, str) and guid.endswith(".quiet"):
            from . import imessage_feedback
            return imessage_feedback.receive(self, guid)
        stamp, _ = self._checked("relay", guid, publish=True)
        self._ack("relay", guid, stamp)

    def fetch(self, guid):
        return self._fetch(guid, include_context=False)

    def read(self, guid):
        try:
            payload = self._fetch(guid, include_context=True)
        except (Refusal, OSError, ValueError):
            if self.images is not None and isinstance(guid, str):
                self.images.discard(guid, self.actor)
            raise
        if self.images is not None and "images" not in payload:
            self.images.discard(guid, self.actor)
        return payload

    def _fetch(self, guid, *, include_context):
        from .imessage_reply import read_context

        stamp, _ = self._checked("assistant", guid)
        event, digest = self.spool.payload(guid, stamp)
        checked, (route, ready, mixed) = self._checked("assistant", guid, digest=digest, event=event)
        require(checked == stamp)
        feedback = {}
        if include_context and route:
            from . import imessage_feedback
            from .imessage_reply import event_route

            def context(db, binding):
                wake = _wake(db, binding, guid)
                pin = _metadata(db, PIN + guid)
                require(pin and not pin["quarantined"] and pin["digest"] == digest)
                require(wake and wake["stamp"] == stamp and event_route(self.store, db, binding, wake, event) == route)
                result = imessage_feedback.context(db, route)
                if result:
                    from .imessage_chats import _direct
                    _direct(self.store, db, binding)
                return result

            feedback = self._read("assistant", context)
        # Both the digest write and the context read can wait past revocation.
        require(self.spool.stamp(guid) == stamp)
        if include_context and (mixed or feedback):
            payload = {"event": event, "reply_context": read_context(guid, route, feedback)}
        else:
            payload = event
        # Trusted consumers can decide to skip group traffic. Only the assistant
        # read that supplies attribution and audience enables a group reply.
        if route and not ready and ("group" not in route or include_context):
            self._confirm_read(guid, stamp, digest, route)
        if include_context and route and self.images is not None:
            pictures = self._pictures(event, stamp, digest, route)
            # A lost lease invalidates even a fallback to text.
            require(self.spool.stamp(guid) == stamp)
            if pictures:
                return dict(event=event, reply_context=read_context(guid, route, feedback), images=pictures)
        return payload

    def _pictures(self, event, stamp, digest, route):
        import hashlib
        from . import imessage_chats
        from .imessage_reply import event_route

        guid = event["guid"]

        def current(db, binding):
            wake = _wake(db, binding, guid)
            pin = _metadata(db, PIN + guid)
            require(wake and wake["stamp"] == stamp and pin and not pin["quarantined"]
                    and pin["digest"] == digest and pin.get("reply_ready")
                    and event_route(self.store, db, binding, wake, event) == route)
            ticket = wake.get("image_ticket")
            if not ticket or _decision(db, binding, guid, digest) or route.get("ambiguous"):
                return None
            if "group" in route:
                chat = imessage_chats._chat(db, event["alias"])
                return ticket, chat["digest"], chat["applied_ms"]
            return ticket, hashlib.sha256(route["recipient"].encode()).hexdigest(), 0

        grant = self._read("assistant", current)
        if not grant:
            return None
        ticket, scope, applied = grant
        # Text approval may outlive the observed membership. Require a
        # continuous reader candidate, even between two relay scans.
        check = None
        if "group" in route:
            try:
                first_seen, check = self.spool.image_candidate(scope, stamp["generation"])
                applied = max(applied, first_seen)
            except (Refusal, OSError, ValueError, RecursionError):
                return None
        pictures = self.images.open(self.actor, event, stamp, digest, ticket, scope, applied)
        if pictures and self._read("assistant", current) == grant:
            if check:
                try:
                    check()
                except (Refusal, OSError):
                    return None
            if self.images.ticket(guid, self.actor, stamp) == grant[0]:
                return pictures
        return None

    def process(self, guid, *, destination=None, propose=None):
        """Trusted consumer only. The proposal writer must use the supplied transaction.

        A skip needs a prior successful fetch too. No callback, destination or
        processing switch is supplied by the retrieval tool or the relay.
        """
        check_guid(guid)
        require((destination is None) == (propose is None))
        if destination is not None:
            _identifier(destination)

        def inspect(db, binding):
            pin = _metadata(db, PIN + guid)
            require(pin and pin["digest"] and _wake(db, binding, guid))
            if pin["quarantined"]:
                mismatch()
            payload = {"source_guid": guid, "digest": pin["digest"], "destination": destination}
            return payload, _previous(db, self.actor, PROCESS, payload)

        payload, prior = self._read("assistant", inspect)
        if not prior:
            event = self.fetch(guid)

            def write(db):
                binding, _ = _route(self.store, db, self.actor, "assistant")
                current, replay = inspect(db, binding)
                require(current == payload)
                if replay:
                    return False
                require(self.spool.stamp(guid) == _wake(db, binding, guid)["stamp"])
                result = {"destination": destination, "skipped": destination is None}
                if propose is not None:
                    result["proposal_id"] = _identifier(propose(db, destination, event))
                _record(self.store, db, self.actor, PROCESS, payload, result)
                return True

            self.store._operator_write(write, "processed", "private reply")
        # Also reconcile a lost answer when the reader already consumed the file.
        _, result = self._read("assistant", inspect)
        require(result)
        if self.images is not None:
            self.images.discard(guid, self.actor)
        try:
            stamp, _ = self._checked("assistant", guid)
        except FileNotFoundError:
            return result
        self._ack("assistant", guid, stamp)
        return result

    def _ack(self, role, guid, stamp):
        def committed(db, binding):
            pin = _metadata(db, PIN + guid)
            if not pin or pin["quarantined"] or not pin["digest"]:
                return False
            wake = _wake(db, binding, guid)
            require(wake["stamp"] == stamp)
            return _decision(db, binding, guid, pin["digest"]) and wake

        wake = self._read(role, committed)
        if wake:
            self.spool.acknowledge(guid, stamp, wake["prior_receipt"])
