from __future__ import annotations

"""Explicit operator schema upgrades. Reads, commands and the server never migrate."""

from pathlib import Path
import sqlite3

from .people import PEOPLE_DOWN, PEOPLE_OCCUPIED, PEOPLE_UP
from .message_links import MESSAGE_LINK_DOWN, MESSAGE_LINK_SCHEMA, backfill_message_links
from .dossier_move import IMAGE_EDIT_DOWN, IMAGE_EDIT_UP, MOVE_SCHEMA, MOVE_DOWN, MOVE_OCCUPIED
from .dossier_tags import (TAG_SCHEMA, TAG_DOWN, TAG_OCCUPIED,
                           RESOURCE_TAG_SCHEMA, RESOURCE_TAG_DOWN, RESOURCE_TAG_OCCUPIED,
                           TAG_COUNTS_UP, TAG_COUNTS_DOWN, TAG_COUNTS_OCCUPIED)
from .stacks import TRASH_SCHEMA, TRASH_DOWN, TRASH_OCCUPIED
from .dossier_exchanges import EXCHANGE_UP, EXCHANGE_DOWN, EXCHANGE_OCCUPIED
from .ask_cover import ASK_COVER_SCHEMA, ASK_COVER_DOWN, ASK_COVER_OCCUPIED
from .withdrawal import WITHDRAWAL_SCHEMA, WITHDRAWAL_DOWN, WITHDRAWAL_OCCUPIED
from .answer_delivery import ANSWER_UP, ANSWER_DOWN, ANSWER_OCCUPIED
from .questions import QUESTION_SCHEMA, QUESTION_DOWN, QUESTION_OCCUPIED
from .refresh_delivery import REQUEST_UP, REQUEST_DOWN, REQUEST_OCCUPIED
from .removal import REMOVAL_UP, REMOVAL_DOWN, REMOVAL_OCCUPIED
from . import journal, media_removal
from .authority import Authority, AuthorityError, GuardBusy
from .contract import StoreError, _identifier
from .openings import OPENING_SCHEMA
from .agent_prompts import PROMPT_SCHEMA, PROMPT_DOWN, PROMPT_OCCUPIED
from .agent_roles import OPERATE_DOWN, OPERATE_OCCUPIED, OPERATE_UP, ROLE_DOWN, ROLE_OCCUPIED, ROLE_SCHEMA
from .retirements import RETIREMENT_DOWN, RETIREMENT_OCCUPIED, RETIREMENT_UP
from .delegation import DELEGATION_DOWN, DELEGATION_OCCUPIED, DELEGATION_UP
from .delegation import DELEGATION_OPERATOR_DOWN, DELEGATION_OPERATOR_OCCUPIED, DELEGATION_OPERATOR_UP
from .passkey_records import PASSKEY_RECORDS_DOWN, PASSKEY_RECORDS_OCCUPIED, PASSKEY_RECORDS_UP
from .file_tags import FILE_TAG_DOWN, FILE_TAG_OCCUPIED, FILE_TAG_UP
from .page_tags import PAGE_TAG_DOWN, PAGE_TAG_OCCUPIED, PAGE_TAG_UP
from .operation_records import (OPERATION_TIME_UP, OPERATION_TIME_DOWN, OPERATION_TIME_OCCUPIED,
                                OPERATION_ACTOR_TIME_UP, OPERATION_ACTOR_TIME_DOWN)
from .runner import HOSTED_DOWN, HOSTED_OCCUPIED, HOSTED_SCHEMA, TOOL_USAGE_DOWN, TOOL_USAGE_OCCUPIED, TOOL_USAGE_UP
from .topic_state import (ACTIVITY_DOWN, ACTIVITY_OCCUPIED, ACTIVITY_SCHEMA, ASK_WAIT_DOWN, ASK_WAIT_OCCUPIED, ASK_WAIT_SCHEMA,
                          TOPIC_STATE_DOWN, TOPIC_STATE_OCCUPIED, TOPIC_STATE_SCHEMA,
                          WAITING_ORDER_DOWN, WAITING_ORDER_SCHEMA)
from .conversation import (MESSAGE_INTENT_DOWN, MESSAGE_INTENT_OCCUPIED, MESSAGE_INTENT_SCHEMA,
                           MESSAGE_TIME_DOWN, MESSAGE_TIME_OCCUPIED, MESSAGE_TIME_SCHEMA,
                           UNANSWERED_BACKFILL, UNANSWERED_DOWN, UNANSWERED_OCCUPIED, UNANSWERED_SCHEMA,
                           WRITTEN_DOWN, WRITTEN_UPGRADE)
from .delivery import (DELIVERY_GROUP_TOPIC_DOWN, DELIVERY_GROUP_TOPIC_UP, DELIVERY_TOPIC_BACKFILL, DELIVERY_TOPIC_DOWN,
                       DELIVERY_TOPIC_SCHEMA, DIRECTED_DELIVERY_DOWN, DIRECTED_DELIVERY_UP)
from .marks import MARK_DOWN, MARK_OCCUPIED, MARK_SCHEMA
from .work import (OTHERS_BACKFILL, OTHERS_DOWN, OTHERS_OCCUPIED, OTHERS_SCHEMA, TURN_ACTIVITY_BACKFILL, TURN_ACTIVITY_DOWN,
                   TURN_ACTIVITY_OCCUPIED, WORK_DOWN, WORK_OCCUPIED, WORK_SCHEMA)
