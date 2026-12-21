from __future__ import annotations

"""An outcome owner's narrow grant to answer a single proposed move."""

import json
import re

from . import delegation, delivery, reply_passages
from .contract import Refusal, _identifier
from .message_edit import current_words, is_held, revision
from .removal import value as removal_value


# Only the opening question can authorize a move. Preserve raw offsets for
# quoting, excluding the optional address, Markdown emphasis and explanation.
_MOVE = (
    r"\s*(?:@(?P<mention>[^\s,:]+)[,:]?\s+)?(?P<bold>\*\*)?"
    r"(?P<proposal>(?:(?:shall|can|may|should|could) (?:I|we|you) |please )?"
    r"move (?:item )?#?(?P<number>[1-9][0-9]{0,17}) to (?P<section>%s)"
    r"(?:[?.]|(?=\*\*|\r?\n|\Z)))(?(bold)\*\*)(?=\s|\Z)")


def _proposal(body, start, actor, words):
    aliases = {name.casefold() for pair in words.items() for name in pair}
    sections = "|".join(map(re.escape, sorted(aliases, key=len, reverse=True)))
    match = re.compile(_MOVE % sections, re.IGNORECASE).match(body, start)
    if not match or match["mention"] not in (None, actor):
        return None
    destination = match["section"].casefold()
    targets = [key for key, word in words.items() if destination in (key, word.casefold())]
    if len(targets) != 1:
        return None
    # An explanation may follow, but never a second proposal or an alternative.
    rest = body[match.end():].casefold()
    if re.search(r"\?|\b(?:or|instead|move|moves|moving|drop|also)\b|\b\d+\s+to\b", rest):
        return None
    for name in aliases - {targets[0], words[targets[0]].casefold()}:
        if re.search(r"(?<!\w)" + re.escape(name) + r"(?!\w)", rest):
            return None
    return int(match["number"]), targets[0], match.span("proposal")


def _member(db, workspace, actor):
    return db.execute("SELECT 1 FROM workspace_members m JOIN actors a ON a.id=m.actor_id "
                      "WHERE m.workspace_id=? AND m.actor_id=? AND a.enabled=1", (workspace, actor)).fetchone() is not None


def current_grant(db, workspace):
    # Look only among outcome settings (number IS NULL) via item_events.
    # A clear is a real record. Never search past it for a former grant.
    event = db.execute(
        "SELECT seq,by,payload FROM pipeline_events INDEXED BY item_events WHERE workspace_id=? AND number IS NULL "
        "AND kind='configured' AND json_type(payload,'$.move_approver') IS NOT NULL ORDER BY seq DESC LIMIT 1",
        (workspace["id"],)).fetchone()
    if event is None or event["by"] != workspace["owner_id"]:
        return None
    grant = json.loads(event["payload"])["move_approver"]
    if grant and _member(db, workspace["id"], grant["approver_id"]):
        return dict(grant, event=event["seq"])
    return None


