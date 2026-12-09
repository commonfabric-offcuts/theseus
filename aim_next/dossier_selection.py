from __future__ import annotations

"""The selected roots and their Core batch write preconditions."""

from collections import Counter
import json

from .contract import LIMITS, Refusal, _identifier
from .dossier_archive import archive_boundary, archive_signals
from .dossier_tags import MAX_TAGS, _tag_name, shown_tags
from .stacks import StackRoots, dossier_members


SELECTION_MEMBERS = dossier_members("SELECT value,value FROM json_each(:roots)", carried=("root",))


class DossierSelection:
    def _view_dossier_selection(self, db, actor, args):
        ids = args.get("message_ids")
        limit = LIMITS["dossier_batch_targets"]
        if not isinstance(ids, list) or not 1 <= len(ids) <= limit:
            raise Refusal("INVALID_ARGUMENT", "Choose 1 to %d dossiers in one topic" % limit)
        ids = [_identifier(mid, "message_id") for mid in ids]
        if len(set(ids)) != len(ids):
            raise Refusal("INVALID_ARGUMENT", "Choose each dossier only once")
        topic = self._topic(db, actor, args.get("topic_id"))
        may_tag = self._actor_kind(db, actor) == "human"
        requested = None
        if "tag_name" in args:
            self._tag_reader(db, actor)
            name, key = _tag_name(args["tag_name"])
            existing = self._dossier_tag_name(db, actor, topic["workspace_id"], key)
            requested = {"key": key, "name": existing["name"] if existing else name}

        roots = StackRoots(db, actor)
        available, unavailable = [], []
        for mid in ids:
            try:
                self._acted_message(db, actor, {"message_id": mid}, topic=topic)
                canonical = roots.root(mid)
            except Refusal as error:
                if error.code not in ("FORBIDDEN", "STACK_CHANGED"):
                    raise
                canonical = None
            (available if canonical == mid else unavailable).append(mid)

        members = {
            row["root"]: (row["through"], json.loads(row["stars"]))
            for row in db.execute(
                SELECTION_MEMBERS + """
                SELECT p.root,max(m.seq) AS through,
                  json_group_object(m.id,s.revision) FILTER (WHERE json_extract(s.value,'$.starred')=1) AS stars
                FROM members p CROSS JOIN messages m ON m.id=p.id
                LEFT JOIN message_acts s ON s.id=(
                  SELECT a.id FROM message_acts a WHERE a.message_id=m.id AND a.kind='star' AND a.owner=:actor
                  ORDER BY a.revision DESC LIMIT 1
                )
                GROUP BY p.root
                """, {"roots": json.dumps(available), "actor": actor})
        }
        items, archives = [], {}
        for mid in available:
            through, stars = members[mid]
            item = {"message_id": mid, "through": through, "starred": bool(stars), "stars": stars}
            for kind in ("star", "fold", "aside", "trash"):
                item[kind + "_revision"] = self._act_revision(db, mid, kind, actor)
            if may_tag and item["aside_revision"]:
                aside = self._act_value(db, mid, "aside", actor)
                if aside["through"] is not None and not aside.get("request"):
                    archives[mid] = archive_boundary(db, actor, mid, item["aside_revision"])["at_ms"]
            if requested is not None:
                _, item["tag_revision"] = self._dossier_tag_state(db, actor, mid, requested["key"])
            items.append(item)
        signals = archive_signals(db, actor, topic["id"], archives, {"roots": roots})
        for item in items:
            if any(signals.get(item["message_id"], ())):
                item["rearchive"] = True

        tags, full = _tag_summary(db, actor, topic["workspace_id"], available) if may_tag else ([], 0)
        result = {"instance_id": self.instance_id, "topic_id": topic["id"], "items": items, "unavailable": unavailable,
                  "tags": tags, "at_tag_limit": full, "commit_seq": self._commit_seq(db)}
        if requested is not None:
            result["requested_tag"] = requested
        return result


def _tag_summary(db, actor, workspace, roots):
    applied = Counter(tag["key"] for tags in shown_tags(db, actor, roots).values() for tag in tags)
    tags = []
    for row in db.execute(
            "SELECT name_key,name FROM tag_names WHERE actor_id=? AND workspace_id=? AND holding_count>0 ORDER BY name_key",
            (actor, workspace)):
        count = applied[row["name_key"]]
        state = "none" if count == 0 else "all" if count == len(roots) else "some"
        tags.append({"key": row["name_key"], "name": row["name"], "applied_count": count, "state": state})
    full = db.execute(
        "SELECT count(*) FROM (SELECT g.target_id FROM json_each(?) i "
        "CROSS JOIN target_tags g INDEXED BY target_tags_held_dossier "
        "ON g.target_id=i.value AND g.actor_id=? AND g.target_kind='dossier' AND g.state!='cleared' "
        "GROUP BY g.target_id HAVING count(*)>=?)", (json.dumps(roots), actor, MAX_TAGS)).fetchone()[0]
    return tags, full
