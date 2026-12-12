from __future__ import annotations

"""Append-only, source-bound piece classification (987). Git stays in the binder."""
import json
from pathlib import PurePosixPath

from .contract import Refusal, _json
from .delivery import _now_ms
from .judgment import SHA, guarded, validate_test_sources
from .queue_wake import _record, _save

HANDOFF = "pipeline_build_handoff.v1:"
HANDOFF_OFFER = "builder_handoff_offer.v1:"
RETURN_OFFER = "builder_return_offer.v1:"
BLOCKED_HANDOFF_SEQ = "pipeline_blocked_handoff_seq.v1"
AUDIT_FREEZE = "audit_handoff_freeze.v1:"

FREEZE_SCHEMA = [
    "CREATE TABLE pipeline_piece_freezes (seq INTEGER PRIMARY KEY AUTOINCREMENT, "
    "piece_id TEXT NOT NULL REFERENCES pipeline_pieces(id), piece_revision INTEGER NOT NULL, "
    "base_commit TEXT NOT NULL, head_commit TEXT NOT NULL, files TEXT NOT NULL, judged INTEGER NOT NULL CHECK(judged IN (0,1)), "
    "by_actor TEXT NOT NULL REFERENCES actors(id), ms INTEGER NOT NULL, UNIQUE(piece_id,piece_revision))",
    "CREATE INDEX freeze_of_piece ON pipeline_piece_freezes(piece_id,seq DESC)",
    "CREATE TRIGGER freeze_stays_u BEFORE UPDATE ON pipeline_piece_freezes BEGIN SELECT RAISE(ABORT,'a freeze keeps its past'); END",
    "CREATE TRIGGER freeze_stays_d BEFORE DELETE ON pipeline_piece_freezes BEGIN SELECT RAISE(ABORT,'a freeze keeps its past'); END",
]
FREEZE_DOWN = ("DROP TABLE pipeline_piece_freezes",)
FREEZE_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM pipeline_piece_freezes)"


def relative_repo_paths(paths):
    return isinstance(paths, list) and len(paths) <= 4096 and all(
        isinstance(path, str) and path and len(path) <= 1024 and "\0" not in path and "\\" not in path
        and not path.startswith("/") and all(part not in (".", "..") for part in path.split("/"))
        and str(PurePosixPath(path)) == path for path in paths)


