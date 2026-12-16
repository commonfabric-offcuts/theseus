from __future__ import annotations

"""Personal outcome choices, independent of Dim and outcome membership."""

import json

from .contract import Refusal, _json, _revision


KIND = "unfollowed_outcomes"


def _saved(db, actor):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (KIND + ":" + actor,)).fetchone()
    return json.loads(row[0]) if row else {"revision": 0, "outcomes": []}


def _visible(db, actor):
    saved = _saved(db, actor)
    if not saved["outcomes"]:
        return saved["revision"], set()
    # Look up only the saved IDs. Losing access hides a choice without
    # rewriting the preference or advancing another device's revision.
    rows = db.execute(
        "SELECT w.id FROM json_each(:ids) j CROSS JOIN workspaces w ON w.id=j.value "
        "WHERE w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members m "
        "WHERE m.workspace_id=w.id AND m.actor_id=:actor)",
        {"ids": _json(saved["outcomes"]), "actor": actor})
    return saved["revision"], {row[0] for row in rows}


def unfollowed_outcomes(db, actor):
    """Readable outcome IDs the actor has unfollowed in this snapshot."""
    return _visible(db, actor)[1]


class Unfollow:
    def _view_unfollowed_outcomes(self, db, actor, args):
        revision, outcomes = _visible(db, actor)
        return {"instance_id": self.instance_id, "outcomes": sorted(outcomes), "unfollow_revision": revision}

    def _command_outcome_unfollow_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or set(args) != {"unfollowed"} or type(args["unfollowed"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Name one outcome and set unfollowed to true or false")
        workspace, unfollowed = target["workspace_id"], args["unfollowed"]
        self._workspace(db, actor, workspace)
        saved = _saved(db, actor)
        revision = saved["revision"]
        _revision(envelope["expected"], "unfollow_revision", revision)
        outcomes = set(saved["outcomes"])
        result = {"workspace_id": workspace, "unfollowed": unfollowed, "unfollow_revision": revision, "changed": False}
        if (workspace in outcomes) == unfollowed:
            return result, []
        if unfollowed:
            outcomes.add(workspace)
        else:
            outcomes.remove(workspace)
        revision += 1
        db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (KIND + ":" + actor, _json({"revision": revision, "outcomes": sorted(outcomes)})))
        self._change(db, "actor", actor, KIND, actor, revision)
        return dict(result, unfollow_revision=revision, changed=True), [{"kind": KIND, "id": actor, "version": revision}]