from .outcome_colors import OUTCOME_COLOR_SCHEMA, OUTCOME_COLOR_DOWN, OUTCOME_COLOR_OCCUPIED
from .colors import COLOR_DOWN, COLOR_OCCUPIED, COLOR_SCHEMA
from .memory import (MEMORY_ACTION_DOWN, MEMORY_ACTION_OCCUPIED, MEMORY_ACTION_SCHEMA, MEMORY_DRAFT_DOWN, MEMORY_DRAFT_OCCUPIED, MEMORY_DRAFT_SCHEMA, MEMORY_READ_DOWN, MEMORY_READ_OCCUPIED,
                     MEMORY_READ_SCHEMA)
from .memory_transfer import MEMORY_TRANSFER_SCHEMA, MEMORY_TRANSFER_DOWN, MEMORY_TRANSFER_OCCUPIED
from .responsibility import RESPONSIBILITY_DOWN, RESPONSIBILITY_OCCUPIED, RESPONSIBILITY_SCHEMA
from .sources import SOURCE_DOWN, SOURCE_OCCUPIED, SOURCE_SCHEMA
from .wake_health import WAKE_HEALTH_DOWN, WAKE_HEALTH_OCCUPIED, WAKE_HEALTH_SCHEMA
from .releases import JUDGMENT_DOWN, JUDGMENT_OCCUPIED, JUDGMENT_SCHEMA, RELEASE_DOWN, RELEASE_OCCUPIED, RELEASE_SCHEMA
from .whispers import WHISPER_DOWN, WHISPER_OCCUPIED, WHISPER_SCHEMA
from .standing_conversation import SETTLE_ASKED_BACK, STANDING_DOWN, STANDING_OCCUPIED, STANDING_SCHEMA
from .pipeline import (PIPELINE_DECIDED_AGAIN_DOWN, PIPELINE_DECIDED_AGAIN_UP, PIPELINE_DOWN, PIPELINE_FACTS_BACKFILL, PIPELINE_FACTS_COUNT,
                       PIPELINE_FACTS_DOWN, PIPELINE_FACTS_SCHEMA, PIPELINE_OCCUPIED, PIPELINE_SCHEMA)
from .checks import CHECKS_DOWN, CHECKS_OCCUPIED, CHECKS_SCHEMA, PROBLEMS_SCHEMA
from .outcome_kind import KINDS_DOWN, KINDS_SCHEMA
from .health import HEALTH_BACKFILL, HEALTH_DOWN, HEALTH_OCCUPIED, HEALTH_SCHEMA
from .health_watchers import POST_ANSWER_DOWN, POST_ANSWER_OCCUPIED, POST_ANSWER_UP, WATCHER_DOWN, WATCHER_UP
from .reactions import REACTION_DOWN, REACTION_OCCUPIED, REACTION_SCHEMA
from .emoji_reactions import EMOJI_DOWN, EMOJI_OCCUPIED, EMOJI_UP
from .message_design import DESIGN_DOWN, DESIGN_OCCUPIED, DESIGN_UP
from .outline_order import (ORDER_DOWN, ORDER_OCCUPIED, ORDER_SCHEMA, TOPIC_POSITION_DOWN,
                            TOPIC_POSITION_OCCUPIED, TOPIC_POSITION_SCHEMA)
from .stacks import (ACT_DOWN, ACT_OCCUPIED, ACT_SCHEMA, FOLD_DOWN, FOLD_OCCUPIED, FOLD_UP, ASIDE_UP, ASIDE_DOWN, ASIDE_OCCUPIED,
                     COVER_DOWN, COVER_OCCUPIED, COVER_UP)
from .covers import COVER_WAIT_SCHEMA, COVER_WAIT_BACKFILL, COVER_WAIT_DOWN
from .blocking import BLOCKS_DOWN, BLOCKS_OCCUPIED, BLOCKS_SCHEMA
from .schedule_definitions import SCHEDULE_DOWN, SCHEDULE_OCCUPIED, SCHEDULE_UP
from .search_index import SEARCH_DOWN, SEARCH_UP
from .message_edit import (EDIT_ECHO_DOWN, EDIT_ECHO_OCCUPIED, EDIT_ECHO_UP, EDIT_SESSION_DOWN, EDIT_SESSION_OCCUPIED, EDIT_SESSION_UP, MESSAGE_EDIT_DOWN, MESSAGE_EDIT_OCCUPIED,
                           MESSAGE_EDIT_UP)
