from __future__ import annotations

"""One reader-owned action on a set of canonical dossiers."""

import json

from . import dossier_order
from .contract import LIMITS, Refusal, _identifier, _revision
from .dossier_tags import _act_version, _tag_name
from .stacks import MEMBERS, NONE, StackRoots, _dossier_totals, _seen_acts, _seen_seq, _value, dossier_members
from .topic_reading import unread_groups


TRASH_MEMBERS = dossier_members(
    "SELECT json_extract(value,'$[0]'),json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(:reads)",
    carried=("root", "through"),
)


def _integer(value, name, minimum=0):
    if type(value) is not int or not minimum <= value < 2**63:
        raise Refusal("INVALID_ARGUMENT", "Invalid %s" % name)


def _target_fields(act, options):
    fields = {"message_id", "revision"}
    if act == "message.star":
        _value("star", options)
        return fields | {"stars"} | ({"fold_revision"} if options["starred"] else set())
    if act == "stack.tag":
        if set(options) == {"name", "applied"} and type(options["applied"]) is bool:
            return fields
    if act == "stack.aside":
        if set(options) <= {"clear_new"} and type(options.get("clear_new", False)) is bool:
            return fields | {"through"}
    if act == "stack.trash" and set(options) == {"trashed"} and options["trashed"] is True:
        return fields | {"through"}
    raise Refusal("INVALID_ARGUMENT", "Choose one of star, tag, Move below More or Move to Trash and its arguments")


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
        _integer(target["revision"], "revision")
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
    row = db.execute("SELECT value,revision FROM message_acts WHERE message_id=? AND kind=? AND owner=? "
                     "ORDER BY revision DESC LIMIT 1", (message_id, kind, actor)).fetchone()
    return (json.loads(row["value"]), row["revision"]) if row else (NONE[kind], 0)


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
        if act == "stack.place":
            return self._command_reorder_dossiers(db, actor, topic_id, args.get("targets"), options)
        targets = _batch_targets(args.get("targets"), _target_fields(act, options))
        try:
            topic = self._topic(db, actor, topic_id)
            if act == "stack.tag":
                self._tag_reader(db, actor)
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

        roots = StackRoots(db, actor)
        refused, unchanged, plans = [], [], []
        trash = act == "stack.trash"
        clear_new = trash or (act == "stack.aside" and options.get("clear_new", False))
        reads = []
        for each in targets:
            root = each["message_id"]
            try:
                message, _ = self._acted_message(db, actor, {"message_id": root}, topic=topic)
                if roots.root(root) != root:
                    raise Refusal("STACK_CHANGED", "This is not the first message of its dossier now; read it again")
                changes = self._preflight_batch_act(db, actor, message, each, act, options, tag, latest)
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
        if trash:
            result["cleared_new"] = self._clear_trash_batch_new(db, actor, topic_id, reads, roots)
        elif clear_new:
            result["cleared_new"] = [
                dict(self._clear_archive_new(db, actor, message, through), message_id=message["id"])
                for message, through in reads
            ]
        if not plans:
            return result, []
        if trash:
            result["acts_before"] = _seen_acts(db, actor, topic_id)
        version = _act_version(db) if act == "stack.tag" else None
        for root, changes in plans:
            for message, delta, value in changes:
                version = self._write_batch_act(db, actor, topic, message, delta, value, version)
            result["changes"].append({"message_id": root, "acts": [delta for _, delta, _ in changes]})
        return self._publish_dossier_batch(db, actor, topic_id, plans, version, result)

    def _command_reorder_dossiers(self, db, actor, topic_id, supplied_targets, options):
        from .dossier_feed import cursor_key, key, open_order_span

        direction, window = options.get("direction"), options.get("window")
        if set(options) != {"direction", "window"} or direction not in ("up", "down") or not (
                isinstance(window, list) and 2 <= len(window) <= LIMITS["dossier_batch_targets"] + 2):
            raise Refusal("INVALID_ARGUMENT", "Name a bounded dossier order window and a direction")
        targets = _batch_targets(supplied_targets, {"message_id", "revision"})
        wanted = {row["message_id"]: row["revision"] for row in targets}
        read, previous = {}, None
        for row in window:
            if not isinstance(row, dict) or set(row) != {"message_id", "order", "place_revision"}:
                raise Refusal("INVALID_ARGUMENT", "Supply each row's identity, order and placement revision")
            root = _identifier(row["message_id"], "message_id")
            order = cursor_key(row["order"])
            revision = row["place_revision"]
            _integer(revision, "place_revision")
            if root in read or order is None or previous is not None and previous <= order:
                raise Refusal("INVALID_ARGUMENT", "Supply each dossier once in descending order")
            read[root] = (order, revision)
            previous = order
        if any(root not in read or read[root][1] != revision for root, revision in wanted.items()):
            raise Refusal("INVALID_ARGUMENT", "Each move target must have its observed placement in the order window")

        ids = list(read)
        positions = [index for index, root in enumerate(ids) if root in wanted]
        low, high = positions[0], positions[-1]
        # A caller stops at the boundary of the place. Inside it, the window
        # supplies the neighbour the gathered block steps past.
        low -= direction == "up"
        high += direction == "down"
        result = {"topic_id": topic_id, "act": "stack.place", "changed": False, "unchanged": ids, "changes": []}
        topic = self._topic(db, actor, topic_id)
        if low < 0 or high >= len(ids):
            raise Refusal("ORDER_NEIGHBOUR_REQUIRED", "Read the adjacent dossier before moving this selection")
        span = ids[low:high + 1]
        top, bottom = read[span[0]][0], read[span[-1]][0]
        actual = open_order_span(db, actor, topic_id, top, bottom, LIMITS["dossier_batch_targets"] * 10,
                                 include_kept=topic["kind"] == "topic")
        if [row["id"] for row in actual] != span or [key(row) for row in actual] != [read[root][0] for root in span]:
            raise Refusal("REVISION_CONFLICT", "The dossier order changed. Read its neighbours and try again.")

        ranks = [key(row)[:2] for row in actual]
        if len(set(ranks)) != len(ranks):
            raise Refusal("REVISION_CONFLICT", "These dossiers share an order position. Read their place again.")
        neighbours, selected = [root for root in span if root not in wanted], [root for root in span if root in wanted]
        order = selected + neighbours if direction == "up" else neighbours + selected
        planned = []
        for root, (rank, tie) in zip(order, ranks):
            old, revision = _snapshot(db, actor, root, "place")
            _revision({"place_revision": read[root][1]}, "place_revision", revision)
            if (rank, tie) == read[root][0][:2]:
                continue
            value = _value("place", {"key": rank})
            message, _ = self._acted_message(db, actor, {"message_id": root}, topic=topic)
            delta = _delta(message, "stack.place", old, revision)
            delta["previous_order"] = dossier_order.stored_rank(db, actor, topic_id, root)
            planned.append((message, delta, value, tie))

        version = None
        for message, delta, value, tie in planned:
            root = message["id"]
            version = self._record_act(db, "place", message, actor, actor, value, delta["after_revision"], tell=False, order=False)
            dossier_order.put(db, actor, topic_id, root, value["key"], tie)
            delta["order"] = dossier_order.stored_rank(db, actor, topic_id, root)
            result["changes"].append({"message_id": root, "acts": [delta]})
        if not planned:
            return result, []
        changed = {change["message_id"] for change in result["changes"]}
        result.update(changed=True, unchanged=[root for root in span if root not in changed])
        return self._publish_dossier_batch(db, actor, topic_id, [], version, result, tags=False)

    def _publish_dossier_batch(self, db, actor, topic_id, plans, version, result, *, tags=True):
        if tags:
            changed_roots = [root for root, _ in plans]
            self._refresh_dossier_tags(db, changed_roots, actor=actor, version=version, tell=False)
        self._change(db, "actor", actor, "acts", topic_id, version)
        return dict(result, acts_version=version), [{"kind": "acts", "id": topic_id, "version": version}]

    def _preflight_batch_act(self, db, actor, message, target, act, options, tag, latest):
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
        if prior["through"] == through:
            return []
        if prior["through"] is not None:
            _, other, _ = _dossier_totals(db, actor, root)
            if other is None or other <= prior["through"]:
                return []
        delta = _delta(message, act, prior, revision)
        delta["previous_order"] = dossier_order.stored_rank(db, actor, message["topic_id"], root)
        return [(message, delta, {"through": through})]

    def _clear_trash_batch_new(self, db, actor, topic_id, reads, roots):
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
            FROM eligible p CROSS JOIN deliveries d INDEXED BY ordinary_message_delivery
              ON d.message_id=p.id AND d.recipient_id=:actor AND d.answer_id IS NULL
            WHERE d.state='pending' AND d.group_id IN (SELECT value FROM json_each(:groups))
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
        row = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=? AND kind='stack.batch'",
                         (actor, forward_id)).fetchone()
        receipt = json.loads(row["outcome"]) if row else {}
        forward = receipt.get("result") or {}
        if receipt.get("status") != "committed" or forward.get("topic_id") != topic["id"]:
            raise Refusal("FORBIDDEN", "No committed dossier batch of yours in this topic")

        result = {"topic_id": topic["id"], "undo_of": forward_id, "changed": forward["changed"], "changes": []}
        if not forward["changes"]:
            return result, []

        tag_batch = forward["act"] == "stack.tag"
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
                if forward["act"] in ("stack.aside", "stack.trash", "stack.place") and _placed_after(db, actor, root, forward["acts_version"]):
                    raise Refusal("REVISION_CONFLICT", "The dossier was placed again after this batch")
                plans.append((root, self._plan_batch_undo(db, actor, topic, message, change["acts"], roots, tag_limit)))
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
        return self._publish_dossier_batch(db, actor, topic["id"], plans, version, result, tags=forward["act"] != "stack.place")

    def _plan_batch_undo(self, db, actor, topic, root, changes, roots, tag_limit):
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

            _, revision = _snapshot(db, actor, mid, kind)
            expected = kind + "_revision"
            _revision({expected: change["after_revision"]}, expected, revision)
            retained = change.get("retained_fold")
            if retained is not None:
                _, revision = _snapshot(db, actor, mid, "fold")
                _revision({"fold_revision": retained["revision"]}, "fold_revision", revision)
            if kind in ("aside", "place") and dossier_order.stored_rank(db, actor, topic["id"], mid) != change["order"]:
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
        if kind in ("aside", "place") and change["previous_order"] != change["order"]:
            dossier_order.restore_rank(db, actor, topic["id"], message["id"], change["previous_order"])
        return self._record_act(db, kind, message, actor, actor, previous, revision + 1, tell=False, order=False)
