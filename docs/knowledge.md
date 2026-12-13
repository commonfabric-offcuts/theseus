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

Only current facts have a search document. Its source, kind and field are
`knowledge`, its scope is the source topic, and its words are the subject
and fact text. SQLite triggers insert, replace or delete that document in the
same transaction as the fact. The existing full-text index reads that
projection. Choosing Knowledge in Search and admitting viewers to its
results belong to the search slice.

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
`unlinked`, `confirmed`, and `marked_wrong`. Core owns this vocabulary.

The indexes support a target's history, one actor's changes in an outcome,
and an outcome's latest changes across all actors. Views can derive
validation and dispute status from these rows. The fact's existing
confirmation fields still hold the latest confirmation.

The migration leaves existing Knowledge tables and search rows in place.
An empty history can step back to schema 101. A single history row prevents
that downgrade.
