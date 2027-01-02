from __future__ import annotations

"""A dossier's cover as values (item 624, docs/dossier-covers.md): what a write may say, what is stored, how Done is
read from the owner's record, and what each reader is shown. No effects: covers.py records the acts.

A cover is the newest `cover` act on a dossier's first message (message_acts, owner ''), so it keeps every revision
and is fenced like any other act. Each field can be set or cleared on its own:

- `stands`: lines of where things stand (item 769);
- `waiting`: what waits on the outcome's owner, each with the default that holds if they say nothing;
- `actions`: ordered definitions whose open run and history only Core can write.
- `hero`: the message and media IDs of the chosen picture, resolved for each reader.
- `payload`: what the dossier produced, in words, optionally a link and a kind, and the message that delivered it.
- `sections`: optional Markdown for Why, What, How, When, Who, Where, Settled and Log, shown in that order.

Done is never written by anyone. It is read from the owner's record whenever a cover is written or the owner gives or
takes back a 👍 on the payload's message: their 👍 on it, or a reply of theirs to it that the cover's writer names as
the word that made it done (`done_by`). No reply counts unless it is named, and none is read for what its words mean:
a named reply counts because it is the owner's own reply to that message. Until then the cover's payload is proposed.
"""

import json
import re
from contextlib import closing

from . import action_schedules, delivery, snoozes
from .choice_context import choice_context
from .contract import READABLE, Refusal, _identifier
from .health import HEALTH_ACTOR
from .message_edit import edited, revision, withheld
from .outside_agents import PREFIX as OUTSIDE_PREFIX
from .removal import ACTIVE
from .whispers import VISIBLE

# What an empty cover stands at: the act's value before anyone wrote one, and after every field is cleared.
EMPTY_COVER = {"stands": None, "waiting": [], "payload": None}
FIELDS = ("stands", "waiting", "actions", "payload", "sections", "nature", "chart_asks", "hero_from")
COVER_SECTIONS = ("why", "what", "how", "when", "who", "where", "settled", "log")
COVER_KIND_GUIDANCE = {
    "Question": "Find an answer or gather facts.",
    "Decision": "Choose between options.",
    "Build": "Make something new.",
    "Fix": "Correct something that exists.",
    "Check": "Verify a claim or behavior.",
    "Design": "Work out how something should look or work.",
    "Release": "Ship a change and record the result.",
    "Hand-off": "Pass work and its context to someone else.",
    "Tracking": "Follow an ongoing activity and its next step.",
}
COVER_NATURES = tuple(COVER_KIND_GUIDANCE)
_DISPLAY_COVER_NATURES = {kind.casefold(): kind for kind in COVER_NATURES}
_DISPLAY_COVER_NATURES.update(feature="Build", research="Question")
STANDS_CHARS = 32000
WAIT_CHARS = 300
DEFAULT_CHARS = 200
PAYLOAD_CHARS = 500
LINK_CHARS = 2000
WAITS = 4
ACTIONS = 4
ACTION_TEXT_CHARS = 80
ACTION_WARNING_CHARS = 200
# What a payload is, when its writer says: a closed set the page names in words.
PAYLOAD_KINDS = ("answer", "decision", "preview", "page", "release")
DONE_REFUSED = ("Done is the owner's to give: their 👍 on the payload's message, or their own reply to it, named as done_by. "
                "A cover's writer proposes the payload; nothing was changed")


def _line(value, name, limit, required=True, keep_lines=False):
    """Fold whitespace to spaces, optionally retaining LF boundaries. Empty is None unless required."""
    if value is None and not required:
        return None
    if not isinstance(value, str):
        raise Refusal("INVALID_ARGUMENT", "%s is words" % name)
    # Standing words and section text keep LF boundaries.
    # CRLF becomes LF as CR is folded with whitespace within each line.
    folded = ("\n".join(" ".join(line.split()) for line in value.split("\n")).strip()
              if keep_lines else " ".join(value.split()))
    if not folded:
        if required:
            raise Refusal("INVALID_ARGUMENT", "%s says something" % name)
        return None
    if len(folded) > limit:
        raise Refusal("INVALID_ARGUMENT", "%s is at most %d characters" % (name, limit))
    return folded


