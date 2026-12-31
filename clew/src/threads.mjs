import { gather, ordered, stackName } from '../../web/stack-order.mjs';
import { withoutInlineEmphasis } from '../../web/message-format.mjs';
import { messagePreview } from '../../web/message-preview.mjs';
import { messageWriter } from '../../web/message-attribution.mjs';

const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const text = (node, words) => { if (node.textContent !== words) node.textContent = words; };

// Extract written labels while their closing delimiters are still present.
// messagePreview then selects the first non-quote line and applies its limit.
function openerTitle(item) {
  const body = withoutInlineEmphasis(item.body ?? '', { linkLabels: true });
  return messagePreview(body === item.body ? item : { ...item, body });
}

// The open thread and the reader's saved order are separate. A reply can
// open a thread without promoting it above its neighbours.
export function threadsOf(views) {
  const groups = gather([...views.messages.values()], { viewer: views.reader });
  return ordered(groups).map(group => {
    const { head, replies, dossier, newest } = group;
    const messages = [head, ...replies];
    const name = stackName(group)?.text || head.stack_position?.name?.text;
    const excerpt = name || head.removal || head.withheld || head.id !== dossier ? '' :
      openerTitle(head);
    const fresh = messages.filter(item => item.unread === true && !item.removal && item.author_id !== views.reader);
    const first = messages.indexOf(fresh[0]);
    return { id: dossier, messages, newest, title: name || excerpt || 'Thread',
      newAt: fresh[0]?.id, count: fresh.length, readTo: messages[first - 1]?.sent_ms };
  });
}

export function chooseThread(groups, target, active) {
  if (target) return groups.find(g => g.messages.some(item => item.id === target));
  return groups.find(g => g.id === active) ??
    groups.reduce((recent, g) => !recent || recent.newest < g.newest ? g : recent, null);
}

export function publicTarget(thread, preferred) {
  const entries = thread.messages.filter(item => !item.whisper && !item.withheld && !item.removal);
  return entries.find(item => item.id === preferred)?.id ??
    entries.reduce((recent, item) => !recent || item.seq > recent.seq ? item : recent, null)?.id;
}

export function drawLine(line, count, through, wait = '') {
  if (!line.firstChild) line.append(line.ownerDocument.createElement('span'), line.ownerDocument.createElement('small'));
  text(line.firstChild, count ? count + ' new' : 'Nothing new');
  text(line.lastChild, [through == null ? '' : 'you read to ' + time.format(through), wait].filter(Boolean).join(', '));
}

export function mountThreads(host, signal) {
  const doc = host.ownerDocument;
  const nav = doc.getElementById('threads'), title = doc.getElementById('thread-title');
  const people = doc.getElementById('thread-people'), end = doc.getElementById('thread-end');
  const links = new Map();
  let active, boundary;
  signal.addEventListener('abort', () => {
    nav.replaceChildren();
    title.textContent = people.textContent = '';
    title.hidden = people.hidden = end.hidden = true;
    end.replaceChildren();
    delete host.dataset.threadId;
  }, { once: true });
  return (views, target, nameOf) => {
    const groups = threadsOf(views);
    const thread = chooseThread(groups, target, active);
    if (!thread || active !== thread.id) boundary = null;
    active = thread?.id;
    host.dataset.threadId = active ?? '';
    const choices = groups.filter(group => group !== thread);
    const retained = new Set(choices.map(group => group.id));
    for (const [key, link] of links) if (!retained.has(key)) {
      link.remove();
      links.delete(key);
    }
    let next = nav.firstElementChild;
    for (const group of choices) {
      let link = links.get(group.id);
      if (!link) {
        link = doc.createElement('a');
        link.dataset.threadId = group.id;
        link.href = '/clew/?' + new URLSearchParams({ topic: views.topic.id, message: group.id });
        links.set(group.id, link);
      }
      text(link, group.title);
      if (link !== next) nav.insertBefore(link, next);
      next = link.nextElementSibling;
    }
    title.hidden = people.hidden = !thread;
    end.hidden = !thread || !!thread.count;
    if (!thread) return null;
    text(title, thread.title);
    const writers = new Set(thread.messages.filter(item => !item.removal && !item.withheld).map(messageWriter));
    text(people, Array.from(writers, id => id === views.reader ? 'you' : nameOf(id)).join(', '));
    if (!thread.count) {
      drawLine(end, 0, thread.messages.at(-1).sent_ms);
      boundary = null;
    } else {
      if (!boundary || !thread.messages.some(item => item.id === boundary.newAt)) {
        boundary = { newAt: thread.newAt, readTo: thread.readTo };
      }
      Object.assign(thread, boundary);
    }
    return thread;
  };
}
