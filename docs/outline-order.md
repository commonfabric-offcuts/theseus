# A person's own order of their outcomes and topics

The outline on the left of a topic or a Conversation (docs/rails.md) lists
every outcome the reader is on, and under the outcome being read its topics.
The reader may move an outcome, or a folder or topic among its siblings, up or down
with ⌘↑ and ⌘↓ (docs/interaction.md, "Keys across the panes"). The order
they make is theirs alone: Core keeps it, so it holds on every device they
sign in on and survives a reload, and nobody else sees it. A new message
changes counts and lights without changing a saved position.

Done always lists the most recent completion first. Keyboard moves and
insertion lines are unavailable within Done. A topic can still move to
a different folder or the root. Its saved position applies again when
it reopens. See [Topic lists](topic-list.md) for paging and tie breaks.

At a level with personal folder ranks, a topic new to the reader appears
first once and stays in the reader's order until they move it. The default
draws folders in their shared positions and puts new topics first among
the topic rows. A topic
created from an outcome's pencil starts at the top level under that outcome.
A folder created inside a folder starts just below the parent folder's row.

Dragging a folder, topic, or topic selection between siblings uses the same
personal order. Dropping onto a destination still moves the folder or
places the topics there. The Undo toast and ⌘Z put back the same drop, once. Undo
later moves in that list first. The drop can be undone when the saved order
and revision still match, including when a confirmed local Undo restored
that exact order.

The code: `aim_next/outline_order.py` (Core), `web/outline-order.mjs` (what
the page shows, and how a move is sent), `web/outline-rail.mjs` and
`web/topic-navigation.mjs` (the lists that draw it).

## What Core keeps

Schema 46 adds `topics.list_position`, an immutable default position. The
explicit migration derives it from each topic’s first recorded change; a new topic
gets the next position from a transactional clock, independently of wall
time, and lists newest positions first. The clock and positions survive
reloads, restarts and VACUUM. Reads never create or change a position. A
step back drops only this derived index and clock; the retained creation
changes reconstruct it on upgrade. Existing saved orders and their revisions
are untouched.

One order for the reader's outcomes and one personal order per outline
level in an outcome they can read. Each is a row in the same table.
Scoped root rows are keyed by outcome, and folder rows by folder. The
keys distinguish roots, folders, and the old outcome-wide topic list,
even if a folder and outcome have the same ID. An order holds at most
500 entries (`LIMITS.order_ids`) and 32768 bytes for their IDs as a
JSON list (`LIMITS.order_utf8_bytes`), with a revision that only grows.
The entry count also bounds the fixed kind tags in a mixed order.
Schema version 34 adds the table (`outline_orders`,
one row per person and scope). Stepping back to 33 is
refused once anyone has placed an order, since the order would be lost.

## `outline.order_set`

