from __future__ import annotations

"""One action on a set of canonical dossiers."""

import json

from . import dossier_order
from .contract import LIMITS, Refusal, _identifier, _revision
from .dossier_tags import _act_version, _tag_name
from .stacks import (MEMBERS, NONE, StackRoots, _dossier_totals, _fold_snapshot, _manual_done, _seen_acts, _seen_seq,
                     _value, dossier_members)
from .topic_reading import unread_delivery, unread_groups


TRASH_MEMBERS = dossier_members(
    "SELECT json_extract(value,'$[0]'),json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(:reads)",
    carried=("root", "through"),
)


HIDE_MEMBERS = dossier_members("SELECT value,value FROM json_each(:roots)", carried=("root",))


def _integer(value, name, minimum=0):
    if type(value) is not int or not minimum <= value < 2**63:
        raise Refusal("INVALID_ARGUMENT", "Invalid %s" % name)


def _target_fields(act, options):
    fields = {"message_id", "revision"}
    if act == "stack.cover_refresh" and not options:
        return {"message_id", "cover_revision"}
    if act == "stack.clear_new" and not options:
        return {"message_id", "through"}
    if act == "message.star":
        _value("star", options)
        return fields | {"stars"} | ({"fold_revision"} if options["starred"] else set())
    if act == "stack.tag":
        if set(options) == {"name", "applied"} and type(options["applied"]) is bool:
            return fields
    if act == "stack.aside":
        if (set(options) <= {"clear_new", "notices_only", "done"} and options.get("done", True) is True
                and all(type(value) is bool for value in options.values())):
            return fields | {"through"}
    if act == "stack.trash" and set(options) == {"trashed"} and options["trashed"] is True:
        return fields | {"through"}
    raise Refusal("INVALID_ARGUMENT", "Choose one of star, tag, Move below More, Clear New, Update cover, or Move to Trash and its arguments")


def _batch_targets(targets, fields):
    limit = LIMITS["dossier_batch_targets"]
    if not isinstance(targets, list) or not 1 <= len(targets) <= limit:
        raise Refusal("INVALID_ARGUMENT", "Choose 1 to %d dossiers in one topic" % limit)
    seen = set()
    for target in targets:
        if not isinstance(target, dict) or set(target) != fields:
            raise Refusal("INVALID_ARGUMENT", "Supply each dossier's root and the revisions read for the action")
        root = _identifier(target["message_id"], "message_id")
        if root in seen:
            raise Refusal("INVALID_ARGUMENT", "Choose each dossier only once")
        seen.add(root)
        if "revision" in target:
            _integer(target["revision"], "revision")
        if "cover_revision" in target:
            _integer(target["cover_revision"], "cover_revision")
        if "through" in target:
            _integer(target["through"], "through", minimum=1)
        if "fold_revision" in target:
            _integer(target["fold_revision"], "fold_revision")
        if "stars" in target:
            if not isinstance(target["stars"], dict):
                raise Refusal("INVALID_ARGUMENT", "Supply the starred messages and their revisions")
            for message, revision in target["stars"].items():
                _identifier(message, "starred message")
                _integer(revision, "star_revision", minimum=1)
    return targets


def _snapshot(db, actor, message_id, kind):
    if kind == "fold":
        choice, revision = _fold_snapshot(db, actor, message_id)
        return choice or NONE[kind], revision
    row = db.execute("SELECT value,revision FROM message_acts WHERE message_id=? AND kind=? AND owner=? "
                     "ORDER BY revision DESC LIMIT 1", (message_id, kind, actor)).fetchone()
    if row is None:
        return NONE[kind], 0
    value = json.loads(row["value"])
    if kind == "aside":
        value.pop("order_after", None)
    return value, row["revision"]


def _delta(message, kind, prior, revision):
    return {"message_id": message["id"], "kind": kind, "previous": prior,
            "before_revision": revision, "after_revision": revision + 1}


def _trash_placement(db, actor, message):
    root = message["id"]
    aside, revision = _snapshot(db, actor, root, "aside")
    return {"aside": aside, "aside_revision": revision,
            "order": dossier_order.stored_rank(db, actor, message["topic_id"], root)}


