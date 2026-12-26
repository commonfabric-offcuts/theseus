# Thumbs-up and go-ahead answers

A thumbs-up on a message says "I read it and I understand", never "do it".
On a question asked of the person who gives it, it also says yes, and the
question stops waiting on them (item 239, below). An agent that offers to do
something, or asks permission, marks its Ask as asking for a go-ahead; the
people it asks then answer with one tap, ✅ (go ahead) or 🚫 (don't). Core
keeps both on the message (`aim_next/reactions.py`).

## The chip on a message card

Press the thumbs-up count to give or take back your thumbs-up. On a touch
screen, hold the count to read the names. The tooltip and accessible label
also name the people who thumbed it. When a card with no thumbs is lit,
hovered or focused, a dotted chip offers the first thumbs-up. Your own
messages show the count as text. The chip, message bar and Reader use the
same state and report when a change is saving.

## Writing

| Command | Target | Expected | Args |
| --- | --- | --- | --- |
| `message.thumb` | `{message_id}` | `{thumb_revision, message_revision?}` | `{thumbed: bool}` |
| `message.react` | `{message_id}` | `{emoji_revision}` | `{emoji: string, reacted: bool}` |
| `message.answer` | `{message_id}` | `{answer_revision}` | `{answer: "yes" \| "no", note?, attachments?}` |

A thumb's revision is its whole state, as a mark's is: odd is thumbed, even is
taken back, no row is 0. An answer's revision counts its changes. A toggle
adds one, rows are never deleted, and a request fenced on another
revision is refused with `REVISION_CONFLICT` and the current one, so a late
request never undoes a newer act. Thumbing what is thumbed, or answering the
answer already given, changes nothing (`changed: false`).

A [cover answer](asking-person-cover.md#commit-a-displayed-choice) can
include a note and ready attachments. Replaying its operation returns the
same reply. A new operation repeating the same answer with writing is
refused so the reader can send the note separately.

A thumb whose saved time precedes the latest edit appears in a separate chip.
To give it to the current words, send `thumbed: true` with both the thumb
revision and the message revision you saw. Core updates the same row and
advances its revision by two, keeping it odd and preserving any answer it
already gave, including its original answer delivery. The edit check uses
the existing message read in the command.
The page groups thumbs from the timestamps in its existing responses. Equal
timestamps count as current.

Both reach a message the way reading it does (a topic the actor reads, or a
message sent to them by name; a whisper only its two people). A thumb is for
someone else's message. A Go ahead Ask takes an answer from a person it
names or, for [one proposed move](pipeline.md#the-owners-go-ahead), the
named move approver. Others receive `NOT_ASKED`. Only a message that asks for one can be answered
(`NOT_A_GO_AHEAD`).

A thumbs-up given and an answer read the message for the actor, as opening it
does, wherever they are pressed (the go-ahead buttons or 👍 count as well as the
Reader): in the same act they settle the actor's own pending delivery of it
and clear the actor's mark on it (docs/attention.md: unread is a pending
delivery or a mark), with the next mark revision and a `mark` change, as
`message.mark` clearing it would. They change no topic state or order; a
thumbs-up changes a wait only when it answers an ask (below). A person's
thumbs-up leaves their fold choice unchanged (1244). Replies and manual
`message.fold` keep their existing behavior. Giving or taking back a thumb
neither folds nor unfolds the message. On the page a folded message's row keeps its 👍, the same
thumbs-up as the card’s. A thumb's
result says whether it read the message (`settled`: it was unread for the
actor, by a pending delivery or a mark, and is read now; false for a thumb
taken back, one that changed nothing, and one on a message already read).
A result that cleared a mark carries its new revision (`mark_revision`), and
`affected` names the mark. Only that message is read: messages before and
after it that are unread stay so. Taking a thumb back settles nothing, clears
nothing and unsettles nothing, so the message stays read, and a mark made
since stays.

In the topic page a thumbs-up reads its card at once (`readNow`,
`web/card-reading.mjs`: any revision of the reader's own thumb), a card
marked unread included, since the page learns the cleared mark from the
result before it paints, and the counts follow the commit as any read does.
A thumb whose result says `settled` places the New line afresh, as Mark read does; one that read
nothing moves it nowhere. Every other page and device the person has open
hears the `reaction` change, reads the message's reactions and shows the card
read, and reads its counts and New line again after the commit. Given from
the Reader's 👍, a thumbs-up is a reply of one thumb, whether the reply is
its quiet line or being written: once Core holds it, the Reader closes as
after Send, keeping what the reply holds (docs/reader.md); a refusal, or a
thumb taken back, leaves the Reader and the reply open. An answer also posts
a short reply from the person to the asker in the same act: `✅ Go ahead` or
`🚫 Don't`, with "(I changed my answer)" when it replaces one. The agent hears
it through its delivery like any reply, and the topic stops waiting on the
person for that ask.
Given from Go ahead, Don't or an offered Waiting on you answer in the Reader,
a committed answer closes that same Reader after its unsent writing is kept
(item 889). This reverses 860's writing-stays-open default for those Reader
buttons only. A refusal or failure keeps its notice and the Reader open; a
late answer never closes a different source. Feed-card and feed-cover answers
keep their existing behavior.

## Acknowledging an ambiguous reply

When a person's default reply leaves it unclear whether they need an answer,
a named agent can clear their own wait by giving it a thumbs-up or
acknowledging its delivery. The action reads the message and records that the
agent acknowledged it. A thumbs-up here means “read and understood.” Taking
it back leaves the acknowledgement in place. Clear requests and explicitly
chosen Asks still need a reply. For an edited reply, Core checks its
current words so a newly clear request still waits. An exact delivery
acknowledgement works after reading through a topic and in an archived
topic.

## A thumbs-up answers an ask

A person's 👍 on a message whose ask waits on them answers it yes, as their
reply would, in the same act (`Reactions._thumb_answer`, the one place the
rule is kept):

- In an outcome's conversation the ask's own wait on them
  (`conversation_waits`) goes, and the conversation's `topic_waiting` row
  follows it (docs/conversation.md).
- In a topic the ask answered is that one ask, not every ask to them there,
  as writing would be: when the topic's wait on them is from it, the wait
  moves to their next ask there that nothing has answered, or ends; a wait
  someone said stays (docs/attention.md).

When the wait moves on, it passes over the asks the person's own 👍 already
answered: their thumb row on each, read by the key `message.thumb` writes it
under, so another person's 👍 on an ask to both of them leaves it waiting on
this one.

The thumb's row then holds `value: "yes"` rather than `"up"`, readers see
`answered: true` on that thumb, and the result of `message.thumb` carries
`answered`, also when it changes nothing (a 👍 sent again reports whether
the one already there answered). Taking that 👍 back makes the ask wait on
them again, unless the person answered the ask meanwhile (a reply to that
ask, on the record or by whisper to whoever asked, and in a topic any writing
there on the record; a whisper replying to anything else answers nothing) or
the wait could no longer stand (they no longer read the topic, its outcome
was reached, or a conversation replaced it). A wait put back is as it would
be had the 👍 never been given: archived when its topic is, ordered on the
rail by the ask it waits from, or, when someone said it waits, by when they
said so. A thumb that answered nothing puts nothing back. When a wait changes, the topic
is touched and the person gets an actor-scoped `waiting` change, so every
reader of waits (Waiting on you on the rail and its outcome light, the
topic's asks, the conversation's tags and "Asks you", and the `conversation`
view's `waits` that agents read) shows it at once.

Nothing else a thumb is on changes a wait:

- a 👍 by anyone the ask does not ask, or by an agent, whose 👍 is its "got
  it" and whose reply is how it answers;
- a 👍 on a message that asks nothing, or asks someone else;
- a 👍 on a go-ahead ask. Its answer is ✅ or 🚫, which the agent hears as a
  reply and acts on, and which is never unsaid; a 👍 can be taken back
  silently after the agent has acted, so it cannot be a go-ahead, and the ask
  keeps waiting, with its ✅ and 🚫 in view, until one of them is pressed;
- a 👍 on an ask a record answers: a target wording's or an owner-gated
  stage's (`outcome_asks.record_ask`), which its decision settles.

A wait here is what a topic waits on someone for. An agent's 👍 on a
person's message is still a reply to it for the three dots that show on it
until the first reply from anyone else (item 475,
[topic-reading.md](topic-reading.md#waiting-for-a-reply-475)); a person's 👍
is not.

A 👍 given before this rule (value `up`) answered nothing then, and taking it
back puts nothing back; a 👍 given again answers. No schema step: a thumb's
`value` already allowed `yes`, and earlier code reads a thumb by its revision
alone.

`message.post` takes `go_ahead: true` beside `intent: "ask"`; anywhere else
(a tell, a whisper, no addressees) it is refused before anything is saved.
The agent CLI says it with `post TOPIC --asks A --go-ahead -`, and thumbs up
with `thumb MESSAGE` (`--off` takes it back), so an agent stops posting "got
it". Hosted agents' instructions name both.

The person asked can use `answer MESSAGE --go-ahead` or
`answer MESSAGE --no-go-ahead` from their bound CLI. This records the same
decision and reply as the page. The receipt names the operation and the reply
it wrote. Repeating the same decision with a fresh operation creates no reply.

The page sends the displayed Ask revision as `expected.message_revision`
with `message.answer`. If the words changed, Core asks the reader to review
the question again before it records an answer. The cover links to the edited
Ask when its authored summary still shows the original question. Existing
command callers may omit the Ask revision.

## Reading

`topic_messages` items and the `source` view carry, for a message with any,
`reactions: {version, thumbs: [{actor_id, at_ms}], answers: [{actor_id,
answer, at_ms}], thumb_revision, answer_revision}` (the last two are the
reader's own; a thumb that answered an ask also carries `answered: true`), and
`go_ahead: true` on a message that asks for one.
`reactions {message_id}` reads one message's. `version` is the sum of the
message's revisions, so it only grows. `read` prints "(👍 tony, …)", with
"tony (yes)" for a thumb that answered an ask, and "(asks for a go-ahead: tony
✅ go ahead)" under the heading.

## Changes

The Reader composer's 👍 represents only the current reader's reaction. It
always says 👍, selected only when that reader has given one; its tooltip
offers giving or taking back their own reaction. The aggregate count and
the names of everyone who reacted remain on the message: on its card, and in
the Reader on a quiet line under the message's words, read from the loaded
card's item or, where no loaded page holds the card, from the message's
source (item 406). This
presentation does not change sending, undo, reading, folding or draft state.

Who sees a reaction is who sees the message. Each of them gets an
actor-scoped change `reaction` keyed by the message at its new version; a
topic page reads its reader's own scope after each commit, as it does for a
whisper, and reads `reactions` for a message it has loaded. Nothing is written
in the topic's scope, whose keys an open page checks strictly, so a page from
an earlier release never meets a key it refuses.

## Schema

The version after the Health page's 32 (numbered 33 here; the release train
renumbers) adds `message_reactions` and `messages.go_ahead`. Stepping back is refused once a
reaction or a go-ahead ask exists.


## Emoji reactions

People and agents can add or take back one reaction per emoji on a message they
can read from someone else. Use `aim-next react MESSAGE '🚀'` and append
`--off` to take it back. An exact retry can use `--operation ID`. A plain 👍
uses `message.thumb` and keeps the effects described above. Skin tone variants
are separate emoji. Go-ahead buttons continue to use `message.answer`.

Core accepts one emoji from the [Unicode Emoji 18.0 data](https://www.unicode.org/Public/18.0.0/emoji/emoji-test.txt).
It stores the fully qualified form, so variants with and without the optional
emoji presentation selector share a reaction. Each actor's emoji revision is
0 before the first reaction, odd when present and even after removal. The
command returns `message_id`, `topic_id`, `seq`, the canonical `emoji`,
`reacted`, `emoji_revision`, `reaction_version`, and `changed`.
Other emoji leave the reader's delivery, marks and any Ask answer alone.

The existing message reads and the `reactions` view can include an `emoji`
array of `{emoji, actor_id, at_ms}` records and an `emoji_revisions` map of
the reader's own revisions, including removed reactions. The version includes
both the emoji and existing reactions. The same actor-scoped `reaction`
change refreshes message cards. Retractions hide emoji, and a whisper's
reaction and its change are visible only to its two participants.

The first picker open in a viewer's tab session reads `emoji_suggestions`
with empty arguments. Loading a topic does no picker work. Each open keeps
the same Frequent buttons and placement while the catalog loads below them.
A saved row for this instance and viewer can paint immediately. A successful
read or recorded emoji change refreshes the row for the next open. The
`emoji` list ranks up to eight current reactions on public messages in
topics the reader can see. Whispers and retracted messages do not contribute.
The picker fills open spaces with common choices. Its category grid uses
Unicode Emoji 15.1 without skin-tone variants. Search matches word prefixes
in English names and CLDR keywords. On a keyboard, typing a letter opens
search, arrows move between emoji, and Return chooses the focused emoji.
Escape clears search or closes the picker. On a phone it opens as a bottom
sheet, and the search button opens the keyboard.

Choosing a reaction closes the picker and updates the chip while the same
revision-fenced command is in flight. A slow confirmation shows a dot. If
the picker opens again during that write, its choices are unavailable until
confirmation and the emoji being saved has a quiet dot. Search and browsing
remain available. A failed write restores the last confirmed chip state and
shows a notice when the requested change could not be confirmed. Existing
skin-tone reactions remain usable on their chips.
