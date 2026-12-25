from __future__ import annotations

"""Schedule provenance for already selected, readable Ask waits."""

from datetime import datetime
import json
from zoneinfo import ZoneInfo

from .contract import _json
from .knowledge import RECALL_READABLE
from .message_edit import withheld


def project(db, actor, roots):
    """Index receipts by Ask ID. Never interpret prose, author names or choices."""
    if not roots:
        return {}
    from . import action_confirmations, action_schedules, wiki_cadence, wiki_done

    # One keyed lookup per receipt kind, including the missed-run producer.
    # The candidate set contains only open waits from the caller's scope.
    rows = db.execute("""
        SELECT ids.key, m.topic_id, confirm.value, done.value, missed.value
        FROM json_each(:ids) ids
        CROSS JOIN messages m ON m.id=ids.key
        LEFT JOIN metadata confirm ON confirm.key=:confirm||m.id
        LEFT JOIN metadata done ON done.key=:done||m.id
        LEFT JOIN metadata missed ON missed.key='wiki-missed.v1:'||m.id
        WHERE m.intent='ask' AND m.private_to IS NULL
          AND (confirm.key IS NOT NULL OR done.key IS NOT NULL OR missed.key IS NOT NULL)
        """, dict(ids=_json(roots), confirm=action_confirmations.CONFIRM, done=wiki_done.PREFIX))
    result = {}
    for ask, topic, confirm, done, missed in rows:
        if withheld(ask):
            continue
        if confirm:
            stamp = json.loads(confirm)
            root, action = stamp["root"], stamp["action"]
            if root != roots[ask]:
                continue
            state = action_schedules.read_state(db, root, action)
            pending = state.get("confirmation", {})
            if pending.get("ask_id") != ask or pending["set_by"] != actor:
                continue
            kind = state.get("kind", "once")
            timing = {"once": "scheduled once", "after_activity": "after new activity",
                      "every_hours": "recurring"}.get(kind, kind)
            zone = stamp.get("tz") or state.get("tz")
            if zone and kind != "after_activity":
                timing += datetime.fromtimestamp(stamp["slot_ms"] / 1000, ZoneInfo(zone)).strftime(", %-I:%M %p")
            target = dict(topic_id=topic, root_id=root, action_id=action)
            result[ask] = dict(kind="action", source_title=pending["definition"]["text"], source_target=target,
                               what_ran=f"Cover action · {timing} · runs when you say Run", changes_target=target)
            continue

        receipt = json.loads(missed or done)
        if not missed and not receipt.get("scheduled"):
            continue
        wiki_id = receipt["wiki_id"]
        wiki = db.execute(
            "SELECT k.name,k.mode,k.cadence,k.keeper_id FROM knowledge_wikis k "
            "CROSS JOIN workspaces w ON w.id=k.workspace_id "
            "WHERE k.id=:wiki AND k.topic_id=:topic AND k.state='current' AND " + RECALL_READABLE,
            dict(wiki=wiki_id, topic=topic, actor=actor)).fetchone()
        if not wiki:
            continue
        target = dict(topic_id=topic, wiki_id=wiki_id)
        cadence = receipt.get("cadence") or wiki_cadence.effective_cadence(wiki)
        label = (cadence.capitalize() if cadence in wiki_cadence.SCHEDULED else "Scheduled") + " refresh"
        if missed:
            schedule = wiki_cadence.read_state(db, wiki_id).get("schedule", {})
            at = datetime.strptime(schedule.get("at", "03:00"), "%H:%M").strftime("%-I:%M %p")
            result[ask] = dict(kind="missed", source_title=wiki["name"], source_target=target,
                               what_ran=f"Missed its {at} run · {label}", changes_target=target)
        else:
            kind = "research" if wiki["mode"] == "learns" else "wiki"
            pages, proposed = receipt["pages"], receipt["proposed"]
            summary = f"{label} · {pages} page" + ("" if pages == 1 else "s")
            if "run_pages" in receipt:
                changed = receipt["run_pages"]
                if len(changed) > 50:
                    summary = f"{label} · 50+ pages changed"
                else:
                    noun = "page" if len(changed) == 1 else "pages"
                    summary = f"{label} · {len(changed)} {noun} changed"
                    new = sum(page["added"] for page in changed)
                    if new:
                        summary += f", {new} new"
            if proposed:
                summary += f" · {proposed} proposed"
            result[ask] = dict(kind=kind, source_title=wiki["name"], source_target=target, what_ran=summary,
                               changes_target=dict(target, run_ask_id=ask, run_ms=receipt["at_ms"]))
    return result