from .invite import INVITATIONS_BACKFILL, INVITATIONS_DOWN, INVITATIONS_OCCUPIED, INVITATIONS_SCHEMA
from .tools_core import TOOLS_DOWN, TOOLS_OCCUPIED, TOOLS_SCHEMA
from .dossier_order import ORDER_SCHEMA as DOSSIER_ORDER_SCHEMA, ORDER_DOWN as DOSSIER_ORDER_DOWN, ORDER_OCCUPIED as DOSSIER_ORDER_OCCUPIED, freeze as freeze_dossier_order
from .outcome_end import ENDS_DOWN, ENDS_OCCUPIED, ENDS_SCHEMA
from .stacks import LEVEL_UP, LEVEL_DOWN, LEVEL_OCCUPIED
from .stacks import REFRESH_UP, REFRESH_DOWN, MESSAGE_REFRESH_UP, MESSAGE_REFRESH_DOWN, MESSAGE_REFRESH_OCCUPIED
from .cover_refresh import WRITER_SCHEMA, WRITER_BACKFILL
from .piece_freeze import FREEZE_SCHEMA, FREEZE_DOWN, FREEZE_OCCUPIED
from .source_item_covers import SOURCE_COVER_SCHEMA
from .rail_dimming import DIM_SCHEMA, DIM_DOWN, DIM_OCCUPIED
from .topic_pulse import PULSE_UP, PULSE_DOWN, PULSE_OCCUPIED
from .outcome_pulse import OUTCOME_PULSE_UP, OUTCOME_PULSE_DOWN, OUTCOME_PULSE_OCCUPIED
from .topic_folders import FOLDER_SCHEMA, FOLDER_DOWN, FOLDER_OCCUPIED
from .knowledge import KNOWLEDGE_DOWN, KNOWLEDGE_OCCUPIED, KNOWLEDGE_UP
from .knowledge import KNOWLEDGE_HISTORY_DOWN, KNOWLEDGE_HISTORY_OCCUPIED, KNOWLEDGE_HISTORY_UP
from .knowledge_wiki import WIKI_DOWN, WIKI_OCCUPIED, WIKI_PLACEMENT_INDEX_DOWN, WIKI_PLACEMENT_INDEX_UP, WIKI_UP
from .knowledge_wiki_later import WIKI_LATER_DOWN, WIKI_LATER_OCCUPIED, WIKI_LATER_UP
from .hosted_seats import SEAT_SCHEMA, SEAT_DOWN, SEAT_OCCUPIED, END_SCHEMA, END_DOWN, END_OCCUPIED
from .workspace_links import (LINK_SCHEMA, LINK_DOWN, LINK_OCCUPIED,
                              LINK_TAG_DOWN, LINK_TAG_OCCUPIED, LINK_TAG_UP)
from .hosted_seats import (SEAT_SCHEMA, SEAT_DOWN, SEAT_OCCUPIED, END_SCHEMA, END_DOWN, END_OCCUPIED,
                           TEMPLATE_SCHEMA, TEMPLATE_DOWN, TEMPLATE_OCCUPIED,
                           SETTINGS_SCHEMA, SETTINGS_DOWN, SETTINGS_OCCUPIED)


