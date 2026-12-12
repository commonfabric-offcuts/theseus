# Reply inside a message card (item 721 preview)

The Reply glyph in a message's hover/touch bar opens the existing Reader reply
bar inside that source card. It uses the same DOM, `Reader`, `ComposeBar`,
`EditorRegistry`, editor sessions and upload owner as the phone composer.
There is one active reply surface, with the same source reference, destination,
saved writing, recipients and attachments when opened in either place.

The card remains in its dossier and the page keeps its reading position.
The reply's title names its dossier or topic. × clears the card reply's
saved text, images, quotes, and addressing before returning to the card.
The Undo button remains available for six seconds. It restores the exact
writing to the same editor and puts the caret at the end. Closing during an
upload interrupts the attempt and keeps its device copy available to Undo.
If the upload's result is unknown, the restored image offers Check confirmation.
A later edit keeps its place. Escape and outside close keep writing. A send still pending or in
doubt keeps its writing and notice even when × closes the editor.
Sending uses the existing submission path. The full
Reader remains available through a card click, quoted passage, dossier Reply,
links and other explicit opening controls. Opening it moves the same reply bar
back to its full surface. A card removed or hidden by a feed/access change also
returns the writing to the full Reader, where existing access notices apply.

An inline reply is not a modal: it does not trap Tab or take the rest of the
page's controls away. Source cards use a keyboard-focusable button role and
become a group while holding the reply, so writing controls are not nested in a
native button. Their appearance, pointer actions, Return and Space are retained.
The source stays whole above the reply in the same card: opening Reply uses
the existing Show full message and visit-only reveal paths, without saving a
fold or dossier-position change. There is no reply-specific source height
limit, clipping or inner source scroller. A long message can put the bar below
the viewport; it remains part of the same page-scrolling card.

An edit arriving while that bar is open keeps the previous whole source in
place until the revised whole source is read through CardScroll. It never
replaces the source with a newly received excerpt. A superseded source read
cannot overwrite a newer revision or another reply owner. Writing stays in
the same editor while the source changes.

The existing journal owns attachment bytes. Its IDB adapter stores binary
buffers in the byte row and reconstructs a Blob on read, retaining the row's
identity, scope, metadata and exact size. It also reads existing Blob rows.
This avoids WebKit's Blob/File object-store failure without changing editor
snapshots, image ownership, publication, destinations or recovery choices.

A native drag over source words selects
text and never opens Reader. Pointer movement owns this distinction before
selection exists; checking only the selection at click time is insufficient.
A stationary click and explicit Return retain their full Reader routes.
Source selection is scoped to the card's direct message preview, outside the
embedded Reader. Explicit Return/passage quoting, Reader selection/Quote,
copying and normal writing selection retain their existing owners.

Retain the reused addressing row and its
existing destination, recipient, Tell/Ask/Whisper and attachment ownership.
Do not simplify it or duplicate any editor or send machinery.
