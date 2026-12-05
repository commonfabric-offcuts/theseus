# Automatic source-item cover rows (757, ruling 9553)

Default: **Automatic source-item rows**. No setting or posting step. Core derives
one row per readable actual (workspace_id, number) linked by message sources to
the reader's current dossier. Notes and Notebook sources produce no message IDs.
A piece's topic is never a message dossier. The existing item route works at filing.

Default ordering: manual stands, manual payload, generated item rows ordered by
workspace ID then ascending item number, then manual waits with their defaults.
Each generated row links its short name (the item's title, whitespace folded) to
its existing item record and says its plain state. Identity is never a title.
All actual visible source IDs in that dossier are retained per row, without
repeating the item for multiple sources. Other dossiers retain their own rows.

Manual fields, revision, author, time and acceptance remain manual. Generated-only
covers have null by/at_ms; no actor or message is invented. No cover acts are
written. Projection reads the same SQLite snapshot as the underlying records;
command refusal, rollback and retry keep the original operation semantics.

State precedence: actual release Live, non-release Done, current configured stage
and rounds (including release stages after combine), then actual placement with
set-aside disposition when recorded. Undo of set-aside does not restart work.
A stage called Live/Deploy is a stage, never evidence of shipping.

Core filters destination workspace access before projecting titles, states or IDs.
Source access alone grants none. Projection follows reader-visible indexed reply
and current join edges for requested roots and reverse source indexes; it does
not reconstruct global pipeline facts or scan every pipeline for each card.
Schema 62 (after987 schema61) adds two source lookup indexes and a normalized, indexed release-item
relation, backfilled from actual release records and populated by an INSERT
trigger in the same transaction as each record. Step-down drops only these
reconstructible derived indexes/relations; it loses no source or release facts.
There is no scan of all releases on a card read.

Source-topic cover invalidations carry no destination identity or content and
refresh only loaded positions. Read snapshots fence late generated rows.

A projected waiting entry includes `met: true` when its text contains one
standalone `item:N` reference and the same cover shows exactly one readable
linked item with that number in actual Live or Done. For example, the wait
`Waits on item:407 before the next check.` can become met on release. Reference
numbers are positive ASCII digits with no leading zero. Ordinary punctuation
and emphasis may surround a token. Item-like text inside inline code, a URL
or a larger word does not count. A missing link,
unreadable item, repeated reference, or ambiguous number leaves `met` absent.
A workflow stage named Live or Done has no effect on this field.

Core derives the flag from the item rows already admitted for the reader.
The original wait and its default are stored as written. The flag uses the
same source-topic refresh and snapshot fence as the item rows.

The existing waiting counts still count one dossier per reader. Core updates a
sparse count-index entry when all of the outcome owner's authored waits on a
dossier are met. An outstanding authored wait or explicit Ask keeps that
reader's count. The entry follows the current owner and the same admitted links
as the cover, including when access or dossier membership changes. Cover writes
and source transitions update it in their own transaction without recording
a cover act for a derived change. The existing count views and refresh keys
carry the result. The first release recorded by this runtime also updates
already-indexed covers without replaying message history. That backfill sends
the existing reader-scoped refresh once per owner and topic with a changed
waiting count, including topics outside the new release’s source dossiers.
A refresh already sent by that release covers the same owner and topic.

Native previews and checks use isolated synthetic data.

## Bounded correction 9893; migration history remains provisional

`cover_read_seq` is an ordered tuple: admitted shared/personal act sequence, newest actor-scoped item/access change
on the dossier's visible source members, then the
newest visible message in this dossier. The ordering keeps splits monotonic even
when their newest message leaves. The clocks advance on admitted relevant changes; hidden whispers, refused commands and unrelated topics do not move it.
The change-key index seeks only that reader/member. Topic refresh keys remain coalesced. Item invalidations require
both source visibility and destination membership. Destination membership changes
refresh the affected reader's visible sources once, including on revocation, so
a later redaction cannot be overwritten by an earlier response. Existing client
late-response fences and loaded lifecycle refresh remain in effect.

The old isolated schema48 history remains in the retained branch. The current
step is61→62 after987, reconciled with actual release278, with the preceding steps unchanged. Its
derived objects reconstruct from retained facts; focused upgrade, downgrade,
rollback and fresh-layout checks cover the migration.
