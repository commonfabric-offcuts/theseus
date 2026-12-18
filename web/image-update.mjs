import { authorityPair } from './creation.mjs';
import { mayAskForUpdate } from './cover-refresh.mjs';

// This asks for a new drawing in a reply, not an edit of the original message.
// Keep the exact attempt until Core confirms it, then only the ID of the Ask.
// A picture can be reopened independently of the feed or its sibling pictures.
export function imageUpdate(handles, { source, attachment }, win) {
  const { bootstrap, api, view } = handles;
  const { instance_id, actor, authority } = bootstrap;
  if (source.whisper || !mayAskForUpdate(source, actor)) return null;
  const reply_to = source.source_ref.id;
  const key = 'theseus-image-update:' + JSON.stringify([instance_id, actor, reply_to, attachment.id]);
  const read = () => JSON.parse(win.localStorage.getItem(key));
  // The filename is literal data, including any @all or Markdown in it.
  const name = attachment.name.replace(/[\r\n]+/g, ' ');
  const ticks = '`'.repeat(1 + Math.max(0, ...(name.match(/`+/g) ?? []).map(run => run.length)));
  const request = operation_id => ({
    v: 1, kind: 'message.post', instance_id, operation_id,
    target: { topic_id: source.topic_id }, expected: { authority: authorityPair(authority) },
    args: { intent: 'ask', addressees: [source.author], reply_to,
      body: 'Please redraw ' + ticks + ' ' + name + ' ' + ticks + ' with the latest information.' },
  });

  async function waiting() {
    const saved = read();
    if (!saved) return false;
    if (saved.operation_id && JSON.stringify(saved) === JSON.stringify(request(saved.operation_id))) {
      // The tab may have closed between commit and receipt.
      const answer = await view('operation', { operation_id: saved.operation_id }, 'foreground');
      settle(saved, answer);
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

  function settle(envelope, receipt) {
    if (receipt?.operation_id !== envelope.operation_id || receipt.instance_id !== instance_id ||
        receipt.kind !== envelope.kind || !receipt.recorded || read()?.operation_id !== envelope.operation_id) return false;
    if (receipt.status === 'committed' && receipt.result?.message_id) {
      win.localStorage.setItem(key, JSON.stringify({ message_id: receipt.result.message_id }));
      return true;
    }
    if (receipt.status === 'rejected') win.localStorage.removeItem(key);
    return false;
  }

  async function send(confirmed) {
    const saved = read();
    if (saved?.message_id) throw Error('An update has already been requested.');
    const envelope = request(saved?.operation_id ?? win.crypto.randomUUID());
    if (saved && JSON.stringify(saved) !== JSON.stringify(envelope))
      throw Error('The earlier image request needs confirmation in its original topic and session.');
    win.localStorage.setItem(key, JSON.stringify(envelope));
    const accept = receipt => {
      if (!settle(envelope, receipt)) return false;
      confirmed();
      return true;
    };
    const answer = await api.command(envelope, { onChecked: accept });
    if (!accept(answer)) throw Error(answer?.error?.message ?? 'Ask again to retry the same image request.');
  }
  return { waiting, send };
}
