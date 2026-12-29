from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets

from .contract import LIMITS, Refusal, _body, _identifier, _json, _revision
from .delivery import _now_ms
from .invite import NAME_MAX, agent_id, name_key
from .whispers import VISIBLE


PREFIX = "outside_agent:"
TOKEN_LIFETIME = 24 * 60 * 60 * 1000
SEEN_RESOLUTION_MS = 1000
CARD_FIELDS = ("owner_label", "topic_id", "last_seen", "invited_by", "revoked_at")
PATH_NOTE = "OUTSIDE_LOCAL_PATH"
LOCAL_PATH = re.compile(r"""(?:^|[\s`('"=\[])(/(?:Users|Volumes|private)/)(?=[^/\s])""")


def record_for(db, agent):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (PREFIX + agent,)).fetchone()
    return json.loads(row[0]) if row is not None else None


def records_for(db, agents):
    keys = [PREFIX + agent for agent in sorted(set(agents))]
    if not keys:
        return {}
    return {key[len(PREFIX):]: json.loads(value) for key, value in db.execute(
        "SELECT m.key,m.value FROM json_each(?) k CROSS JOIN metadata m INDEXED BY sqlite_autoindex_metadata_1 "
        "ON m.key=k.value", (_json(keys),))}


def card(record):
    return dict(outside=True, outside_owner=record["owner_label"],
                **{key: record[key] for key in CARD_FIELDS})


def local_path_notes(db, actor, topic_id, body):
    path = LOCAL_PATH.search(body)
    if path is None:
        return []
    author = db.execute("SELECT kind FROM actors WHERE id=?", (actor,)).fetchone()
    if author is None or author["kind"] != "agent" or record_for(db, actor) is not None:
        return []
    records = (json.loads(row[0]) for row in db.execute(
        "SELECT x.value FROM topic_participants p JOIN metadata x ON x.key=?||p.actor_id "
        "WHERE p.topic_id=? AND p.active=1 ORDER BY p.actor_id", (PREFIX, topic_id)))
    owners = dict.fromkeys(record["owner_label"] for record in records if record["revoked_at"] is None)
    return [
        {"code": PATH_NOTE, "message": "%s agent can't open %s… on this Mac. Attach the file if it needs it."
         % (owner, path.group(1))}
        for owner in owners
    ]


def cannot_settle_decision(db, actor, ask):
    return db.execute(
        "SELECT 1 FROM metadata WHERE key=? AND (? OR EXISTS ("
        "SELECT 1 FROM ask_cover_links WHERE ask_id=? AND actor_id=? AND active=1 "
        "AND json_array_length(value,'$.options')>0))",
        (PREFIX + actor, ask["go_ahead"], ask["id"], actor),
    ).fetchone() is not None


def require_admission(db, actor, agent, topic_id=None):
    record = record_for(db, agent)
    if record is None:
        return
    if actor != record["invited_by"]:
        inviter = db.execute("SELECT name FROM actors WHERE id=?", (record["invited_by"],)).fetchone()[0]
        raise Refusal("OUTSIDE_INVITER_REQUIRED", "Only %s can let %s into a topic." % (inviter, agent))
    if topic_id != record["topic_id"]:
        raise Refusal("OUTSIDE_TOPIC_ONLY", "This outside agent can only join its invited topic")


def _save(db, agent, record):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) "
               "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (PREFIX + agent, _json(record)))


def _digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def _token(agent):
    return agent + "." + secrets.token_urlsafe(32)


def _token_actor(token):
    if not isinstance(token, str) or not token.isascii() or len(token) > 128:
        raise _unavailable()
    actor, sep, secret = token.partition(".")
    if not sep or len(secret) != 43 or not actor:
        raise _unavailable()
    return actor


def _unavailable():
    return Refusal("OUTSIDE_CREDENTIAL_REQUIRED", "This outside-agent credential is unavailable", recorded=False)


def _tailnet_login(login):
    """One sign-in name, compared without capitals: people type them either way."""
    if (not isinstance(login, str) or not 0 < len(login) <= 254 or not login.isascii()
            or any(c.isspace() for c in login)):
        raise Refusal("INVALID_ARGUMENT", "Use one exact tailnet login")
    return login.lower()


