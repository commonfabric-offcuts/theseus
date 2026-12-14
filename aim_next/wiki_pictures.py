from __future__ import annotations

import json
import re

from .contract import LIMITS, READABLE, Refusal, _identifier, _json, _revision
from .delivery import _now_ms
from .file_tags import FILE_AVAILABLE
from .knowledge import _knowledge_text
from .knowledge_pages import _label, _wiki_date, wiki_record_key
from .media import INLINE_TYPES
from .removal import ACTIVE
from .workspace_links import canonical_url


PICTURE_NOUNS = ("map", "plan", "diagram", "picture")
PICTURE_STATE = """
    SELECT config FROM knowledge_page_views
    WHERE page_id=? AND section='' AND kind='picture'
"""
PICTURE_CARRIER = """
    SELECT i.content_type
    FROM message_file_carriers c
    CROSS JOIN messages m ON m.id=c.message_id AND m.topic_id=c.topic_id
    CROSS JOIN media_intents i ON i.id=c.media_id
    WHERE c.media_id=:media AND c.topic_id=:topic AND c.message_id=:message
      AND m.author_id=:author AND m.private_to IS NULL AND i.inline=1
      AND """ + ACTIVE + " AND " + FILE_AVAILABLE
PICTURE_FILE = PICTURE_CARRIER + """
    AND NOT EXISTS (
        SELECT 1 FROM message_edit_sessions h
        CROSS JOIN actors reader ON reader.id=:actor AND reader.kind='agent'
        WHERE h.message_id=m.id AND h.state='open' AND h.released_ms IS NULL
          AND h.renewed_ms>:hold_since
    )
    AND (EXISTS (
        SELECT 1 FROM topics t CROSS JOIN workspaces w ON w.id=t.workspace_id
        WHERE t.id=c.topic_id AND """ + READABLE + """
    ) OR EXISTS (
        SELECT 1 FROM deliveries d INDEXED BY ordinary_message_delivery
        CROSS JOIN delivery_reasons r ON r.delivery_id=d.id
        WHERE d.message_id=m.id AND d.recipient_id=:actor AND d.answer_id IS NULL AND r.reason='addressed'
    ))
"""
PICTURE_PAGE_PIN = """
    SELECT 1 FROM knowledge_wiki_pages member
    CROSS JOIN knowledge_pages page ON page.id=member.page_id
    CROSS JOIN workspaces workspace ON workspace.id=page.workspace_id
    WHERE member.wiki_id=:wiki AND member.page_id=:target AND page.state='current'
      AND (workspace.owner_id=:actor OR EXISTS (
          SELECT 1 FROM workspace_members
          WHERE workspace_id=workspace.id AND actor_id=:actor
      ))
"""
PICTURE_ROW_PIN = """
    SELECT 1 FROM knowledge_facts INDEXED BY knowledge_page_facts
    WHERE about=:page AND state='current' AND workspace_id=:workspace
      AND section IS :section AND wiki_record_key(subject)=:row
    LIMIT 1
"""
PICTURE_ABOUT_PIN = ("SELECT EXISTS (" + PICTURE_ROW_PIN + ") OR EXISTS (" +
                     PICTURE_ROW_PIN.replace("section IS :section", "section IS NULL") + ")")
PICTURE_APPROVAL_WIKI = """
    SELECT wiki.id FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page
    CROSS JOIN knowledge_wikis wiki ON wiki.id=member.wiki_id
    WHERE member.page_id=? AND wiki.state='current' AND wiki.approve_first=1
    ORDER BY wiki.id LIMIT 1
"""


def _picture_text(value, title, limit):
    text = _knowledge_text(value, title, required=True).strip()
    if len(text) > limit or "\x00" in text:
        raise Refusal("INVALID_ARGUMENT", f"{title} must use at most {limit} characters")
    return text


