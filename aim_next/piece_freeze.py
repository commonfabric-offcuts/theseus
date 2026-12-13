from __future__ import annotations

"""Append-only, source-bound piece classification (987). Git stays in the binder."""
import json
from pathlib import PurePosixPath

from .contract import Refusal, _json
from .delivery import _now_ms
from .design_approval import DESIGN_APPROVAL, design_receipt, design_source, validate_design_comparison
from .judgment import SHA, guarded, validate_test_sources
from .queue_wake import _record, _save

APPROVED_BUILD_BASE = "pipeline_approved_build_base.v1:"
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
        row = db.execute(
            "SELECT f.*,d.value AS design_approval FROM pipeline_piece_freezes f "
            "LEFT JOIN metadata d ON d.key=?||f.piece_revision "
            "WHERE f.piece_id=? ORDER BY f.seq DESC LIMIT 1",
            (DESIGN_APPROVAL + piece_id + ":", piece_id)).fetchone()
        if row is None:
            return None
        result = {"base_commit": row["base_commit"], "head_commit": row["head_commit"], "files": json.loads(row["files"]),
                  "judged": bool(row["judged"]), "by": row["by_actor"], "at_ms": row["ms"], "piece_revision": row["piece_revision"]}
        if row["design_approval"] is not None:
            result["design_approval"] = json.loads(row["design_approval"])
        return result

    def _record_build_base(self, db, piece_id, base):
        _save(db, APPROVED_BUILD_BASE + piece_id, base)

    def _build_base_view(self, db, workspace, piece_id, current, cache):
        base = _record(db, APPROVED_BUILD_BASE + piece_id)
        if base is None:
            return None
        if not current:
            return dict(base, needs_recheck=[], waiting_for_live=[])
        releases = cache.get("build_base_releases")
        if releases is None:
            releases = cache["build_base_releases"] = self._shipped_numbers(db)
        recheck = [need["number"] for need in base["needs"]
                   if not self._build_base_need_current(db, workspace, piece_id, need, releases, cache)]
        waiting = [need["number"] for need in base["needs"] if need["number"] not in releases]
        return dict(base, needs_recheck=recheck, waiting_for_live=waiting)

    def _build_base_need_current(self, db, workspace, piece_id, need, releases, cache):
        # A stacked prerequisite can itself be stacked. Claims only refer
        # to existing pieces, so follow the saved lineage without recursion.
        pending = [(piece_id, need)]
        seen = set()
        while pending:
            child, edge = pending.pop()
            key = (child, edge["number"], edge["piece_id"], edge["freeze_revision"], edge["wait_entry"])
            if key in seen:
                continue
            seen.add(key)
            shipped = releases.get(edge["number"])
            fences = cache.setdefault("build_base_fences", {})
            if key[1:] not in fences:
                fences[key[1:]] = self._build_base_still_current(db, workspace, edge, shipped)
            if not fences[key[1:]]:
                freeze = self._piece_freeze(db, child) if shipped else None
                if not freeze or not db.execute("SELECT 1 FROM releases WHERE commit_sha=? AND number>=?",
                                                (freeze["base_commit"], shipped["release"])).fetchone():
                    return False
                continue
            if not shipped:
                parent_id = edge["piece_id"]
                parent_base = _record(db, APPROVED_BUILD_BASE + parent_id)
                if parent_base:
                    pending.extend((parent_id, upstream) for upstream in parent_base["needs"])
        return True

    def _build_base_still_current(self, db, workspace, need, shipped):
        parent = self._open_piece_of(db, workspace["id"], need["number"])
        if parent and parent["kind"] == "piece" and parent["id"] == need["piece_id"]:
            source = self._waiting_ordinary_source(db, workspace, parent)
            if source and source["freeze_revision"] == need["freeze_revision"]:
                return True
        freeze = self._piece_freeze(db, need["piece_id"])
        if not freeze or freeze["piece_revision"] != need["freeze_revision"]:
            return False
        original = db.execute("SELECT left_outcome FROM pipeline_stage_entries WHERE seq=? AND piece_id=?",
                              (need["wait_entry"], need["piece_id"])).fetchone()
        if original and original["left_outcome"] == "shipped":
            return shipped is not None
        if not parent or parent["kind"] != "release":
            return False
        if shipped:
            commit = self._release_commit(db, parent)
            if not db.execute("SELECT 1 FROM releases WHERE number=? AND commit_sha=?",
                              (shipped["release"], commit)).fetchone():
                return False
        # The release must carry this exact source. For older combines the
        # claimant's original Wait is the only recorded approval we can use.
        fact = db.execute("SELECT f.payload FROM pipeline_facts f, json_each(f.payload,'$.pieces') source "
                          "WHERE f.workspace_id=? AND f.kind='combine' "
                          "AND json_extract(f.payload,'$.release')=? AND source.value=? ORDER BY f.seq DESC LIMIT 1",
                          (workspace["id"], parent["id"], need["piece_id"])).fetchone()
        if not fact:
            return False
        wait = db.execute("SELECT seq,stage_id,left_outcome FROM pipeline_stage_entries WHERE piece_id=? "
                          "AND seq<(SELECT min(seq) FROM pipeline_stage_entries WHERE piece_id=?) "
                          "ORDER BY seq DESC LIMIT 1", (need["piece_id"], parent["id"])).fetchone()
        if not wait or wait["stage_id"] != "wait" or wait["left_outcome"] != "combined":
            return False
        payload = json.loads(fact["payload"])
        if "approved_build_sources" not in payload:
            return wait["seq"] == need["wait_entry"]
        transfer = payload["approved_build_sources"].get(need["piece_id"])
        return (transfer is not None and transfer["freeze_revision"] == need["freeze_revision"]
                and transfer["wait_entry"] == wait["seq"] >= need["wait_entry"])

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
        if set(args) - {"include_design"} != {"piece_id"} or type(args.get("include_design", False)) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Name the piece whose freeze is read")
        piece, workspace = self._piece(db, actor, args.get("piece_id"))
        result = {"instance_id": self.instance_id, "workspace_id": workspace["id"], "piece_id": piece["id"],
                  "piece_revision": piece["version"], "freeze": self._piece_freeze(db, piece["id"])}
        if args.get("include_design"):
            result["design_source"] = design_source(self, db, piece, workspace["id"], actor)
        return result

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
        if (set(target) != {"piece_id"} or set(args) - {"test_sources", "design_comparison"} != {"base_commit", "head_commit", "files"}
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
        approval = None
        if "design_comparison" in args:
            comparison = args["design_comparison"]
            source = design_source(self, db, piece, workspace["id"], actor)
            validate_design_comparison(comparison, source)
            approval = design_receipt(comparison, args["base_commit"], args["head_commit"])
        approval_key = DESIGN_APPROVAL + piece["id"] + ":"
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
            result = {"changed": False, "piece_id": piece["id"], "freeze": old, "piece_revision": piece["version"]}
            if approval is not None and "design_approval" not in old:
                # A later verdict can attest the existing source without
                # changing its freeze revision or reopening its Audit round.
                _save(db, approval_key + str(old["piece_revision"]), approval)
                result["freeze"] = dict(old, design_approval=approval)
                result["changed"] = True
                result["pipeline_revision"] = self._bump(db, workspace["id"], piece["id"])
            return result, []
        stages = [s for s in self._stages(db, workspace["id"]) if s["scope"] == "piece"]
        if old is not None and not same_source and stages and entry["stage_id"] == stages[-1]["stage_id"]:
            raise Refusal("PIECE_APPROVED", "Return this approved piece to review before changing its frozen source")
        if approval is None and (not same_source or refrozen_build):
            if (old and old.get("design_approval")) or design_source(self, db, piece, workspace["id"], actor):
                raise Refusal("DESIGN_REVIEW_NEEDED", "Get Design approval for this source before freezing it")
        version = piece["version"] + 1
        now = _now_ms()
        db.execute("UPDATE pipeline_pieces SET version=? WHERE id=?", (version, piece["id"]))
        db.execute("INSERT INTO pipeline_piece_freezes(piece_id,piece_revision,base_commit,head_commit,files,judged,by_actor,ms) "
                   "VALUES (?,?,?,?,?,?,?,?)", (piece["id"], version, args["base_commit"], args["head_commit"], _json(files),
                    int(judged), actor, now))
        if approval is not None:
            _save(db, approval_key + str(version), approval)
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
