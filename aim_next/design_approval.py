from __future__ import annotations

"""Read a piece's Design verdict and compare its exact Git product changes."""
import hashlib
import re
import subprocess

from .agent_roles import ROLE_BITS, role_holders
from .contract import Refusal
from .delivery import _now_ms
from .judgment import SHA
from .message_edit import current_words, is_held

DESIGN_APPROVAL = "pipeline_design_approval.v1:"
DIGEST = re.compile(r"[0-9a-f]{64}")
VERDICT = re.compile(
    r"(?:(?:@[\w.-]+\s+)*)(?:\*\*)?"
    r"(?P<decision>Design approved|Design hold|Approved):\s*(?:items?\s+)?"
    r"(?P<items>[1-9][0-9]*(?:,\s*[1-9][0-9]*)*)\s+at\s+`?(?P<head>[0-9a-f]{40})`?"
    r"(?:\s+from\s+`?(?P<base>[0-9a-f]{40})`?)?(?:[.]|$)", re.I)


def _verdict(words, members):
    line = next((line.strip() for line in (words or "").splitlines()
                 if line.strip() and not line.lstrip().startswith(">")), "")
    result = VERDICT.match(line)
    if result is None:
        return None
    if sorted(re.split(r",\s*", result["items"])) != members:
        return None
    return result


def _reviewed_base(db, piece_id, head, before_ms):
    bases = db.execute("SELECT DISTINCT base_commit FROM pipeline_piece_freezes "
                       "WHERE piece_id=? AND head_commit=? AND ms<? LIMIT 2", (piece_id, head, before_ms)).fetchall()
    return bases[0][0] if len(bases) == 1 else None


def design_source(store, db, piece, workspace_id, writer):
    """Read the current verdict from independent Preview holders on this piece."""
    members = sorted(map(str, store._members(db, piece["id"])))
    start = db.execute("SELECT entered_ms,entered_by,writer_id FROM pipeline_stage_entries "
                       "WHERE piece_id=? ORDER BY seq LIMIT 1", (piece["id"],)).fetchone()
    if start is None or not members:
        return None
    clock = store._clock_state(db, piece["id"])
    excluded = {start["entered_by"], start["writer_id"], clock["lane"], writer}
    excluded.update(binding["lane"] for binding in clock["lanes"])
    messages = []
    for reviewer in role_holders(db, workspace_id, "preview"):
        if reviewer in excluded:
            continue
        messages.extend(db.execute(
            "SELECT m.id,m.seq,m.author_id,m.sent_ms FROM messages m INDEXED BY public_actor_writing "
            "WHERE m.topic_id=? AND m.author_id=? AND m.private_to IS NULL AND m.sent_ms>=? "
            "AND (m.intent IS NULL OR m.intent='tell') "
            "AND NOT EXISTS (SELECT 1 FROM message_removals r WHERE r.message_id=m.id AND r.kind='unsent') "
            "ORDER BY m.seq DESC LIMIT 64", (piece["topic_id"], reviewer, start["entered_ms"])))
    now = _now_ms()
    for row in sorted(messages, key=lambda row: row["seq"], reverse=True):
        words, revision, edited_ms = current_words(db, row["id"], plain=True)
        verdict = _verdict(words, members)
        if verdict is None:
            continue
        # Assignment today alone does not give an older message Design authority.
        role = db.execute("SELECT role_mask FROM agent_role_versions WHERE actor_id=? AND recorded_ms<=? "
                          "ORDER BY version DESC LIMIT 1",
                          (row["author_id"], edited_ms or row["sent_ms"])).fetchone()
        if role is None or not role[0] & ROLE_BITS["preview"]:
            continue
        head = verdict["head"].lower()
        base = verdict["base"]
        decision = verdict["decision"].lower()
        source = {"message_id": row["id"], "message_revision": revision, "reviewer": row["author_id"],
                  "head_commit": head}
        if is_held(db, row["id"], now) or decision == "design hold":
            return dict(source, decision="hold", base_commit=base.lower() if base else None)
        if decision == "approved" and not base:
            base = _reviewed_base(db, piece["id"], head, row["sent_ms"])
        if base is None or SHA.fullmatch(base.lower()) is None:
            return None
        return dict(source, decision="approved", base_commit=base.lower())
    return None


def product_diff(repo, base, head):
    """Canonical changes, including binary content and modes, in product paths."""
    def git(*args):
        result = subprocess.run(["git", "--no-replace-objects", "-C", str(repo), *args], capture_output=True)
        if result.returncode:
            raise ValueError("Could not read the Design source from Git")
        return result.stdout

    git("merge-base", "--is-ancestor", base, head)
    # Raw Git records contain complete old/new object IDs and are unaffected by
    # text diff settings. With renames disabled, both paths are classified.
    diff = git("diff", "--raw", "--no-abbrev", "--no-ext-diff", "--no-renames", "--no-relative",
               "--ignore-submodules=none", "-z", base, head, "--")
    parts = diff.rstrip(b"\0").split(b"\0")
    product = bytearray()
    for change, path in zip(parts[::2], parts[1::2]):
        if not path.startswith((b"web/", b"clew/", b"aim_next/", b"docs/")):
            continue
        sections = path.split(b"/")
        # Only top-level check scripts are drivers. Modules in src/ and
        # public/ can also have names starting with "check-".
        if len(sections) == 2 and path.startswith(b"clew/check-") and path.endswith((b".mjs", b".py")):
            continue
        if path.startswith(b"clew/fixtures/") or path in (
                b"clew/README.md", b"clew/read-fixture.py", b"clew/short-reply.py"):
            continue
        if (path == b"web/startup-modules.json.gz" or path.startswith(b"docs/seats/")
                or any(section in (b"tests", b"test", b"__tests__") for section in sections[:-1])
                or b".test." in sections[-1] or sections[-1].startswith(b"test_")):
            continue
        product += change + b"\0" + path + b"\0"
    return bytes(product)


def compare_design(repo, base, head, source):
    if source is None or source["decision"] != "approved":
        return None
    try:
        approved = product_diff(repo, source["base_commit"], source["head_commit"])
        candidate = product_diff(repo, base, head)
    except ValueError:
        return None
    if approved != candidate:
        return None
    digest = hashlib.sha256(candidate).hexdigest()
    return {"source": source, "approved_digest": digest, "candidate_digest": digest}


def design_receipt(comparison, base, head):
    source = comparison["source"]
    same_source = (source["base_commit"], source["head_commit"]) == (base, head)
    return {"status": "approved" if same_source else "carried",
            "source": source, "base_commit": base, "head_commit": head,
            "product_digest": comparison["candidate_digest"]}


def validate_design_comparison(comparison, source):
    if (not isinstance(comparison, dict) or set(comparison) != {"source", "approved_digest", "candidate_digest"}
            or not all(isinstance(comparison[key], str) and DIGEST.fullmatch(comparison[key])
                       for key in ("approved_digest", "candidate_digest"))
            or comparison["approved_digest"] != comparison["candidate_digest"]):
        raise Refusal("INVALID_ARGUMENT", "A Design carry needs matching product digests and the approval source")
    if source is None or source["decision"] != "approved" or comparison["source"] != source:
        raise Refusal("DESIGN_APPROVAL_CHANGED", "Design approval changed while the source was being checked. Read it again.")
