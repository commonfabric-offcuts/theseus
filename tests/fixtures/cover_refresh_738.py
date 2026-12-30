"""Private source controls and one message-backed, pre-829 cover request."""
from aim_next import Store
from aim_next.delivery import _now_ms


# Replace only the prefix. Leave the revision fence and the class branches intact.
GLYPH = b"if (!header) control.className = isCover ? 'cover-refresh-glyph'"
MUTATIONS = {
    "reader-tab-boundary": (b"if (target.closest?.('#reader-cover')) {", b"if (false) {"),
    "reader-source-entry": (b"if (event.shiftKey && target === this.sourceBody) {", b"if (false) {"),
    "lost-pending": (b"const pending = refresh?.state === 'pending'",
                     b"const pending = target.type !== 'cover' && refresh?.state === 'pending'"),
    "visible-text": (b"const statusText = inWindow && error ? `Couldn't ask for an update: ${error}` : error;",
                     b"const statusText = error || (pending ? 'Awaiting new cover' : 'Requesting update');"),
    "keyboard-target": (GLYPH, b"if (legacy && isCover) control.tabIndex = -1; " + GLYPH),
    "small-target": (GLYPH, b"if (isCover && !header) control.style.cssText='width:1px;min-height:1px;height:1px;padding:0'; " + GLYPH),
}


class _LegacyCover(Store):
    """Seed the old message and act atomically. The HTTP server still uses ordinary Store."""
    def _send_refresh(self, db, actor, operation_id, plan):
        message = plan.message
        assert plan.kind == "cover_refresh" and not plan.first_cover and message["private_to"] is None
        body = ("Please rewrite this dossier's cover from its latest facts. "
                "Read the whole dossier and its current cover, retain source attribution, waits and defaults, "
                "payload kind/link and the owner's Done record. Use aim-next cover %s --expected N with the "
                "current cover revision. This refresh observed revision %d; only a changed agent cover write "
                "completes it, not a reply or acknowledgement." % (message["id"], plan.current))
        writing = self._writing({"body": body, "addressees": [plan.recipient], "reply_to": message["id"],
                                 "intent": "ask", "whisper": False})
        posted, affected = self._publish(db, actor, operation_id, message["topic_id"], writing)
        value = {"state": "pending", "operation_id": operation_id, "by": actor, "observed_revision": plan.current,
                 "recipient": plan.recipient, "request_message_id": posted["message_id"],
                 "at_ms": _now_ms(), "completed_revision": None}
        version = self._record_act(db, plan.kind, message, "", actor, value, plan.next_revision)
        result = {"message_id": message["id"], "topic_id": message["topic_id"], "refresh": value,
                  "refresh_revision": plan.next_revision, "coalesced": False}
        return result, affected + [{"kind": "acts", "id": message["topic_id"], "version": version}]


def seed_legacy(path, instance, binding, actor, request):
    store = _LegacyCover(path, instance, expected_binding=dict(binding))
    target = {"message_id": request["message_id"]}
    cover = store.view(actor, "dossier_cover", target)
    assert cover["root_id"] == target["message_id"] and not cover["refresh"]
    authority = {key: binding[key] for key in ("authority_id", "authority_epoch")}
    return store.command(actor, {"v": 1, "instance_id": instance, "kind": "stack.cover_refresh",
                                 "operation_id": request["operation_id"], "target": target, "args": {},
                                 "expected": {"cover_revision": cover["cover_revision"], "authority": authority}})