def cover_nature(value):
    if value not in COVER_NATURES:
        raise Refusal("INVALID_ARGUMENT", "A card needs one of these kinds: " + ", ".join(COVER_NATURES))
    return value


def display_cover_nature(value):
    return _DISPLAY_COVER_NATURES.get(value.strip().casefold()) if isinstance(value, str) else None


def _link(value):
    if value is None:
        return None
    if (not isinstance(value, str) or not value.startswith(("https://", "http://", "?", "/?", "m-", "t-", "n-")) or len(value) > LINK_CHARS
            or any(c.isspace() or ord(c) < 32 for c in value)):
        raise Refusal("INVALID_ARGUMENT", "A payload's link is a Theseus target or an HTTP(S) address of at most %d characters" % LINK_CHARS)
    return value


def _waiting(value):
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > WAITS:
        raise Refusal("INVALID_ARGUMENT", "waiting is a list of at most %d things that wait on the owner" % WAITS)
    waits = []
    for each in value:
        if not isinstance(each, dict) or not {"text", "default"} <= set(each) <= {"text", "default", "message_id"}:
            raise Refusal("INVALID_ARGUMENT", "Each thing waiting names its text and its default: what holds if the owner says nothing")
        wait = {"text": _line(each["text"], "What waits", WAIT_CHARS), "default": _line(each["default"], "Its default", DEFAULT_CHARS)}
        if "message_id" in each:
            wait["message_id"] = None if each["message_id"] is None else _identifier(each["message_id"], "message_id")
        waits.append(wait)
    return waits