class MoveApprovals:
    def _command_pipeline_move_approver(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"workspace_id"} or "approver_id" not in args
                or set(args) - {"approver_id", "approval_message_id"}):
            raise Refusal("INVALID_ARGUMENT", "Name one outcome and one move approver, or clear the grant")
        workspace = self._steerer(db, actor, target["workspace_id"], coordinator=False)
        pipeline = self._pipeline_row(db, workspace["id"])
        approver, citation = args["approver_id"], args.get("approval_message_id")
        if pipeline is None or (approver is not None and not pipeline["enabled"]):
            raise Refusal("PIPELINE_OFF", "This outcome's pipeline is off")
        self._check_revision(envelope, "pipeline_revision", pipeline["version"])
        grant = None
        if approver is not None:
            _identifier(approver, "approver_id")
            if approver == actor or not _member(db, workspace["id"], approver):
                raise Refusal("INVALID_ARGUMENT", "Choose another current member of this outcome")
            grant = {"approver_id": approver, "approval_message_id": citation}
        if citation is not None:
            message = self._message_access(db, actor, citation)
            if (grant is None or message["author_id"] != actor or message["private_to"] is not None
                    or removal_value(db, citation) or is_held(db, citation, delivery._now_ms())
                    or not db.execute("SELECT 1 FROM messages m JOIN topics t ON t.id=m.topic_id "
                                      "WHERE m.id=? AND m.writer_id IS NULL AND t.workspace_id=?",
                                      (citation, workspace["id"])).fetchone()):
                raise Refusal("INVALID_ARGUMENT", "Cite the owner's public approval in this outcome when granting")
        event = self._event(db, workspace["id"], None, "configured", actor, {"move_approver": grant})
        version = self._bump(db, workspace["id"], "configured")
        return dict(workspace_id=workspace["id"], event=event, approver_id=approver, pipeline_revision=version), [
            {"kind": "pipeline", "id": workspace["id"], "version": version}]

    def _move_approver_view(self, db, actor, workspace):
        grant = current_grant(db, workspace)
        if grant:
            grant["approval"] = self._because_view(db, actor, grant.pop("approval_message_id"))
        return grant

    def _move_ask(self, db, actor, ask_id):
        """Recompute the exact scope both when answering and when moving."""
        from .pipeline import SECTION_WORDS
        ask = db.execute(
            "SELECT w.id,w.owner_id,p.section_words,m.author_id,m.addressees,m.sent_ms "
            "FROM messages m JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
            "JOIN pipelines p ON p.workspace_id=w.id AND p.enabled=1 WHERE m.id=? AND m.intent='ask' AND m.go_ahead=1 "
            "AND m.private_to IS NULL AND m.writer_id IS NULL AND m.author_id<>? AND w.owner_id<>?",
            (ask_id, actor, actor)).fetchone()
        if ask is None or actor not in json.loads(ask["addressees"]):
            return None
        grant = current_grant(db, ask)
        if (not grant or grant["approver_id"] != actor or removal_value(db, ask_id)
                or is_held(db, ask_id, delivery._now_ms()) or self._withdrawal_value(db, ask_id)
                or self._question_closed(db, ask_id)
                or (ask["author_id"] != ask["owner_id"] and not _member(db, ask["id"], ask["author_id"]))):
            return None
        body, rev, _ = current_words(db, ask_id, plain=True)
        basis = reply_passages.read(db, ask_id)
        start = len(reply_passages.prefix(basis)) if basis else 0
        words = dict(SECTION_WORDS, **json.loads(ask["section_words"] or "{}"))
        words["dropped"] = "Dropped"
        proposal = _proposal(body, start, actor, words)
        if not proposal:
            return None
        number, section, (start, end) = proposal
        placed = self._placement(db, ask["id"], number)
        if (placed is None or placed["by"] != ask["owner_id"]
                or ask["sent_ms"] is None or ask["sent_ms"] <= placed["ms"]):
            return None
        scope = dict(workspace_id=ask["id"], number=number, section=section, placement=placed["seq"],
                     grant=grant["event"], ask_revision=rev)
        passage = dict(source=dict(kind="message", id=ask_id, revision=rev), start=start, end=end)
        return scope, passage, grant

    def _approved_move(self, db, actor, workspace, number, section, placed, message):
        """A typed yes cannot substitute for the current recorded decision."""
        author = message["author_id"]
        if (actor == author or delegation.writer_for(actor) == author or message["private_to"] is not None
                or is_held(db, message["id"], delivery._now_ms())):
            return None
        receipt = db.execute(
            "SELECT m.reply_to,o.outcome FROM messages m JOIN operations o ON o.actor_id=m.author_id AND o.id=m.operation_id "
            "JOIN messages q ON q.id=m.reply_to AND q.topic_id=m.topic_id "
            "WHERE m.id=? AND m.writer_id IS NULL AND o.kind='message.answer' AND " + revision() + "=1",
            (message["id"],)).fetchone()
        if not receipt:
            return None
        result = json.loads(receipt["outcome"])["result"]
        decision = self._reaction_row(db, author, receipt["reply_to"], "answer")
        if (result.get("reply_id") != message["id"] or result["answer"] != "yes" or not decision
                or decision["value"] != "yes" or decision["revision"] != result["answer_revision"]):
            return None
        proposal = self._move_ask(db, author, receipt["reply_to"])
        if not proposal:
            return None
        scope, _, grant = proposal
        if (scope != result.get("move_approval") or scope["workspace_id"] != workspace["id"]
                or scope["placement"] != placed["seq"] or scope["number"] != number or scope["section"] != section):
            return None
        return dict(because_author_id=author, because_grant_seq=grant["event"],
                    because_approval_message_id=grant["approval_message_id"])