# Ordered steps between adjacent stored versions: the upgrade, the step back,
# and a query that is true while the step back would drop someone's records.
STEPS = (
    ("8", "9", OPENING_SCHEMA, ("DROP TABLE openings",),
     "SELECT EXISTS (SELECT 1 FROM openings)"),
    ("9", "10", HOSTED_SCHEMA, HOSTED_DOWN, HOSTED_OCCUPIED),
    ("10", "11", TOPIC_STATE_SCHEMA, TOPIC_STATE_DOWN, TOPIC_STATE_OCCUPIED),
    # Version 12 times each message and orders what waits on each reader.
    ("11", "12", MESSAGE_TIME_SCHEMA + WAITING_ORDER_SCHEMA, WAITING_ORDER_DOWN + MESSAGE_TIME_DOWN, MESSAGE_TIME_OCCUPIED),
    # Version 13 keeps the messages each person marked unread.
    ("12", "13", MARK_SCHEMA, MARK_DOWN, MARK_OCCUPIED),
    # Version 14 records whether a message to someone asks or tells, and makes a topic wait on whoever it asks.
    ("13", "14", MESSAGE_INTENT_SCHEMA + ASK_WAIT_SCHEMA, ASK_WAIT_DOWN + MESSAGE_INTENT_DOWN,
     "SELECT (%s) OR (%s)" % (MESSAGE_INTENT_OCCUPIED, ASK_WAIT_OCCUPIED)),
    # Version 15 keeps the latest hosted turn in each topic, so a topic shows whether work is observed on it.
    ("14", "15", WORK_SCHEMA, WORK_DOWN, WORK_OCCUPIED),
    # Version 16 keeps where each reader's unanswered messages begin in each
    # topic, worked out from the messages, and indexes each message's replies.
    ("15", "16", UNANSWERED_SCHEMA + UNANSWERED_BACKFILL, UNANSWERED_DOWN, UNANSWERED_OCCUPIED),
    # Version 17 keeps the color each person chose for an agent.
    ("16", "17", COLOR_SCHEMA, COLOR_DOWN, COLOR_OCCUPIED),
    # Version 18 places the New line by what each reader has read: it keeps each
    # delivery's topic and indexes the pending ones by reader and topic. It
    # drops the reply index, which nothing reads any more, and keeps the reply
    # horizons as the record of who has written in each topic. Both are worked
    # out from the messages, so stepping back loses no record and works the
    # horizons out again.
    ("17", "18", WRITTEN_UPGRADE + tuple(DELIVERY_TOPIC_SCHEMA + DELIVERY_TOPIC_BACKFILL),
     DELIVERY_TOPIC_DOWN + WRITTEN_DOWN, "SELECT 0"),
    # Version 19 keeps each topic's activity time, so an outcome lists its topics
    # latest first, and the message that reopened a done topic.
    ("18", "19", ACTIVITY_SCHEMA, ACTIVITY_DOWN, ACTIVITY_OCCUPIED),
    # Version 20 keeps the revision of each Notebook page each person last read.
    ("19", "20", MEMORY_READ_SCHEMA, MEMORY_READ_DOWN, MEMORY_READ_OCCUPIED),
    # Version 21 gives each participant's responsibility note a revision, and keeps the message each topic was started from.
    ("20", "21", RESPONSIBILITY_SCHEMA + SOURCE_SCHEMA, SOURCE_DOWN + RESPONSIBILITY_DOWN,
     "SELECT (%s) OR (%s)" % (RESPONSIBILITY_OCCUPIED, SOURCE_OCCUPIED)),
    # Version 22 counts the wakes each recipient left unanswered, so a silent agent stops being woken.
    ("21", "22", WAKE_HEALTH_SCHEMA, WAKE_HEALTH_DOWN, WAKE_HEALTH_OCCUPIED),
    # Version 23 keeps a record of each release: its commit, time, pipeline items and measurements.
    ("22", "23", RELEASE_SCHEMA, RELEASE_DOWN, RELEASE_OCCUPIED),
    # Version 24 keeps, beside each topic's latest message and turn, the latest
    # by someone else, so nobody's own activity is work they see.
    ("23", "24", OTHERS_SCHEMA + OTHERS_BACKFILL, OTHERS_DOWN, OTHERS_OCCUPIED),
    # Version 25 indexes the pending deliveries by group and topic, so the New
    # line reads only the reader's live groups, and refuses a delivery with no
    # topic. It settles each person's pending delivery of a message between
    # others, which is never unread for them. Stepping back puts the version-24
    # index back; what was settled stays settled, and nothing is lost.
    ("24", "25", DELIVERY_GROUP_TOPIC_UP, DELIVERY_GROUP_TOPIC_DOWN, "SELECT 0"),
    # Version 26 counts a hosted turn as activity in its topic, as a post is, so
    # the topic list, the work ring and the outcome light read the same
    # activity. Activity times are worked out from what is kept, so stepping
    # back loses nothing.
    ("25", "26", TURN_ACTIVITY_BACKFILL, TURN_ACTIVITY_DOWN, TURN_ACTIVITY_OCCUPIED),
    # Version 27 lets a person whisper to one agent: a message seen by those two
    # only. Once a whisper exists the step back is refused, since release 22
    # would show it to everyone.
    ("26", "27", WHISPER_SCHEMA, WHISPER_DOWN, WHISPER_OCCUPIED),
    # Version 28 gives each outcome its conversation: a topic of kind
    # `conversation`, its items and what became of each, and its open asks.
    # Older outcomes get theirs from the operator (conversation-start). Once a
    # conversation exists the step back is refused: release 22 would show it as
    # an ordinary topic and lose what became of its items.
    ("27", "28", STANDING_SCHEMA, STANDING_DOWN, STANDING_OCCUPIED),
    # Version 29 keeps each outcome's pipeline: its stages and numbered items,
    # where each came from, its pieces of work and their stage entries, every
    # placement and edit, the messages whose subject is an item, and the release
    # notes written by hand. Stepping back is refused once any of them exists.
    ("28", "29", PIPELINE_SCHEMA, PIPELINE_DOWN, PIPELINE_OCCUPIED),
    # Version 30 keeps each outcome's target and its checks, every run of them
    # and what it measured, the owner's allowances, the problems found before
    # a check caught them, and the outcome's kind and Reached (docs/targets.md).
    # It also keeps each outcome's pipeline facts, written from version 29's
    # pieces, moves and release records, from which what pieces hold, how each
    # ended and which topics the pipeline holds Done are derived (docs/pipeline.md,
    # "The derived state"); a piece's end can be decided again when a release
    # record overtakes a drop or a return to building. Stepping back keeps every
    # end and topic as it stands. Stepping back is refused once any of the rest
    # exists.
    ("29", "30", CHECKS_SCHEMA + PROBLEMS_SCHEMA + KINDS_SCHEMA + list(PIPELINE_DECIDED_AGAIN_UP) + PIPELINE_FACTS_SCHEMA
     + [PIPELINE_FACTS_BACKFILL, PIPELINE_FACTS_COUNT],
     list(PIPELINE_FACTS_DOWN) + list(PIPELINE_DECIDED_AGAIN_DOWN) + list(KINDS_DOWN) + list(CHECKS_DOWN), CHECKS_OCCUPIED),
    # Version 31 settles each conversation item an answerer answered by asking
    # its author back, which before it wrote no take and so stayed New. It
    # changes no layout; stepping back keeps the takes, which version 30 reads.
    ("30", "31", SETTLE_ASKED_BACK, (), "SELECT 0"),
    # Version 32 keeps, per recipient, when a wake last got through, how
    # many have not since and why the latest did not, and how the runner's
    # previous run ended, for the Health page (health.py). They are worked out
    # from settlements and exits, so stepping back loses no record; it is
    # refused once Theseus has posted a health notice.
    ("31", "32", HEALTH_SCHEMA + HEALTH_BACKFILL, HEALTH_DOWN, HEALTH_OCCUPIED),
    # Version 33 keeps each thumbs-up and go-ahead answer on a message, and
    # whether a message asks for a go-ahead. Stepping back is refused once any
    # of them exists.
    ("32", "33", REACTION_SCHEMA, REACTION_DOWN, REACTION_OCCUPIED),
    # Version 34 keeps the order each person placed their outcomes in, and
    # each outcome's topics, for themselves. Stepping back is refused once
    # anyone has placed one.
    ("33", "34", ORDER_SCHEMA, ORDER_DOWN, ORDER_OCCUPIED),
    # Version 35 keeps what people record about messages as they read them in
    # reply stacks: their own stars, stacks dealt with and stack order, and
    # each stack's short name and joins, which are everyone's. Stepping back is
    # refused once anyone has recorded one.
    ("34", "35", ACT_SCHEMA, ACT_DOWN, ACT_OCCUPIED),
    # Version 36 keeps what an ask blocks: the one pipeline piece or release
    # that cannot go on until it is answered. A message keeps it as written,
    # so stepping back is refused once any ask has named one.
    ("35", "36", BLOCKS_SCHEMA, BLOCKS_DOWN, BLOCKS_OCCUPIED),
    # Version 37 lets a reader fold a message for themselves, so the acts
    # about messages take a sixth kind. The table is built again with every
    # act, its id and where the next id goes on from. Stepping back is
    # refused once anyone has folded a message, even one unfolded since.
    ("36", "37", FOLD_UP, FOLD_DOWN, FOLD_OCCUPIED),
    ("37", "38", ASIDE_UP, ASIDE_DOWN, ASIDE_OCCUPIED),
    # Version 39 keeps whether each Notebook revision's writer marked the page a
    # draft, which no agent is given the words of. Stepping back is refused once
    # any revision has been marked, since version 38 would give agents its words.
    ("38", "39", MEMORY_DRAFT_SCHEMA, MEMORY_DRAFT_DOWN, MEMORY_DRAFT_OCCUPIED),
    # Version 40 lets a person edit their own message (docs/message-edit.md): each later revision of its words, and
    # each delivery's revision, so an agent can be sent the message again as a correction. The deliveries table is
    # built again with every row, its seq and where the next goes on from. Stepping back is refused once any
    # message has been edited, since version 39 would show its first words.
    ("39", "40", MESSAGE_EDIT_UP, MESSAGE_EDIT_DOWN, MESSAGE_EDIT_OCCUPIED),
    # Version 41 keeps each message's edit session (its Core draft, and the hold on agents while it is open), what
    # each agent was handed of a person's message, and the horizon below which every message counts as handed
    # (docs/message-edit.md, slice 2). Stepping back is refused while any session is open, held or lapsed, since it
    # carries the person's draft, or any delivery is held.
    ("40", "41", EDIT_SESSION_UP, EDIT_SESSION_DOWN, EDIT_SESSION_OCCUPIED),
    # Version 42 keeps the hosted judgment attached to a release deployed from an ordinary merged train, once it
    # lands (items 481, 482): beside its record, which never changes. Stepping back is refused once any is attached.
    ("41", "42", JUDGMENT_SCHEMA, JUDGMENT_DOWN, JUDGMENT_OCCUPIED),
    # Version 43 keeps who invited each agent into which outcome from its page (docs/agents.md, "Inviting an agent"),
    # so the same person typing the same name there again gets that agent back. It follows release 81's 42, where
    # agents were already invited from the page: their invitations are filled from the committed receipts on the
    # record. Stepping back is refused once anyone has been invited, since 42 cannot say by whom.
    ("42", "43", INVITATIONS_SCHEMA + INVITATIONS_BACKFILL, INVITATIONS_DOWN, INVITATIONS_OCCUPIED),
    # Version 44 keeps what is said about skills and tools (item 17, docs/skills-and-tools.md): which outcomes say they
    # use each tool, which topics are about each, and what each tool's own check found in a release. Each is
    # append-only. Stepping back is refused once any of them holds a row, since 43 cannot keep them.
    ("43", "44", TOOLS_SCHEMA, TOOLS_DOWN, TOOLS_OCCUPIED),
    # Version 45 keeps each outcome's ends (item 404, docs/targets.md "Archived and completed"): archived, completed or
    # brought back, by its owner, and the topics each act archived. A store with no row reads as before: every outcome
    # is open. Stepping back is refused once any outcome has been archived or completed, even one brought back since.
    # Built on 43 beside item 17's step, it landed second and follows it.
    ("44", "45", ENDS_SCHEMA, ENDS_DOWN, ENDS_OCCUPIED),
    # Version 46 lets the acts about messages hold a dossier's cover (item 624, docs/dossier-covers.md): where it
    # stands, what waits on the outcome's owner and its payload, on the dossier's first message, every revision kept.
    # The table is built again with every act, its id and where the next id goes on from, and an index finds the
    # covers a message delivered the payload of. Stepping back is refused once any cover was written, even one
    # cleared since.
    ("45", "46", COVER_UP, COVER_DOWN, COVER_OCCUPIED),
    # Item 641: default topic positions never move with activity.
    ("46", "47", TOPIC_POSITION_SCHEMA, TOPIC_POSITION_DOWN, TOPIC_POSITION_OCCUPIED),
    ("47", "48", REFRESH_UP + WRITER_SCHEMA + WRITER_BACKFILL,
     ["DROP TABLE cover_writers"] + REFRESH_DOWN,
     "SELECT EXISTS (SELECT 1 FROM message_acts WHERE kind='cover_refresh')"),
    ("48", "49", DOSSIER_ORDER_SCHEMA + [freeze_dossier_order], DOSSIER_ORDER_DOWN, DOSSIER_ORDER_OCCUPIED),
    ("49", "50", MESSAGE_REFRESH_UP, MESSAGE_REFRESH_DOWN, MESSAGE_REFRESH_OCCUPIED),
    ("50", "51", COVER_WAIT_SCHEMA + COVER_WAIT_BACKFILL, COVER_WAIT_DOWN, "SELECT 0"),
    ("51", "52", MEMORY_ACTION_SCHEMA, MEMORY_ACTION_DOWN, MEMORY_ACTION_OCCUPIED),
    ("52", "53", MOVE_SCHEMA, MOVE_DOWN, MOVE_OCCUPIED),
    ("53", "54", ASK_COVER_SCHEMA, ASK_COVER_DOWN, ASK_COVER_OCCUPIED),
    ("54", "55", WITHDRAWAL_SCHEMA, WITHDRAWAL_DOWN, WITHDRAWAL_OCCUPIED),
    ("55", "56", REQUEST_UP, REQUEST_DOWN, REQUEST_OCCUPIED),
    ("56", "57", QUESTION_SCHEMA, QUESTION_DOWN, QUESTION_OCCUPIED),
    ("57", "58", ANSWER_UP, ANSWER_DOWN, ANSWER_OCCUPIED),
    ("58", "59", REMOVAL_UP, REMOVAL_DOWN, REMOVAL_OCCUPIED),
    ("59", "60", OUTCOME_COLOR_SCHEMA, OUTCOME_COLOR_DOWN, OUTCOME_COLOR_OCCUPIED),
    ("60", "61", FREEZE_SCHEMA, FREEZE_DOWN, FREEZE_OCCUPIED),
    # Item 757: indexed source covers and reconstructible release-item links.
    ("61", "62", SOURCE_COVER_SCHEMA, ("DROP TRIGGER source_cover_release_insert", "DROP TABLE source_cover_releases",
                                      "DROP INDEX source_cover_items", "DROP INDEX source_cover_topics", "DROP INDEX source_cover_changes"), "SELECT 0"),
    ("62", "63", DIM_SCHEMA, DIM_DOWN, DIM_OCCUPIED),
    ("63", "64", SEAT_SCHEMA, SEAT_DOWN, SEAT_OCCUPIED),
    ("64", "65", END_SCHEMA, END_DOWN, END_OCCUPIED),
    ("65", "66", LINK_SCHEMA, LINK_DOWN, LINK_OCCUPIED),
    # 858: isolated-base number; renumber on the actual production predecessor at carry.
    ("66", "67", LEVEL_UP, LEVEL_DOWN, LEVEL_OCCUPIED),
    ("67", "68", TEMPLATE_SCHEMA, TEMPLATE_DOWN, TEMPLATE_OCCUPIED),
    # 1060: follows actual368/1040 schema68.
    ("68", "69", MEMORY_TRANSFER_SCHEMA, MEMORY_TRANSFER_DOWN, MEMORY_TRANSFER_OCCUPIED),
    ("69", "70", SETTINGS_SCHEMA, SETTINGS_DOWN, SETTINGS_OCCUPIED),
    ("70", "71", TRASH_SCHEMA, TRASH_DOWN, TRASH_OCCUPIED),
    ("71", "72", EDIT_ECHO_UP, EDIT_ECHO_DOWN, EDIT_ECHO_OCCUPIED),
    ("72", "73", SCHEDULE_UP, SCHEDULE_DOWN, SCHEDULE_OCCUPIED),
    ("73", "74", SEARCH_UP, SEARCH_DOWN, "SELECT 0"),
    ("74", "75", TAG_SCHEMA, TAG_DOWN, TAG_OCCUPIED),
    ("75", "76", media_removal.REMOVAL_UP, media_removal.REMOVAL_DOWN, media_removal.REMOVAL_OCCUPIED),
    ("76", "77", TOOL_USAGE_UP, TOOL_USAGE_DOWN, TOOL_USAGE_OCCUPIED),
    ("77", "78", OPERATION_TIME_UP, OPERATION_TIME_DOWN, OPERATION_TIME_OCCUPIED),
    ("78", "79", RESOURCE_TAG_SCHEMA, RESOURCE_TAG_DOWN, RESOURCE_TAG_OCCUPIED),
    # The index is derived from existing journal rows. Version 79 can still
    # keep every receipt and time recorded after this upgrade.
    ("79", "80", OPERATION_ACTOR_TIME_UP, OPERATION_ACTOR_TIME_DOWN, "SELECT 0"),
    ("80", "81", PROMPT_SCHEMA, PROMPT_DOWN, PROMPT_OCCUPIED),
    ("81", "82", RETIREMENT_UP, RETIREMENT_DOWN, RETIREMENT_OCCUPIED),
    ("82", "83", ROLE_SCHEMA, ROLE_DOWN, ROLE_OCCUPIED),
    ("83", "84", DELEGATION_UP, DELEGATION_DOWN, DELEGATION_OCCUPIED),
    ("84", "85", PASSKEY_RECORDS_UP, PASSKEY_RECORDS_DOWN, PASSKEY_RECORDS_OCCUPIED),
    ("85", "86", DELEGATION_OPERATOR_UP, DELEGATION_OPERATOR_DOWN, DELEGATION_OPERATOR_OCCUPIED),
    ("86", "87", TAG_COUNTS_UP, TAG_COUNTS_DOWN, TAG_COUNTS_OCCUPIED),
    ("87", "88", FILE_TAG_UP, FILE_TAG_DOWN, FILE_TAG_OCCUPIED),
    ("88", "89", PAGE_TAG_UP, PAGE_TAG_DOWN, PAGE_TAG_OCCUPIED),
    ("89", "90", LINK_TAG_UP, LINK_TAG_DOWN, LINK_TAG_OCCUPIED),
    ("90", "91", EXCHANGE_UP, EXCHANGE_DOWN, EXCHANGE_OCCUPIED),
    # Item 602. Add Operate without rewriting the agents' role revisions.
    ("91", "92", OPERATE_UP, OPERATE_DOWN, OPERATE_OCCUPIED),
    # Item 601. The deadline index is derived; the original acts and notices remain on rollback.
    ("92", "93", WATCHER_UP, WATCHER_DOWN, None),
    ("93", "94", POST_ANSWER_UP, POST_ANSWER_DOWN, POST_ANSWER_OCCUPIED),
    ("94", "95", IMAGE_EDIT_UP, IMAGE_EDIT_DOWN, None),
    ("95", "96", MESSAGE_LINK_SCHEMA + [backfill_message_links], MESSAGE_LINK_DOWN, None),
    # Item 434. Even a taken-back emoji keeps its revision across restarts.
    ("96", "97", EMOJI_UP, EMOJI_DOWN, EMOJI_OCCUPIED),
    ("97", "98", DESIGN_UP, DESIGN_DOWN, DESIGN_OCCUPIED),
    ("98", "99", DIRECTED_DELIVERY_UP, DIRECTED_DELIVERY_DOWN, None),
    ("99", "100", FOLDER_SCHEMA, FOLDER_DOWN, FOLDER_OCCUPIED),
    ("100", "101", KNOWLEDGE_UP, KNOWLEDGE_DOWN, KNOWLEDGE_OCCUPIED),
    ("101", "102", KNOWLEDGE_HISTORY_UP, KNOWLEDGE_HISTORY_DOWN, KNOWLEDGE_HISTORY_OCCUPIED),
    ("102", "103", WIKI_UP, WIKI_DOWN, WIKI_OCCUPIED),
    ("103", "104", WIKI_LATER_UP, WIKI_LATER_DOWN, WIKI_LATER_OCCUPIED),
    ("104", "105", WIKI_PLACEMENT_INDEX_UP, WIKI_PLACEMENT_INDEX_DOWN, None),
    ("105", "106", PULSE_UP, PULSE_DOWN, PULSE_OCCUPIED),
    ("106", "107", OUTCOME_PULSE_UP, OUTCOME_PULSE_DOWN, OUTCOME_PULSE_OCCUPIED),
    ("107", "108", PEOPLE_UP, PEOPLE_DOWN, PEOPLE_OCCUPIED),
)