def _action_line(value, name, limit):
    if isinstance(value, str) and (len(value) > limit or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", value)):
        raise Refusal("INVALID_ARGUMENT", "%s takes one line of at most %d characters" % (name, limit))
    return _line(value, name, limit)


def _actions(value):
    """Only writer-supplied definitions. Retained state comes from the fenced cover."""
    if not isinstance(value, list) or len(value) > ACTIONS:
        raise Refusal("INVALID_ARGUMENT", "actions is a list of at most %d definitions" % ACTIONS)
    actions, ids = [], set()
    for entry in value:
        if isinstance(entry, dict) and ("open" in entry or "runs" in entry):
            raise Refusal("INVALID_ARGUMENT", "Only Core records open and runs on a cover action")
        if not isinstance(entry, dict) or not {"id", "text", "owner"} <= set(entry) <= {"id", "text", "owner", "risky"}:
            raise Refusal("INVALID_ARGUMENT", "A cover action needs id, text, owner and optionally a risky warning")
        key = entry["id"]
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", key) or key in ids:
            raise Refusal("INVALID_ARGUMENT", "Each action ID must be unique and start with a letter or digit. "
                          "Use up to 64 ASCII letters, digits, dots, hyphens or underscores.")
        ids.add(key)
        action = {"id": key, "text": _action_line(entry["text"], "Action text", ACTION_TEXT_CHARS),
                  "owner": _identifier(entry["owner"], "action owner")}
        if "risky" in entry:
            action["risky"] = _action_line(entry["risky"], "Action warning", ACTION_WARNING_CHARS)
        actions.append(action)
    return actions


def action_definition(action):
    """Only these authored fields count towards cover refresh."""
    return {key: action[key] for key in ("id", "text", "owner", "risky") if key in action}


def shown_action(action):
    return dict(action_definition(action), open=action.get("open"), runs=action.get("runs", []))


def cover_actions(db, definitions, previous):
    """Check the new owners and carry forward only the run state for each retained ID."""
    by_id = {action["id"]: action for action in previous}
    actions = []
    for definition in definitions:
        if not db.execute("SELECT 1 FROM actors WHERE id=? AND kind='agent' AND enabled=1",
                          (definition["owner"],)).fetchone():
            raise Refusal("INVALID_ARGUMENT", "Each cover action needs an enabled agent as owner")
        old = by_id.get(definition["id"], {})
        action = dict(definition, open=old.get("open"), runs=old.get("runs", []))
        if old.get("superseded"):
            action["superseded"] = old["superseded"]
            if old.get("superseded_runs"):
                action["superseded_runs"] = old["superseded_runs"]
        actions.append(action)
    return actions


def _payload(value):
    """The payload as written: its words, its message, its link and kind or None, and done_by, the owner's reply its
    writer names as the word that made it done, or None. Core checks done_by and adds the message's sequence and Done."""
    if value is None:
        return None
    if not isinstance(value, dict):
        raise Refusal("INVALID_ARGUMENT", "A payload names its text and the message that delivered it")
    if "done" in value:
        raise Refusal("DONE_BY_OWNER", DONE_REFUSED)
    if not {"text", "message_id"} <= set(value) <= {"text", "message_id", "link", "kind", "done_by"}:
        raise Refusal("INVALID_ARGUMENT", "A payload names its text and the message that delivered it, and may name a link, a kind "
                      "and the owner's reply that made it done (done_by)")
    kind = value.get("kind")
    if kind is not None and kind not in PAYLOAD_KINDS:
        raise Refusal("INVALID_ARGUMENT", "A payload's kind is one of %s" % ", ".join(PAYLOAD_KINDS))
    done_by = value.get("done_by")
    return {"text": _line(value["text"], "The payload", PAYLOAD_CHARS), "message_id": _identifier(value["message_id"], "message_id"),
            "link": _link(value.get("link")), "kind": kind, "done_by": None if done_by is None else _identifier(done_by, "done_by")}


def written(args):
    """The fields a write sets, validated: {field: value}, each present field set (None or [] clears it). Done is
    refused wherever it is named, and a write names at least one field."""
    if not isinstance(args, dict) or not args:
        raise Refusal("INVALID_ARGUMENT", "A cover write sets its nature or sets or clears stands, waiting, actions, hero, payload or sections")
    if "done" in args:
        raise Refusal("DONE_BY_OWNER", DONE_REFUSED)
    if set(args) - set(FIELDS):
        raise Refusal("INVALID_ARGUMENT", "A cover holds nature, stands, waiting, actions, hero, payload and sections")
    fields = {}
    if "nature" in args:
        fields["nature"] = cover_nature(args["nature"])
    if "stands" in args:
        fields["stands"] = _line(args["stands"], "Where it stands", STANDS_CHARS, required=False, keep_lines=True)
    if "chart_asks" in args:
        if not fields.get("stands"):
            raise Refusal("INVALID_ARGUMENT", "Chart Ask references accompany a chart cover")
        refs = args["chart_asks"]
        if not isinstance(refs, list) or len(refs) > STANDS_CHARS // 40:
            raise Refusal("INVALID_ARGUMENT", "Too many chart Ask references")
        asks = {}
        for ref in refs:
            if (not isinstance(ref, dict) or set(ref) != {"number", "actor_id", "message_id"}
                    or type(ref["number"]) is not int or not 0 < ref["number"] < 2**53):
                raise Refusal("INVALID_ARGUMENT", "A chart Ask names an item, recipient and message")
            key = (ref["number"], _identifier(ref["actor_id"], "actor_id"))
            asks[key] = dict(ref, message_id=_identifier(ref["message_id"], "message_id"))
        fields["chart_asks"] = [asks[key] for key in sorted(asks)]
        if len(json.dumps(fields["chart_asks"])) > STANDS_CHARS:
            raise Refusal("INVALID_ARGUMENT", "Too many chart Ask references")
    if "waiting" in args:
        fields["waiting"] = _waiting(args["waiting"])
    if "actions" in args:
        fields["actions"] = _actions(args["actions"])
    if "hero_from" in args:
        source = args["hero_from"]
        fields["hero_from"] = None if source is None else _identifier(source, "hero_from")
    if "payload" in args:
        fields["payload"] = _payload(args["payload"])
    if "sections" in args:
        sections = args["sections"]
        if not isinstance(sections, dict) or not sections or set(sections) - set(COVER_SECTIONS):
            raise Refusal("INVALID_ARGUMENT", "Cover sections are Why, What, How, When, Who, Where, Settled and Log")
        fields["sections"] = {key: _section_markdown(key, text) for key, text in sections.items()}
    return fields


def _section_markdown(key, value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise Refusal("INVALID_ARGUMENT", "%s is Markdown text" % key.title())
    # Keep indentation and trailing spaces. Both can change Markdown rendering.
    text = value.replace("\r\n", "\n").replace("\r", "\n")
    if len(text) > STANDS_CHARS:
        raise Refusal("INVALID_ARGUMENT", "%s is at most %d characters" % (key.title(), STANDS_CHARS))
    return text if text.strip() else None


def stored_value(raw):
    """A stored cover act with the original fields and any optional fields."""
    value = dict(EMPTY_COVER, waiting=[])
    if raw:
        value.update(json.loads(raw) if isinstance(raw, str) else raw)
    value.pop("revision_entry", None)
    return value


def section_written_times(db, message_id, value):
    """Known authored writes, including text changes in a bounded window of older acts."""
    if "section_written_ms" in value:
        return dict(value["section_written_ms"])
    missing = set(value.get("sections", {}))
    if not missing:
        return {}
    times = {}
    # One extra row supplies the preceding words for the oldest inspected act.
    with closing(db.execute(
        "SELECT revision,actor_id,at_ms,json_extract(value,'$.sections') AS sections "
        "FROM message_acts WHERE message_id=? AND kind='cover' AND owner='' "
        "ORDER BY revision DESC LIMIT 41", (message_id,),
    )) as rows:
        previous = None
        for row in rows:
            sections = json.loads(row["sections"] or "{}")
            if previous is not None:
                newer, newer_sections = previous
                if newer["actor_id"] != HEALTH_ACTOR:
                    for key in tuple(missing):
                        if newer_sections.get(key) != sections.get(key):
                            if key in newer_sections:
                                times[key] = newer["at_ms"]
                            missing.remove(key)
            if not missing:
                break
            previous = row, sections
            if row["revision"] == 1 and row["actor_id"] != HEALTH_ACTOR:
                times.update((key, row["at_ms"]) for key in missing if key in sections)
    return times


def changed_cover_fields(before, after):
    """Names of fields that differ after normalization, including individual sections."""
    changed = [key for key in ("stands", "waiting", "payload") if before.get(key, EMPTY_COVER[key]) != after.get(key, EMPTY_COVER[key])]
    if before.get("actions") != after.get("actions"):
        changed.append("actions")
    if before.get("hero") != after.get("hero"):
        changed.append("hero")
    if "stands" not in changed and before.get("chart_asks") != after.get("chart_asks"):
        changed.append("stands")
    old_birth, new_birth = before.get("birth", {}), after.get("birth", {})
    changed.extend(key for key in ("nature", "done_when") if old_birth.get(key) != new_birth.get(key))
    old_sections, new_sections = before.get("sections", {}), after.get("sections", {})
    changed.extend("section." + key for key in COVER_SECTIONS if old_sections.get(key) != new_sections.get(key))
    return changed


def has_cover_words(value):
    return bool(value["stands"] or value["waiting"] or value["payload"] or value.get("hero") or value.get("sections")
                or value.get("actions"))


def owners_word(db, owner, message_id, done_by):
    """The owner's reply done_by names, when it is their own message in reply to message_id (on the record or a
    whisper they wrote: a person's whisper counts as their Tell), or None. What it says is never read."""
    if done_by is None:
        return None
    return db.execute("SELECT id,seq,sent_ms FROM messages WHERE id=? AND reply_to=? AND author_id=?", (done_by, message_id, owner)).fetchone()


def done_of(db, owner, message_id, done_by=None):
    """Done as the owner's record gives it for the payload delivered by message_id, or None: the earlier of their 👍
    on it (a thumb given and not taken back) and their reply to it that the cover names as done_by. No other reply
    counts, whatever it says."""
    found = []
    thumb = db.execute("SELECT revision,at_ms FROM message_reactions WHERE actor_id=? AND message_id=? AND kind='thumb'",
                       (owner, message_id)).fetchone()
    if thumb is not None and thumb["revision"] % 2 == 1:
        found.append((thumb["at_ms"], 0, {"how": "thumb", "by": owner, "at_ms": thumb["at_ms"]}))
    word = owners_word(db, owner, message_id, done_by)
    if word is not None:
        found.append((word["sent_ms"] or 0, 1, {"how": "word", "by": owner, "at_ms": word["sent_ms"], "message_id": word["id"], "seq": word["seq"]}))
    return min(found, key=lambda each: each[:2])[2] if found else None


def cover_wait_open(db, wait, owner=None):
    from .stale_asks import closure_key

    if wait.get("ask_id"):
        linked = db.execute("SELECT active FROM ask_cover_links WHERE ask_id=? AND actor_id=?",
                            (wait["ask_id"], wait.get("actor_id"))).fetchone()
        if linked is not None and not linked["active"]:
            return False
    elif wait.get("message_id") and (wait.get("actor_id") or owner):
        from .no_response import cover_closed
        if cover_closed(db, wait["message_id"], wait.get("actor_id") or owner):
            return False
    source = wait.get("ask_id") or wait.get("message_id")
    return not source or db.execute(
        "SELECT 1 FROM question_closures WHERE message_id=? "
        "UNION ALL SELECT 1 FROM message_withdrawals WHERE message_id=? "
        "UNION ALL SELECT 1 FROM metadata WHERE key=? LIMIT 1",
        (source, source, closure_key(source, wait.get("actor_id") or owner))
    ).fetchone() is None


def shown(db, actor, value, by, at_ms, owner, archived=False, *, root, owner_name=None):
    """The cover as actor reads it, or None when every field is clear: its fields, who wrote it last and when, and the
    outcome's owner (whose 👍 or word gives Done). A word given in a whisper actor is outside shows as given, with no
    message to open."""
    from .stale_asks import cover_closures, open_check

    birth = value.get("birth")
    closed_asks = cover_closures(db, actor, root, archived)
    if not closed_asks and not (birth and "reply_id" in birth) and not has_cover_words(value):
        return None
    payload = value["payload"]
    # done_by is what the writer named; a reader is told Done, which carries the word when they can open it.
    if payload is not None:
        payload = {key: item for key, item in payload.items() if key != "done_by"}
    if payload is not None and payload.get("done") and payload["done"].get("message_id"):
        done = payload["done"]
        seen = db.execute("SELECT 1 FROM messages m WHERE m.id=:id AND " + VISIBLE, {"id": done["message_id"], "actor": actor}).fetchone()
        if seen is None:
            payload = dict(payload, done={key: item for key, item in done.items() if key not in ("message_id", "seq")})
    waiting, quote_wait_indices = [], []
    no_responses = {}
    from .no_response import cover_action
    from .ask_choice_views import cover_wait_actions
    indexed = any(each.get("ask_id") or each.get("message_id") for each in value["waiting"])
    is_release = payload is not None and payload.get("kind") == "release"
    if is_release:
        from .source_item_covers import release_payload_shipment
        shipment = release_payload_shipment(db, actor, payload)
        if shipment:
            payload["shipment"] = shipment
    for index, each in enumerate(() if archived else value["waiting"]):
        if is_release and payload_wait(each, payload, root, owner):
            continue
        if not cover_wait_open(db, each, owner):
            if each.get("message_id") and not each.get("ask_id"):
                closing = cover_action(db, actor, each["message_id"], closed_by=each.get("actor_id") or owner)
                if closing:
                    no_responses[closing["reply_id"]] = closing
            continue
        # A reopened wait describes the question, even if an older runtime
        # copied the link's settled choice into a saved cover.
        wait = {key: item for key, item in each.items() if key != "choice"}
        wait.update(cover_wait_actions(db, actor, wait))
        waiting.append(wait)
        if indexed:
            quote_wait_indices.append(index)
    # Only the asked person gets the answer fence. Check the recorded recipients
    # and visibility rather than trusting cover text.
    human = db.execute("SELECT kind FROM actors WHERE id=?", (actor,)).fetchone()[0] == "human"
    if human and actor == owner and not archived and payload and not is_release and not payload.get("done") and payload.get("message_id"):
        context = choice_context(db, actor, payload["message_id"])
        if context is not None:
            payload["choice_context"] = context
    for wait in waiting:
        outside_owner = None
        # Both recorded sources are reader-scoped. A hidden first source can
        # fall through to the visible Ask; neither identifier leaks in a link.
        for key in ("message_id", "ask_id"):
            if not wait.get(key):
                continue
            source = db.execute(
                "SELECT m.seq,m.author_id,m.sent_ms,m.go_ahead,m.intent,m.private_to,a.kind AS author_kind," + edited() +
                " AS edited_ms,json_extract(external.value,'$.owner_label') AS outside_owner"
                " FROM messages m JOIN actors a ON a.id=m.author_id"
                " LEFT JOIN metadata external ON external.key=:outside_prefix||m.author_id WHERE m.id=:id AND " + VISIBLE,
                {"id": wait[key], "actor": actor, "outside_prefix": OUTSIDE_PREFIX}).fetchone()
            if source is None:
                del wait[key]
            elif (wait.get("actor_id") or owner) == actor:
                wait.update(source_seq=source["seq"], author_id=source["author_id"], sent_ms=source["sent_ms"])
                outside_owner = source["outside_owner"]
                if key == "ask_id" and wait.get("actor_id") == actor:
                    wait["ask_seq"] = source["seq"]
            if (key == "ask_id" and source is not None and source["intent"] == "ask"
                    and source["private_to"] is None and source["author_kind"] == "agent"):
                who = wait.get("actor_id") or owner
                check = open_check(db, wait[key], source["author_id"], who,
                                   human and who == actor and not withheld(wait[key]))
                if check:
                    wait["check"] = dict(check, sent_ms=source["sent_ms"], edited_ms=source["edited_ms"])
        if human and actor == (wait.get("actor_id") or owner) and not wait.get("ask_id") and wait.get("message_id"):
            wait.update(cover_action(db, actor, wait["message_id"]))
        if outside_owner is not None:
            wait.update(outside=True, outside_owner=outside_owner)
        if not human or wait.get("actor_id") != actor or not wait.get("ask_id"):
            continue
        context = choice_context(db, actor, wait["ask_id"], ask=True)
        if context is not None:
            wait["ask_context"] = context
        ask = db.execute("SELECT m.addressees," + revision() + " AS message_revision "
                         "FROM messages m WHERE m.id=:id AND m.go_ahead=1 AND " + VISIBLE,
                         {"id": wait["ask_id"], "actor": actor}).fetchone()
        if ask is not None and actor in json.loads(ask["addressees"]):
            wait["go_ahead"] = True
            # The authored cover question retains its original words through an edit.
            if ask["message_revision"] != 1:
                wait["go_ahead_changed"] = True
                continue
            answer = db.execute("SELECT revision FROM message_reactions WHERE message_id=? AND actor_id=? AND kind='answer'",
                                (wait["ask_id"], actor)).fetchone()
            wait["answer_revision"] = answer[0] if answer else 0
    # Only look up a timer after its Ask has passed the reader's visibility check.
    linked = [(wait, (wait.get("actor_id") or owner, wait["ask_id"])) for wait in waiting if wait.get("ask_id")]
    if linked:
        from .scheduled_asks import project
        schedules = project(db, actor, {ask: root for _, (who, ask) in linked if who == actor})
        timers = snoozes.badges(db, [pair for _, pair in linked])
        for wait, pair in linked:
            if pair[0] == actor and pair[1] in schedules:
                wait["scheduled"] = schedules[pair[1]]
            if pair in timers:
                wait["snoozed"] = [{"actor_id": pair[0], "until_ms": timers[pair]}]
    cover = {"stands": value["stands"], "waiting": waiting,
             "payload": dict(payload) if payload is not None else None, "by": by, "at_ms": at_ms, "owner": owner}
    if value.get("actions"):
        actions = [shown_action(action) for action in value["actions"]]
        cover["actions"] = action_schedules.project(db, actor, root, actions, delivery._now_ms())
    if closed_asks:
        cover["closed_asks"] = closed_asks
    if no_responses:
        cover["no_responses"] = list(no_responses.values())
    chart_asks, release_by_workspace = [], {}
    for ref in () if archived else value.get("chart_asks", ()):
        if ref["actor_id"] != actor:
            continue
        from .blocking import ASK_COLUMNS, ask_waits
        from .pipeline import chart_ask_matches_item
        source = db.execute(
            "SELECT " + ASK_COLUMNS + ",t.kind AS topic_kind,t.workspace_id "
            "FROM messages m JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
            "WHERE m.id=:id AND m.intent='ask' AND m.private_to IS NULL AND t.archived=0 AND " + VISIBLE + " AND " + READABLE,
            {"id": ref["message_id"], "actor": actor}).fetchone()
        if source:
            topic = {"id": source["topic_id"], "kind": source["topic_kind"], "workspace_id": source["workspace_id"]}
            if (ask_waits(db, topic, source, actor)
                    and chart_ask_matches_item(db, source["workspace_id"], source["id"], ref["number"], release_by_workspace)):
                chart_asks.append({"number": ref["number"], "topic_id": source["topic_id"], "message_id": ref["message_id"]})
    if chart_asks:
        cover["chart_asks"] = chart_asks
    if payload is not None:
        cover["owner_name"] = owner_name or owner
        done = payload.get("done")
        if done and done["by"] != owner:
            acceptor = db.execute("SELECT name FROM actors WHERE id=?", (done["by"],)).fetchone()
            cover["accepted_by_name"] = acceptor["name"] if acceptor else done["by"]
    if birth:
        cover["birth"] = {key: birth[key] for key in ("nature", "done_when") if key in birth}
    if value.get("sections"):
        sections = value["sections"]
        times = value.get("section_written_ms", {})
        cover["sections"] = [
            dict(key=key, text=sections[key], **({"at_ms": times[key]} if key in times else {}))
            for key in COVER_SECTIONS if key in sections
        ]
    if quote_wait_indices:
        cover["quote_wait_indices"] = quote_wait_indices
    return cover


def payload_wait(wait, payload, root, owner):
    """A linked Ask and a separate wait still need their own answer."""
    return ((wait.get("actor_id") or owner) == owner and not wait.get("ask_id")
            and (wait.get("message_id") or root) == payload["message_id"])


def item_shipment_payload(payload):
    return payload is not None and payload["kind"] != "release"


def pending_preview(payload):
    return payload is not None and payload["kind"] in ("preview", "page") and not payload.get("done")


def _settled_payload(cover, authored_waits, root, delivery):
    payload, owner = cover["payload"], cover["owner"]
    waiting, indices = [], []
    positions = cover.get("quote_wait_indices", range(len(cover["waiting"])))
    for index, wait in zip(positions, cover["waiting"]):
        if not payload_wait(authored_waits[index], payload, root, owner):
            waiting.append(wait)
            indices.append(index)
    projected = dict(cover, payload=delivery, waiting=waiting)
    if len(waiting) != len(cover["waiting"]):
        projected["quote_wait_indices"] = indices
    return projected


def shown_preview_answer(cover, authored_waits, root, answer):
    delivery = {key: value for key, value in cover["payload"].items() if key != "choice_context"}
    delivery["done"] = answer
    return _settled_payload(cover, authored_waits, root, delivery)


def shown_item_shipment(cover, authored_waits, root, shipment):
    delivery = {key: value for key, value in cover["payload"].items() if key != "choice_context"}
    if delivery.get("done"):
        delivery["shipment"] = shipment
    else:
        delivery["done"] = shipment
    return _settled_payload(cover, authored_waits, root, delivery)


def cover_pictures(db, actor, ids):
    """Only verified, available pictures, in attachment order. A held edit cannot supply a new hero."""
    from .file_tags import FILE_AVAILABLE, FILE_CARRIER_UNHELD
    from .media import INLINE_TYPES
    from . import image_dimensions

    if not ids:
        return
    for row in db.execute(
        "SELECT m.id,a.value,d.value AS dimensions FROM json_each(:ids) p CROSS JOIN messages m ON m.id=p.value "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id "
        "CROSS JOIN json_each(m.attachments) a JOIN media_intents i ON i.id=json_extract(a.value,'$.id') "
        "LEFT JOIN metadata d ON d.key=:prefix||i.sha256||':'||i.id "
        "WHERE i.inline=1 AND i.content_type IN (SELECT value FROM json_each(:types)) AND "
        + READABLE + " AND " + VISIBLE + " AND " + ACTIVE + " AND " + FILE_AVAILABLE +
        " AND " + FILE_CARRIER_UNHELD +
        " AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id) "
        "ORDER BY m.id,a.key",
        dict(ids=json.dumps(ids), actor=actor, types=json.dumps(sorted(INLINE_TYPES)), prefix=image_dimensions.PREFIX),
    ):
        yield row["id"], dict(json.loads(row["value"]), **image_dimensions.fields(row["dimensions"]))


def payload_images(db, actor, covers):
    """Project visible payload source credits and verified image descriptors for the page."""
    from .file_tags import FILE_CARRIER_UNHELD
    payloads = [cover["payload"] for cover in covers if cover and cover.get("payload")]
    ids = sorted({payload["message_id"] for payload in payloads
                  if payload.get("message_id") and not withheld(payload["message_id"])})
    if not ids:
        return
    sources = {row["id"]: row for row in db.execute(
        "SELECT m.id,m.seq,m.author_id,m.sent_ms,json_array_length(m.attachments) AS attachment_count,"
        "(SELECT json_group_array(f.key) FROM json_each(m.attachments) f CROSS JOIN attachment_removals r "
        "ON r.media_id=json_extract(f.value,'$.id')) AS removed_files "
        "FROM json_each(:ids) p CROSS JOIN messages m ON m.id=p.value "
        "JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id WHERE "
        + READABLE + " AND " + VISIBLE + " AND " + ACTIVE + " AND " + FILE_CARRIER_UNHELD +
        " AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id)",
        dict(ids=json.dumps(ids), actor=actor),
    )}
    images = {}
    for message_id, picture in cover_pictures(db, actor, ids):
        images.setdefault(message_id, picture)
    for payload in payloads:
        source = payload.get("message_id")
        if source in sources:
            row = sources[source]
            payload.update(author_id=row["author_id"], sent_ms=row["sent_ms"], source_seq=row["seq"],
                           has_other_attachments=row["attachment_count"] > (source in images))
            if row["removed_files"] != "[]":
                payload["removed_file_indices"] = json.loads(row["removed_files"])
        else:
            payload["has_other_attachments"] = False
        if payload.get("link"):
            from .message_links import _kind
            shared_link = _kind(payload["link"])
            if shared_link:
                payload["shared_link_url"] = shared_link[1]
        if source in images:
            payload["image"] = images[source]