def _picture_pin(pin):
    if (not isinstance(pin, dict) or not {"number", "x", "y", "target"} <= pin.keys()
            or pin.keys() - {"number", "x", "y", "target", "main"}):
        raise Refusal("INVALID_ARGUMENT", "Give each pin a number, position and target")
    if (type(pin["number"]) is not int or not 1 <= pin["number"] <= 9
            or any(type(pin[key]) not in (int, float) or not 0 <= pin[key] <= 100 for key in ("x", "y"))
            or type(pin.get("main", False)) is not bool):
        raise Refusal("INVALID_ARGUMENT", "Pins use numbers 1 to 9 and positions from 0 to 100 percent")
    target = pin["target"]
    if not isinstance(target, dict):
        raise Refusal("INVALID_ARGUMENT", "A pin points to a Wiki page or a section and row")
    if target.keys() == {"page_id"}:
        target = {"page_id": _identifier(target["page_id"], "pin page")}
    elif target.keys() == {"section", "row"}:
        target = {"section": _label(target["section"], "Pin section"), "row": _label(target["row"], "Pin row")}
    else:
        raise Refusal("INVALID_ARGUMENT", "A pin points to a Wiki page or a section and row")
    return dict(pin, target=target, main=pin.get("main", False))


def _picture_settings(args):
    required = {"message_id", "media_id", "alt", "pins"}
    if required - args.keys() or args.keys() - required - {"noun", "legend", "source"}:
        raise Refusal("INVALID_ARGUMENT", "Give a message, its picture attachment, alt text and pins")
    noun = args.get("noun", "picture")
    if noun not in PICTURE_NOUNS:
        raise Refusal("INVALID_ARGUMENT", "Choose map, plan, diagram or picture")
    pins = args["pins"]
    if not isinstance(pins, list) or len(pins) > 9:
        raise Refusal("INVALID_ARGUMENT", "A picture can have up to nine pins")
    pins = sorted((_picture_pin(pin) for pin in pins), key=lambda pin: pin["number"])
    if len({pin["number"] for pin in pins}) != len(pins) or sum(pin["main"] for pin in pins) > 1:
        raise Refusal("INVALID_ARGUMENT", "Choose distinct pin numbers and at most one main pin")
    legend = args.get("legend", [])
    if not isinstance(legend, list) or len(legend) > 4:
        raise Refusal("INVALID_ARGUMENT", "A picture can have up to four colour and word pairs")
    labels = []
    for entry in legend:
        if (not isinstance(entry, dict) or entry.keys() != {"colour", "words"}
                or not isinstance(entry["colour"], str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", entry["colour"])):
            raise Refusal("INVALID_ARGUMENT", "Each legend entry needs a #rrggbb colour and words")
        labels.append({"colour": entry["colour"].lower(), "words": _picture_text(entry["words"], "Legend words", 128)})
    source = args.get("source")
    if source is not None:
        if (not isinstance(source, dict) or source.keys() != {"name", "date_ms", "url"}
                or source["date_ms"] is None):
            raise Refusal("INVALID_ARGUMENT", "Give the picture source name, date and link")
        source = {"name": _picture_text(source["name"], "Source name", 300),
                  "date_ms": _wiki_date(source["date_ms"]), "url": canonical_url(source["url"])}
    return {"message_id": _identifier(args["message_id"], "message_id"),
            "media_id": _identifier(args["media_id"], "media_id"),
            "noun": noun, "alt": _picture_text(args["alt"], "Alt text", 300),
            "pins": pins, "legend": labels, "source": source}


class WikiPictures:
    @staticmethod
    def _picture_state(db, page_id):
        row = db.execute(PICTURE_STATE, (page_id,)).fetchone()
        return json.loads(row["config"]) if row else {"revision": 0, "picture": None, "offer": None, "undo": None}

    def _picture_context(self, db, actor, envelope, source_topic=None, *, decision=False):
        target = envelope["target"]
        if "page_id" not in target or target.keys() - {"page_id", "wiki_id"}:
            raise Refusal("INVALID_ARGUMENT", "Give the picture's Wiki page and, if needed, its Wiki")
        page = self._current_view_page(db, actor, target["page_id"])
        state = self._picture_state(db, page["id"])
        stored = (state["offer"] or state["undo"] or state["picture"]) if decision else (state["picture"] or state["offer"])
        wiki_id = _identifier(target["wiki_id"], "wiki_id") if "wiki_id" in target else None
        if wiki_id is None and stored is not None and source_topic is None:
            deciding_or_reviewing_offer = decision or (state["picture"] is None and self._actor_kind(db, actor) == "human")
            wiki_id = stored.get("review_wiki_id") if deciding_or_reviewing_offer else stored.get("wiki_id")
        if wiki_id is None:
            candidates = db.execute(
                "SELECT wiki.id FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page "
                "CROSS JOIN knowledge_wikis wiki ON wiki.id=member.wiki_id "
                "CROSS JOIN workspaces w ON w.id=wiki.workspace_id "
                "WHERE member.page_id=:page AND wiki.state='current' "
                "AND (:topic IS NULL OR wiki.topic_id=:topic) "
                "AND (w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members "
                "WHERE workspace_id=w.id AND actor_id=:actor)) LIMIT 2",
                dict(page=page["id"], topic=source_topic, actor=actor),
            ).fetchall()
            if len(candidates) != 1:
                raise Refusal("INVALID_ARGUMENT", "Choose the Wiki that owns this picture")
            wiki_id = candidates[0]["id"]
        wiki = self._wiki(db, actor, wiki_id)
        self._wiki_topic(db, actor, wiki["topic_id"])
        if not self._picture_page_pin(db, actor, wiki["id"], page["id"]):
            raise Refusal("FORBIDDEN", "No access to this page in the Wiki")
        self._refuse_if_closed(db, actor, wiki["workspace_id"])
        if page["workspace_id"] != wiki["workspace_id"]:
            self._refuse_if_closed(db, actor, page["workspace_id"])
        return page, wiki, state

    @staticmethod
    def _picture_page_pin(db, actor, wiki_id, target):
        return db.execute(PICTURE_PAGE_PIN, dict(wiki=wiki_id, target=target, actor=actor)).fetchone() is not None

    def _picture_pin_exists(self, db, actor, wiki_id, page, target):
        if "page_id" in target:
            return self._picture_page_pin(db, actor, wiki_id, target["page_id"])
        args = dict(page=page["id"], workspace=page["workspace_id"], section=target["section"],
                    row=wiki_record_key(target["row"]))
        if target["section"] == "About":
            return bool(db.execute(PICTURE_ABOUT_PIN, args).fetchone()[0])
        return db.execute(PICTURE_ROW_PIN, args).fetchone() is not None

    @staticmethod
    def _picture_carrier_args(entry):
        return dict(author=entry["by"], topic=entry["topic_id"], message=entry["message_id"], media=entry["media_id"])

    def _picture_file(self, db, actor, entry):
        params = dict(self._picture_carrier_args(entry), actor=actor, hold_since=_now_ms() - LIMITS["edit_hold_ms"])
        return db.execute(PICTURE_FILE, params).fetchone()

    def _picture_save(self, db, page, wiki, state, *, accepted_changed=False):
        state["revision"] += 1
        if accepted_changed:
            state["accepted_revision"] = state["revision"]
        db.execute(
            "INSERT INTO knowledge_page_views(page_id,section,kind,config) VALUES (?,'','picture',?) "
            "ON CONFLICT(page_id,section) DO UPDATE SET config=excluded.config",
            (page["id"], _json(state)),
        )
        _, affected = self._wiki_page_change(db, page["workspace_id"], page["id"])
        self._signal_knowledge_topic(db, wiki["topic_id"])
        if page["topic_id"] != wiki["topic_id"]:
            self._signal_knowledge_topic(db, page["topic_id"])
        return {"page_id": page["id"], "picture_revision": state["revision"], "changed": True}, affected

    def _command_knowledge_page_picture_set(self, db, actor, envelope):
        if self._actor_kind(db, actor) != "agent":
            raise Refusal("FORBIDDEN", "An agent sets or offers the Wiki picture")
        picture = _picture_settings(envelope["args"])
        message = self._message_access(db, actor, picture["message_id"])
        page, wiki, state = self._picture_context(db, actor, envelope, message["topic_id"])
        picture.update(by=actor, topic_id=wiki["topic_id"], wiki_id=wiki["id"])
        file = self._picture_file(db, actor, picture)
        if file is None or file["content_type"] not in INLINE_TYPES:
            raise Refusal("INVALID_ARGUMENT", "Use a PNG, JPEG, WebP or GIF on your message in this Wiki's topic")
        if any(not self._picture_pin_exists(db, actor, wiki["id"], page, pin["target"]) for pin in picture["pins"]):
            raise Refusal("PAGE_STATE", "Each pin needs a current page in this Wiki or a current row on this page")
        review_id = wiki["id"] if wiki["approve_first"] else None
        if review_id is None:
            required = db.execute(PICTURE_APPROVAL_WIKI, (page["id"],)).fetchone()
            review_id = required["id"] if required else None
        pending = state["offer"]
        stale_offer = pending is not None and db.execute(
            PICTURE_CARRIER, self._picture_carrier_args(pending)).fetchone() is None
        if pending and not stale_offer and (pending["review_wiki_id"] != review_id or pending["review_wiki_id"] != wiki["id"]):
            try:
                other = self._wiki(db, actor, pending["review_wiki_id"])
                self._wiki_topic(db, actor, other["topic_id"])
            except Refusal:
                raise Refusal("PICTURE_OFFER_PENDING", "This page already has a picture waiting for approval") from None
            raise Refusal("PICTURE_OFFER_PENDING", f"A picture is already waiting in {other['name']}")
        expected = envelope["expected"]
        revision = state["revision"]
        if stale_offer and expected.get("picture_revision") != revision:
            revision = state.get("accepted_revision", 0)
        _revision(expected, "picture_revision", revision)
        offered = review_id is not None
        if offered:
            picture["review_wiki_id"] = review_id
            review_wiki = wiki if review_id == wiki["id"] else self._wiki(db, actor, review_id)
            if review_id != wiki["id"]:
                self._wiki_topic(db, actor, review_wiki["topic_id"])
                self._refuse_if_closed(db, actor, review_wiki["workspace_id"])
        else:
            review_wiki = wiki
        slot = "offer" if offered else "picture"
        previous = state[slot]
        if previous is not None and all(previous.get(key) == value for key, value in picture.items()):
            return {"page_id": page["id"], "picture_revision": state["revision"], "changed": False,
                    "offered": offered}, []
        state[slot] = dict(picture, at_ms=_now_ms())
        if not offered:
            state["offer"] = None
        state["undo"] = None
        result, affected = self._picture_save(db, page, review_wiki, state, accepted_changed=not offered)
        return dict(result, offered=offered), affected

    def _command_knowledge_page_picture_remove(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Remove the current picture or your own offer")
        page, wiki, state = self._picture_context(db, actor, envelope)
        person = self._actor_kind(db, actor) == "human"
        picture, offer = state["picture"], state["offer"]
        remove_picture = picture is not None and (picture["by"] == actor or person and (
            picture["wiki_id"] == wiki["id"] or self._picture_file(db, actor, picture)))
        remove_offer = offer is not None and (
            offer["by"] == actor and wiki["id"] in (offer["wiki_id"], offer["review_wiki_id"])
            or person and wiki["id"] == offer["review_wiki_id"] and self._picture_file(db, actor, offer))
        if not remove_picture and not remove_offer:
            if picture or offer:
                raise Refusal("FORBIDDEN", "Only a person or the agent who supplied the picture can remove it")
            _revision(envelope["expected"], "picture_revision", state["revision"])
            return {"page_id": page["id"], "picture_revision": state["revision"], "changed": False}, []
        expected = envelope["expected"]
        revision = state["revision"]
        if offer and not remove_offer and expected.get("picture_revision") != revision:
            revision = state["accepted_revision"]
        _revision(expected, "picture_revision", revision)
        if remove_picture:
            state["picture"] = None
        if remove_offer:
            state["offer"] = None
        state["undo"] = None
        return self._picture_save(db, page, wiki, state, accepted_changed=bool(remove_picture))

    def _command_knowledge_page_picture_decide(self, db, actor, envelope):
        args = envelope["args"]
        if args.keys() != {"decision"} or args["decision"] not in ("keep", "drop"):
            raise Refusal("INVALID_ARGUMENT", "Choose Keep or Drop for this picture offer")
        page, wiki, state = self._picture_context(db, actor, envelope, decision=True)
        if self._actor_kind(db, actor) != "human":
            raise Refusal("FORBIDDEN", "A person decides what goes on the Wiki page")
        offer = state["offer"]
        if offer is not None and offer["review_wiki_id"] != wiki["id"]:
            raise Refusal("FORBIDDEN", "Decide the picture in the Wiki reviewing the offer")
        _revision(envelope["expected"], "picture_revision", state["revision"])
        if not offer or not self._picture_file(db, actor, offer):
            raise Refusal("REVISION_CONFLICT", "The picture offer is no longer available")
        keep = args["decision"] == "keep"
        state["undo"] = {"picture": state["picture"], "offer": offer, "review_wiki_id": wiki["id"], "by": actor,
                         "accepted_changed": keep}
        if keep:
            state["picture"] = {key: value for key, value in offer.items() if key != "review_wiki_id"}
        state["offer"] = None
        return self._picture_save(db, page, wiki, state, accepted_changed=keep)

    def _command_knowledge_page_picture_undo(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Undo the last picture offer decision")
        page, wiki, state = self._picture_context(db, actor, envelope, decision=True)
        if self._actor_kind(db, actor) != "human":
            raise Refusal("FORBIDDEN", "A person undoes a picture decision")
        undo = state["undo"]
        if undo is not None and (undo["review_wiki_id"] != wiki["id"] or undo["by"] != actor):
            raise Refusal("FORBIDDEN", "Undo your picture decision in the Wiki that reviewed the offer")
        _revision(envelope["expected"], "picture_revision", state["revision"])
        if not self._can_restore_picture(db, actor, undo):
            raise Refusal("REVISION_CONFLICT", "The picture or offer has changed since the decision")
        state.update(picture=undo["picture"], offer=undo["offer"], undo=None)
        return self._picture_save(db, page, wiki, state, accepted_changed=undo["accepted_changed"])

    def _can_restore_picture(self, db, actor, undo):
        return undo is not None and all(
            entry is None or self._picture_file(db, actor, entry)
            for entry in (undo["picture"], undo["offer"])
        )

    def _project_picture(self, db, actor, wiki_id, page, entry, file=None):
        if entry is None:
            return None
        if file is None:
            file = self._picture_file(db, actor, entry)
        if file is None:
            return None
        pins = [pin for pin in entry["pins"] if self._picture_pin_exists(db, actor, wiki_id or entry["wiki_id"],
                                                                       page, pin["target"])]
        fields = {key: value for key, value in entry.items()
                  if key not in {"wiki_id", "review_wiki_id", "topic_id"}}
        return dict(fields, pins=pins, content_type=file["content_type"],
                    source_ref={"kind": "message", "id": entry["message_id"]})

    def _page_picture(self, db, actor, page, wiki_id=None, *, config=None):
        if page["state"] != "current":
            return {}
        state = self._picture_state(db, page["id"]) if config is None else json.loads(config)
        if not state["revision"]:
            return {}
        picture = self._project_picture(db, actor, wiki_id, page, state["picture"])
        offer, undo = state["offer"], state["undo"]
        offer_file = None
        if offer is not None and (wiki_id == offer["review_wiki_id"]
                                  or wiki_id is None and self._may_read_unscoped_picture_offer(db, actor, state)):
            offer_file = self._picture_file(db, actor, offer)
        matching_undo = undo is not None and wiki_id == undo["review_wiki_id"] and actor == undo["by"]
        own_offer = offer is not None and actor == offer["by"] and wiki_id in (
            None, offer["wiki_id"], offer["review_wiki_id"])
        if picture is None and not (offer_file or own_offer) and offer and "accepted_revision" not in state:
            return {}
        result = {"picture": picture}
        if offer is None or offer_file or own_offer:
            result["picture_revision"] = state["revision"]
        elif "accepted_revision" in state:
            result["picture_revision"] = state["accepted_revision"]
        if offer_file and wiki_id is not None:
            if self._actor_kind(db, actor) == "human":
                suggested = self._project_picture(db, actor, wiki_id, page, offer, offer_file)
                result["picture_offer"] = dict(suggested, state="waiting")
            else:
                result["picture_offer"] = {"state": "waiting"}
        if matching_undo and self._can_restore_picture(db, actor, undo):
            result["can_undo_picture"] = True
        return result


    def _may_read_unscoped_picture_offer(self, db, actor, state):
        review_id = state["offer"]["review_wiki_id"]
        if state["picture"] and state["picture"]["wiki_id"] != review_id:
            return False
        try:
            self._wiki(db, actor, review_id)
        except Refusal:
            return False
        return True