def unfinished(db, stored):
    """The statements that finish a step the stored stamp claims but the layout lacks, or ().

    The first form of the 11->12 step timed messages without ordering what waits
    on each reader, and stamped its databases 12 all the same. Such a database is
    known by its missing reader_waiting index; migrate finishes the step before
    moving it anywhere, and the store refuses it until then."""
    if stored == "12" and not db.execute("SELECT EXISTS (SELECT 1 FROM sqlite_master "
                                         "WHERE type='index' AND name='reader_waiting')").fetchone()[0]:
        return WAITING_ORDER_SCHEMA
    return ()


class MigrationError(AuthorityError):
    """A refused upgrade. Nothing was committed."""


def _busy(error):
    return isinstance(error, sqlite3.OperationalError) and ("locked" in str(error).lower() or "busy" in str(error).lower())


def _unconfirmed(error):
    return StoreError("The upgrade could not be confirmed; read schema_version, or run migrate again, which reports a completed upgrade")


def _versions():
    return [STEPS[0][0]] + [upgraded for _, upgraded, _, _, _ in STEPS]


def upgradable(stored):
    """Whether this code can move a database stored at that version up to its own."""
    from .store import SCHEMA_VERSION
    versions = _versions()
    return stored in versions and versions.index(stored) < versions.index(SCHEMA_VERSION)