def _starred_members(db, actor, root):
    # Walk only the selected dossier's visible descendants, including joins.
    return db.execute(
        MEMBERS + " SELECT m.id,m.topic_id,m.seq,s.revision FROM members p CROSS JOIN messages m ON m.id=p.id "
        "CROSS JOIN message_acts s ON s.message_id=m.id AND s.kind='star' AND s.owner=:actor "
        "AND s.revision=(SELECT max(a.revision) FROM message_acts a "
        "WHERE a.message_id=m.id AND a.kind='star' AND a.owner=:actor) "
        "WHERE json_extract(s.value,'$.starred')=1 ORDER BY m.seq",
        {"root": root, "actor": actor}).fetchall()


def _placed_after(db, actor, root, version):
    # Older placements could be written on replies. Check the latest act for
    # each visible member, even when the new order matches the saved rank.
    return db.execute(
        MEMBERS + " SELECT 1 FROM members p WHERE ("
        "SELECT a.id FROM message_acts a WHERE a.message_id=p.id AND a.kind='place' AND a.owner=:actor "
        "ORDER BY a.revision DESC LIMIT 1)>:version LIMIT 1",
        {"root": root, "actor": actor, "version": version}).fetchone() is not None


def _star_plans(db, actor, message, target, starred):
    root = message["id"]
    prior, revision = _snapshot(db, actor, root, "star")
    _revision({"star_revision": target["revision"]}, "star_revision", revision)
    members = _starred_members(db, actor, root)
    current = {each["id"]: each["revision"] for each in members}
    if current != target["stars"]:
        raise Refusal("REVISION_CONFLICT", "The dossier's stars changed since they were read")
    if starred:
        fold, fold_revision = _snapshot(db, actor, root, "fold")
        _revision(target, "fold_revision", fold_revision)
        if members:
            return []
        delta = _delta(message, "message.star", prior, revision)
        plans = [(message, delta, {"starred": True})]
        if fold["folded"]:
            plans.append((message, _delta(message, "message.fold", fold, fold_revision), {"folded": False}))
        else:
            delta["retained_fold"] = {"value": fold, "revision": fold_revision}
        return plans

    plans = []
    for each in members:
        fold, fold_revision = _snapshot(db, actor, each["id"], "fold")
        delta = _delta(each, "message.star", {"starred": True}, each["revision"])
        delta["retained_fold"] = {"value": fold, "revision": fold_revision}
        plans.append((each, delta, {"starred": False}))
    return plans


def _batch_refusal(refusals):
    raise Refusal("BATCH_REFUSED", "Some dossiers changed or were unavailable. Nothing was changed.",
                  details={"refusals": refusals})


def _target_refusal(target, error):
    result = {"message_id": target["message_id"], "code": error.code, "message": error.message}
    if error.current_versions is not None:
        result["current_versions"] = error.current_versions
    return result