class PieceFreezes:
    def _piece_freeze(self, db, piece_id):
        row = db.execute("SELECT * FROM pipeline_piece_freezes WHERE piece_id=? ORDER BY seq DESC LIMIT 1", (piece_id,)).fetchone()
        if row is None:
            return None
        return {"base_commit": row["base_commit"], "head_commit": row["head_commit"], "files": json.loads(row["files"]),
                "judged": bool(row["judged"]), "by": row["by_actor"], "at_ms": row["ms"], "piece_revision": row["piece_revision"]}

    def _release_freeze(self, db, workspace_id, release_id):
        # The combine fact names the exact source pieces. Timestamp/member
        # guesses could attach an earlier incarnation of an item to this release.
        fact = db.execute("SELECT payload FROM pipeline_facts WHERE workspace_id=? AND kind='combine' "
                          "AND json_extract(payload,'$.release')=? ORDER BY seq DESC LIMIT 1",
                          (workspace_id, release_id)).fetchone()
        if fact is None:
            return None
        sources = json.loads(fact["payload"])["pieces"]
        source = db.execute("SELECT f.piece_id,p.version FROM json_each(?) selected "
                            "JOIN pipeline_piece_freezes f ON f.piece_id=selected.value "
                            "JOIN pipeline_pieces p ON p.id=f.piece_id WHERE p.workspace_id=? "
                            "ORDER BY f.seq DESC LIMIT 1", (_json(sources), workspace_id)).fetchone()
        if source is None:
            return None
        return dict(self._piece_freeze(db, source["piece_id"]), source_piece_id=source["piece_id"],
                    source_piece_version=source["version"])

    def _view_pipeline_freeze(self, db, actor, args):
        if set(args) != {"piece_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the piece whose freeze is read")
        piece, workspace = self._piece(db, actor, args.get("piece_id"))
        return {"instance_id": self.instance_id, "workspace_id": workspace["id"], "piece_id": piece["id"],
                "piece_revision": piece["version"], "freeze": self._piece_freeze(db, piece["id"])}

    def _piece_source_writer(self, db, actor, piece_id, operation, release_refusal, *, allow_bound_lane=False):
        piece, workspace = self._piece(db, actor, piece_id)
        self._pipeline_on(db, workspace["id"])
        if piece["kind"] != "piece":
            raise Refusal("INVALID_ARGUMENT", release_refusal)
        creator = db.execute("SELECT creator_id FROM topics WHERE id=?", (piece["topic_id"],)).fetchone()[0]
        if not self._steers(workspace, actor) and actor != creator:
            if not allow_bound_lane or actor != self._clock_state(db, piece_id)["lane"]:
                raise Refusal("FORBIDDEN", "The builder, coordinator or owner records this piece's " + operation)
        return piece, workspace

    def _command_pipeline_freeze(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"piece_id"} or set(args) - {"test_sources"} != {"base_commit", "head_commit", "files"}
                or "piece_revision" not in envelope["expected"]):
            raise Refusal("INVALID_ARGUMENT", "A freeze names its piece, version, exact base/head and changed files")
        piece, workspace = self._piece_source_writer(db, actor, target["piece_id"], "freeze",
                                                    "Freeze an item piece before combining its release",
                                                    allow_bound_lane=True)
        self._check_revision(envelope, "piece_revision", piece["version"])
        entry = self._moving_entry(db, piece)
        if any(not isinstance(args[k], str) or SHA.fullmatch(args[k]) is None for k in ("base_commit", "head_commit")):
            raise Refusal("INVALID_ARGUMENT", "A freeze keeps the full base and head commits")
        files = args["files"]
        if not relative_repo_paths(files):
            raise Refusal("INVALID_ARGUMENT", "Changed files are bounded relative repository paths")
        if len(set(files)) != len(files):
            raise Refusal("INVALID_ARGUMENT", "A changed file is named once")
        files = sorted(files)
        validate_test_sources(files, args.get('test_sources', {}))
        judged = bool(guarded(files))
        old = self._piece_freeze(db, piece["id"])
        same_source = old is not None and all(old[k] == args[k] for k in ("base_commit", "head_commit")) and old["files"] == files
        handoff_key = HANDOFF + piece["id"]
        lane = self._clock_state(db, piece["id"])["lane"]
        previous_handoff = _record(db, handoff_key) or {}
        # A send-back opens a new entry. It must occupy the lane even if a
        # previous round froze the same commit in the same millisecond.
        # Freezing a blocked Build piece replaces its temporary blocked handoff
        # with the permanent freeze handoff for this Build entry.
        handoff = (entry["stage_id"] == "build" and lane is not None
                   and ((previous_handoff.get("entry"), previous_handoff.get("lane")) != (entry["seq"], lane)
                        or previous_handoff.get("reason") == "blocked"))
        audit_source = _record(db, AUDIT_FREEZE + piece["id"])
        refrozen_build = (entry["stage_id"] == "build" and audit_source is not None
                          and audit_source["entry"] != entry["seq"])
        if same_source and old["judged"] == judged and not handoff and not refrozen_build:
            return {"changed": False, "piece_id": piece["id"], "freeze": old, "piece_revision": piece["version"]}, []
        stages = [s for s in self._stages(db, workspace["id"]) if s["scope"] == "piece"]
        if old is not None and not same_source and stages and entry["stage_id"] == stages[-1]["stage_id"]:
            raise Refusal("PIECE_APPROVED", "Return this approved piece to review before changing its frozen source")
        version = piece["version"] + 1
        now = _now_ms()
        db.execute("UPDATE pipeline_pieces SET version=? WHERE id=?", (version, piece["id"]))
        db.execute("INSERT INTO pipeline_piece_freezes(piece_id,piece_revision,base_commit,head_commit,files,judged,by_actor,ms) "
                   "VALUES (?,?,?,?,?,?,?,?)", (piece["id"], version, args["base_commit"], args["head_commit"], _json(files),
                    int(judged), actor, now))
        if entry["stage_id"] == "build":
            _save(db, AUDIT_FREEZE + piece["id"], {"entry": entry["seq"], "revision": version})
        if entry["stage_id"] in ("build", "review"):
            self._hold_audit_freeze(db, workspace["id"], piece["id"], version)
        if handoff:
            _save(db, handoff_key, {"entry": entry["seq"], "at_ms": now, "lane": lane})
            self._clear_return_offer(db, lane, piece["id"])
            offer_key = HANDOFF_OFFER + lane
            pending = _record(db, offer_key) or {}
            pending[workspace["id"]] = {"piece": piece["id"], "entry": entry["seq"], "at_ms": now}
            _save(db, offer_key, pending)
        pipeline_version = self._bump(db, workspace["id"], piece["id"])
        return {"changed": True, "piece_id": piece["id"], "freeze": self._piece_freeze(db, piece["id"]),
                "piece_revision": version,
                "pipeline_revision": pipeline_version}, []