def newer(stored):
    """Whether stored is a well-formed schema version later than this code's own."""
    from .store import SCHEMA_VERSION
    return (isinstance(stored, str) and stored.isascii() and stored.isdigit() and stored[0] != "0"
            and len(stored) <= 9 and int(stored) > int(SCHEMA_VERSION))


def _plan(stored, target):
    """The (statements, refusing query) pairs that move stored to target, in order."""
    versions = _versions()
    if stored not in versions or target not in versions or stored == target:
        raise MigrationError("SCHEMA_UNSUPPORTED", "This stored schema version has no path to the target; nothing was changed")
    start, end = versions.index(stored), versions.index(target)
    # One direction only: an older target never passes through a newer version.
    if start < end:
        return [(up, None) for _, _, up, _, _ in STEPS[start:end]]
    return [(down, occupied) for _, _, _, down, occupied in reversed(STEPS[end:start])]


def migrate(db_path, instance_id, binding, target=None, *, journal_mode=None):
    """Move one bound instance to target (default SCHEMA_VERSION) in a single transaction.

    A step back runs only while the newer version holds no records the older
    one cannot keep; the commit sequence still advances, never rewinds."""
    from .store import SCHEMA_VERSION, Store, _connect, commit_identity_intact
    _identifier(instance_id, "instance_id")
    # The deploy command can finish an upgrade and select WAL in one
    # stopped interval. Explicit changes never upgrade or downgrade schema.
    automatic = target is None and journal_mode is None
    if automatic:
        journal_mode = 'wal' if journal.preferred() == 'wal' else None
    if journal_mode is not None:
        if target is not None or journal_mode not in ('wal', 'delete'):
            raise MigrationError("INVALID_REQUEST", "Select a journal separately from a schema change")
        if journal_mode == 'wal' and journal.preferred() != 'wal':
            raise MigrationError("SQLITE_UNSUPPORTED", "Select a SQLite runtime with the WAL reset fix")
    target = SCHEMA_VERSION if target is None else target
    authority = Authority(Path(db_path).resolve(), instance_id, binding)
    try:
        # Holding the guard also keeps a runner from starting mid-upgrade.
        guard = authority.runner_guard("schema-migration", exclusive=journal_mode is not None).__enter__()
    except GuardBusy as error:
        raise MigrationError("RUNNER_GUARD_HELD", "A runner holds this authority; stop it before upgrading") from error
    db, committing = None, False
    try:
        db, runtime = _connect(authority.db_path, migrating=True, fence=guard)
        db.execute("BEGIN IMMEDIATE")
        # A step may rebuild a table that others reference (message_acts, under refresh_requests): references are
        # checked once, when the whole move commits, not while a table is between its two layouts. SQLite turns
        # this off again at the commit or the rollback.
        db.execute("PRAGMA defer_foreign_keys=ON")
        guard.verify()
        metadata = dict(db.execute("SELECT key,value FROM metadata WHERE key IN "
                                   "('instance_id','schema_version','commit_seq','commit_id','authority_id','authority_path','authority_epoch')"))
        if metadata.get("instance_id") != instance_id:
            raise MigrationError("INSTANCE_MISMATCH", "The selected instance does not match")
        # The same order as opening a store and as recovery: the version, then
        # the commit identity, then the binding, so one database gets one remedy.
        stored = metadata.get("schema_version")
        if newer(stored):
            raise MigrationError("SCHEMA_UNSUPPORTED", "This database is at schema version %s, which this code (version %s) "
                                 "cannot read or migrate; run code that reads version %s. Nothing was changed" % (stored, SCHEMA_VERSION, stored))
        # Advancing a damaged sequence would rewind it; such a database moves nowhere.
        if not commit_identity_intact(metadata):
            raise MigrationError("SCHEMA_UNSUPPORTED", "The stored commit identity is damaged; nothing was changed")
        if any(metadata.get(key) != value for key, value in authority.binding.items()):
            raise MigrationError("AUTHORITY_CHANGED", "Binding changed: activate a recovery copy at a new path")
        result = {"instance_id": instance_id, "from_version": stored, "schema_version": target}
        finish = unfinished(db, stored)

        def finished(changed):
            if journal_mode is None:
                return dict(result, migrated=changed)
            # A persistent mode change must be outside the schema transaction.
            # The same exclusive authority and runner guards still cover it.
            if db.in_transaction:
                db.rollback()
            guard.verify()
            if runtime["journal_mode"] != journal_mode:
                try:
                    journal.select(db, journal_mode)
                except AuthorityError:
                    raise
                except (sqlite3.Error, StoreError) as error:
                    raise AuthorityError("JOURNAL_UNCONFIRMED",
                                         "Schema checked. Journal change unconfirmed. Keep services stopped and retry",
                                         retryable=_busy(error)) from error
            if automatic:
                return dict(result, migrated=changed)
            return dict(result, migrated=changed, journal_mode=journal_mode)

        if journal_mode and not automatic and (stored != target or finish):
            raise MigrationError("SCHEMA_UNSUPPORTED", "Finish the schema upgrade before changing journal mode")
        if stored == target and not finish:
            return finished(False)
        broken_before = set(db.execute("PRAGMA foreign_key_check").fetchall())
        for statements, occupied in [(finish, None)] + (_plan(stored, target) if stored != target else []):
            if occupied is not None and db.execute(occupied).fetchone()[0]:
                raise MigrationError("RECORDS_WOULD_BE_LOST", "The older version cannot hold records that exist; nothing was changed")
            for statement in statements:
                if callable(statement):
                    # A step that works facts out by a rule in Python (health.py's backfill) passes the rule itself.
                    statement(db)
                else:
                    db.execute(statement)
        if db.execute("UPDATE metadata SET value=? WHERE key='schema_version'", (target,)).rowcount != 1:
            raise MigrationError("SCHEMA_UNSUPPORTED", "The stored schema version could not be replaced")
        Store._advance_commit_seq(db)
        # A reference the move broke refuses here, before the commit, so the answer stays "nothing was changed";
        # references already broken before the move are not this move's to judge.
        if set(db.execute("PRAGMA foreign_key_check").fetchall()) - broken_before:
            raise MigrationError("MIGRATION_FAILED", "The upgrade would break a stored reference; nothing was changed")
        # SQLite can report a failure after its commit point, so from here a
        # non-busy error leaves the outcome unconfirmed, never "nothing changed".
        committing = True
        db.commit()
        return finished(True)
    except AuthorityError:
        raise
    except (sqlite3.Error, StoreError) as error:
        if _busy(error):
            # A busy COMMIT has not reached its commit point; the rollback below undoes it.
            raise MigrationError("DATABASE_BUSY", "The instance is busy; nothing was changed", retryable=True) from error
        if committing:
            raise _unconfirmed(error) from error
        raise MigrationError("MIGRATION_FAILED", "The upgrade failed; nothing was changed") from error
    finally:
        try:
            if db is not None:
                if db.in_transaction:
                    db.rollback()
                db.close()
        except sqlite3.Error as error:
            raise _unconfirmed(error) from error
        finally:
            guard.close()