class OutsideAgents:
    def _outside_agent_onboard(self, actor, envelope):
        private = {}
        issue = self._issue_outside_agent if envelope["kind"] == "outside_agent.invite" else self._reissue_outside_agent

        def capture(db, who, request):
            return issue(db, who, request, private)

        receipt = self._execute_command(actor, envelope, effect=capture)
        if receipt["status"] == "committed" and private:
            receipt = dict(receipt, result=dict(receipt["result"], **private))
        return receipt

    def _issue_outside_agent(self, db, actor, envelope, private=None):
        if private is None:
            raise Refusal("FORBIDDEN", "Invite an outside agent directly", recorded=False)
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"topic_id"} or set(args) - {"name", "owner_label", "tailnet_login"}:
            raise Refusal("INVALID_ARGUMENT", "Name one topic, the outside agent and whose agent it is")
        topic = self._topic(db, actor, target["topic_id"], manage=True)
        self._conversation_participation_refused(topic)
        if topic["owner_id"] != actor or self._actor(db, actor)["kind"] != "human":
            raise Refusal("FORBIDDEN", "Only the person who owns this outcome can invite an outside agent")
        _revision(envelope["expected"], "topic_revision", topic["version"])
        name = " ".join(_body(args.get("name")).split())
        label = _body(args.get("owner_label")).strip()
        login = args.get("tailnet_login")
        agent = agent_id(name)
        if not agent or "outside" in name.casefold() or len(name) > NAME_MAX or not 0 < len(label) <= NAME_MAX:
            raise Refusal("INVALID_ARGUMENT", "Give the agent and its owner short names, without ‘outside’ in the agent name")
        if login is not None:
            login = _tailnet_login(login)
        if db.execute("SELECT 1 FROM actors WHERE id=? OR actor_name_key(name)=? LIMIT 1",
                      (agent, name_key(name))).fetchone():
            raise Refusal("ACTOR_EXISTS", "That name already identifies an actor")
        identity = self._register_actor(db, agent, "agent", name)
        now = _now_ms()
        token = _token(agent)
        record = dict(topic_id=topic["id"], invited_by=actor, owner_label=label, created_at=now,
                      last_seen=None, revoked_at=None, onboarding_expires_at=now + TOKEN_LIFETIME,
                      onboarding_hash=_digest(token), key_hash=None, tailnet_login=login)
        _save(db, agent, record)
        _, affected = self._command_participation_set(db, actor, {
            "target": {"topic_id": topic["id"]}, "args": {"actor_id": agent, "present": True},
            "expected": {"topic_revision": topic["version"]},
        })
        private["onboarding_token"] = token
        return dict(agent=dict(identity, **card(record)), onboarding_expires_at=record["onboarding_expires_at"]), affected

    def _outside_card_for_owner(self, db, actor, agent):
        record = record_for(db, _identifier(agent, "agent_id"))
        if record is None or record["invited_by"] != actor or self._actor(db, actor)["kind"] != "human":
            raise Refusal("FORBIDDEN", "Only the person who invited this outside agent can manage it")
        return record

    def _view_outside_agent(self, db, actor, args):
        agent = args.get("agent_id")
        record = self._outside_card_for_owner(db, actor, agent)
        return dict(instance_id=self.instance_id, agent_id=agent, tailnet_login=record["tailnet_login"], **card(record))

    def _reissue_outside_agent(self, db, actor, envelope, private=None):
        if private is None:
            raise Refusal("FORBIDDEN", "Reissue an outside agent's key directly", recorded=False)
        if set(envelope["target"]) != {"agent_id"} or set(envelope["args"]) - {"tailnet_login"}:
            raise Refusal("INVALID_ARGUMENT", "Name one outside agent to give a new key")
        agent = envelope["target"]["agent_id"]
        record = self._outside_card_for_owner(db, actor, agent)
        topic = self._topic(db, actor, record["topic_id"], manage=True)
        self._refuse_if_closed(db, actor, topic["workspace_id"])
        _revision(envelope["expected"], "topic_revision", topic["version"])
        if not db.execute("SELECT 1 FROM topic_participants p JOIN actors a ON a.id=p.actor_id "
                          "WHERE p.actor_id=? AND p.topic_id=? AND p.active=1 AND a.enabled=1",
                          (agent, record["topic_id"])).fetchone():
            raise Refusal("FORBIDDEN", "Restore the agent to its invited topic before reissuing a key")
        now = _now_ms()
        token = _token(agent)
        record.update(onboarding_hash=_digest(token), onboarding_expires_at=now + TOKEN_LIFETIME,
                      key_hash=None, revoked_at=None, last_seen=None)
        if "tailnet_login" in envelope["args"]:
            record["tailnet_login"] = _tailnet_login(envelope["args"]["tailnet_login"])
        _save(db, agent, record)
        version = self._touch_topic(db, topic)
        private["onboarding_token"] = token
        return dict(agent_id=agent, **card(record), onboarding_expires_at=record["onboarding_expires_at"]), [
            {"kind": "topic", "id": topic["id"], "version": version}]

    def _command_outside_agent_revoke(self, db, actor, envelope):
        if set(envelope["target"]) != {"agent_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name one outside agent to cut off")
        agent = envelope["target"]["agent_id"]
        record = self._outside_card_for_owner(db, actor, agent)
        if record["revoked_at"] is not None:
            return dict(agent_id=agent, **card(record)), []
        record.update(revoked_at=_now_ms(), onboarding_hash=None, key_hash=None)
        _save(db, agent, record)
        topic = db.execute("SELECT * FROM topics WHERE id=?", (record["topic_id"],)).fetchone()
        if topic is None:
            return dict(agent_id=agent, **card(record)), []
        version = self._touch_topic(db, topic)
        self._change(db, "actor", agent, "outside_revoked", topic["id"], version)
        return dict(agent_id=agent, **card(record)), [{"kind": "topic", "id": topic["id"], "version": version}]

    def _outside_credential(self, db, token, login, *, onboarding=False):
        agent = _token_actor(token)
        record = record_for(db, agent)
        if record is None or record["revoked_at"] is not None:
            raise _unavailable()
        expected = record["onboarding_hash" if onboarding else "key_hash"]
        if not expected or not hmac.compare_digest(expected, _digest(token)):
            raise _unavailable()
        if onboarding and record["onboarding_expires_at"] <= _now_ms():
            raise _unavailable()
        if record["tailnet_login"] is not None and record["tailnet_login"].lower() != (login or "").lower():
            raise _unavailable()
        if not db.execute("SELECT 1 FROM topic_participants p JOIN actors a ON a.id=p.actor_id "
                          "WHERE p.topic_id=? AND p.actor_id=? AND p.active=1 AND a.enabled=1",
                          (record["topic_id"], agent)).fetchone():
            raise _unavailable()
        return agent, record

    def exchange_outside_key(self, token, login=None, *, admit=None):
        agent, _ = self._passkey_read(
            lambda db: self._outside_credential(db, token, login, onboarding=True), noun="outside-agent records")
        if admit is not None:
            admit(agent)
        result = {}

        def exchange(db):
            agent, record = self._outside_credential(db, token, login, onboarding=True)
            key = _token(agent)
            record.update(onboarding_hash=None, key_hash=_digest(key), last_seen=_now_ms())
            _save(db, agent, record)
            self._touch_topic(db, self._topic(db, agent, record["topic_id"]))
            result.update(actor_id=agent, topic_id=record["topic_id"], key=key)
            return True

        self._operator_write(exchange, "exchanged", "outside-agent key")
        return result

    def for_outside_key(self, token, login, *, admit=None):
        """Bind an HTTP request to the actor named by a verified bearer key."""
        from copy import copy

        actor, record = self._passkey_read(
            lambda db: self._outside_credential(db, token, login), noun="outside-agent records")
        if admit is not None:
            admit(actor)

        def mark_seen(db):
            identity, current = self._outside_credential(db, token, login)
            now = _now_ms()
            if now - (current["last_seen"] or 0) < SEEN_RESOLUTION_MS:
                return False
            current["last_seen"] = now
            _save(db, identity, current)
            return True

        if _now_ms() - (record["last_seen"] or 0) >= SEEN_RESOLUTION_MS:
            self._operator_write(mark_seen, "authenticated", "outside-agent key")
        context = {"actor_id": actor, "topic_id": record["topic_id"]}
        scoped = copy(self)
        scoped._outside_access = token, login, context["actor_id"], context["topic_id"]
        return scoped, context

    def _outside_request_topic(self, db, actor):
        token, login, identity, topic = self._outside_access
        if identity != actor:
            raise _outside_forbidden()
        _, record = self._outside_credential(db, token, login)
        if record["topic_id"] != topic:
            raise _outside_forbidden()
        return topic

    def _outside_command_scope(self, db, actor, envelope):
        if self._outside_access is None:
            return
        topic = self._outside_request_topic(db, actor)
        kind, target = envelope["kind"], envelope["target"]
        if "for_actor" in envelope or kind not in OUTSIDE_COMMANDS:
            raise _outside_forbidden()
        if kind == "message.post":
            args = envelope["args"]
            if target.get("topic_id") != topic or set(args) - OUTSIDE_POST_FIELDS:
                raise _outside_forbidden()
            quotes = args.get("quotes", [])
            if not isinstance(quotes, list):
                raise _outside_forbidden()
            addressees = args.get("addressees", [])
            if not isinstance(addressees, list) or len(addressees) > LIMITS["recipients"] or any(
                    not isinstance(member, str) for member in addressees):
                raise _outside_forbidden()
            if addressees and db.execute(
                    "SELECT 1 FROM json_each(?) as m WHERE NOT EXISTS (SELECT 1 FROM topic_participants p "
                    "WHERE p.topic_id=? AND p.actor_id=m.value AND p.active=1) LIMIT 1",
                    (_json(addressees), topic)).fetchone():
                raise _outside_forbidden()
            for ref in quotes:
                _message_in_topic(db, actor, topic, _message_source(ref.get("source") if isinstance(ref, dict) else None))
            if "reply_passage" in args:
                passage = args["reply_passage"]
                _message_in_topic(db, actor, topic, _message_source(passage.get("source") if isinstance(passage, dict) else None))
        elif kind == "message.thumb":
            _message_in_topic(db, actor, topic, target.get("message_id"))
        elif kind == "delivery.ack":
            _delivery_in_topic(db, actor, topic, target.get("delivery_id"))

    def _outside_view_scope(self, db, actor, name, args):
        if self._outside_access is None:
            return
        topic = self._outside_request_topic(db, actor)
        if name not in OUTSIDE_VIEWS:
            raise _outside_forbidden()
        if name in TOPIC_VIEWS and args.get("topic_id") != topic:
            raise _outside_forbidden()
        if name in ("source", "media"):
            _message_in_topic(db, actor, topic, _message_source(args.get("source_ref")))
        elif name in ("dossier_cover", "reactions"):
            _message_in_topic(db, actor, topic, args.get("message_id"))
        elif name == "delivery":
            _delivery_in_topic(db, actor, topic, args.get("delivery_id"))


