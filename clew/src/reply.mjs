import { openJournal } from '../../web/journal.mjs';

// This owner lives for one visit, independently of message refreshes.
// The reply box mounts here after its writer lease is available.
export async function mountReply(host, { bootstrap, topicId, signal }) {
  const win = {
    get sessionStorage() { return window.sessionStorage; },
    performance,
    addEventListener: (type, listener) => window.addEventListener(type, listener, { signal }),
  };
  const journal = await openJournal({ instanceId: bootstrap.instance_id, actor: bootstrap.actor,
    topicId, person: Boolean(bootstrap.person), win });
  if (signal.aborted) return journal.close();
  signal.addEventListener('abort', () => journal.close(), { once: true });
  host.dataset.journal = 'ready';
}
