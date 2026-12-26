# Recovering an interrupted reply

The new-dossier box starts a root message in the current topic. Its Send also
freezes the writing shown on that device, including when another device saved
a different version. Saving while typing still checks the draft revision.
Core keeps the shared draft readable and writable through preparation. On
publication it clears the matching slot, including a save made while
publication was pending. A refused publication leaves the slot intact.
The sending device keeps its visible words for retry. Other devices clear
the matching editor only after confirming publication and checking that
the editor has not changed during the read.

## Placing a confirmed reply

The editor requests a temporary `placed` page with the HTTP header
`X-AIM-Send-Placement: 1` on a fresh `message.send`. The header stays outside
the operation envelope. Older tabs receive the original receipt alone and
can still match it against the saved operation during recovery. Older
servers ignore the header, so updated tabs use normal paging with them.
After closing the writer, Core reads one `topic_messages` item as the sender
with no SQLite lock wait. The page includes the previous visible message’s
ID and sequence in `previous` when there is one. If this needs an exposure
write, the session has ended or the read fails, Core returns the receipt alone.

The browser can join that page to the newest message it holds when the
predecessor and membership match. If the feed already placed the reply,
the browser keeps that copy. A gap or missing page uses normal bounded
paging. The page stays out of the recovery journal, recorded operation and
replay response.

## When a send loses its answer

The page records the frozen reply, its destination and the original send ID
on the device before sending. When a connection drops, it checks that ID
again with Core. An unavailable server leaves the reply pending. The page
backs off between checks. A confirmed send appears once, and any newer
writing stays in the box.

When you switch topics, the tab keeps the writer ID for the original
instance, account and topic in session storage. The ID stays in the tab
across visits, even if you leave again without opening a pending card reply.
The text and image bytes stay in the device journal. On each return, even
after reloading another topic, the tab must acquire the original writer lock
before that editor can check its operation. A late answer cannot update
the new editor. If local storage fails, the page keeps the writing visible
and tells you how to retry.

On a reload the tab can resume its own interrupted send. It checks the
instance, author, editor and operation IDs and takes the previous writer's
lock before moving the active recovery record. A different open tab keeps
its own record. Reloading an ordinary draft creates no new version.

Preparation can clear a message reply's draft before the browser sends it.
If the tab reloads after saving the preparation receipt but before the first
send, it continues with the reserved send ID. It also uses that ID after Core
answered that it was busy and recorded nothing. If the send may have reached
Core, the tab checks its receipt before taking any further action.

An unknown ID can still have a request on the way to Core. The sending
device resolves that exact prepared reply with `submission.resolve`, using
the original topic, submission ID, send ID and authority. This private
command runs under the same write lock as publication. If the send arrived
first, its receipt stands. Otherwise Core records a refusal against the
reserved send ID. A delayed copy of the request receives that same refusal.
The browser reads the original receipt again, even if the resolution response
was lost. A different device reading the topic cannot settle a send on the
strength of a list of other devices' drafts.

After a confirmed failure the page restores the reply to the unchanged
composer and shows “Didn't send. Send again.” Pressing Send now starts a
new attempt. The normal draft save makes the restored words available to
other tabs and checks the revision before writing. If the person has already
started another reply, the earlier words stay on the failed card through
reload. They return to the box after the newer reply goes through or the
empty draft saves. A reservation on another device cannot hold the box open.
A refused preparation or publication can still show a specific reason for
the refusal. A runtime change still requires checking the saved writing
before acting under another authority.

## Sending an open reply from either device

An explicit Send freezes the reply shown in that composer. For a person's
reply to a message, the browser supplies the visible writing and the last
submission sequence it read for that person, source and destination. Core
uses the sequence to reserve one send for that open reply. An autosave
conflict within that reply does not change what Send freezes. A preparation
that won on the other device moves the sequence forward, so a later Send
from the old composer cannot prepare a second submission.

The exact send still uses the reserved submission and operation identities.
The other composer adopts the current draft after verifying the committed
send, its source, destination and the editor generation. No device sends
displaced writing back to Core. If the other composer missed multiple
sends, it checks both the send that displaced its draft and the one that
created the current slot. Writing begun between the two sends clears when
the later send is confirmed. Writing begun in an empty composer after it
saw the latest send stays in the box. The composer uses that send’s prior
sequence so Core still checks the notice and rejects duplicate content.

## Older clients

The `reply_draft_history` view and the `submission.set_aside`, `reply_draft_history.clear`,
`reply_draft_history.restore` and `submission.keep_discarded_reply` commands
return `DRAFT_HISTORY_RETIRED` for new requests. The page offers no Draft
history. Core keeps the prepared submission and its receipt for exact
retries. It stores no extra copy of the words or attachments displaced
by a send. Existing immutable records stay in place, and previous history
marks no longer affect editor or message reads. Core still honors holds
written by older clients so that an upgrade cannot publish a withdrawn
reply. It no longer returns a list of those earlier drafts.
