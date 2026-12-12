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