A command like every other (`POST /api/command`, the CLI's command path),
recorded in the operations ledger, answered again with what it recorded
when its operation is sent again.

```json
{"kind": "outline.order_set", "operation_id": "…", "target": {"workspace_id": "W"},
 "expected": {"authority": {…}, "order_revision": 3}, "args": {"ids": ["t2", "t9", "t1"]}}
```

- `target: {}` orders the reader's outcomes. Use
  `{ "workspace_id": "W", "scope": "root" }` for mixed entries at an
  outcome's top level or `{ "workspace_id": "W", "folder_id": "F" }` for
  mixed entries inside a folder. The existing topic-only writer uses
  `{ "workspace_id": "W" }`.
- The outcomes and legacy topic-only orders use `args.ids`, each ID once.
  A mixed order uses `args.entries`. Each entry is
  `{"kind": "folder", "id": "F"}` or `{"kind": "topic", "id": "T"}`.
  The pair of kind and ID identifies the row. A folder and a topic can
  share an ID and be ordered independently. Each pair appears at most
  once. All lists have the bounds above (`INVALID_ARGUMENT` otherwise).
  An empty list places nothing.
- `expected.order_revision` is required: the revision the sender read. A
  different revision is refused (`REVISION_CONFLICT`, with the current
  revision in `current_versions`), so a late request from one device never
  undoes a newer order made on another.
- Outcomes: each must be one the reader is on. One they are not on, or one
  that does not exist, is refused with the same words (`FORBIDDEN`, "You can
  only place the outcomes you are on"), so a refusal tells nobody an outcome
  exists. Every order within an outcome requires read access to it
  (`FORBIDDEN` otherwise).
- A mixed order accepts only entries at its level (`INVALID_ARGUMENT`
  otherwise). The root holds top-level folders and topics without home
  folders. A folder holds its child folders and its home and alias topics.
  A missing folder is refused as `FOLDER_NOT_FOUND`. A topic with an alias
  appears at the root if it has no home.
- A committed result contains `workspace_id` (null for the outcomes),
  the submitted `ids` or `entries`, `order_revision`, and `changed`.
  A folder result also names `folder_id`. The same order again changes
  nothing (`changed: false`, the revision as it was).
- It writes one change in the reader's own scope (`outcome_order` or
  `topic_order`) and nothing to a topic's or outcome's, so no count, light,
  activity time or "new" moves, and no other reader hears of it.

## How it is read back

Every page of the `workspaces` view, and every page of `workspace_topics`
(the active, done and archived lists alike), carries the reader's order:

```json
"order": {"ids": ["w3", "w1"], "revision": 2}
```

For the mixed rail, request `order_scope: "level"` on each
`workspace_topics` page, along with `scope: "root"` or `folder_id` when
listing that scope. The response uses the revision of that level.

```json
"order": {"entries": [{"kind": "topic", "id": "t3"}, {"kind": "folder", "id": "f1"}], "revision": 2}
```

A saved entry that moved to another level or was deleted drops out of
the read without changing the stored revision. Until the mixed root has
a saved order, it uses the top-level topics and revision of the legacy
order. Each inherited ID can only place a topic, even if a folder has
that same ID. A later mixed root save keeps its own revision and
preserves the legacy order for older clients. Foldered topics use
their stable positions inside their folders until placed there.

Without `order_scope`, existing clients still read the outcome-wide
topic-only projection on every page and share its revision. The outcomes
order still leaves out outcomes the reader has left. With nothing placed,
an order has an empty `ids` or `entries` list and revision 0. Rows
keep their existing default positions. Folders use `position` and
topics use `list_position` outside Done. The page applies saved ranks
to the open and archived lists.

A client reads `order` for its ordered rows and `revision`. The
outcomes and legacy clients use `ids` strings. The mixed rail matches
rows by `entries` kind and ID. An answer with no `order` places nothing.
A malformed order is refused as the rest of the list would be.

## What the page shows

From what Core lists and what the reader placed (`placeIn`):

- What they placed keeps their order.
- What they never placed follows whatever Core lists just before it, or
  goes first when nothing is. When a folder has a personal rank, newly
  arrived topics lead the mixed list in Core's stable topic order.
  Moving one of them saves its new position with the rest of the level.
  Loading an older page keeps those topics in their existing places.
- What Core no longer lists simply drops out; an id the page does not know
  is passed over.

A move trades places with the neighbour shown (with a chip showing only
what is new, the next one shown; those out of sight stay where they are),
shows at once, and is sent in the background, one request per scope at a
time. Moves made while one is out go together in the next, fenced on the
revision the one before got. What is saved is everything shown, in its
order, with what an earlier save placed that this page does not show kept
after the place it had (`toSave`). A topic moves only within the list that
holds it (open or archived), never into another outcome.

The row moved keeps the focus, and a screen reader hears where it went
("Second moved to 3 of 9", or "Second is already first"). ⌘Z right after
puts the last move back, as a move of its own; once the keys leave the
outline the moves stay. Changed on another device meanwhile, the move is
refused, the page shows the order Core holds and says so. A move that could
not be sent puts the order back as it was and says why.

The page keeps one book of orders for the whole visit (`book`), so the
page's own topic list under the outcome being read and the outline's own
lists show the same order, and so does the side rail on an outcome's other
pages.

## Checks

- Core: `tests/test_outline_order.py`: per-viewer isolation, every list
  carrying it, refusal of outcomes the viewer is not on and of another
  outcome's topics, validation, the revision fence and retries, what drops
  out as it is read, and that nothing else changes.
- The merge, the move, what is saved, reading the shape and the sending:
  `tests/ui_outline_order.test.mjs`.
- In a browser, mixed siblings, drag, creation, and reload:
  `tests/mixed_rail_order_1050_native.mjs`.
- In a browser, by the real keys: `tests/outcome_rail_native.mjs` ("rail ⌘↑
  ⌘↓ move an outcome, and a topic within its outcome, …"), in Chrome for
  Testing and Safari's engine.