class DossierBatch:
    def _command_stack_batch(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"topic_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one topic")
        topic_id = _identifier(target["topic_id"], "topic_id")
        act = args.get("act")
        options = {name: value for name, value in args.items() if name not in {"act", "targets"}}
        targets = _batch_targets(args.get("targets"), _target_fields(act, options))
        try:
            topic = self._topic(db, actor, topic_id)
            if act == "stack.tag":
                self._tag_reader(db, actor)
            if act == "stack.clear_new" and (self._actor_kind(db, actor) != "human" or "for_actor" in envelope):
                raise Refusal("FORBIDDEN", "Only a person can clear their own dossier's New marks")
        except Refusal as error:
            _batch_refusal([_target_refusal(each, error) for each in targets])

        tag = None
        latest = None
        if act == "stack.tag":
            name, key = _tag_name(options["name"])
            workspace = topic["workspace_id"]
            existing = self._dossier_tag_name(db, actor, workspace, key)
            limit = self._dossier_tag_name_limit(db, actor, workspace, existing) if options["applied"] else None
            tag = {"name": existing["name"] if existing else name, "key": key, "limit": limit}
        elif act in ("stack.aside", "stack.trash"):
            latest = _seen_seq(db, actor, topic_id)

        notice_roots = None
        if act == "stack.aside" and options.get("notices_only"):
            from .dossier_feed import lone_notice_roots
            waits = self._dossier_wait_kinds(db, actor, topic_id)
            notice_roots = lone_notice_roots(db, actor, topic_id, (target["message_id"] for target in targets), waits)

        roots = StackRoots(db, actor)
        refused, unchanged, plans = [], [], []
        trash = act == "stack.trash"
        clear_roots = act == "stack.clear_new"
        clear_new = clear_roots or trash or (act == "stack.aside" and options.get("clear_new", False))
        reads = []
        for each in targets:
            root = each["message_id"]
            try:
                message, _ = self._acted_message(db, actor, {"message_id": root}, topic=topic)
                if roots.root(root) != root:
                    raise Refusal("STACK_CHANGED", "This is not the first message of its dossier now; read it again")
                if notice_roots is not None and (root not in notice_roots or each["through"] != message["seq"]):
                    raise Refusal("STACK_CHANGED", "A notice has changed. Open Dossiers and try again.")
                if act == "stack.cover_refresh":
                    _, changes = self._plan_refresh(db, actor, message, topic, "cover", each)
                else:
                    changes = self._preflight_batch_act(db, actor, message, each, act, options, tag, latest,
                                                        envelope["operation_id"])
                if changes:
                    plans.append((root, changes))
                else:
                    unchanged.append(root)
                if clear_new:
                    reads.append((message, each["through"]))
            except Refusal as error:
                refused.append(_target_refusal(each, error))
        if refused:
            _batch_refusal(refused)

        result = {"topic_id": topic_id, "act": act, "changed": bool(plans), "unchanged": unchanged, "changes": []}
        if trash or clear_roots:
            result["cleared_new"] = self._clear_batch_new(db, actor, topic_id, reads, roots)
        elif clear_new:
            result["cleared_new"] = [
                dict(self._clear_archive_new(db, actor, message, through), message_id=message["id"])
                for message, through in reads
            ]
        if not plans:
            return result, []
        if act == "stack.cover_refresh":
            affected = []
            for root, plan in plans:
                sent, notices = self._send_refresh(db, actor, envelope["operation_id"], plan)
                result["changes"].append({"message_id": root, "request_id": sent["refresh"]["request_id"],
                                          "refresh_revision": sent["refresh_revision"]})
                affected.extend(notices)
            result["acts_version"] = max(row["version"] for row in affected if row["kind"] == "acts")
            return result, affected
        if trash:
            result["acts_before"] = _seen_acts(db, actor, topic_id)
        version = _act_version(db) if act == "stack.tag" else None
        for root, changes in plans:
            for message, delta, value in changes:
                version = self._write_batch_act(db, actor, topic, message, delta, value, version)
                if options.get("done"):
                    offer = self._wiki_dossier_marked_done(db, actor, topic, message, value["done"])
                    if offer:
                        result.setdefault("wiki_offers", {})[root] = offer["wiki_offer"]
            result["changes"].append({"message_id": root, "acts": [delta for _, delta, _ in changes]})
        return self._publish_dossier_batch(db, actor, topic_id, plans, version, result)

    def _command_stack_hide(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"topic_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one topic")
        topic_id = _identifier(target["topic_id"], "topic_id")
        topic = self._topic(db, actor, topic_id)
        from .dossier_feed import quiet_roots

        if set(args) == {"quiet"} and args["quiet"] is True:
            messages, unchanged = quiet_roots(db, actor, topic, self._ask_waits), []
        elif set(args) == {"root_ids"}:
            messages, unchanged = self._named_hide_roots(db, actor, topic, args["root_ids"])
        else:
            raise Refusal("INVALID_ARGUMENT", "Choose quiet dossiers or name their roots")

        plans = []
        if messages:
            # Use the same canonical membership as an ordinary aside. One walk
            # for the selected roots supplies each dossier's exact boundary.
            latest_by_root = dict(db.execute(
                HIDE_MEMBERS + " SELECT p.root,max(m.seq) FROM members p CROSS JOIN messages m ON m.id=p.id GROUP BY p.root",
                {"actor": actor, "roots": json.dumps([message["id"] for message in messages])}))
            for message in messages:
                root = message["id"]
                prior, revision = _snapshot(db, actor, root, "aside")
                delta = _delta(message, "stack.aside", prior, revision)
                delta["previous_order"] = dossier_order.stored_rank(db, actor, topic_id, root)
                plans.append((root, [(message, delta, {"through": latest_by_root[root], "keep": True})]))

        result = {"topic_id": topic_id, "act": "stack.aside", "hidden": len(plans), "changed": bool(plans),
                  "unchanged": unchanged, "changes": []}
        if not plans:
            return result, []
        version = None
        for root, [(message, delta, value)] in plans:
            version = self._write_batch_act(db, actor, topic, message, delta, value, version)
            result["changes"].append({"message_id": root, "acts": [delta]})
        return self._publish_dossier_batch(db, actor, topic_id, plans, version, result)

    def _named_hide_roots(self, db, actor, topic, named):
        limit = LIMITS["dossier_batch_targets"]
        if not isinstance(named, list) or not 1 <= len(named) <= limit:
            raise Refusal("INVALID_ARGUMENT", "Choose 1 to %d dossiers in one topic" % limit)
        named = [_identifier(root, "root_id") for root in named]
        if len(named) != len(set(named)):
            raise Refusal("INVALID_ARGUMENT", "Choose each dossier only once")

        from .dossier_feed import _archived

        roots = StackRoots(db, actor)
        context = {"roots": roots}
        refused, unchanged, messages = [], [], []
        for root in named:
            try:
                message, _ = self._acted_message(db, actor, {"message_id": root}, topic=topic)
                if roots.root(root) != root:
                    raise Refusal("STACK_CHANGED", "This is not the first message of its dossier now; read it again")
                if (self._act_value(db, root, "trash", actor) or {}).get("trashed"):
                    raise Refusal("DOSSIER_UNAVAILABLE", "This dossier is in Trash")
                prior, _ = _snapshot(db, actor, root, "aside")
                if _archived(db, actor, topic["id"], root, prior["through"], context):
                    unchanged.append(root)
                else:
                    messages.append(message)
            except Refusal as error:
                refused.append(_target_refusal({"message_id": root}, error))
        if refused:
            _batch_refusal(refused)
        return messages, unchanged

    def _publish_dossier_batch(self, db, actor, topic_id, plans, version, result):
        changed_roots = [root for root, _ in plans]
        self._refresh_dossier_tags(db, changed_roots, actor=actor, version=version, tell=False)
        self._change(db, "actor", actor, "acts", topic_id, version)
        if any(delta["kind"] in ("stack.aside", "stack.trash") for _, acts in plans for _, delta, _ in acts):
            self._change(db, "actor", actor, "waiting", topic_id, version)
        return dict(result, acts_version=version), [{"kind": "acts", "id": topic_id, "version": version}]

    def _preflight_batch_act(self, db, actor, message, target, act, options, tag, latest, operation_id):
        if act == "stack.clear_new":
            if target["through"] != message["seq"]:
                raise Refusal("INVALID_ARGUMENT", "Clear New through the opening message only")
            return []
        if act == "message.star":
            return _star_plans(db, actor, message, target, options["starred"])
        root = message["id"]
        if act == "stack.tag":
            state, revision, changed = self._preflight_dossier_tag(
                db, actor, root, tag["key"], options["applied"], target["revision"])
            if not changed:
                return []
            if tag["limit"]:
                raise tag["limit"]
            delta = _delta(message, act, {"state": state}, revision)
            delta.update(key=tag["key"], name=tag["name"])
            return [(message, delta, options["applied"])]

        through = target["through"]
        if through < message["seq"] or through > latest:
            raise Refusal("INVALID_ARGUMENT", "The observed sequence must include the root and be in the topic's history")
        if act == "stack.trash":
            prior, revision = _snapshot(db, actor, root, "trash")
            _revision({"trash_revision": target["revision"]}, "trash_revision", revision)
            if prior["trashed"]:
                return []
            delta = _delta(message, act, prior, revision)
            delta["previous_placement"] = _trash_placement(db, actor, message)
            return [(message, delta, {"trashed": True})]

        prior, revision = _snapshot(db, actor, root, "aside")
        _revision({"aside_revision": target["revision"]}, "aside_revision", revision)
        if options.get("notices_only"):
            from .dossier_feed import _archived
            trashed, _ = _snapshot(db, actor, root, "trash")
            if trashed["trashed"] or _archived(db, actor, message["topic_id"], root, prior["through"], {}):
                raise Refusal("STACK_CHANGED", "This notice has already left the feed. Open Dossiers again.")
        value = {"through": through}
        if options.get("done"):
            if (self._act_value(db, root, "trash", actor) or {}).get("trashed"):
                raise Refusal("REVISION_CONFLICT", "The dossier moved to Trash")
            value, undo_request = _manual_done(prior, through, operation_id)
            if undo_request:
                value["done_undo_request"] = undo_request
            if prior == value:
                return []
        elif prior["through"] is not None and not prior.get("keep"):
            if prior["through"] == through:
                return []
            _, other, _ = _dossier_totals(db, actor, root)
            if other is None or other <= prior["through"]:
                return []
        delta = _delta(message, act, prior, revision)
        delta["previous_order"] = dossier_order.stored_rank(db, actor, message["topic_id"], root)
        return [(message, delta, value)]

    def _clear_batch_new(self, db, actor, topic_id, reads, roots):
        """Clear eligible New for the selected dossiers and their own observed boundaries."""
        groups = unread_groups(db, actor, topic_id)
        params = {
            "actor": actor, "reads": json.dumps([(message["id"], through) for message, through in reads]),
            "groups": json.dumps(groups),
        }
        rows = db.execute(
            TRASH_MEMBERS + """,
            eligible AS MATERIALIZED (
              SELECT p.root,m.id,m.topic_id,m.seq FROM members p CROSS JOIN messages m ON m.id=p.id
              WHERE m.seq<=p.through AND m.author_id<>:actor
            )
            SELECT p.root,p.id,p.topic_id,p.seq,d.id AS delivery_id
            FROM eligible p CROSS JOIN messages m ON m.id=p.id CROSS JOIN deliveries d INDEXED BY ordinary_message_delivery
              ON d.message_id=p.id AND d.recipient_id=:actor AND d.answer_id IS NULL
            WHERE d.state='pending' AND d.group_id IN (SELECT value FROM json_each(:groups))
              """ + unread_delivery(":actor", root="p.root") + """
            UNION ALL
            SELECT p.root,p.id,p.topic_id,p.seq,NULL FROM eligible p
            CROSS JOIN message_marks k ON k.message_id=p.id AND k.actor_id=:actor
            WHERE k.revision%2=1
            """, params).fetchall()
        counts = {message["id"]: {"message_id": message["id"], "through": through, "deliveries": 0, "marks": 0}
                  for message, through in reads}
        deliveries, marks = {}, []
        for row in rows:
            if roots.root(row["id"]) != row["root"]:
                continue
            if row["delivery_id"] is None:
                marks.append(row)
            else:
                deliveries[row["delivery_id"]] = row["root"]
        for delivery_id in self._acknowledge_many(db, actor, list(deliveries)):
            counts[deliveries[delivery_id]]["deliveries"] += 1
        for row in marks:
            if self._clear_mark(db, actor, row) is not None:
                counts[row["root"]]["marks"] += 1
        return list(counts.values())

    def _write_batch_act(self, db, actor, topic, message, delta, value, version):
        kind = delta["kind"]
        if kind == "stack.tag":
            self._write_dossier_tag(db, actor, topic, message, delta["name"], delta["key"],
                                    "applied" if value else "cleared", delta["previous"]["state"],
                                    delta["before_revision"], version)
            return version
        version = self._record_act(db, kind.split(".")[1], message, actor, actor, value, delta["after_revision"], tell=False)
        if kind == "stack.aside":
            delta["order"] = dossier_order.stored_rank(db, actor, topic["id"], message["id"])
        return version

    def _command_stack_batch_undo(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"topic_id", "operation_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name the topic and the batch operation to undo")
        topic = self._topic(db, actor, target["topic_id"])
        forward_id = _identifier(target["operation_id"], "operation_id")
        row = db.execute("SELECT kind,outcome FROM operations WHERE actor_id=? AND id=? AND kind IN ('stack.batch','stack.hide')",
                         (actor, forward_id)).fetchone()
        receipt = json.loads(row["outcome"]) if row else {}
        forward = receipt.get("result") or {}
        if receipt.get("status") != "committed" or forward.get("topic_id") != topic["id"]:
            raise Refusal("FORBIDDEN", "No committed dossier batch of yours in this topic")

        if forward["act"] == "stack.cover_refresh":
            raise Refusal("FORBIDDEN", "A cover refresh request cannot be undone")
        result = {"topic_id": topic["id"], "undo_of": forward_id, "changed": forward["changed"], "changes": []}
        if not forward["changes"]:
            return result, []

        tag_batch = forward["act"] == "stack.tag"
        # A hide only changes the aside, so undo can leave later order intact.
        restore_order = row["kind"] != "stack.hide"
        tag_limit = None
        if tag_batch:
            self._tag_reader(db, actor)
            key = forward["changes"][0]["acts"][0]["key"]
            name = self._dossier_tag_name(db, actor, topic["workspace_id"], key)
            tag_limit = self._dossier_tag_name_limit(db, actor, topic["workspace_id"], name)

        roots = StackRoots(db, actor)
        plans, refused = [], []
        for change in forward["changes"]:
            root = change["message_id"]
            try:
                message, _ = self._acted_message(db, actor, {"message_id": root}, topic=topic)
                if roots.root(root) != root:
                    raise Refusal("STACK_CHANGED", "This is not the first message of its dossier now; read it again")
                if (restore_order and forward["act"] in ("stack.aside", "stack.trash")
                        and _placed_after(db, actor, root, forward["acts_version"])):
                    raise Refusal("REVISION_CONFLICT", "The dossier was placed again after this batch")
                acts = self._plan_batch_undo(db, actor, topic, message, change["acts"], roots, tag_limit,
                                            restore_order=restore_order)
                plans.append((root, acts))
            except Refusal as error:
                refused.append(_target_refusal(change, error))
        if refused:
            _batch_refusal(refused)

        version = _act_version(db) if tag_batch else None
        for root, acts in plans:
            restored = []
            for message, forward_act, current in acts:
                version = self._undo_batch_act(db, actor, topic, message, forward_act, current, version)
                restored.append({"message_id": message["id"], "kind": forward_act["kind"],
                                 "value": forward_act["previous"], "revision": forward_act["after_revision"] + 1})
            result["changes"].append({"message_id": root, "acts": restored})
        return self._publish_dossier_batch(db, actor, topic["id"], plans, version, result)

    def _plan_batch_undo(self, db, actor, topic, root, changes, roots, tag_limit, *, restore_order):
        plan = []
        for change in changes:
            mid = change["message_id"]
            message = root
            if mid != root["id"]:
                message, _ = self._acted_message(db, actor, {"message_id": mid}, topic=topic)
                if roots.root(mid) != root["id"]:
                    raise Refusal("STACK_CHANGED", "A changed message has left its dossier")
            kind = change["kind"].split(".")[1]
            if kind == "tag":
                state, revision = self._dossier_tag_state(db, actor, mid, change["key"])
                _revision({"tag_revision": change["after_revision"]}, "tag_revision", revision)
                wanted = change["previous"]["state"]
                if wanted != "cleared":
                    visible = self._tag_dossier_is_visible(db, actor, mid)
                    if visible != (wanted == "applied"):
                        raise Refusal("DOSSIER_UNAVAILABLE", "This dossier can no longer hold its prior tag state")
                    self._dossier_tag_room(db, actor, mid)
                    if tag_limit:
                        raise tag_limit
                plan.append((message, change, state))
                continue

            if kind == "fold":
                # Older batch Star receipts copied the flag without its writer.
                # Check the preceding revision in the same bounded index lookup
                # so Undo cannot turn an agent's automatic fold into my choice.
                rows = db.execute("SELECT revision,actor_id FROM message_acts WHERE message_id=? AND kind='fold' "
                                  "AND owner=? ORDER BY revision DESC LIMIT 2", (mid, actor)).fetchall()
                revision = rows[0]["revision"] if rows else 0
                if len(rows) == 2 and rows[1]["revision"] == change["before_revision"] and rows[1]["actor_id"] != actor:
                    change = dict(change, previous=NONE["fold"])
            else:
                _, revision = _snapshot(db, actor, mid, kind)
            expected = kind + "_revision"
            _revision({expected: change["after_revision"]}, expected, revision)
            retained = change.get("retained_fold")
            if retained is not None:
                _, revision = _snapshot(db, actor, mid, "fold")
                _revision({"fold_revision": retained["revision"]}, "fold_revision", revision)
            if (kind == "aside" and restore_order
                    and dossier_order.stored_rank(db, actor, topic["id"], mid) != change["order"]):
                raise Refusal("REVISION_CONFLICT", "The dossier order changed after this batch")
            if kind == "trash" and _trash_placement(db, actor, message) != change["previous_placement"]:
                raise Refusal("REVISION_CONFLICT", "The dossier placement changed while it was in Trash")
            plan.append((message, change, None))
        return plan

    def _undo_batch_act(self, db, actor, topic, message, change, current, version):
        kind = change["kind"].split(".")[1]
        previous, revision = change["previous"], change["after_revision"]
        if kind == "tag":
            self._write_dossier_tag(db, actor, topic, message, change["name"], change["key"],
                                    previous["state"], current, revision, version)
            return version
        if kind == "aside" and change["previous_order"] != change["order"]:
            dossier_order.restore_rank(db, actor, topic["id"], message["id"], change["previous_order"])
        return self._record_act(db, kind, message, actor, actor, previous, revision + 1, tell=False, order=False)
