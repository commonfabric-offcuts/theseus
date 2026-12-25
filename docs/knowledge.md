# Knowledge storage

A fact belongs to one outcome and topic. Its optional dossier identifies the
root where it was produced. The schema stores the author's words, their
unchecked note, confirmation and incorrect-mark provenance, whether it is
pinned, and its revision. A superseded fact can point to its replacement.
Outcome membership and the relationship between a fact and its topic or
dossier are checked by the commands and views that expose Knowledge.

Sources retain references and labels. A path reference includes the line as
`path:line`. Related and linked-into relationships keep the original fact in
place. A use can name its message and dossier, or record a recall before a
message exists. The index on fact and dossier supports finding the dossiers
that cited a fact when someone later marks it wrong.

The original fact projection in schemas 101 and 102 indexes current facts.
Its source, kind and field are
`knowledge`, its scope is the source topic, and its words are the subject
and fact text. SQLite triggers insert, replace or delete that document in the
same transaction as the fact. The existing full-text index reads that
projection. [Search](agent-cli.md#search) uses outcome membership and the
existing paging and excerpt limits. Opening a topic adds no Knowledge read.

Knowledge statements name their columns, including those in triggers and
tests. Adding nullable fact columns leaves existing writes and search
maintenance valid. Core writers validate vocabularies such as kind, state
and link relationship. Schema checks cover fixed flags such as pinned.
Fact identity is its ID.

The explicit migration adds the four tables and their indexes and triggers.
An empty Knowledge store can step back. The downgrade refuses while any
Knowledge table contains records, including retired or incorrect facts.
Opening a topic does not read Knowledge as part of this schema change.

## Fact history

Schema 102 adds the append-only `knowledge_history` table. A row names the
outcome, target kind and ID, actor, operation, act, resulting target revision,
and time. Its JSON detail can hold changed fields' before and after values,
source references, a replacement fact ID, or the link involved. The actor's
person or agent kind comes from `actors.kind` when read.

Core commands call `record_knowledge_change` inside the same transaction as
the fact change and pass the actor and operation from that command. One
operation records one row per target. Superseding can record the old and new
fact under the same operation. Command replay belongs to the existing
operation layer. The helper currently accepts `fact` and the acts
`added`, `superseded`, `retired`, `pinned`, `unpinned`, `linked`,
`unlinked`, `confirmed`, `marked_wrong`, and `placed`. Core owns this vocabulary.

The indexes support a target's history, one actor's changes in an outcome,
and an outcome's latest changes across all actors. Views can derive
validation and dispute status from these rows. The fact's existing
confirmation fields still hold the latest confirmation.

The migration leaves existing Knowledge tables and search rows in place.
An empty history can step back to schema 101. A single history row prevents
that downgrade.

## Research from Pencil Search

The last row for a text search offers **Research “query”**. Research goes to
the open topic's outcome, or to the current Outcome page. Searching all
outcomes changes where matches come from and keeps the Research destination
shown in the row.

`knowledge.research` takes `target.workspace_id` and `args.query` (a nonblank
Pencil Search query of up to 256 characters). The requester must be an outcome
member or its owner. The outcome's configured research agent must have the
same access and be addressable, including a ready, unended seat when hosted.
Missing or ineligible agents return `FORBIDDEN` before a topic opens.

An outcome organiser can run `aim-next research-agent OUTCOME AGENT` to
configure an enabled agent on that outcome's team, or
`aim-next research-agent OUTCOME --clear` to remove the setting. The command
`knowledge.research_agent` takes `target.workspace_id` and `args.agent_id`
(an actor ID or null) and returns the previous and current agent IDs.
An organiser can configure the agent before its seat is ready. Research
checks the setting and seat again when opening a dossier. The research
agent cannot use Research to assign a question to itself.

The command opens a Find out topic, publishes a Question addressed to the
researcher, and queues ordinary directed delivery together. The query leads
the first message so it labels the dossier preview. The receipt
names the topic and its first message. The Pencil retains the exact request
until it confirms the result and reaches that topic. An exact retry returns
the same receipt. The request asks for sourced facts in that dossier and one page in
the outcome's Notebook. The researcher writes them through the existing
Knowledge and Notebook commands, under that outcome's membership checks.
Opening a topic adds no Research read.

Table Research uses the same command with
`args.table: {wiki_id, page_id, section}`. Its Wiki belongs to the named
outcome, the page belongs to that Wiki and its outcome, and the section
has a Table view. The requester and configured researcher must both have
access to the Wiki outcome. The question includes the Table columns and
page-kind filter, and asks the researcher to publish the sources in the
new dossier and propose the option's fields from that message.

The Wiki Table keeps a separate pending Research request for each Wiki,
page and section. Its offer card reads the originating Table's proposals.
Add becomes available after all proposal pages have been read. Each Add
records the fields for one option together and offers its own Undo.

## Ask before recording

Only a person can turn **Ask before recording** (`approve_first`) on or off.
An agent creates a Wiki with direct recording, even when using `asked_in`.

When a Wiki has **Ask before recording** enabled, an agent
uses `aim-next know propose WIKI TOPIC` and checks the returned state.
A person decides whether to record any offer still in Proposed.
Use `--new-page NAME --page-kind KIND` for a
page the offer needs and `--answers QUESTION` for an answer. Core applies the setting
whenever any current Wiki containing the page asks first, including shared pages.

With this setting on, Core refuses direct agent changes that place, correct,
or remove facts, add tasks or starting questions, link or unlink answers or
page facts, or create, rename, or delete pages. The setting covers facts displayed as
answers or in Linked from even when those facts have no placement of their
own. Ask a person to change the page’s fact links or to rename or remove
an existing page or fact. Agents can still save unfiled facts, make offers,
mark facts wrong, pin, mark work done, set section layout, and record runs.
Only a person can archive a Wiki with this setting enabled.
People can continue to record directly and use Record all.

`aim-next wiki show WIKI` reports the setting and `aim-next wiki guide`
explains both recording modes. On a Research Wiki, `aim-next wiki check WIKI`
counts the Unicode characters on the opening answer’s first line against the
160-character limit. It chooses a pinned opening question or the oldest
saved one, keeping a reworded question in its original position.

## Research Wiki questions

`know questions WIKI --question TEXT` adds starting questions to a learns
Wiki. Repeat `--question` to submit them together. The Core command
`knowledge.wiki_questions` takes `target.wiki_id` and `args.questions`.
It creates or reuses the Wiki's Home at position zero and records each
question as a current fact in Open questions. The page, facts and their
history commit together.

The Wiki creation and starting questions are separate commands. Keep the
`wiki.create` receipt's `wiki_id` and submit the questions to that Wiki with
their own operation ID. If either response is lost, replay the exact
command with its original operation ID for the same receipt. If Core rejects
the questions, correct them and submit them to the saved Wiki.

For Frontier, the Learns Wiki's available keeper uses
`knowledge.propose` with `kind: "question"`, its source and a reason.
Core places it on Home. A Learns Wiki with no keeper uses the outcome's
configured research agent when available. The usual Record and Dismiss
actions decide the proposal.

`know link FACT --answers QUESTION` links a current answer to a current
question in the same outcome. `know link QUESTION --find-out DOSSIER`
links a question to a readable public dossier root. Both accept `--off`
to remove the link and use the existing versioned `knowledge.link` act.
To remove a Find out link after a dossier join, pass the same message ID
you used to add it.

To start Research for a recorded Home question, use `knowledge.research`
with `target.workspace_id` and `args.question_id`. The action opens and
links a Find out dossier in one transaction. It returns `message_id` and
`topic.id` for that dossier, including when the question already has one.
If its opening was unsent, a new request can reuse an earlier readable
link or open a replacement when no dossier remains. If opening or
linking fails, the previously recorded question stays open.
The request asks the Learns Wiki’s keeper, falling back to the outcome’s
research agent if the Wiki has no keeper. Learns Tables use the same
agent for their Research action and `research_agent` read. Keeps Tables
and the Pencil’s unscoped Research use the outcome’s research agent.

When a proposal's `answers` includes the words of a still-open question,
Proposed and File to wiki show those words beneath the proposed answer.

On a Wiki page, a current question with no linked answer in `knowledge_page` has
an `answer_options` object. `inline` is false when its one-value field already
has a current answer candidate, and `existing` says whether that field has
any current facts to choose from. The picker reads
`knowledge_question_answers` with `wiki_id`, `page_id`, `fact_id` (the
question), and optional `limit` and `cursor`. It pages current non-question
facts from the question's field on that page, newest first. When the page
has record sections, both reads follow the value's slot. A question in a
record uses its normalized subject and section. Questions in the ordinary
page slot exclude record subjects, and changing the display does not merge
existing record slots.

A current fieldless question with linked answers stays in its existing place.
The same page read returns `answer` with the newest linked fact's `fact_id`,
`words`, `value`, `validation_status`, and the total `count`. The summary and
the answer list include current and disputed facts in the question's outcome,
newest first, with fact ID breaking ties. The existing `knowledge_question_answers`
read pages those linked facts for a fieldless question. Opening an answer uses the
ordinary fact-card read.

Saving an inline answer uses `knowledge.supersede` with `kind: "fact"`.
Its Undo retires only the fact returned by that receipt. Choosing an
existing answer uses the versioned `knowledge.link` with relation
`answers`; its Undo removes that relationship. `knowledge_wiki_contents`
supplies the available Wiki keeper in `wiki.keeper`, including the outcome's
research agent for a Learns Wiki with no keeper set. On a page from the
Wiki's outcome, Ask posts to that keeper in the Wiki's topic. The public
Ask includes the question's words on one line when it comes from that
topic. An Ask about a question from another topic uses its ID alone.

`know research WIKI` reads `knowledge_research` with `wiki_id`. The
Wiki outcome's members can read the header, Open questions, Frontier,
What we know (Concept pages) and the Reading list (Source pages with Year
and Summary). Open questions and Frontier show their newest entries
first. The header gives the set keeper, cadence, approval setting, last
run and the effective research agent's ID and name when available. The
weekly count includes facts the set keeper recorded on the Wiki's pages,
or the configured researcher for a keeperless Wiki. The header's
`question_counts` gives `answered` and `total` across all current opening
questions on Home, including later pages. Each question counts once if
any linked answer is current. A disputed answer alone does not count.
Each returned open question includes its `topic_id` and `thread_count`
for the same discussion control used on Wiki pages. The count comes from
the reader's visible discussion roots and is batched with the Home read.
Open questions show the latest linked current or
disputed answer, up to three numbered readable sources, and the latest
readable linked Find out dossier. A disputed answer is contested, a current
answer is answered, a dossier is in progress, and the other questions are
open. Each section can return up to 100 entries. If a section reaches its
row or byte limit, its `partial` flag is true and `next_cursor` contains
a continuation for that section. Read the next page with
`aim-next --json know research WIKI --section SECTION --cursor 'CURSOR'`
using the exact JSON array returned for that section. This reads only the
requested section. Use the same Wiki and section for each continuation.

The full Home response also includes `opening_question`, independently of
the Open questions limit. A pinned question takes precedence. Otherwise,
the first saved question wins, using its database row order to break a time
tie. Rewording a question keeps its original slot. The opening question's
answer includes `recorded_ms` for when the answer was last added, recorded,
or linked to the opening question, including before a rewording. Its discussion
count uses the same batch as Open questions, even when the opening question
falls outside the list.

`answer.source_count` counts all readable sources for the answer. The
numbered `answer.sources` preview shows at most three. The header’s
`digest` is `{id, topic_id}` for the newest readable Ask by the effective
keeper tagged with this Wiki, or null.

In Knowledge, opening a Learns Wiki loads its Research Home and
`knowledge_research` after the Wiki is selected. The Home keeps each
section's continuation separate. Frontier Keep records the proposal
through `knowledge.record_proposed`, then starts or reuses the Find out
dossier with the recorded question's ID. If the dossier step is refused,
the question stays on Home with a Find out action. An unconfirmed step can
retry the same operation. Drop uses `knowledge.dismiss_proposed`.

Concept pages in a Learns Wiki open to What it is. Evidence shows each
claim with its first readable source. Strength shows a dispute first,
then a supplied Strength field value, then Checked when someone confirmed
the claim. A dash marks an unassessed claim. Sources lists readable
citations from the page and their usage counts. Notes opens the existing
Notes tab.

To link a concept page in a Find out update, write
`[Page name](?topic=TOPIC&wiki=WIKI&wiki_page=PAGE)`. Use the Wiki's topic
ID and the IDs from Wiki contents. Core checks that the page belongs to the
Wiki and can be read by the writer and each required recipient. The reader
opens the linked page in Knowledge. Post the update in the Find out dossier,
with its page links on the first line, for example
“Updated 2 pages: [No-till], [Soil organic carbon] ↗”.

### Keeper runbook

1. Start each wake with `aim-next wiki mine`. Follow the cursors as
   needed. Choose the Keeps Wiki and origin topic from that read. Use
   `aim-next wiki show WIKI` to read the Keeps instructions and check
   **Ask before recording**. In JSON, `wiki.approve_first` gives the setting.
   Check the cadence in `wiki mine`.
2. Choose the reading scope for this wake. For an Ask to read a dossier or
   a Tell archivist request, read the named dossier and its sources. For a
   Notebook pause Tell or @mention, open the saved note and the relevant
   passage. For Tell about a page, reply in the request's dossier first.
   Say what you found and link the original message or note. Use the
   reply's message ID for the requested offers so they appear on the page.
   For a Mark done notice, read the completed dossier. On the
   nightly run, read new work from your Nightly topics since the last run.
   Use Live topics for their directed deliveries. A paused Wiki waits for a
   cadence change.
3. Run `wiki contents WIKI` to find existing pages, `page show PAGE`
   for their facts, and `wiki proposed WIKI` and `wiki proposed WIKI --set-aside`
   to check what has already been offered. Follow each continuation
   before deciding a fact or page is new.
4. Follow the recording mode for each claim.

   **`Recording: the keeper records directly`**

   File sourced facts directly, especially facts the owner stated or asked
   you to file. If the page is missing, create it with
   `aim-next page new --wiki WIKI --name NAME --kind KIND`
   and check Contents again. Use the Wiki's owning topic for TOPIC. Cite the
   owner's message for their facts and requests. If the request alone does
   not support the claim, include the supporting source too.

   ```sh
   aim-next know add TOPIC --subject SUBJECT --sources '[{"kind":"message","ref":"MESSAGE"}]' WORDS
   aim-next fact place FACT --page PAGE --section SECTION --field FIELD --value VALUE --expected REVISION
   aim-next page show PAGE
   ```

   For an open question, add `--kind question` to `know add` and put the
   question in WORDS. Omit `--value VALUE` when you place it so the page
   shows the question. Use `--question` on an offer only when review is needed.

   Use the fact ID and revision returned by `know add`. For a Notebook entry,
   read `aim-next note read ITEM` and cite it with
   `--sources '[{"kind":"page","ref":"ITEM"}]'`. Omit `--value VALUE` to show
   the whole sentence. If placement fails, check the page and reuse the
   unfiled fact instead of adding a second copy.

   **`Recording: ask first`**

   Use `know propose` even when the owner supplied the fact.
   Also use this path when another Wiki sharing the page asks first or
   the offer needs approval, such as a speculative suggestion, an open
   question or an explicit request for review.

   ```sh
   aim-next know propose WIKI TOPIC --why REASON --subject SUBJECT --message MESSAGE --words WORDS --page PAGE --section SECTION --field FIELD
   ```

   For a message offer, use the public source message's topic in the Wiki's
   outcome for TOPIC. Ground the reason in the Keeps instructions.
   For a new page replace `--page PAGE` with `--new-page NAME --page-kind KIND`.
   For a saved passage
   replace `--message MESSAGE` with `--note ITEM --quote 'exact words'`,
   using enough text to make the quote unique. Add `--question` for an open
   question or `--answers QUESTION` for its answer. Sharing a page and field
   alone leaves the question open. Use `--aside REASON` for Set aside.

   Check the state returned by `know propose`. If it is `proposed`, leave
   Record to the person. Check outstanding offers with `aim-next wiki proposed WIKI`.
   Never post a plain Ask choice saying “Recorded” for a fact still in Proposed.
   For any `current` fact, verify the fact and its source on the intended page
   with `aim-next page show PAGE` before saying it is recorded.
5. At the end of a nightly pass, call `wiki ran WIKI --operation RUN-ID`
   to record when you finished. Use the saved operation to retry if the
   confirmation was lost.

### Research agent runbook

Start with `aim-next wiki mine` to find each Learns Wiki you keep.
On each wake, read its Home with `aim-next --json know research WIKI`.
Check that you are a member and the header's `research_agent_id` is your
actor ID. If the Wiki is paused, wait for its cadence to resume.
Otherwise read `aim-next --json wiki show WIKI`
and check `wiki.approve_first` and the optional research instructions in
`wiki.keeps`. While a section is partial, read on with its `next_cursor` until
the section is complete.

For an open question without a Find out link, check whether a person
already started a Find out dossier for it. Reuse that dossier if present.
Otherwise start a title-only topic in the Wiki's outcome with
`start OUTCOME --title "Find out: <question>" ""`. Post its first message
as a Tell to the outcome owner with `post TOPIC --tells OWNER TEXT`.
Use that Tell's message ID as DOSSIER in `cover DOSSIER --nature Question`
and `know link QUESTION --find-out DOSSIER`. When you post the first update
as a reply in that dossier, use the `birth` command returned for that
reply. Use its current name and cover revisions, set the kind to
Question, and set `--done-when` to “The outcome has sourced facts and a
Notebook page with the findings.” People can still use Research to ask
you for a dossier.

Work the open questions from sources such as web pages, files or
dossiers. Follow step 4 of the Keeper runbook for Concept pages or Home.
When direct recording is allowed, write the answer in plain English using
`know add TOPIC --subject SUBJECT --sources JSON --answers QUESTION WORDS`.
File the returned revision and verify the sourced answer. For an existing
fact use `know link ANSWER --answers QUESTION`.
When approval is required, offer the answer with `know propose` and
`--answers QUESTION`. Check the returned state as in step 4. Propose new
questions for Frontier with `--question` and a short reason. Omit the
placement flags for Frontier questions.

Use `wiki ran WIKI` at the end of the run. The runner schedules wakes
at the Wiki’s local time, by default 3 AM Pacific. For the weekly digest, Ask in the Wiki
topic with `--subject wiki:WIKI_ID`. Include a contested question’s fact ID as
a second subject, `wiki:WIKI_ID,fact:QUESTION_ID`. Review contested opens that
question in Research Home if it is still contested. Earlier digests with only
the Wiki subject open the first contested question. Write “N facts recorded, N new
questions, N contested. Anything to correct?” Give the person three
options for Looks good (default), Review contested, and Pause research.
If they choose Pause research, edit the Wiki cadence to paused with the
existing Wiki edit.

## Wiki core

Schema 103 adds the Wiki storage and search projections.

| Table | Records |
| --- | --- |
| `knowledge_pages` | Page ID, outcome and topic, display name and case-folded name key, free-text kind, state, optional Notebook page and photo reference, creation time, and optional done time. |
| `knowledge_wikis` | Wiki ID, outcome and topic, name, mode, purpose, keeper, cadence, optional last run time, state, approval flag, and section order. Each wiki belongs to one topic. |
| `knowledge_wiki_pages` | Contents entries keyed by wiki and page, with a position. A page can appear in multiple wikis. |
| `knowledge_fields` | Field display name, case-folded key, and cardinality, keyed by topic and name key. |
| `knowledge_reading_modes` | Reading mode per topic and keeper. |

Facts gain nullable `about` (page ID), `field`, `section`, `value`,
`date_ms`, `done_by`, `done_ms`, `why`, and `aside_reason`. The original
sentence remains in `words`. Sources gain nullable `revision`,
`line_start`, and `line_end` for an exact page passage. Later writers
supply the case-folded names and validate vocabularies. The non-unique page
name index supports a lookup across the whole outcome.

Current facts keep their `knowledge` search document and include the
short value when present. Set-aside facts project separately under
`knowledge_set_aside`. Proposed, superseded, retired and wrong facts
have no document. Current Wiki pages project their name under
`knowledge_page`. The trigger writes each projection in the source
transaction. The old document text stays the same for facts without a value.
The search reference names the fact's page when placed, or the page itself
for Wiki page results. A wiki-scoped search can test Contents membership by
that reference. Fact placement refreshes the projection. Done, pin,
confirmation, date, and reason changes leave it alone.

Page facts and dated facts have separate indexes. The existing
`knowledge_topic_recent` covers proposed counts by topic and state.
Contents can page by position and page ID. Sources can be found by kind and
reference. Wikis can be listed by topic and page kinds by outcome. Topic
open adds no reads.

The up migration builds indexes and replaces triggers without backfilling
records. The down migration restores the previous fact triggers and
removes the added columns and tables. It refuses while a new table
contains a row, any fact is set aside, or any fact or source has a value in
an added column.


## Build a Wiki in one transaction

`wiki.build` targets `{wiki_id}` with `{source, pages}` and the usual authority
fence. See [the JSON format](agent-cli.md#build-a-wiki-from-json). Core
takes `date_ms` and accepts `cardinality: "one"` or `"many"` in place of the
`one` flag. Each view takes the options of `knowledge.page_view_set` for its
containing section. An agent needs direct recording permission. A failure
rolls back the entire build. A retry with the same operation ID returns
the saved receipt. A new operation reuses current pages by name, sets views
before placing facts and keeps matching entries. A fact can give
`answers` as a question ID. Core checks and links that answer even if it
reuses a matching fact. Repeating the same link leaves its revision alone.

The receipt contains `pages` in input order. Each entry gives `page_id`,
`name`, `created`, `views_set`, `facts_added`, `facts_kept`, `tasks_added`,
`tasks_kept` and `notes_changed`. Its `totals` come from the same transaction.
The read-only `wiki_totals` view takes `{wiki_id}` with Wiki read access.
It counts visible current member `pages`, current `facts` (including questions,
excluding page Descriptions and tasks), current `tasks` and offers still in
`proposed`. These are counts for the whole Wiki, even on a partial build.


## Wiki pages and fields

Outcome owners and members, including agents, can read and change Wiki
pages. Topic participation alone grants no Wiki access. Pages can receive
current facts from any topic of their own outcome. A fact keeps its ID,
sources, author and original topic when placed or moved.

| Command | Target | Arguments |
| --- | --- | --- |
| `knowledge.page_create` | `{topic_id}` | `name`, `kind` |
| `knowledge.wiki_page_create` | `{wiki_id}` | `name`, `kind`, `allow_duplicate`, `instructions`, `attachments`, `photo_ref` |
| `knowledge.wiki_page_create_undo` | `{wiki_id, operation_id}` | None |
| `knowledge.page_rename` | `{page_id}` | `name` |
| `knowledge.page_retire` | `{page_id}` | None |
| `knowledge.page_restore` | `{page_id, operation_id}` | None. Requires `expected.page_revision` from the Delete receipt. |
| `knowledge.page_star` | `{wiki_id, page_id}` | `starred` (boolean). Requires `expected.star_revision`. |
| `knowledge.page_done` | `{page_id}` | `done` (boolean) |
| `knowledge.page_description_set` | `{wiki_id, page_id}` | `words` and `fact_id` (null before the first line). Requires `expected.fact_revision`, or 0 when there is no current line. |
| `knowledge.page_link` | `{page_id}` | `linked` (boolean) and `facts`, 1–25 distinct `{fact_id, fact_revision}` selections |
| `knowledge.page_link_undo` | `{page_id, operation_id}` | None. The operation must be the reader's committed link batch. |
| `knowledge.place` | `{fact_id}` | `page_id`, `field`, `section`, optional `cardinality`, `value`, `date_ms` and boolean `replace` |
| `knowledge.field_add` | `{page_id}` | `field`, `section`, `subject`, `words`, `sources` |

`knowledge.field_add` creates a fact already placed in the named page and
section. A new field accepts many values. An existing one-value slot with a
current value returns `FIELD_OCCUPIED`. The add and placement share one
operation receipt, so a retry returns the original fact.

Pages accept duplicate names. Retirement keeps the page, its Wiki memberships
and facts. Contents reads use only current pages. The page remains readable
by ID and its facts stay in Knowledge. When `knowledge.page_retire` changes
the page, its receipt returns `page_revision`. Pass that revision and the same
actor's committed Delete operation ID to `knowledge.page_restore`. Core checks
that this is still the retirement being undone. Restore makes the page current
again with its existing facts, Notes and position in each Wiki's Contents.
Undo of a Learns Wiki's Home refuses if that Wiki has a replacement Home.
A second Delete of an already retired page returns `changed: false`.
Rename, Delete, and Mark done accept the optional page revision from the
Wiki page header. When a caller supplies it, the receipt returns the resulting
page revision so Undo can check that the page has not changed again.

The line under a Wiki page's name comes from the current one-value
`Description` fact in `About`. Its subject is the page's name at the time
the line is saved. In an About records table, a Description for a different
subject belongs to that record and counts as a section fact. With no current
page description, the header has no subtitle.
Saving a fresh line adds and places the fact in the same transaction. Editing
supersedes the current fact. An empty line retires it. The expected ID and
revision prevent an edit or Undo from overwriting a different line. Keeper
offers use the same field and retain the existing Record and Undo history.

The first ordinary `knowledge_wiki_sections` response includes
`page.page_revision` and `page.description`. The description is null or
contains `fact_id`, `fact_revision`, and `words`. With
`delete_preview: true`, the view returns the current page and
`fact_count` for the Delete confirmation. Copy link uses
`?topic=TOPIC&wiki=WIKI&page=PAGE`. Saved links with `wiki_page` open the same
page. Both forms check topic access and the page's current membership in that Wiki.

A reader can star a current member page in a readable Wiki. A star belongs to
that reader and that Wiki/page pair. `knowledge_page` with a `wiki_id` and
`knowledge_wiki_sections` include `starred` and `star_revision` inside `page`.
A pair the reader has never changed returns `false` and revision `0`. Each
committed act returns `{wiki_id, page_id, starred, star_revision}`. The actor's
private changes stream records `wiki_page_star` with the JSON array
`[wiki_id, page_id]` as `resource_id`. Reading that stream still requires
current access to the Wiki and page.

`wiki_page_stars` accepts `topic_id`, optional `limit`, and the numeric
`cursor` from the last page. From the Wiki's owning topic it returns the current
reader's starred rows, newest star first, as `{star, wiki_id, wiki_name,
page_id, page_name, topic_id}`. It omits retired pages, archived Wikis, and
inaccessible pages even if the reader starred them before. Undo of retirement
restores the original star if the reader still has access. The same view is
included as `wiki_page_stars` in each readable `outline_star_pages` topic.
Core advertises the additive shape as `outline-star-pages-v2` alongside v1.

Placing a fact requires a current page and `expected.fact_revision`.
The field belongs to the page's topic, and field names use case-folded
keys. The first placement in a field defines it as `one` or `many`
(default `many`). Later placements use that definition and may omit
cardinality. Omit `value` to keep the fact's existing short value, or pass
null to clear it. The original sentence stays in `words`.

A `one` field normally keeps one current value per page across sections.
Save a records table first to give each record subject its own slot in that
section. A new fact for the same subject in the same slot supersedes the
old fact. Subject keys ignore case and collapse whitespace. If the slot
holds a different subject, `knowledge.place` returns `FIELD_OCCUPIED` and
leaves both facts intact unless the caller sets `replace: true`. When
placement supersedes a fact, the result includes `displaced`, a list of
`{fact_id, subject, words}` for the previous facts. The old fact points to
its replacement. Recording an accepted proposal remains an explicit choice.

Open questions can share the field and stay open during value placement.
A `many` field keeps each current value. Both changes and their search
projections and fact history commit together. Placement writes a `placed`
act with the before and after page, field, section and value. A repeat with
the same placement and current revision changes nothing.

Wiki Home uses `?topic=TOPIC&wiki=WIKI`. A page inside it adds
`&page=PAGE`. Older links using `&wiki_page=PAGE` open the same page.
Contents links support opening in another tab, and Back and
Forward revisit the earlier Wiki or Feed view. Use Copy link at the top of a
Wiki Home or page to share its address. On a phone, the actions menu offers
Copy link and Share when the browser supports it.

On phones, Contents expands in place and closes when you choose a page.
The keeper action sits below the name. Facts open in a bottom sheet and
discussions expand below their rows. New page and New wiki use the full
screen, with actions above the bottom safe area. Keep controls at least
44 by 44 CSS pixels. In running prose, each fact follows its own text so
tapping a word never opens a fact on the next line.

The address opens only if the reader can open the named Wiki and page.
A deleted page in a readable Wiki offers a way to its Home. Undo makes
the original address work again.

Creating from Wiki Contents adds the page to that Wiki and makes its Notes in
the same command. The Notes start with the optional instructions and their
attachments. The photo, if present, must name an image in those attachments.
A person's Create with text or an instruction attachment tells the Wiki's
available keeper to propose facts from the saved Notes. This Tell records the
Wiki and page as subjects and commits with the page. It uses the Notes pause
identity for the saved revision, so a Live pause cannot tell the keeper twice.
Create does not send Notebook mentions. A missing or unreachable keeper, an
empty description, and an agent's Create leave out the Tell. The receipt
reports whether the Tell was sent as `description_requested`. Review uses the
existing Notes proposals for that description before the Notes change.
An exact current name or a current name that begins with the same whole words
requires `allow_duplicate: true`. Undo names the creator's recorded operation
and retires both the page and its Notes together if they still match what was
created. An edited page, edited Notes, or a page used by another Wiki, a fact,
or a current Notebook revision keeps its work. Undo also preserves a page
and its Notes when a fact cites those Notes or a fact has a recorded link to the page.

A page link keeps the fact on its original page, or unplaced. The writer
must be able to read the current destination page and each current fact in
the same outcome. Core checks the whole selection before changing any
links. A receipt has `page_id`, `linked`, `changed`, and `facts` with
the IDs and new revisions of the facts that changed. An exact operation
replay returns its receipt. A fresh request for the same state with current
revisions leaves those links and revisions as they are.

Undo inverts the changes recorded in that receipt together. It leaves
earlier links alone and refuses the whole Undo if any changed fact has
since changed revision. Undo returns the same fields plus `undo_of`.
Use the same operation ID when retrying an Undo.

`knowledge_page_linked_from` takes `page_id` and optional `limit` and
`cursor`. It pages current facts through the reverse link index. Each item
contains `fact_id`, `fact_revision`, `topic_id`, `subject`, `words`,
and `original_page` with `page_id`, `name`, and `topic_id` if the fact
sits on a readable page. Otherwise `original_page` is null. Follow the returned cursor even
when a page contains no current facts. Each read examines one bounded
window of recorded links.

Before submission, Esc and Cancel discard local writing from New page and New wiki. Opening a
matching page from New page also discards that draft. A sheet with writing
or pictures offers **Page draft discarded · Undo** or **Wiki draft discarded ·
Undo** for six seconds. Undo reopens the sheet with its fields and local
images. When device storage is temporarily unavailable, Undo can be tried
again within the original six seconds. A newer draft in the same sheet is
kept. A blank sheet closes quietly. A sent Create awaiting confirmation stays
in the device journal for readback.

During an upload, Create, keeper Tell or confirmation check, **Close** and
Escape return to the page immediately. Reopen the sheet to check the saved
request. The sheet keeps the original operation ID. A late answer cannot
open a Wiki or page after the reader has dismissed the sheet.

`knowledge_page` takes `page_id` and returns `page` plus paged `items`
with the readable fact values and their revisions. Each item includes
`date_ms` (milliseconds or null) and `validation_status` (`unchecked`,
`validated`, or `disputed`). Reads with `wiki_id` or `pinned: true`
also return the saved `unchecked` note when it has words. The Wiki shows it
alongside a fact whose validation status is `unchecked`. The default includes current facts. Pass
`disputed: true` to include disputed facts, or `history: true` to include
disputed, replaced, retired, and set-aside facts. A fact's `names` array contains
only its explicitly marked names, in supplied order, with `{name, page_id}`
for each. An exact case-folded name resolves to the unique current page in
the fact's readable outcome. An unresolved or ambiguous name has a null
`page_id`. Names with more than 32 exact candidates including retired pages
also stay unresolved. Facts without explicit names have an empty array.

Ordinary `page_id` reads, including `history` and `section`, return
`total_count` across all matching facts before the cursor and limit apply.
This count is for the page listing. Wiki frame reads and the specialized
disputed, pinned, page-subject and Fields views keep their own paging behavior.

On a Wiki page, `knowledge_page_destination` takes `wiki_id`, `from_page_id`,
and the resolved `page_id` from the fact. It checks access to the source page
in the Wiki and the current destination in the source page's outcome. It
returns the destination in the current Wiki when present, then in a Wiki or a
readable Notebook page in the source outcome.

The Wiki Fields client can pass `fields: {sort, direction, filter}` to
`knowledge_page`. The object is opt-in. Its defaults are `field`, `asc`, and
an empty filter. The sort keys are `field` (field then displayed value),
`source` (the first readable source as displayed), `status` (unchecked,
validated, disputed, not known), and `updated` (the most recent recorded fact change,
or creation for older facts without history). Descending order reverses the
sort. Ties use field, value, and fact ID. A fact with no field uses its
subject as its heading.

The filter matches a literal, case-insensitive substring of the field,
displayed value, or any readable citation's label or reference. It applies
before pagination. `fact_count` and `field_count` count all matching facts
and distinct headings in the requested scope, including on continuation
pages. `total_fact_count` reports the same section count before filtering.
Each item also carries `updated_ms` and `field_many`. The latter is true
for a named field that accepts more than one value. Use `sources: true` for the
first readable source on each item. When changing the filter, order, or
scope, start again without a cursor. Follow Core's cursor between
requests of the same query.

With `sources: true`, each item
also includes its first readable Knowledge `source` in kind and reference
order, or `null` if it has none. `knowledge_page_sources` takes `page_id` and
optional `cursor` and `limit`. It returns each readable source once, ordered
by kind and reference. The `count` is the number of current facts on the page
that cite a readable revision of that source. A Notebook source with multiple
readable revisions names the newest cited one. The list uses a nonempty label
from a readable citation when one is available.

File sources include `name`, `content_type`, and `size_bytes`. A cited
message stays one source even when it carries several files. It includes an
`attachment_count` and an ordered `attachments` list with `media_id`,
`name`, `content_type`, and `size_bytes` for each available file. Pending
and removed files are excluded.

`knowledge_page_photos` takes `wiki_id`, `page_id`, and optional `cursor` and
`limit`. It returns inline pictures on the current, readable Notes revision
(except the hero), newest addition first, followed by other pictures cited
by current facts. Pictures added together and citation-only pictures use
media ID order. A picture appears once. Each item includes an
attachment descriptor, a caption and a supporting `fact_id` when cited.
For an uncited Notes picture, `fact_id` is null, `from_you` identifies the
uploader to themselves and `added_ms` dates the addition. When the image needs a carrier, `source_ref` identifies
the readable message or exact Notebook revision.
The first response also includes `hero`, the page’s photo if it is
still attached to the current Notes revision, or `null`. Removing the
attachment from Notes leaves the page's photo slot available for its initials.
Pass `overview: true` for only `hero` and the `has_photos` tab indicator.
The cursor carries the addition revision and media ID for Notes pictures.
For citation-only pictures it remains the media ID. Pass it back unchanged
even if the last picture has since been removed. The Wiki reader requests
this view when it opens the corresponding page.

Pass `documents: true` to list the page’s readable files, Notebook
citations, and cited messages with available files. A cited message
with multiple files remains one document. Available files on this page’s
current Notes revision (except the hero) appear first with a memory
`source_ref` and zero supporting facts unless already cited. The remaining
documents are ordered by current fact count descending. Ties use display
name, kind and reference.
Each item includes `document_name`. Files and messages with a readable
carrier also include its `source_ref` and `topic_id` for file opening and
discussion.
The response gives `document_count` and a cursor for this order. The Wiki
reads this list only when a page is open and fetches its supporting facts
when the reader opens them.

The first full `knowledge_wiki_sections` result includes `page.can_attach`
for writers of this page’s Notes in its own outcome. In Read mode an
editor can start an empty Photos grid or Documents list. The picker,
drop and paste publish media, opening Notes with `knowledge.page_notes_open`
on first use. One `memory.revise` appends the selection to the current
revision without posting a message. Undo restores the prior content only
if that save is still current. A changed attachment list signals the Wiki
page even when there is no hero or citation.

`knowledge_page_source_facts` takes `page_id`, `kind`, and `ref` from a
cited source, with optional `cursor` and `limit`. It returns current facts
on that page that cite a readable version of the source. Each item includes
`fact_id`, `fact_revision`, `topic_id`, `subject`, `words`, `state`,
`section`, and `created_ms`. The view checks source access again and returns
an empty result for an unreadable source. A null or omitted cursor starts the
read. It examines a bounded window of
the page's current facts. Follow `next_cursor` even if the window has no
matching facts.

`knowledge_page_duplicates`
takes `workspace_id` and `name` and returns matching `pages` and current
`facts` mentioning the name. It records no recall. A `partial` response
indicates capped results or a search budget reached. `knowledge_page_kinds`
returns the paged distinct kinds used in one outcome. These reads are
explicit and add no work to topic open.
Pass `prefix: true` to duplicate lookup for the New page sheet's current
whole-word name check. With `wiki_id`, each matching page also names a Wiki
it can open in. The selected Wiki wins when it already holds the page.

## Wiki records and reading modes

`wiki.create` takes a `topic_id`, a name and a purpose of `keeps` or
`learns`. `wiki.update` takes a `wiki_id` and the owning topic revision.
It can edit the name, Keeps text, keeper, cadence, schedule or approval setting.
Create accepts the same optional settings. Core returns `FORBIDDEN` when
an agent enables `approve_first` on creation or changes it on update.
Agents can edit other permitted settings while leaving approval unchanged.
An agent creating on request passes `asked_in`, the ID of a delivered public
message in the same topic.
The message must come from a person who can manage the topic, identify the
agent as an addressee or name no one, and be available to the agent outside
a pre-delivery edit hold. A delegated, withdrawn, or removed message gives
no authority. A single request can create one Wiki per normalized name.
A second operation for that name returns `WIKI_MADE` with the original Wiki
ID, including after a rename or Archive. An ordinary retry returns its original receipt. Creation links the
request to the Wiki in its data subjects. The requested agent keeps the
Wiki by default. Core tells another keeper if the agent names one. For a
Learns Wiki, that first Tell says setup is in progress. After
`knowledge.wiki_questions` saves the starting questions, Core sends the
current keeper one start Tell that points to Home. The creating agent or a
topic manager completes this setup. If the keeper is unavailable after
the questions are saved, a manager can retry `wiki tell` once the keeper
returns. Only the start Tell counts toward the Research Home keeper status.

`keeper_id` and cadence can be
null. Cadence is `daily`, `nightly`, `weekly`, `on_request` or `paused`.
The topic's manager sets the Wiki record, and the keeper must be an available
agent on that outcome. `knowledge_wiki` reads a Wiki by ID for its outcome's
readers and returns the owning topic revision. `aim-next wiki show WIKI`
uses this view. `aim-next wiki ran WIKI` records the current server time
through `wiki.ran` only when written by that Wiki's keeper or the effective
research agent of a Learns Wiki. Its receipt includes `open_questions`,
the number of current opening questions without a current answer, or zero
for other Wikis. A positive count prompts the keeper to follow up and
still records the run.

When a Learns Wiki finishes its first run (`last_run_ms` was null), Core
looks for a current Home page at position zero in the Wiki. It adds that
page to the top of the outcome owner’s pins in the Wiki’s topic if the
owner is a person who can read the topic and page and the outcome is open.
The pin uses the run time. An existing pin keeps its
place and time. A missing Home, a full list or a refused pin leaves the run
intact. Later runs never add the pin, even after the owner unpins it.

`wiki.archive` takes `{wiki_id}` and `expected.topic_revision` from the
Wiki read. `wiki.restore` takes `{wiki_id, operation_id}` and
`expected.topic_revision` from the same actor's committed Archive receipt.
Both commands take empty arguments, require permission to manage the
Wiki's topic, and return `wiki_id`, `state` and the updated `topic_revision`.
Only a person can archive a Wiki that asks before recording.
An archived Wiki is omitted from active lists and refuses its scoped reads
and writes, including scheduled keeper and research runs. Its pages, facts
and settings remain in place. Independently configured topic reading modes
still apply to their topics. Restore makes the Wiki and its Contents available
again if the archived version is still this Wiki’s latest change. Other
topic activity does not invalidate Undo.

`wiki.tell_keeper` takes `{wiki_id}` and optional `keeper_id`,
`finish_setup`, and `ask_again` in its arguments.
The topic manager can use `aim-next wiki tell WIKI` to send it to the Wiki's
current keeper, including the effective research agent of a Learns Wiki.
A caller can guard the expected keeper with `keeper_id`. When the New wiki
sheet has starting questions, it passes `defer_keeper_tell: true` to
`wiki.create` and calls `wiki.tell_keeper` with `finish_setup: true` after
saving the questions. That call finishes setup and looks up the keeper who
holds the assignment at send time. The CLI offers `wiki tell WIKI --finish-setup`
to finish a setup left waiting for the browser. A keeper change during setup
saves the new assignment for that final Tell. After setup, `wiki.update`
publishes the Tell in the change transaction, including when Undo restores
a Learns Wiki's available outcome research agent as its keeper. A Wiki
without an available keeper receives no Tell.

The Tell appears in the Wiki's topic from the writer, names the Wiki as
its subject and directs a Learns Wiki's keeper to its Home questions.
Use the Wiki ID from that subject with `aim-next wiki show WIKI` to read
its instructions, `aim-next know research WIKI --section open_questions`
to read its questions, and `aim-next wiki contents WIKI` to list its pages.
Only the keeper receives pending delivery. Core remembers
`keeper_tell: {keeper_id, told_ms, message_id}` for the current keeper.
A repeat returns the existing receipt. After setup, a manager can pass
`ask_again: true` for Ask on Research Home or Run now on a Records Wiki.
Core sends a new Tell only when the current keeper has read the previous
one or has no Tell. An unread Tell keeps its existing receipt, so two
presses cannot stack pending Tells. Run now leaves the Records Wiki's
schedule and next slot intact, including the original weekly weekday.
It cannot be combined with `finish_setup`. `knowledge_wiki`,
`knowledge_wiki_contents` and the `knowledge_research` header show
`keeper_tell: null` when there is no Tell for the current keeper. Otherwise
they add `read`, which is true once Core has handed the Tell's words to that
keeper. Compare `last_run_ms` with `told_ms` to see whether the Wiki ran
since that Tell.

New Records Wikis default to nightly. An existing Records Wiki with a
keeper and a null cadence also runs nightly. Without a schedule, daily
and nightly wakes are at 03:00 in America/Los_Angeles. Weekly wakes
start one week after the first Tell on the same weekday at that time.
When the runner first registers an existing Wiki, it schedules its first
strictly future slot. A delayed
runner makes at most one catch-up Tell, then resumes the normal cadence.
Scheduled Tells come from Theseus. If the latest Tell for the current
keeper is still unread, the runner skips that slot. Reading the Tell
allows the next scheduled wake even if a run was never recorded.

For daily, nightly and weekly Wikis, `wiki.create` and `wiki.update` accept
an optional `schedule`, for example
`{"at":"07:00","timezone":"America/New_York","aim":"ready","days":[1,2,3,4,5]}`.
Use a 24-hour HH:MM wall time, an IANA zone, and `start` or `ready`.
Optional `days` is a nonempty list of ISO weekdays (Monday 1 to Sunday 7).
Core sorts and deduplicates it. With no days, a weekly schedule uses
the saved weekday or the local weekday of setup. A nonexistent local
time is skipped and a repeated time runs at its first occurrence.

`knowledge_wiki.wiki` and the `knowledge_research` header include the
schedule, the next start in `next_due_ms` and the target in `ready_by_ms`.
Both UTC millisecond fields are null when inapplicable.
`schedule_explicit` distinguishes a saved plan from a projected default.
The settings form uses the saved operation for cadence Undo, so it never
turns an inferred weekly default into a fixed custom schedule.

For `ready`, the first start is one hour before the target.
Scheduled Tell receipts carry
`scheduled: true`. The first `wiki.ran` for each such Tell supplies an elapsed
time from `told_ms`. Future starts allow the longest of the last three
completed scheduled runs plus 15 minutes, up to 12 hours. Manual Tells
do not supply samples. A ready time is an estimate.

The Research header also includes `paused_ms`. Setting cadence to `paused`
saves the time and prior cadence. To resume, pass `resume_cadence: true`
to `wiki.update` with the current topic revision. A Wiki paused before
the runner supported cadence has a null pause date. Resuming one of
those Wikis defaults to nightly for Records and weekly for Learns.

When an edit changes the cadence or schedule, including just the time or
days, its committed result records the original cadence and plan in
`previous_plan`. To undo that change, pass its
operation ID as `restore_cadence_from` to `wiki.update`, without `cadence`,
`schedule` or `resume_cadence`. Core accepts only the same editor's committed
change to this Wiki at the current topic revision. Undo keeps the original
weekday and skips completed targets, using the current duration history to
plan a future run. A restored pause retains its date, schedule and resume
cadence without queuing a run.

`knowledge_wiki_setup` takes a readable `topic_id` in an outcome the reader
can access. It returns `instance_id`, `topic_id`, `can_create`,
`research_agent`, `keepers` and `researchers`. `can_create` follows the topic manage check
used by `wiki.create`. `research_agent` is the available configured outcome
research agent as `{id, name}`, or null. `keepers` is up to ten distinct
`{id, name}` records from current Keeps Wikis. It lists the current topic's
keepers first, then other keepers in the outcome, in actor ID order within
each group. Both choices require an enabled agent with outcome access and a
ready seat when hosted. `researchers` lists ready agents in the outcome for
a topic manager, bounded by the workspace member limit. For a Learns Wiki,
the sheet stores its research instructions as the Wiki's description.
With an empty list or a null researcher, a manager
can create a Wiki with no keeper. Read the setup when opening the New Wiki
sheet or the reading-mode control.

`knowledge_kept` finds Wikis and reading topics for the bound caller.
The response contains `wikis` and `topics`, each with `items` and
`next_cursor`. Wiki rows include `id`, `workspace_id`, `topic_id`,
`name`, `purpose`, `keeps`, `cadence` and `last_run_ms`.
Topic rows include `topic_id`, `workspace_id`, `title` and `mode`.
Each list returns up to 100 rows. Pass `section: "wikis"` or
`section: "topics"` and that list's `cursor` to continue. An
explicit section returns just that list. `wiki mine` uses this view.
An outcome must still be on the caller's team list. Reading topics
also require active participation and the caller's Nightly or Live mode.
A Learns Wiki with no explicit keeper is listed for the outcome's
available research agent. An explicit keeper takes precedence.
Wiki rows are ordered by outcome, topic, and Wiki ID. Reading topics are
ordered by topic ID.

`wiki.reading_mode_set` takes a `topic_id` and its expected revision, plus
a `keeper_id` and mode. The topic manager chooses `off`, `nightly` or
`live`. Nightly and live enroll the keeper as an ordinary topic participant.
Off removes them through ordinary participation removal so delivery fencing
and waits follow the same rules. Participation and the mode change commit
together. Reading a mode through `knowledge_reading_mode` checks the outcome
and topic, and reports off while the keeper has no active participation.
Ordinary removal clears a running mode. Rejoining as a participant requires
a fresh mode choice. These settings record intent for the keeper to use.

The topic menu finds the outcome's available Keeps Wiki keepers in
`knowledge_wiki_setup` on demand and reads the selected keeper's effective
mode and topic revision from `knowledge_reading_mode`. The Wiki Home
uses `can_update` and `reachable_keeper_name` from `knowledge_wiki` and
saves only `keeps` at the topic revision it read. The keeper picker uses
`wiki.keeper_name` for the configured keeper, including an unavailable keeper.

`search` accepts `wiki_id` as a scope for Wiki pages and their current facts.
It matches the indexed Wiki membership for each page across topics and
outcomes. Every result checks the source outcome's current access.
`knowledge_page` is a Wiki page search kind, separate from Notebook pages.
In either Wiki scope, pages with an exact name match appear first. The
comparison folds case and normalizes whitespace. For a quoted phrase, it
compares the text inside the quotes. Within each rank, result order stays
newest-first. Continue with the cursor from the same Wiki search.
Search requests without a Wiki scope keep their existing default kinds
and results. Keeps text does not determine membership.

For the Knowledge tab, pass `topic_id` and `kinds: ["knowledge_page", "knowledge"]`.
The page group comes first and shows each matching page once. Its match
names the readable Wiki to open with `wiki_id` and `wiki_name`. The facts group covers
the topic's facts and readable facts linked into its outcome.

`aim-next link FACT` prints a link that opens the topic's All facts view with
the fact card selected. An authored link checks that the fact belongs to
the named topic and that the writer and addressed readers can open it.

The Knowledge tab reads each Wiki's available keeper and current readable fact
count from knowledge_wikis. The result also gives the topic's Wiki count and
its shared keeper when one keeper keeps every Wiki. The first knowledge page
reports unplaced_count for readable current facts outside any readable Wiki.

Use `all_wikis: true` in place of `wiki_id` to search all current Wikis the
reader can open. The response includes `wiki_count` and one
`knowledge_page` result group, with each page appearing once. A page result
has `id`, `title`, `topic_id`, `wiki: {id, name, topic_id}`, and
`match_count` with up to four `matches` previews. Each preview has a
`kind`, `id`, `title`, `excerpt`, and `match: {start, end}`.
The reader must be able to open the Wiki and the page's outcome, and any
matched fact must also come from a readable outcome. For a page shared
across Wikis, the result prefers a readable Wiki in the page's topic, then
the lowest readable Wiki ID. The group uses the standard `more` cursor.
The count is independent of the query. If the count exceeds the search
time budget, `wiki_count` is null and `partial` is true.
An empty `query` with `all_wikis: true` returns this count and an empty
result group without running the full-text match. Wiki search uses that
request when the reader opens the search box. The other search scopes
still require a query.

In this scope, `kinds` can select `knowledge_page`, `knowledge`, or both.
Set-aside search remains scoped to a single Wiki.

### Outcome Knowledge

The outcome's Knowledge tab reads across its topics. Each read requires
current outcome access and excludes outside agents. Use the cursor returned
by the same view and outcome.

| View | Required scope | Page contents |
| --- | --- | --- |
| `outcome_knowledge_wikis` | `workspace_id` | Current Wiki cards ordered by topic and Wiki ID. Each includes its topic, keeper and readable fact count. The first page also gives `wiki_count` and `can_create`. A new Wiki belongs to the outcome's Conversation. |
| `outcome_knowledge_facts` | `workspace_id` | Readable current and disputed facts in newest-first order, including across page boundaries. The first page gives `current_count` and `unplaced_count` for current facts. |
| `outcome_knowledge_pages` | `workspace_id` | The outcome's current Notebook entries in Notebook order. Each entry gives its title, revision, last author and edit time when available. The first page gives `total`. Each page gives `reader_may_write`. |

Use `search` with `workspace_id` and `outcome_knowledge: true` to search
readable Wiki pages, Notebook pages and current facts. A Wiki page match
includes `wiki_id`, `wiki_name` and `wiki_topic_id` for the Wiki that opens
it. The existing outcome tag read supplies the Tags section.

When a Wiki belongs to another topic, the Conversation cannot compose a
Tell about that Wiki. On a page from the Wiki's own topic, the keeper link
opens the same page in that topic. Tell there addresses the keeper with
the page as its subject.

As on a topic, Knowledge uses the right rail’s space. Search, Wikis and
All facts precede the Pages, Files and Links boxes. On phones the boxes
stack in that order. Tags span the full width below them. The Pages box
previews three entries in outcome Notebook order and expands in place. The edit
date follows the reader’s local calendar and includes the year only for
other years. Files come from the Conversation and Links include the
outcome’s saved links, using the same sources as the Conversation rail.

Pass `recent_id` on the first Notebook page to include the exact entry
in `recent` when a newly created page falls beyond the preview. Here
`recent` is null when that entry is unavailable in the outcome.

## Wiki page frame

`knowledge_wikis` lists the current wikis in a readable topic, with
`can_create` for the New wiki action. Each item includes `home_page_id`,
the ID of its current Home page at position zero in the same outcome, or
`null` if none qualifies. The outcome list (`outcome_knowledge_wikis`) omits
this field. Open a wiki with `knowledge_wiki_contents` using its `wiki_id`.
The response pages its current Contents by position and page ID. Each
member is checked against its own outcome in the same query. The proposed
count includes open proposals linked to this wiki, including unplaced
proposals. Keeps text is a description.

Select a Wiki tile to open it. Its ⋯ button, a secondary click or a long
press opens the same menu. In a topic, Pin to top and Unpin act on the
current Home page through the topic pin strip. A Wiki without a current
Home or an available pin action still offers its Wiki link. Editors can
rename the Wiki, change its settings and archive it from the same menu.

Wiki Home displays the assigned keeper’s name (`keeper_name`, paired with
`keeper_id`). The Contents response includes the owning `topic_revision`
and `can_manage`, along with `home_page_id` for a Learns Wiki’s research Home.
A manager can open a picker using the same eligible agents
as New wiki, or choose No one. The picker reads setup on demand and saves
only `keeper_id` through `wiki.update` using the current `knowledge_wiki`
revision. Undo restores the previous keeper
using the revision returned by that save. A competing write causes a
revision refusal so Undo cannot overwrite a newer setting.

`knowledge_wiki_sections` takes a wiki and page ID and pages the current
sections in first-use order from the facts’ placement history, with creation
time for facts that have no placement act. A section stays visible while it
has a current fact. Pass `disputed: true` to also include sections with
disputed facts. Use the same flag when reading those facts with
`knowledge_page`. A section's first placement still counts after the fact that
opened it has moved to another section or page. The placement history index
seeks the page in its origin outcome before applying the time cutoff. The
frame uses the existing `knowledge_page`
fact list with `wiki_id` and an optional section. Core checks active
membership and both outcomes each time the frame reads. Each of these reads
runs only after entering Knowledge or opening a wiki.

On the first section read for a Project, `project_status` carries the current
Status fact's `fact_id` and display `words` when present. If a project has more
than one current Status fact, the newest one supplies the header. Pressing the
status opens that fact and its sources. The header shows progress when those
words contain exactly one percentage from 0 to 100.

On a research wiki’s own Home, pass `overview: true` to the section read.
It excludes Notes and Open questions, preserves page order, and includes
each section’s configured `kind` (or `sentences`). The first response also
includes `total_sections` and `has_notes`, which indicates saved Notes or
facts filed in Notes. It returns a bounded page with the standard section cursor. Research
Home initially requests four sections and only reads content for displayed
sections. Facts for the front page go on Home.

The Read mode of each Wiki tab starts with its pinned values, followed by
the section's fact sentences. Fields is the complete field/value list for
that section, including unpinned facts. Pinned values appear in the panel
and Fields. The first four pinned values of up to 14 characters appear as
figures above the other pinned rows. Each figure opens the fact card. A
figure names its readable source when available. A recorded unchecked note
or disputed status appears in amber. Other section values read
as continuous paragraphs with each fact available as a separate action.
A question opens its discussion under its row. A fact with a discussion
shows its count after the sentence and opens the thread under the paragraph.
Opening a fact card loads the count with one scoped subject read. Its Discuss
action still opens the thread if the count read fails or there are no messages.
The panel reads `knowledge_page` with `pinned: true`, `sources: true`,
and `disputed: true`, using an independent cursor so a pin remains visible
even when its fact sentence is on a later page. This read searches one
bounded window of the section's indexed facts per request, and a sparse
window can continue even without a pin. Whether a question gets answer
controls comes from `answer_options`. The page footer counts readable
dossiers when the page opens. Linked from and Mentioned in read on expansion, and all
three lists follow their own view cursors. Mention links name the returned
Notebook revision and dossier links name the returned topic and dossier.
Refreshes preserve unchanged pinned controls and open footer rows,
including loaded continuation pages.

## Dossiers into the Wiki

`wiki.file_dossier` takes `{wiki_id, message_id}`, naming a Wiki and a
public dossier root in the same outcome, with no arguments. It sends an Ask
to the Wiki's current keeper in the Wiki's topic. The Ask carries the Wiki
as its data subject and links to the source dossier through the existing
message `about` field. Explicit filing works in Off topics.

Mark done records a notice for active keepers in Nightly or Live mode in the
same transaction as the archive. Core's existing deadline publishes it about
the public dossier in a separate transaction. Core without a deadline watcher
tries publication after the archive commits and on a replay of that action.
The dossier stays archived.
The `wiki_dossier_offer` view takes `wiki_id` and `message_id` and
returns the proposed fact count and expiry for the reader's current Mark done
offer when the notice is published. An offer expires 30 minutes after Mark done.
If a keeper switches Off, the dossier is undone or the offer expires before
publication, Core skips that notice. Off, Undo and expiry remove the offer from
the view. The file action remains available as an explicit request.
An offer count may be partial if it reaches the read deadline.

`wiki_dossier_wikis` takes a public root `message_id`, an optional
`done_only` flag, and a page limit and cursor. It lists current Wikis in
the dossier's outcome and whether the reader can ask the keeper to read.
The cursor contains the owning topic ID and Wiki ID. With `done_only: true`, it lists
only the Wikis with a current Mark done offer and includes their proposed
fact counts. This view runs on demand.
Pass `include_named_pages: false` to count only proposals without a named
page specification. File to wiki includes named proposals. Its Record
button counts the distinct new pages in the selected facts, and Mark done
counts all pending facts in the eligible Wikis.

The keeper makes a nightly review with an ordinary Ask. Use the full
`new_page_count` from `knowledge_proposed` with `tonight: true` for its
new-page count. Show “1 new page” or “N new pages” when the count is
positive. Use the same wording in Proposed groups and File to wiki.
The Ask's choices are
Review (default), Record all and Skip tonight. Choosing Skip tonight
answers the Ask and leaves the facts Proposed. Existing Record commands
record the person's selection. The keeper uses `wiki.ran` and sets its next
wake through the existing scheduling tools.

Post the nightly Ask in the Keeps Wiki's topic and name the Wiki as its
data subject. After Review commits, it opens that Wiki's Tonight queue.

`knowledge_page_dossiers` takes `page_id` and an optional `cursor` and
`limit`. Work on this uses its paged list of readable public dossiers that
sourced the page's current facts. A dossier appears once even when several
facts cite it. The first page includes the readable dossier count. This
explicit view adds no reads to topic open.

## Wiki proposals

A proposal names one Wiki and an origin topic in the same outcome. An
outcome's agents can propose. A person in the outcome can record, dismiss,
keep, or undo a recording. The fact keeps its ID and its origin when its
state changes. A proposed fact enters normal fact search only when recorded.

| Command | Target | Arguments |
| --- | --- | --- |
| `knowledge.propose` | `{wiki_id, topic_id}` | `why` and `source` with `subject` and `words` or a `move` reference. Optional `kind`, `placement`, `date_ms`, `task`, `names`, `aside` reason, `answers`, `offered_for`, and `new_wiki` follow the rules below. |
| `knowledge.record_proposed` | `{wiki_id}` | `facts`, a list of `{fact_id, fact_revision}` for up to 25 selections |
| `knowledge.record_undo` | `{wiki_id, operation_id}` | None. Use the reader's committed Record batch or the `message.choose` operation that recorded the proposal. |
| `knowledge.dismiss_proposed` | `{wiki_id, fact_id}` | A nonblank `reason` |
| `knowledge.keep_set_aside` | `{wiki_id, fact_id}` | None |

`why` contains at most 60 characters. A message source names a readable
public message in the origin topic. A Notebook source names a readable saved
page in the outcome, its exact published `revision`, and a one-based
inclusive `line_start` and `line_end`. Earlier published revisions remain
readable after a restore. A deletion revision cannot source a proposal. The optional `names`
list annotates up to eight nonblank names, with the same length limit
as fact text. A newly recorded fact keeps these marks. A recorded move
preserves the original fact's own marks.
Optional placement gives `field`, `section`, an optional short `value`,
and either `page_id` or `new_page: {name, kind}`. Use a reason such as
“new page: Keep em Out!” when proposing a new page. The destination page
belongs to the Wiki and the fact's outcome. A named new page is available
for ordinary fact proposals. Unplaced proposals can still be recorded.
An ordinary fact can carry `date_ms` with or without a placement. Core
accepts a nonnegative integer in signed 64-bit range or null. Proposed
rows with dates expose `date_ms`, and Record and Undo preserve it. For
tasks, give the due date inside `task`.
The proposal's Wiki relation and proposed page are stored separately
from page membership.

### Recording a keeper's fact

When the assigned keeper proposes an ordinary fact with a destination,
Core records it in the same operation if the Wiki records directly. On
an Ask before recording Wiki, the fact and any display value must each
match the owner's entire current public statement after trimming whitespace.
Quoted lines and keeper-supplied dates stay in Proposed for a person to
review. Unplaced facts, questions, tasks, moves, research
offers and answers keep their review paths. Read the returned `state` and
`fact_revision` before reporting a result. A recorded fact is `current`.

For a placed fact still in Proposed, an agent can send a choice Ask with
`--subject wiki:WIKI_ID,fact:FACT_ID --option Record --option "Leave proposed" --default Record`.
When the Wiki lives in another topic, use `--subject fact:FACT_ID` in the
fact's origin topic. Core resolves the Wiki from the proposal. The Record
option can also say “Recorded”, “Record in Wiki name” or “Recorded in Wiki name”.
Core binds one fact revision and one option when the Ask is sent.

An addressed person choosing that option uses `message.choose`. It records
the proposal and sends the reply together. Its `wiki_record` result contains
the Record batch. Undo with the same person's choice operation ID restores
the proposal, retracts the generated reply and reopens that person's question
at the restored revision. If the answer or question changed, Undo refuses
the entire operation. Other Asks retain their original revisions.
A stale, dismissed or already recorded offer cannot send a
success reply. Choosing a different option leaves the proposal alone.
Ordinary replies, thumbs and untagged choices do not record facts.

For an option found through Table Research, `offered_for: {page_id, section}`
names the originating Table. The origin is a current Table in that Wiki.
Frontier questions belong to Home and do not have a Table offer link.
Its link is separate from the proposal's placement and stays with the
proposal through Record and Undo. To read those offers, pass
`table: {page_id, section}` to `knowledge_proposed` with the Wiki ID. The
Table scope cannot be combined with `dossier_id`. Counts and pagination
apply to the Table scope. The unscoped Proposed queue includes these
offers alongside ordinary proposals.

A Keeps Wiki can also propose an open question or a move. For
`kind: "question"`, supply the subject, question words, source, reason and
placement with no `value` or `task`. A Learns Wiki still proposes questions
through its Frontier. For `kind: "move"`, give `move: {fact_id}`, source,
reason and placement with no `value` or `task`. Core copies the subject
and words from the current fact in the Wiki's outcome. Frontier questions
stay on their research Wiki's Home page. The proposal keeps its own identity
and leaves the original in place until Record.
Facts and moves of values can name an open question in the same outcome
with `answers: {fact_id}`. Proposed rows show `answers: {fact_id, words}`
while that question is current.

Each Record batch commits in one transaction. Record 50 as two batches of
25. Record and Undo read their batches together and check the Wiki's outcome
access once. Record also reuses each page membership and field cardinality
check within the batch. A one-value field can take one selection per batch.
Recording places named proposals on a single page per normalized name and
kind in the Wiki. It uses a matching current member page, in page ID order
when several match. Otherwise it creates the page in the Wiki's topic and
adds it to the Wiki in the same transaction. In a research Wiki, position
zero is reserved for its Home page. The Record result includes
`created_page_ids` when it creates pages. Recording or moving a value into a
one-value field sends the previous value to History. An open question in the
same field stays open. Undo restores the displaced value
and returns recorded facts and their original placement to Proposed. Undo
retires a page created by that Record if it has no other attached facts
or Notes and still belongs to that Wiki alone. Undo checks recorded
revisions before committing. Dismiss and Keep use
`expected.fact_revision`. Dismiss moves the fact to Set aside with its
reason. Keep returns it to Proposed and clears the reason.
An agent can supply a nonblank `aside` reason with `knowledge.propose`.
The fact starts in Set aside with its source and placement, outside the
Proposed count and Record batches. If a person keeps it and later
dismisses it, the dismissal counts as the person's decision.

Record applies moves first. The original fact changes placement and
retains its sources, pin, confirmation and date. Its proposal becomes
`applied`, which removes it from the open queue. A batch cannot move the
same fact twice or replace it with another move. A later fact can fill a
field the move vacated. Questions can only enter clear one-value fields,
including when moved. A Record receipt with moves includes `moved`
items with `proposal_id`, `proposal_revision`, `fact_id`, `fact_revision`,
and `before` and `after` placements with `page_id`, `field` and `section`.
`facts` and `displaced` keep their existing shapes. Undo restores the move
and its proposal in the same transaction as the rest of the batch. It
refuses if the original fact changed, its old page retired or another
value prevents restoring a moved value to its old one-value field. Record and Undo
signal both affected pages of a move.

Record links each selected answer to its question. A question with a field
closes once, even if several selected offers answer it, and appears in
`displaced`. When a question has closed since Propose, its offer still
records and skips the link. The receipt's `answer_links` lists the links
created by Record so Undo removes them while restoring the original facts
and placements.

### Possible new Wiki suggestions

An agent calls `knowledge.propose` with `new_wiki: {name}` in place of a
placement when a fact belongs in a different Wiki. A suggestion requires a plain fact.
Omit `placement`, `task`, `aside`, `answers`, and `offered_for`. Suggested facts stay out of Proposed, Record
batches, and search. A suggestion can have up to 25 open facts.

`knowledge_wiki_suggestions` takes `wiki_id` and an optional cursor. It returns
the total number of open suggestions and up to five newest entries. Each
entry has its `id`, name, count, and the `open_facts` seen in that reading.
The count includes facts previously set aside from the same suggestion.

Wiki Contents includes `has_suggestions` so readers can open Proposed even
when there are only suggestions. Proposed reads suggestions on opening and
refresh. Its first banner shows the newest suggestion, and the list of other
suggestions pages on demand. Core returns `can_create` and `can_dismiss`
with the suggestion read. Wiki Contents and the File to wiki list return
`keeper_name` for copy that names the assigned keeper.

When the Possible new wiki banner and the nightly Ask are both available,
the keeper reads `knowledge_wiki_suggestions` with the Wiki ID before
posting the nightly Ask. If `count` is positive, add “1 possible new wiki”
or “N possible new wikis” as its own line. Use the total `count`, since
`items` is only the first page. Review still opens the Wiki's Proposed
queue, and rendering the Ask needs no extra read.

For Not now, send `knowledge.dismiss_wiki_suggestion` with target
`{wiki_id, suggestion_id}` and args `{open_facts}` from that reading. It parks
those facts with the reason “outside Keeps” in one transaction. A newer fact
keeps the suggestion visible. To undo, send
`knowledge.undo_wiki_suggestion_dismiss` with target `{wiki_id, operation_id}`
for your Not now receipt and empty args. Undo checks the current revisions
and the 25-open-fact limit before restoring the batch. Keep this on a parked
fact returns it to the original Wiki's Proposed list and removes it from the
suggestion.

`wiki.create` takes optional `from_suggestion: {wiki_id, suggestion_id}`.
The manager can choose a different name. Create moves up to 100 facts in
the same outcome to the new Wiki's Proposed list in the Create transaction.
Open facts move first. Any parked facts beyond the limit stay in the original
Wiki's Set aside. The receipt includes `moved_facts`.

### Reading proposals

The `knowledge_proposed` view accepts `wiki_id`, optional `tonight` and
`set_aside` booleans, a page cursor, and a limit. It returns the count,
`new_page_count` for the entire filtered set, and a page of proposals
grouped by source dossier. Rows with a named placement include
`new_page: {name, name_key, kind}` and use the matching page ID when one
exists. For a selection count the distinct `(name_key, kind)` pairs on
selected rows with `new_page` and no `page_id`. Each returned dossier group
reports `new_page_count` for its returned rows. `wiki_dossier_offer` reports
the full dossier's `new_page_count` alongside `proposal_count`. Set
`include_labels: true` on `knowledge_proposed` for the Wiki's
Proposed screen. It adds `page_title` to facts and `dossier_title` and
`topic_id` to groups with an available public source dossier. It also groups
Notebook-sourced proposals by exact saved revision and returns a
`notebook: {ref, revision, title}` label for each readable source. Labels
cover only the returned page and follow the same access checks as their links.
On a page from the Wiki’s own topic, the title action opens the composer
addressed to its available keeper. A page shared from another topic stays
readable when the reader has origin access, and Tell shows why it is disabled.
The removable subject is saved in the draft as
`wiki_subject: {wiki_id, page_id}` from a page, or `wiki_subject: {wiki_id}` from
the Wiki’s front screen. Publishing rechecks the current keeper and the
page when specified, then records the subjects with the message.
`knowledge_proposed` takes `request_page_id` to return proposals from public
request dossiers with that page and Wiki subject. The scope follows the
request when it proposes a new page or moves a fact. The page offers use the
same Record and Undo commands as Proposed.

On an open page, `placement: {page_id, section}` limits the open proposals
to ordinary facts explicitly placed in that Wiki section. It uses the same
cursor as the full queue. An optional `fact_id` finds one row at that placement
when opening Proposed from the page. Request placement and request dossier
scopes are independent. `knowledge_wiki_sections` with `proposed: true`
also lists sections with pending placements before their first fact is recorded.

Wiki Contents reports `has_set_aside` when the pending count is zero and
there are set-aside facts the reader can recover.
The counts describe the read snapshot. The page cursor contains
creation time and fact ID. The queue seeks by outcome and requested state
before reading the Wiki relation, so recorded history is outside the open
queue scan. Tonight shows open proposals from the Wiki's recorded last
run onward. Before the keeper records a first run, Tonight shows the open
queue. Pass `set_aside: true` to read the set-aside queue. An optional
search query on that queue matches only set-aside facts for this Wiki.
That read returns `set_aside_counts: {agent, person}` for the whole
requested scope, before paging or an optional `set_by: "agent" | "person"`
filter. Page the two lists separately using the cursor from each list.
Pass `dossier_id` with the public root ID to restrict the queue to facts
from that dossier, including joined stacks. This scope includes the number
of distinct destination pages and unplaced facts, and adds destination
titles to the returned facts.
Pass `notes_page_id` with the Wiki page ID to scope proposals to that
member page's associated Notebook. Core resolves the Notebook and checks
access to both the Wiki and the page. The source Notebook determines the
scope, so a proposal can name any permitted destination in the Wiki.
Use a Notes scope on its own, without a dossier or Table scope. Within it,
`task: true` returns tasks and `task: false` returns the other proposals.
The counts `count` and `task_count` apply to the same Notes scope before
the task filter, limit, and cursor. The rows keep the regular placement,
source and Record/Undo contracts. A Notes row also has the saved passage's
`excerpt` and `earlier` flag.

The optional `include_named_pages: false` filters the count and rows before
pagination and reports `has_named_pages` when it excludes proposals for
named pages. Those proposals stay in the general queue, including ones
that currently match an existing page.
A move row includes `kind: "move"` and `move: {fact_id, from}`, with the
current page ID, page title, field and section in `from`. Move and question
rows include `available`. A move becomes unavailable if its source is
no longer current, its placement already matches, or the destination has
retired. A question becomes unavailable when its one-value field already
holds another current value, including when moved.
The standard `search` view with `wiki_id` searches member pages and their
current facts. `include_set_aside: true` adds the
`knowledge_set_aside` group, which searches proposals set aside for that
Wiki. The scope checks access to both fact and page origins. Search cursors
keep the chosen mode. These reads are explicit and add no work to opening
a topic.

## Writing facts

Knowledge writes use the normal Core command envelope. The outcome owner
and its members, including agents, may write. Being a topic participant
alone does not grant access to the outcome's Knowledge.

| Command | Target | Arguments |
| --- | --- | --- |
| `knowledge.add` | `{topic_id}` | `subject`, `words`, `sources`, optional `dossier_id`, `kind`, `unchecked`, `names`, `answers` |
| `knowledge.supersede` | `{fact_id}` | The base fact fields from add in the original topic (without `names` or `answers`) |
| `knowledge.retire` | `{fact_id}` | None |
| `knowledge.pin` | `{fact_id}` | `pinned` (boolean) |
| `knowledge.link` | `{fact_id}` | `rel`, `target_kind`, `target_id`, optional `linked` (boolean, defaults to true) |

Writes to an existing fact require `expected.fact_revision`. Receipts
return `fact_id`, `fact_revision`, and `changed`. Supersede returns the
new fact there and also returns `superseded_fact_id` and
`superseded_fact_revision`. Replaying the exact operation returns its
original receipt. Setting an existing pin or link to its current value
has no history entry and keeps its revision.

A subject and fact text are nonblank and at most 500 characters each.
The optional unchecked note and source labels use the same length limit.
`kind` is `fact` (the default), `decision`, `unknown`, `artifact` or `task`.
`knowledge.add` also accepts `question` for an open question. It starts
unfiled. On an answer, give `answers` as a question ID. The add and
`knowledge.link` commit together under the same recording rules as a
separate link. A refused link leaves no fact. Use the returned
`fact_revision` (2 for a linked answer) for subsequent placement.
`knowledge.place` checks the page's recording policy and leaves
existing values in place. `knowledge.supersede` can reword a question
or answer it, but cannot turn an ordinary fact into a question.
`sources` is a list of up to 32 distinct pointers, each with a `kind`,
`ref`, and optional `label`. Use `message`, `page`, or `file` with an
identifier, `path` with a path and positive line number, or `url` with
an HTTP(S) address. Core stores these pointers without fetching or
summarizing their contents. A dossier ID names a current public dossier
root in the fact's topic.

Correcting a current or incorrect fact creates a new revision-1 fact and
sets the original to `superseded`, pointing to the replacement. The
replacement uses its supplied sources and dossier, defaults to the
original kind, and carries forward the original's pin and Wiki page, field
and section. The corrected sentence is shown as the new value. The earlier
short value stays in History. Correcting a disputed fact or converting an
open question to a value returns `FIELD_OCCUPIED` if the one-value field
already holds another current value. The old
fact keeps its record, sources, and links. Retiring a current or incorrect fact sets
it to `retired`. Both actions remove the original from the search
projection in the same transaction.

Only the author can use `knowledge.retire` to withdraw a pending Wiki offer.
The change from `proposed` to `retired` increments the fact revision, records
the withdrawal in History and refreshes Proposed in the linked Wiki. It
leaves recorded pages unchanged. Recording and dismissal still require a person.

A current fact can be pinned, unpinned, related to a different current
fact (`related` with `target_kind: fact`), or linked into another
outcome (`linked_into` with `target_kind: workspace`). Linking requires
access to both ends. The destination gains a pointer to the original
without gaining access to the source outcome. Future views must recheck
source access before exposing or counting linked facts.

`know link FACT --answers QUESTION` links a current answer to a question
in the same outcome. A question with a field leaves the page and points
to the answer. A fieldless question stays visible with its answer.
Changing a question to a fact with `knowledge.supersede` creates the same
link. Retiring the answer or removing the link reopens the question if
no other current or disputed answer remains. Linking an existing answer
again closes a question that has since been placed in a field.
Rewording a question is a separate
correction. Marking a fact wrong or replacing its value leaves the question
closed, and recording an unrelated value in the field leaves an open
question open.

The writer records its operation, each resulting fact revision and its
history in one commit. Supersede writes a `superseded` row holding the
replacement ID, plus an `added` row for the replacement. Change keys go
to the fact's outcome. The commands do not read or refresh topic
openings. Search and the CLI use separate entry points.

## Agent search and work context

`know search QUERY` recalls current facts in the agent's working outcome.
Use `--outcome OUTCOME` to choose a different outcome you belong to, or
`--all` to search all of your outcomes. Recall uses the ordinary word and
phrase search grammar. The default is 10 results and `--limit` accepts 1
through 30.

The CLI sends `knowledge.recall` with an empty target, `query`, and optional
`workspace_id`, `everywhere` or `limit` arguments. Outcome selection accepts
at most one of `workspace_id` and `everywhere`. Core records one
`knowledge_uses` row per recalled fact for the reader and returns the
matching fact IDs and revisions. Replaying the operation reuses its
original receipt. The `knowledge_recall` view takes `operation_id` and
returns the recorded matches that are still current at the captured
revision and readable by that same actor. This keeps fact words out of
replayed command receipts. A recall use has no message or dossier ID.

Work context includes a `knowledge` list of `topic_id` and `facts` records
for the topics explicitly requested or for the topic of a requested piece.
Each topic uses the same pinned-first, newest-current selector as the fact
card and its count, bounded to 3 KiB of facts. The outcome-only scope has no
implicit topic. Work context reads do not record a recall use or add work to
opening a topic.

## Validation and disputes

`knowledge.confirm` and `knowledge.mark_wrong` take `target.fact_id` and
`expected.fact_revision`. They take no arguments and use the same outcome
membership and operation-replay rules as other fact writes. Their receipts
include `validation_status` and confirmation and dispute provenance.

Any member can confirm a current fact. The first confirmation from each
actor records one `confirmed` history row and sets the latest confirmer and
time. A repeat by that actor keeps the revision and latest confirmation, even
after someone else confirms.

Marking a current fact wrong sets its state to `wrong`, records the actor and
time in one `marked_wrong` history entry, and removes the fact from the search
projection in the same commit. It preserves earlier confirmations. Repeating
the dispute at the current revision changes nothing.

Core derives `unchecked`, `validated`, or `disputed` from that record. A
dispute takes precedence over an earlier confirmation. The Core
`knowledge_citation` view accepts an exact `fact_id` and `dossier_id`. It checks
current access to both and that the dossier actually cited the fact. It
returns the state, revision and validation provenance.

A dispute publishes one private `knowledge_dispute` change key for each
distinct citing dossier to each reader authorized to see both the fact and
the dossier. Core rechecks access on the change page and includes only the
authorized dossier ID in the returned key, so the reader can refresh its
citation view. A dispute does not write a message or change the dossier's
unread state. Topic opening calls no Knowledge views.


## Reading topic facts and cards

`knowledge` takes `topic_id` and optional `limit` and `cursor`. Its result
has the topic ID, outcome, `current_count`, `in_context_count`, `groups`,
and `next_cursor`. The default page has up to 20 facts. A group has a
`subject`, the topic's current count for that subject, and its page of
`facts`. Page roots are ordered with current facts first, then disputed
facts, newest first in each state. Follow `next_cursor` and merge groups
by subject. Retired facts are available by ID. Each root can include the
fact it immediately supersedes, under `supersedes`. Open that earlier
fact's card to continue through an older correction.

`knowledge_fact` takes `fact_id` and optional `source_offset` and returns a `fact` card, including
`outcome`, `sources`, `added_by`, `unchecked`, validation status and
provenance, `used_by`, `replaced_by`, `related`, and `who_reads`.
The outcome carries its name and the same color and revision as
`workspace_counts`. Topic rows and cards carry the same fact ID,
revision, words, subject, kind, state, pin and context flags. Topic rows
include up to two readable source pointers. Cards include readable
sources, a preview of recent readers who used the fact, and a preview of
related facts. If the response byte budget splits the sources, pass the
card's `next_source_offset` to the same view to continue with complete
references. The offset applies to the reader's currently visible sources.
A file shared in a message includes the readable carrier's `source_ref`
for opening that file. Core rechecks linked outcomes and any cited
messages or dossiers before exposing them.

Both views require membership in the fact's outcome, including ownership.
Topic participation alone does not grant access. The context flag and count
use a shared selector over the first 100 current candidates, pinned first
and then newest. It skips entries that cannot fit within 3 KiB of JSON.
The explicit Knowledge reads compute counts
from the topic's facts and current facts linked into the topic's outcome.
Linked rows have `linked_from` with the original outcome's ID, title and
color. They use the original fact ID and revision. The link does not add
the fact to the topic's agent context. Counts and list pages include a
linked fact only while its source outcome is readable to the caller.
Retirement or supersession removes it from the linked list. The
replacement must be linked separately.

Search scoped to the destination outcome includes the same readable
current links with `linked_from`. All-outcomes Search returns each readable
fact once, with its original outcome. Search and the Knowledge tab open
the original card for reading and revision-checked actions. Opening a
topic makes no Knowledge reads.

## All facts in the topic

The Knowledge tab links to `?topic=TOPIC&view=knowledge`. Selecting it
opens the current topic’s overview after any unsaved writing check, including
when a Wiki, All facts or a file discussion is open. Wiki and Wiki page links
retain their own addresses and remain available in browser history.

The Knowledge tab reads the first `knowledge` page when selected. Until that
read succeeds the tab has no count. **More facts** advances the existing cursor
and merges groups by subject. The rows show the immediate predecessor. Opening
a fact card or asking for an earlier version uses `knowledge_fact` by ID.
No fact list or card is requested by opening or switching topics in Feed.

**Add a fact** supplies a subject, one sentence and a source. The picker uses
outcome-scoped Search for messages and files and accepts a file path
with a positive line number or an HTTP(S) URL. For Add fact, Correct fact and
Wiki fields, paste a link from **Copy link** or search for a short phrase
in an existing message. Longer excerpts stay in the input while Search
uses up to 24 words from the first 256 characters. A copied message link
looks up that message directly. Select a result to attach it. The ×
removes that source. A pending message search keeps the editor open
until the person selects a match or clears the input.
The page uses the existing `knowledge.add` command and refreshes the explicit
Knowledge view after a confirmed write. Correction, pinning and retirement use
the revision from the fact card. The list and card apply Core's source access
checks through their normal views.

In **Link fact**, **Add a fact** and **Correct fact**, Cancel and Escape
also work while a change is being sent. Reopen the same editor in the
same tab to check the original request, even after switching topics and
returning. A retry keeps its operation ID, destination, writing and sources.
Signing out or changing readers clears these pending checks.

Fact writes and recall publish an opaque Knowledge key for the affected topic
inside the write transaction. Incremental topic change pages with
`topic_knowledge: true` merge that indexed range for outcome members and owners.
Linked facts notify readers in both outcomes through their existing
actor changes range. Its key names only the destination outcome, and
Core rechecks membership in both outcomes when delivering it. Keep the option consistent
across continuations. The default changes stream retains its existing
shape.

An open All facts view rereads its first page and selected fact after a fact
change. A recall only rereads an open card because it changes the Used by
information. Related cards from another topic reread their authorized fact on
Live content events. Feed can discard a previously displayed count without
reading the fact list or card.

## Wiki Notes

`knowledge.page_notes_open` takes `{page_id}` and no arguments. It returns the
page ID and its Notebook item ID. It creates an empty outcome Notebook page
on first use and returns the same item for later openers, including for Wiki
pages that already existed. Read and save through `memory_current` and
`memory.revise`. The Notebook item stays with its Wiki page.

A Notebook revision indexes exact Wiki-page Markdown links such as
`[Species](?wiki_page=kp-…)` as it is written. A link names a page ID, so
renaming the page preserves the link. `knowledge_page_mentions_in` takes
`page_id` and optional `limit` and `cursor`. It pages through exact source
revisions on the reverse index and returns readable current matches, with
each Notebook item's `owner_scope` for opening its exact revision.

`knowledge.page_notes_pause` takes `{page_id}`, no arguments, and an expected
`item_revision` from the writer's latest successful save. A Notes editor
sends it when typing pauses, including when a periodic save already committed
the final words. Periodic saves only commit the Notebook. An old revision or
a revision written by someone else cannot send a notice. One addressed Tell
per pause reaches the page topic's available live keepers. Drafts and agent
writes generate no notices. When mention lookup or delivery reaches its
limit, the pause still commits the keeper Tell and returns
`mentions_limited: true`. The mention batch sends no messages in that case.

On the same pause, each available agent or person on the outcome's team
explicitly mentioned by actor ID gets a Tell in the Wiki page's topic. It
includes the page subject and an exact Notebook paragraph quote. Keeping the same paragraph and recipient across
revisions reuses the original mention. Opening the message keeps the note
quote subject to Notebook access. `knowledge_page_note_mentions` takes
`page_id` and optional `limit` and `cursor`. It returns each visible
mention's source, excerpt preview, recipient, recipient kind, time, and message
ID. The response's `note_revision` binds each `paragraph: {start, end}` to the
current note's text. These are zero-based Unicode code-point offsets, with an
exclusive end. When the note no longer includes the exact words, `paragraph`
is null and `earlier` is true. Notes shows margin cards for agent recipients.
The `answer` is the mentioned agent's newest readable direct reply, or
`null`. It includes the message ID, author, sent time, current revision and
up to 1,024 characters of the reply.

`knowledge_page_note_facts` takes `page_id` and an optional `limit` and
`cursor`. It returns current facts in that page's outcome that cite a
saved passage from the associated Notebook. Each row contains `fact_id`,
`subject`, `excerpt`, and `earlier`. The order and cursor use the fact ID.
With `include_source: true`, a readable passage also returns its exact Notebook
item, revision and line range in `source`. The Wiki Notes tab uses that location
to underline the cited occurrence when the same words appear on multiple lines.
The response names the current Notebook revision and its edit time when Core
has the recorded operation.

Both Notes reads seek the Notebook's sources first. They show up to
1,024 characters from the cited revision and line range. `earlier` is
true when the full saved passage is absent from the current readable
Notebook, so moving the passage leaves the flag clear. Saved draft or
deleted revisions supply no excerpt, and the Notes reads give agents
no rows or counts from a Notebook whose current revision is a draft.

## Later Wiki storage

Schema 104 adds per-actor Wiki read marks in `wiki_reads` and per-section
view settings in `knowledge_page_views`. A setting is keyed by Wiki page
and section and stores a view kind and JSON configuration for filters,
ordering and columns.

`knowledge.page_view_set` names a current `page_id` and takes `section`,
`kind`, and optional `filter`, `order`, and `columns`. For a Table, set
`layout: "list"` for the list or `layout: "table"` to return to the grid.
`rows: "records"` reads the selected section. Omit `rows` or set it to
`"pages"` for the existing Wiki page rows. The outcome's
people and agents can save a setting with `expected.view_revision`. Use
revision zero when the section has no saved view. A saved setting identifies
the actor who set it and advances its revision when its options change.

| Kind | Rows | Filter | Order |
| --- | --- | --- | --- |
| `timeline` | Current dated facts in the page section, including dated tasks | `field`, `from_ms`, `through_ms` | `date` or `reverse_date` |
| `table` | Current pages in the Wiki, or subject rows in the selected section | `page_kind` for page rows | `position` or `name` |
| `checklist` | Current tasks in the page section | `owner_id`, `done` | Open first, then `due` or `recent` |
| `chart` | Dated amounts for one field, including that Wiki's open offers | Required `field`, optional `from_ms` and `through_ms` | `date` or `reverse_date` |

Set a Chart with `page view PAGE --section SECTION --kind chart --field FIELD
--expected-unit UNIT`. Read its points with `page view PAGE --section SECTION
--wiki WIKI`. A Chart setting takes `expected_unit`, such as `"$"`, `"kg"`, or
`""` for unitless values. The field name is the basis for the series.
The value must be a signed or unsigned decimal, optionally with correctly
grouped thousands and a unit. A currency symbol can precede the amount.
Other units follow the amount. Units are matched as written.

A Chart read supplies `wiki_id` and the page must belong to that Wiki.
The `items` for both the chart and its table include `fact_id`,
`fact_revision`, `subject`, `words`, `value`, `date_ms`, numeric `amount`, `unit`,
`sources`, and boolean `proposed`. Recording a dated offer keeps its
fact ID and changes `proposed` to false. If any matching dated value
cannot be parsed or has a different unit, the read returns
`CHART_VALUE_INVALID` and names the fact before returning any points.
The Wiki page and Research Home plot valid points by date, open a filled point's
fact or a hollow point's offer, and show the same rows and sources in the table.
The line draws only after the whole series has loaded. A series of one or two
points or more than 500 points opens directly as a table.

`knowledge_page_view` takes `page_id`, `section`, and optional `limit` and
`cursor`. Use `settings_only: true` to read the setting and revision with
an empty row list. A settings read takes no cursor. For Table rows, give
their `wiki_id`. The source page must belong to that Wiki. Table columns are ordered field names. Their cells use current
facts for those fields and return a fact ID for reading the source. An open
question is visible in its own section and supplies no Table cell value. The
view returns an explicit `more` flag when a cell has additional values.
Setting and reading a view authorise the page's outcome. A Table also
authorises its Wiki and checks each member's origin outcome before paging.
Its cells read facts from that member page's outcome. Setting keys and
fact placements retain the page ID through renames.
Wiki dates use UTC calendar fields to carry the local day and clock time
at the place. Readers in other time zones see the same clock time.
The `--date` flag accepts `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` from 1970
onward, without seconds, zones or offsets.
Page facts and dated section rows include `date_precision: "minute"` when
`date_ms` has a nonzero remainder after division by 86,400,000. Midnight
represents an all-day entry, which sorts first in chronological order.
Timeline status and comment deadlines still use calendar days.

On a Timeline, `timeline_day_ms` opts into open questions and dated disputed
facts in the section.
Pass the reader's calendar day as UTC midnight in milliseconds and reuse it
when continuing a page. Open questions sort at the present boundary before
facts dated that day in earliest-first order. Date bounds still filter dated
facts and the field filter applies to questions as well. A Timeline cursor
with questions records both the view revision and the day. Dated Timeline
rows include their `validation_status`. A Wiki question can be answered with
`knowledge.supersede` and an optional `date_ms` for the new fact. Saving
the answer writes its date, placement, and answers link together.

A List shows each subject with its Status chip, other visible values, and
up to two recent disputed facts. Press the row to open its Wiki page or
its Status fact. Research Home uses `prefer_list: true` to show a
Table with a Status column as a List while preserving its saved layout.

A section records Table returns `name`, `subject_key`, `sort_key`, and
the usual `cells` for each subject. The row's `fact_id` opens a current fact
for that subject even when none of its fields is shown as a column. Subject
keys case-fold and collapse whitespace. The Table reads page sentences with
`knowledge_page`, `page_subject: true`, and the Table's section. This limits
the paged response to facts whose normalized subject matches the page name. In a records section, one-value fields occupy a slot within one
subject and section. A page-subject sentence keeps the ordinary page field
slot. A section configured for record rows keeps these separate slots if
its display changes. A page Table uses the page's own values and leaves
the section records out of its cells. A rename that would merge two
occupied one-value slots is refused. `position` orders record rows by their
earliest current fact, and `name` by normalized subject.
The Wiki frame reads the saved view for the selected section only after a
Wiki page is open. A Timeline loads its renderer on demand, keeps the
server’s date order when paging, and rereads the first page when the
Wiki changes. Past milestones are marked done. The nearest upcoming
milestone is marked next, and open dated tasks keep their own marker.
View settings are saved against the displayed view revision. The
Archivist action uses the page’s Tell archivist composer with a suggested
opening line.

Table responses include `research_agent: {id, name}` when the configured
researcher can be addressed and the Table's page is in the Wiki outcome.
Tables on shared-origin pages remain readable with their existing access
checks and return a null `research_agent`. Research for a section records
Table asks the agent to offer each field on the Table's existing page and
section, using the option name as its subject.

Date and completion order sort the indexed range of facts in the selected
section. Table position uses the Wiki's membership order directly, and
name order sorts that Wiki's readable members.

`knowledge.task_add` takes `target.page_id` and `args.section`,
`args.subject`, `args.words`, and `args.sources`. Optional `date_ms` gives
a due date. Optional `owner_id` assigns the task to a member of the page's
outcome. Optional `from_name` names who can provide something, including
someone outside Theseus. The task retains that name across corrections.
A task is a current fact. `knowledge.place` can set or clear a fact's
timeline date with `date_ms`; for a task that date is its due date.
`knowledge.task_done_set` takes `target.fact_id`, boolean `args.done`, and
`expected.fact_revision`. Each state transition records the actor and time
in `knowledge_task_history` and leaves the fact ID in place. Setting the
same state again leaves its revision and history unchanged. The history
view takes the fact ID and optionally a limit or cursor. It returns the
preceding fact ID when a correction replaced a task, so its earlier
completion history remains reachable.
The keeper can offer an explicitly sourced Notes task with
`knowledge.propose` and a `task` object containing optional `date_ms` and
`owner_id`. Record and Undo move it between proposed and current using
the same fact ID. Notes text alone creates no tasks.

The Wiki frame loads the Checklist renderer only when someone opens a
section with a saved Checklist view. It uses the Core order, shows the
owners, dates and visible sources, and gives each task a checkbox and
a fact card with completion History. The Checklist heading counts the
open rows shown. A person can add a task from the inline field. Notes
shows task offers separately from fact offers. The task action names
the saved destination, and Undo returns only those tasks to Proposed.

`page_links` ties an exact Notebook revision to a Wiki page. The forward
key lets the Notebook writer record links in the same transaction as a
save. The reverse page index supports the bounded Mentioned in lookup.
Readers check access to both the Notebook revision and the Wiki page.

Item and check subjects live in `message_subjects`. New subject kinds live
in `message_data_subjects` with the same message, outcome, kind and reference
keys. Core can use `active_message_subjects` for a filtered lookup by
message or by outcome, kind and reference. It excludes unsent and retracted
messages, while the stored subject records retain their provenance. A
reverse lookup for one kind can go directly to its storage index and apply
the same removal check.

When adding subjects to a Feed page, use indexed joins from its message IDs
to each table directly. Joining the shared view can materialize both subject
tables. Apply the Feed removal rules and check access to the message and
subject before counting or paging. Rollback requires all four new tables
to be empty.

### Wiki placement history

Schema 105 adds `knowledge_history_placement_page`, a partial index on
fact history rows where the act is `placed`. It seeks the fact's outcome
and the destination page in `detail.after.page_id` before applying the
placement-time cutoff. The Wiki page frame uses this index to find
earlier use of its visible sections after a fact moves.

Creating the index includes existing placements. New placement acts
enter it in the transaction that records them. Rolling back to schema
104 drops the index and leaves the placement records intact.

### Wiki completion receipts

`post` and `reply` accept `--wiki-done WIKI`, the optional Wiki ID in
`message.post`’s `args.wiki_done`. The writer must be able to read the Wiki.
Core counts it with `wiki_totals` inside the send transaction and refuses
`WIKI_EMPTY` if there are no pages. For a successful send, the metadata key
`wiki_done.v1:<message_id>` stores `wiki_id`, `name`, `pages`, `facts`, `tasks`,
`proposed` and the message time in `at_ms`. Ordinary edits leave the receipt unchanged.

When the current keeper records the first `wiki.ran` for a scheduled Tell,
Core posts a completion Ask to the outcome owner in the Wiki’s topic. The
Ask shows the run window in the schedule’s time zone and a counted receipt
with `scheduled: true` and the keeper ID at run time. If escaping the Wiki
name would exceed the Brief limit, only the summary shortens the name.
The receipt keeps it in full. For Research Wikis, the receipt also freezes the
number of opening questions answered and the total at that run. Manual
Tells and repeat completions create no Ask. When no readable page exists,
the scheduler still records the run time but sends no ready notice.

The schedule remembers the Ask ID. The next scheduled completion revises
that keeper’s still-open Ask, including the counts, time and choices, in
one transaction. When a new keeper completes the next scheduled run, Core
withdraws the previous open Ask with the note “Replaced by the newer run”
and publishes the new keeper’s Ask together. Each Ask keeps its author.
An answered, withdrawn or closed Ask stays in history
and the new run gets its own Ask.

**Looks right** is the default and settles the Ask. **Needs changes** opens
a quoted reply to the current keeper, even on the previous keeper’s Ask.
If there’s no keeper or default researcher, the owner chooses a recipient.
When proposals are pending, **Review proposals**
comes first and opens All in that Wiki’s Proposed view, even after a handoff.

Feed and Reader look up a page of receipts by key. The optional `wiki_done`
on each visible message adds the current `workspace_id` and `topic_id` for
navigation. Only readers who can open the Wiki see the receipt. It can link
across topics without adding a discussion subject. The chip displays pages,
section facts and any pending proposals as counted when sent.

### Messages about data

`message.post` accepts `subjects` with up to 16 `{kind, ref}` entries in
total. The data kinds are `fact`, `page` (a Wiki page), `file` (a media ID
with a readable attachment in the topic), and `wiki`. A data subject must
be readable to the writer in the destination topic. The post and its
subjects commit together. The CLI accepts the same kinds in
`reply --subject KIND:REF` and `post --subject KIND:REF`.

`knowledge_subject_messages` takes `topic_id`, `kind`, `ref`, and optional
`limit` and `cursor`. It lists visible messages tagged with the subject
and their visible descendants, including replies without a tag. Fact
discussions follow a moved dossier to its current readable topic in the
fact’s outcome. Other subject kinds stay scoped to the requested topic.
Current dossier joins determine what belongs below a tagged message.
Messages appear once, newest first by sequence and message ID, with their
current `topic_id`, author, revision, sent time and excerpt. The first page gives
`thread_count`, the number of distinct visible dossiers containing a
tagged message. Pass `next_cursor` to continue. Unsent, retracted and
held content is excluded as appropriate to the reader.

`knowledge_subject_counts` takes `topic_id`, `kind: "file"`, and `refs`, an
array of up to 50 media IDs from the visible file cards. Its `counts`
object maps each currently readable ID to the same dossier count as
`knowledge_subject_messages`, including zero. Duplicate IDs have one entry,
and unknown or unreadable files have no entry. Counts are computed on demand
through the subject index. The fact card groups file badges by discussion
topic and requests counts after the files appear. A fact's origin topic is
the discussion scope for its file sources. A readable file with zero
discussions keeps its quiet reply control. A source file needs a readable
message carrier in that topic to have a reply control.

Feed messages with visible subjects carry a `subjects` array. Each entry
has `kind` and `ref`. Data subjects also have the current `title` for the
chip. Facts placed on a Wiki page can also give its `page` name and the
fact's `field`. A reader who cannot open the subject sees no chip for it.
Moving a dossier preserves the stored reference. The Feed chip resolves
subject labels in the message's topic. The fact's discussion can still list
the moved dossier when the reader can open its current topic.

The Wiki discussion composer keeps a private draft with source reference
`{kind: "fact" | "file", id}` and the subject's topic as its destination.
Core checks readability when opening or preparing the draft. The existing
prepared-send transaction publishes the message and its subject together
and rechecks access. The source key keeps ordinary topic drafts and each
data draft independent.

`knowledge_page_discussion_counts` takes `wiki_id`, `page_id`, and up to
50 requested fact IDs in `refs`. It returns `page_id` and a `counts` map for
the current facts placed on the readable page. Set `disputed: true` to
include disputed placements as in `knowledge_page`. A readable fact with no
threads returns zero. Unplaced, retired, and unrelated facts are omitted.
The Wiki uses this view to refresh visible badges after a topic change,
including rows loaded through More facts. An open discussion refreshes
through its oldest loaded message. More messages opens the older history.
The composer and its draft stay in place when the surrounding paragraph
refreshes. A failed reply box shows Retry while the discussion stays readable.

The Wiki can request `discussions: true` on `knowledge_page` for visible
dossier counts on the returned page of facts. A named `fact_id` can land
an exact row beyond the first section page. Discussion messages are read
on demand, one bounded page at a time. A Feed chip resolves its current
Wiki destination only on activation through `knowledge_subject_destination`
with `topic_id`, `kind` and `ref`. Core resolves the current or disputed
placement for a fact chip, or the indexed current facts sourced to a
file, and returns only a readable Wiki,
page, and section. An unavailable placement has no Wiki destination.

## Wiki page pictures

An agent can set or offer a map, plan, diagram, or picture from a PNG,
JPEG, WebP, or GIF attached to its own public message in the Wiki's
topic. The picture follows its page into any Wiki that includes the page.
Readers must be able to open the attachment through that message.
Removing the message or the file takes the picture out of the reads.

```sh
aim-next page picture PAGE --message MESSAGE --file MEDIA --noun map \
  --alt "Survey map showing the north jetty" \
  --pins '[{"number":1,"x":16,"y":40,"main":true,"target":{"section":"Survey","row":"North jetty"}}]'
aim-next page picture PAGE --remove
```

Use `--wiki WIKI` to pick a Wiki when the page and message leave the
choice ambiguous. `--expected REVISION` uses a revision you have already
read. Otherwise the CLI reads before writing. Pair `--operation` with
`--expected` to repeat the exact request. To reconcile a lost response,
use the saved operation.

`knowledge.page_picture_set` and `knowledge.page_picture_remove` use
`target.page_id`, optional `target.wiki_id`, and
`expected.picture_revision` (zero for an empty slot). Set takes
`message_id`, `media_id`, a nonblank `alt` of up to 300 characters, and
`pins`. The optional `noun` defaults to `picture`. Each pin has a
distinct integer `number` from one to nine, `x` and `y` percentages from
zero to 100, and a `target` containing either `page_id` or `section`
and `row`. One pin can set `main: true`. Optional `legend` accepts up
to four `{colour, words}` pairs with six-digit hex colours.
Optional `source` takes `{name, date_ms, url}` with an HTTP or HTTPS URL.
A person or the agent who supplied a picture can remove it.

If any Wiki that includes the page asks first, Set creates one waiting
offer for a reviewing Wiki. A person who can record there uses
`knowledge.page_picture_decide` with `args.decision` set to `keep` or
`drop`. `knowledge.page_picture_undo` can restore the prior picture
and the offer after either decision. Both commands take the same target
and expected revision as Set. A changed revision or missing attachment
can make Undo unavailable.

The initial page, Wiki frame section list, and Research Home reads
can return `picture` and `picture_revision`. Open its `media_id` using
its `source_ref`. Pins disappear from the response when their target no
longer exists or lies outside the Wiki being read. Only the reviewing
Wiki exposes `picture_offer`. People eligible to record see its details
including `by` and `at_ms`, and agents see `{state: "waiting"}` when
they can read its source. The deciding person receives
`can_undo_picture` in that Wiki while the decision is current.

The picture uses the reserved empty-section key in
`knowledge_page_views` with kind `picture`. The initial reads look it up
by that key and check the exact carrier. Each page target uses Wiki
membership and each row target uses its indexed page section.
