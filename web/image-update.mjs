import { authorityPair } from './creation.mjs';
import { mayAskForUpdate } from './cover-refresh.mjs';

// This asks for a new drawing in a reply, not an edit of the original message.
// Keep the exact attempt until Core confirms it, then only the ID of the Ask.
// A picture can be reopened independently of the feed or its sibling pictures.
export function imageUpdate(handles, { source, attachment }, win, origin = {}) {
  const { bootstrap, api, view } = handles;
  const { instance_id, actor, authority } = bootstrap;
  if (source.whisper || !mayAskForUpdate(source, actor)) return null;
  const reply_to = source.source_ref.id;
  const key = 'theseus-image-update:' + JSON.stringify([instance_id, actor, reply_to, attachment.id]);
  const read = () => JSON.parse(win.localStorage.getItem(key));
  // The filename is literal data, including any @all or Markdown in it.
  const name = attachment.name.replace(/[\r\n]+/g, ' ');
  const ticks = '`'.repeat(1 + Math.max(0, ...(name.match(/`+/g) ?? []).map(run => run.length)));
  const request = (operation_id, binding = authority) => ({
    v: 1, kind: 'message.post', instance_id, operation_id,
    target: { topic_id: source.topic_id }, expected: { authority: authorityPair(binding) },
    args: { intent: 'ask', addressees: [source.author], reply_to,
      body: 'Please redraw ' + ticks + ' ' + name + ' ' + ticks + ' with the latest information.' },
  });

  function sameEpoch(saved) {
    const original = saved.expected?.authority;
    if (typeof saved.operation_id !== 'string' || !saved.operation_id ||
        !original?.authority_epoch || original.authority_id !== authority.authority_id ||
        JSON.stringify(saved) !== JSON.stringify(request(saved.operation_id, original)))
      throw Error('The earlier image request needs confirmation in its original topic and session.');
    return original.authority_epoch === authority.authority_epoch;
  }

  async function waiting() {
    const stored = read();
    // A second tab may have replaced the envelope with a message ID. The
    // sending window still needs the receipt for its own operation.
    const saved = stored?.operation_id ? stored : origin.pending?.envelope;
    if (saved) {
      // Even after a change of epoch the original operation may have committed.
      // Only a definitive unknown can retire an attempt that can no longer run.
      const same = sameEpoch(saved);
      const answer = await view('operation', { operation_id: saved.operation_id }, 'foreground');
      if (answer.instance_id === instance_id && answer.operation_id === saved.operation_id &&
          answer.status === 'unknown' && answer.recorded === false) {
        if (!same) retire(saved);
      } else if (!settle(saved, answer) && read()?.operation_id === saved.operation_id) {
        throw Error('The earlier image request could not be confirmed.');
      }
    }
    const id = read()?.message_id;
    if (!id) return false;
    const ask = await view('source', { source_ref: { kind: 'message', id } }, 'foreground');
    if (ask.instance_id !== instance_id || ask.source_ref?.id !== id ||
        ask.reply_to !== reply_to || ask.author !== actor || (!ask.removal && (ask.intent !== 'ask' || !ask.question)))
      throw Error('The image update request could not be checked.');
    if (!ask.removal && ask.question.waiting_on.includes(source.author)) return true;
    if (read()?.message_id === id) win.localStorage.removeItem(key);
    return false;
  }

  function retire(envelope) {
    if (read()?.operation_id === envelope.operation_id) win.localStorage.removeItem(key);
    if (origin.pending?.envelope.operation_id === envelope.operation_id) delete origin.pending;
  }

  function settle(envelope, receipt) {
    if (receipt?.operation_id !== envelope.operation_id || receipt.instance_id !== instance_id ||
        receipt.kind !== envelope.kind || !receipt.recorded) return false;
    if (receipt.status === 'rejected') retire(envelope);
    if (receipt.status !== 'committed' || !receipt.result?.message_id) return false;

    // Only replace our own stored attempt. Closing the originating window is
    // independent of which tab recorded the receipt, and happens at most once.
    if (read()?.operation_id === envelope.operation_id)
      win.localStorage.setItem(key, JSON.stringify({ message_id: receipt.result.message_id }));
    const pending = origin.pending;
    if (pending?.envelope.operation_id === envelope.operation_id) {
      delete origin.pending;
      pending.confirmed();
    }
    return true;
  }

  async function send(confirmed, current = () => true) {
    let saved = read();
    // Another tab can have sent (or answered) an Ask since the last repaint.
    if (saved?.message_id || (saved && !sameEpoch(saved))) {
      if (await waiting()) throw Error('An update has already been requested.');
      if (!current()) return;
      saved = read();
    }
    if (saved?.message_id || (saved && !sameEpoch(saved))) throw Error('Check the earlier image request first.');
    const envelope = saved ?? request(win.crypto.randomUUID());
    win.localStorage.setItem(key, JSON.stringify(envelope));
    origin.pending = { envelope, confirmed };
    const accept = receipt => settle(envelope, receipt);
    const answer = await api.command(envelope, { onChecked: accept });
    if (!accept(answer)) throw Error(answer?.error?.message ?? 'Ask again to retry the same image request.');
  }
  return { waiting, send };
}
