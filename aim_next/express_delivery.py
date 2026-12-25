from __future__ import annotations

"""One owner-authorized priority change, bound to an approved source."""

from .contract import Refusal, _json
from .delivery import _now_ms
from .message_edit import current_words
from .judgment import SHA
from .ordinary_landing import landing_live_base
from .release_options import current_landing_gate, current_merge_gate, read_plan, save_plan
from .removal import value as removal_value


RELEASE_KEY = "pipeline.express_release.v1:"


class ExpressDelivery:
    def _express_source(self, db, workspace_id, item):
        # Membership alone survives a finish. Require the one open, approved
        # Wait entry and all of the piece's items, including any companions.
        piece = self._open_piece_of(db, workspace_id, item)
        if not piece or piece["kind"] != "piece" or self._members(db, piece["id"]) != [item]:
            return None
        entry = self._open_entry(db, piece["id"])
        stages = [s for s in self._stages(db, workspace_id) if s["scope"] == "piece"]
        if not entry or not stages or entry["stage_id"] != stages[-1]["stage_id"]:
            return None
        freeze = self._piece_freeze(db, piece["id"])
        approval = self._piece_approval(db, piece["id"], freeze)
        if approval:
            return {"item": item, "piece_id": piece["id"], "head_commit": freeze["head_commit"],
                    "approved_at_ms": approval["at_ms"]}
        return None

    def _current_express(self, db, workspace_id, record):
        mark = record.get("express")
        if not mark:
            return None
        source = self._express_source(db, workspace_id, mark["item"])
        if not source or any(mark[key] != value for key, value in source.items()):
            return None
        # Recheck as the setter, before any redaction for the viewer. A
        # correction can revoke priority even when it still names the item.
        try:
            workspace = self._workspace(db, mark["by"], workspace_id)
            revision = self._express_authority(db, mark["by"], workspace, mark["item"], mark["authority_message_id"])
        except Refusal:
            return None
        return mark if revision == mark.get("authority_revision") else None

    def _express_authority(self, db, actor, workspace, item, message_id):
        if actor == workspace["owner_id"] and message_id is None:
            return
        refusal = Refusal("EXPRESS_AUTHORITY", "Cite a readable message from the outcome owner naming this item")
        try:
            message = self._because(db, actor, message_id)
        except Refusal:
            raise refusal from None
        if (message["author_id"] != workspace["owner_id"] or removal_value(db, message_id) is not None
                or self._withdrawal_value(db, message_id) is not None):
            raise refusal
        if not db.execute("SELECT 1 FROM topics WHERE id=? AND workspace_id=?",
                          (message["topic_id"], workspace["id"])).fetchone():
            raise refusal
        body, revision, _ = current_words(db, message_id, plain=True)
        if not body or not self._body_names_item(body, item):
            raise refusal
        return revision

    def _visible_express(self, db, actor, mark):
        if mark and mark["authority_message_id"]:
            try:
                self._message_access(db, actor, mark["authority_message_id"])
            except Refusal:
                return dict(mark, authority_message_id=None, authority_revision=None)
        return mark

    def _visible_release_plan(self, db, actor, record):
        if record.get("express"):
            record = dict(record, express=self._visible_express(db, actor, record["express"]))
        gate = record.get("landing_gate")
        if gate and gate.get("express"):
            record = dict(record, landing_gate=dict(gate, express=self._visible_express(db, actor, gate["express"])))
        return record

    def _command_pipeline_express_set(self, db, actor, envelope):
        return self._change_express(db, actor, envelope, setting=True)

    def _command_pipeline_express_clear(self, db, actor, envelope):
        return self._change_express(db, actor, envelope, setting=False)

    def _change_express(self, db, actor, envelope, *, setting):
        from .pipeline import _number

        target, args = envelope["target"], envelope["args"]
        required = {"item", "reason"} if setting else set()
        if set(target) != {"workspace_id"} or set(args) - {"authority_message_id"} != required:
            raise Refusal("INVALID_ARGUMENT", "Name the outcome and the Express action's inputs")
        workspace = self._workspace(db, actor, target["workspace_id"])
        wid = workspace["id"]
        if not self._pipeline_on(db, wid)["ships_in_releases"]:
            raise Refusal("NOT_A_RELEASE_PIPELINE", "This pipeline does not ship in releases")
        record = read_plan(db, wid)
        self._check_revision(envelope, "release_plan_revision", record["revision"])
        previous = record.get("express")
        if setting:
            item = _number(args["item"], "item")
            reason = args["reason"]
            if not isinstance(reason, str) or not reason.strip() or len(reason) > 200:
                raise Refusal("INVALID_ARGUMENT", "Give an Express reason of 1 to 200 characters")
        else:
            if not previous:
                raise Refusal("EXPRESS_EMPTY", "There is no Express mark to clear")
            item = previous["item"]
        authority = args.get("authority_message_id")
        revision = self._express_authority(db, actor, workspace, item, authority)
        now = _now_ms()
        if setting:
            if previous:
                raise Refusal("EXPRESS_TAKEN", "Clear the existing Express mark first")
            source = self._express_source(db, wid, item)
            if not source:
                raise Refusal("PIECE_NOT_APPROVED", "Express needs one frozen, approved item waiting to combine")
            record["express"] = dict(source, by=actor, reason=reason.strip(), authority_message_id=authority,
                                     authority_revision=revision, at_ms=now, operation_id=envelope["operation_id"])
        else:
            del record["express"]
        # A gate already admitted the original offer. Changing the next
        # release must preserve its message key and merge receipt revision.
        if record.get("merge_gate"):
            record["merge_gate"].setdefault("plan_revision", record["revision"])
        record["revision"] += 1
        save_plan(db, wid, record)
        self._event(db, wid, item, "edited", actor,
                    {"before": {"express": previous}, "after": {"express": record.get("express")},
                     "because_message_id": authority}, now)
        self._touch_item(db, wid, item)
        version = self._bump(db, wid, item)
        return {"release_plan": self._visible_release_plan(db, actor, record), "pipeline_revision": version}, []

    def _command_pipeline_release_landing_gate(self, db, actor, envelope):
        """Reserve a single piece before GitHub can move the branch, including pairs."""
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one release outcome")
        wid = target["workspace_id"]
        self._steerer(db, actor, wid)
        if not self._pipeline_on(db, wid)["ships_in_releases"]:
            raise Refusal("NOT_A_RELEASE_PIPELINE", "This pipeline does not ship in releases")
        record = read_plan(db, wid)
        base = landing_live_base(db, {})
        gate = current_landing_gate(record, base)
        revision = gate["plan_revision"] if gate else record["revision"]
        self._check_revision(envelope, "release_plan_revision", revision)
        if self._the_release(db, wid) or current_merge_gate(record, base):
            raise Refusal("RELEASE_OPEN", "Another release or group already owns this merge")
        if args.get("action") == "clear" and set(args) == {"action", "operation_id"}:
            if not gate or gate["by"] != actor or gate["operation_id"] != args["operation_id"]:
                raise Refusal("RELEASE_PLAN_STALE", "Only the worker that reserved this merge can release it")
            del record["landing_gate"]
        else:
            keys = {"piece_id", "piece_revision", "items", "base", "source", "pr", "express_operation"}
            if (set(args) != keys | {"action"} or args["action"] != "admit"
                    or any(not isinstance(args[k], str) or not SHA.fullmatch(args[k]) for k in ("source", "base"))
                    or type(args["pr"]) is not int or args["pr"] <= 0 or type(args["piece_revision"]) is not int
                    or not isinstance(args["items"], list) or not args["items"]
                    or any(type(n) is not int for n in args["items"])):
                raise Refusal("INVALID_ARGUMENT", "Name the merge source, PR and current piece")
            piece, _ = self._piece(db, actor, args["piece_id"])
            entry = self._open_entry(db, piece["id"])
            stages = [s for s in self._stages(db, wid) if s["scope"] == "piece"]
            if (args["base"] != base or piece["workspace_id"] != wid or piece["kind"] != "piece"
                    or not entry or not stages or entry["stage_id"] != stages[-1]["stage_id"]
                    or args["piece_revision"] != piece["version"] or self._members(db, piece["id"]) != args["items"]):
                raise Refusal("RELEASE_PLAN_STALE", "The landing predecessor or waiting piece changed")
            if gate:
                if gate["by"] != actor or any(gate[k] != args[k] for k in keys):
                    raise Refusal("RELEASE_OPEN", "Another landing is already merging")
                return {"operation_id": gate["operation_id"], "changed": False}, []
            mark = self._current_express(db, wid, record)
            if (args["express_operation"] != (mark or {}).get("operation_id")
                    or mark and (args["piece_id"] != mark["piece_id"] or args["source"] != mark["head_commit"])):
                raise Refusal("EXPRESS_REQUIRED", "The Express decision changed before merge admission")
            record["landing_gate"] = dict(args, by=actor, plan_revision=revision, express=mark,
                                          wait_entry=entry["seq"], operation_id=envelope["operation_id"])
        save_plan(db, wid, record)
        self._bump(db, wid, "release_plan")
        return {"operation_id": (record.get("landing_gate") or {}).get("operation_id"), "changed": True}, []

    def _ship_express(self, db, workspace_id, release):
        record = read_plan(db, workspace_id)
        mark = record.get("express")
        if mark and mark["item"] in release["items"]:
            del record["express"]
            record["revision"] += 1
            save_plan(db, workspace_id, record)
        # An in-flight Express release keeps the decision made at Combine,
        # even if someone clears the next mark before this shipment.
        if len(release["items"]) != 1:
            return
        piece = self._open_piece_of(db, workspace_id, release["items"][0])
        if piece and piece["kind"] == "release":
            fact = self._combine_fact(db, workspace_id, piece["id"])
            admitted = fact.get("express")
            if admitted and release["items"] == [admitted["item"]]:
                db.execute("INSERT INTO metadata(key,value) VALUES (?,?)",
                           (RELEASE_KEY + str(release["release"]), _json(admitted)))