TOPIC_VIEWS = frozenset(("topic", "topic_messages", "topic_dossiers", "topic_open_dossiers"))
OUTSIDE_VIEWS = TOPIC_VIEWS | {"source", "media", "reactions", "dossier_cover", "delivery", "deliveries"}
OUTSIDE_COMMANDS = frozenset(("message.post", "message.thumb", "delivery.ack", "media.begin", "media.publish"))
OUTSIDE_POST_FIELDS = frozenset(("body", "attachments", "addressees", "reply_to", "reply_passage",
                                 "reply_without_quote", "quotes", "intent", "ask_wait", "divergence_reason",
                                 "no_decision", "no_tldr", "long_reason", "go_ahead", "exchange", "no_exchange"))


def _outside_forbidden():
    return Refusal("FORBIDDEN", "This request is outside the agent's allowed actions for its one topic", recorded=False)


def _message_source(ref):
    if not isinstance(ref, dict) or ref.get("kind") != "message":
        raise _outside_forbidden()
    return ref.get("id")


def _message_in_topic(db, actor, topic, message):
    if not isinstance(message, str) or not db.execute(
            "SELECT 1 FROM messages m WHERE m.id=:id AND m.topic_id=:topic AND " + VISIBLE,
            {"id": message, "topic": topic, "actor": actor}).fetchone():
        raise _outside_forbidden()


def _delivery_in_topic(db, actor, topic, delivery):
    if not isinstance(delivery, str) or not db.execute(
            "SELECT 1 FROM deliveries WHERE id=? AND recipient_id=? AND topic_id=?", (delivery, actor, topic)).fetchone():
        raise _outside_forbidden()
