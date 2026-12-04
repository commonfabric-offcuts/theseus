from __future__ import annotations

"""People management authorized by the Mac listener's verified operator."""

import uuid

from .contract import Refusal, _body, _bounded_page, _identifier, _page_size, _prefix
from .delivery import _now_ms
from .invite import name_key
from .passkey_end import _end_sessions, credential_bytes, person_record, revoke_passkey, set_person_enabled
from .passkey_setup import encoded, issue_setup_link
from .passkey_sign_in import SESSION_MAX_IDLE


def _fields(envelope, target=(), args=()):
    if set(envelope["target"]) != set(target) or set(envelope["args"]) != set(args):
        raise Refusal("INVALID_ARGUMENT", "Use the fields for this People action")


class PeopleAdmin:
    def _require_people_operator(self, db, actor):
        if self._people_operator is None or self._people_operator[0] != actor or self._actor(db, actor)["kind"] != "human":
            raise Refusal("FORBIDDEN", "People administration is for the Mac operator", recorded=False)

    def _view_people_admin(self, db, actor, args):
        self._require_people_operator(db, actor)
        limit = _page_size(args)
        rows = db.execute("SELECT id,enabled,substr(CAST(name AS BLOB),1,1025) AS name_prefix FROM actors "
                          "WHERE id>? AND kind='human' ORDER BY id LIMIT ?",
                          (args.get("cursor", ""), limit + 1)).fetchall()

        def person(row):
            name, truncated = _prefix(row["name_prefix"])
            return {"id": row["id"], "name": name, "name_truncated": truncated,
                    "enabled": bool(row["enabled"]), "operator": row["id"] == actor}

        return _bounded_page({"instance_id": self.instance_id}, rows, limit, person, "id")

    def _view_people_passkeys(self, db, actor, args):
        self._require_people_operator(db, actor)
        person_id, limit = _identifier(args.get("person_id"), "person_id"), _page_size(args)
        person_record(db, person_id)
        cursor = credential_bytes(args["cursor"]) if "cursor" in args else b""
        rows = db.execute("SELECT credential_id,rp_id,added_ms,last_used_ms,revoked_ms,suspended_ms FROM person_passkeys "
                          "WHERE person_id=? AND credential_id>? ORDER BY credential_id LIMIT ?",
                          (person_id, cursor, limit + 1)).fetchall()
        return _bounded_page({"instance_id": self.instance_id, "person_id": person_id}, rows, limit,
                             lambda row: dict(row, credential_id=encoded(row["credential_id"])), "credential_id")

    def _view_people_sessions(self, db, actor, args):
        self._require_people_operator(db, actor)
        person_id, limit = _identifier(args.get("person_id"), "person_id"), _page_size(args)
        person = person_record(db, person_id)
        now = _now_ms()
        rows = db.execute(
            "SELECT s.id,s.credential_id,s.created_ms,coalesce(s.last_used_ms,s.created_ms) AS last_used_ms,s.expires_ms "
            "FROM person_sessions s JOIN person_passkeys p ON p.credential_id=s.credential_id AND p.person_id=s.person_id "
            "WHERE s.person_id=? AND s.id>? AND ? AND s.authority_id=? AND s.authority_epoch=? AND s.ended_ms IS NULL "
            "AND p.revoked_ms IS NULL AND p.suspended_ms IS NULL AND s.expires_ms>? "
            "AND coalesce(s.last_used_ms,s.created_ms)>? ORDER BY s.id LIMIT ?",
            (person_id, args.get("cursor", ""), person["enabled"], self.binding["authority_id"],
             self.binding["authority_epoch"], now, now - SESSION_MAX_IDLE, limit + 1)).fetchall()
        return _bounded_page({"instance_id": self.instance_id, "person_id": person_id}, rows, limit,
                             lambda row: dict(row, credential_id=encoded(row["credential_id"])), "id")

    def _command_people_register(self, db, actor, envelope, private):
        _fields(envelope, args=("name",))
        name = _body(envelope["args"]["name"]).strip()
        if not name or len(name.encode("utf-8")) > 1024:
            raise Refusal("INVALID_ARGUMENT", "Give the person a name up to 1024 bytes")
        if db.execute("SELECT 1 FROM actors WHERE kind='human' AND actor_name_key(name)=? LIMIT 1",
                      (name_key(name),)).fetchone():
            raise Refusal("PERSON_NAME_EXISTS", "There's already someone called %s." % name)
        person = self._register_actor(db, "p-" + uuid.uuid4().hex, "human", name)
        return dict(self._issue_people_link(db, actor, person["id"], private), person=person), []

    def _command_people_setup_link(self, db, actor, envelope, private):
        _fields(envelope, target=("person_id",))
        person_id = _identifier(envelope["target"]["person_id"], "person_id")
        if not person_record(db, person_id)["enabled"]:
            raise Refusal("INVALID_ARGUMENT", "Switch the person on before making a setup link")
        return self._issue_people_link(db, actor, person_id, private), []

    def _issue_people_link(self, db, actor, person_id, private):
        # The journal keeps the expiry. Only the original response can carry
        # the secret, even if a retry reaches Core after the response was lost.
        issued = issue_setup_link(db, person_id, actor, self._people_operator[1])
        private["setup_url"] = issued.pop("setup_url")
        return dict(issued, person_id=person_id)

    def _people_link_command(self, actor, envelope):
        private = {}
        handler = self._command_people_register if envelope["kind"] == "people.register" else self._command_people_setup_link

        def issue(db, who, request):
            return handler(db, who, request, private)

        receipt = self._execute_command(actor, envelope, effect=issue)
        if receipt["status"] == "committed" and private:
            return dict(receipt, result=dict(receipt["result"], **private))
        return receipt

    def _command_people_revoke_passkey(self, db, actor, envelope):
        _fields(envelope, target=("person_id", "credential_id"))
        target = envelope["target"]
        person_id = _identifier(target["person_id"], "person_id")
        result, _ = revoke_passkey(db, target["credential_id"], person_id)
        return result, []

    def _command_people_sign_out_all(self, db, actor, envelope):
        _fields(envelope, target=("person_id",))
        person_id = _identifier(envelope["target"]["person_id"], "person_id")
        person_record(db, person_id)
        ended = _end_sessions(db, "person_id", person_id, _now_ms(), "signed-out")
        return {"person_id": person_id, "sessions_ended": ended}, []

    def _command_people_set_enabled(self, db, actor, envelope):
        _fields(envelope, target=("person_id",), args=("enabled",))
        person_id = _identifier(envelope["target"]["person_id"], "person_id")
        enabled = envelope["args"]["enabled"]
        if type(enabled) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Choose whether this person is enabled")
        if person_id == actor and not enabled:
            raise Refusal("FORBIDDEN", "The Mac operator must stay enabled")
        result, _ = set_person_enabled(self, db, person_id, enabled)
        return result, []
