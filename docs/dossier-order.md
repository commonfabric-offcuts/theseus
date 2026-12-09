# Dossier order

New dossiers and dossiers with a visible new reply from someone else enter at
the top of the reader's open order (415). This includes dossiers returning
from Archive. The reader's own replies leave their order and Archive boundary
alone. The feed and the Open dossiers rail use the same saved order. A kept
starred dossier that returns appears once and keeps its stars. Personal moves
and shared joins still use the canonical root (550).

Core keeps a personal numeric order key by topic and canonical dossier root.
An explicit migration freezes the existing reader's effective order (latest
non-own activity, root placement, or latest legacy placement), without rewriting
messages or acts. Reads never initialize records. Publication raises the
canonical root with one indexed position write per eligible reader in its
own transaction. Star and unstar leave order keys alone, and a manual Bring
back returns an archived dossier just above More. The revision-fenced
`stack.place` command moves a key, retaining operation retries and Undo.
Schema 49 adds `dossier_order`. Its downgrade is refused once it holds positions.
Each position carries `order_key`, `order_tie` and `order_entry_key`; partial pages use the same root's key. Changes remain actor scoped.
An agent edit that makes a counted human delivery newly unread changes the
unread count on a personal quiet archive. For a legacy archive or an archive
requested by an agent, a counted edit can still clear the archive boundary and
return the dossier to the top. A Tell to a dossier held in Archive also leaves
its order alone. Once a new Ask has returned the dossier, its ordinary reply
order resumes.
No browser storage supplies order authority. The migration and each publication
keep actor visibility; a private reply never changes an outside reader's key.
The 48→49 freeze owns its historical whisper, join ancestry and placement
rules. It does not call current removal-aware projection helpers: those rules
must still run before the later removal tables exist.
A new reader with no prior position uses the root's sequence until their own
move or a new admission. Reset position restores the last admission position.
Archive Undo carries the former key as the optional `stack.aside` argument
`key`. Core checks the aside revision and the rank left by the archive action
before restoring the key. A reply that raised the dossier in the meantime
keeps the newer position.

The exact unmodified LIVE94 public Build is frozen in
`tests/fixtures/item_731_original_web.{json,tar.gz}`. Native comparisons run it
on the isolated candidate Core records, then restore every candidate public
byte. Three Core record/routing/return mutants run one focused file each in
fresh Python caches, restore bytes and run a restored control.

Native cases named `item 415` measure actual dossier identities and order.
They exercise personal moves, Archive, and starring, and capture
unmodified before/after pages at 320, 375, 390 and laptop widths in both themes
and engines. Desktop WebKit is engine evidence, not a real phone.
