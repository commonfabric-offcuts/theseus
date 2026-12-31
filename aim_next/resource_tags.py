from __future__ import annotations

from .dossier_tags import change_tag_counts


_ASSIGNMENT = "target_kind=? AND target_id=? AND file_topic_id=? AND actor_id=? AND workspace_id=?"


def settle_resource_tag(db, row, wanted, now):
    if wanted == row["state"]:
        return False
    db.execute("UPDATE resource_tags SET state=?,revision=revision+1,changed_ms=? WHERE "
               + _ASSIGNMENT + " AND name_key=?",
               (wanted, now, row["target_kind"], row["target_id"], row["file_topic_id"], row["actor_id"],
                row["workspace_id"], row["name_key"]))
    change_tag_counts(db, row["actor_id"], row["workspace_id"], row["name_key"], row["state"], wanted)
    return True
