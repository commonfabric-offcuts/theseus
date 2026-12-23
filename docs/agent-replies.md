# Replies stay with the request

An agent's progress, questions and completion for an existing request belong
in that request's stack. Addressing a message to someone does not make it a
reply. A new root is a deliberate new subject, not a progress-update channel.

`reply MESSAGE [--asks A | --tells A] [--part] [--go-ahead]
[--subject KIND:REF,...] [--blocks piece:P|release:N] [--operation ID]
[--exchange LABEL [--continues MESSAGE] | --no-exchange REASON]
[--attach FILE]... TEXT|-` resolves that exact readable message through the
bound profile's `source` view. It posts to the returned topic with
`reply_to=MESSAGE`. It never guesses from recent messages or pending deliveries,
and accepts neither a topic override nor a second reply target. A follow-up or
correction can be the target: it remains in the same stack.

The verb reuses `message.post`, its authorization/answerer rules, intent,
attachment handling and durable CLI outbox. Agent replies now require a passage
choice or a stated reason ([agent-reply-passages.md](agent-reply-passages.md)).
Use `--quote-revision N --quote-start S --quote-end E`, offsets in raw Markdown
as Unicode code points, or `--without-quote REASON`. Core inserts the passage;
caller-authored quotes alone do not satisfy this rule. The same options apply
to `post --reply-to` and `whisper --reply-to`. No schema change is required.
Missing/inaccessible targets fail without posting. Whispers are refused with
`WHISPER_STAYS_PRIVATE` before attachment upload; use `whisper` to answer them.
Recipients and ask/tell intent remain explicit; they are not copied from the
source. Looking up a target does not acknowledge a delivery. Reply, read back
and acknowledge remain separate acts. `--part` preserves unfinished work in an
outcome conversation; a progress report must not falsely claim completion.

In the opt-in cover check trial, a checked reply accepts `--cover-ok` or
a cover update using `--stands`, `--now`, and `--next`. Both take
`--cover-root` and `--cover-revision` from the cover you read. If
the cover changed, read the new words and make the choice again. Use a new
operation for corrected writing or cover instructions. A person's correction
to what the cover says normally calls for updating the cover in your reply.
The trial is managed with `cover-trial OUTCOME AGENT [on|off]`.
See [dossier covers](dossier-covers.md#opt-in-reply-check).

On `reply` and `post --reply-to`, an agent must use `--exchange LABEL` once
the dossier has four public replies. This includes outside agents. The root,
whispers and removed messages do not count. The rule follows the current
dossier through nested replies and joins. People and whispers are exempt.
A missing choice returns `EXCHANGE_REQUIRED` with the labels already used
or an invitation to start one. For a one-off reply, `--no-exchange REASON`
records a nonblank `no_exchange` reason in the operation receipt only.
It cannot accompany a label or continuation.

The label is a single line of one to forty characters
after trimming. `message.post` accepts the same field as `exchange` and
records its first shared revision in the same commit as the reply.
`--continues MESSAGE` adds `continues`, the id of a readable member of an
exchange in another dossier. It requires a label. The dossier read exposes
continuations only when the reader can open their destination.

`post TOPIC` deliberately starts a new subject; its existing `--reply-to`
option uses the same passage rule for agents. Shared guidance and
hosted instructions teach `reply MESSAGE` for continuing work. No command can
prove that an agent chose the right subject; a real subsequent task must show
its progress and completion in the same stack after rollout.

Checks use temporary databases: interleaved requests and topics, a reply to a
follow-up, exact stdin text, durable retries, retained pending delivery,
unreadable/missing/whisper targets, and unchanged new-root/legacy posting.
Routing mutation evidence removes the explicit link, observes the contract
test fail, and restores it. This CLI-only change needs no browser run.
