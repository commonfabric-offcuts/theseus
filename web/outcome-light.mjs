// Where each outcome stands, on the page (item 86, docs/outcome-light.md): the
// light and its words on every outcome row, the "Where it stands" card at
// the top of an outcome's page, and the line naming other outcomes' questions there. The
// words are outcome-light-words.mjs; the server decides every value. Nothing
// here sets a timer: the rows and the panel are read again on every commit
// the live feed announces, and spoken times follow the day through
// repaintTimes.
import { spokenNode, spokenTime } from './times.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { on, repaint } from './repaint.mjs';
import { presses } from './waiting-questions.mjs';
import { ENDED, SOURCE, alsoWords, factParts, keptToRead, lampKind, lastLine, leadWords, lightName, shortPieces } from './outcome-light-words.mjs';
import { BRING_BACK, BRING_BACK_BUSY, BRING_BACK_TITLE, endDay, wordButton } from './outcome-end.mjs';

const element = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children); return node;
};
// Parts as plain words, and as nodes whose times follow the day.
export const partsText = parts => parts.map(part => typeof part === 'string' ? part : spokenTime(part.ms, part.form)).join('');
const partsNodes = (parts) => parts.map(part => typeof part === 'string' ? part : spokenNode(part.ms, part.form, document));

// The light itself: lit (filled, with a halo) only when the outcome waits on
// the reader; a hollow ring, a ✓ or a dashed ring in the quiet grey
// otherwise; nothing when its facts could not be read. Its words are always
// beside it, so it is never colour alone.
export function lightNode(light) {
  const lamp = element('span', { className: 'outcome-light' });
  lamp.dataset.light = lampKind(light); lamp.setAttribute('aria-hidden', 'true');
  return lamp;
}

// An outcome row's grey line: the light and its short words, in two pieces
// that each stay whole.
export function paintRowLight(small, light) {
  small.className = 'standing'; small.dataset.light = lampKind(light);
  const [what, when] = shortPieces(light);
  const parts = [element('span', { className: 'what' }, lightNode(light), ...partsNodes(what))];
  if (when.length) parts.push(' ', element('span', { className: 'when' }, ...partsNodes(when)));
  small.replaceChildren(...parts);
}

const followed = (link, open) => event => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault(); open(link.topic, link.text, link.message ?? null);
};
// A topic's link, at the message asked there when the line is about a question (item 148).
const topicLink = (link, open) => element('a', { href: routeHref(topicTarget(link.topic, link.message ?? null)), textContent: link.text, onclick: followed(link, open) });
// One fact as a list item: a topic is a link and its detail follows, muted, after " — ".
function factItem(fact, open, hold) {
  const parts = factParts(fact);
  if (!parts.link) return element('li', {}, ...partsNodes(parts.text));
  const name = parts.link.topic && open
    ? hold('fact ' + parts.link.topic, topicLink(parts.link, open))
    : element('span', { textContent: parts.link.text });
  return element('li', {}, name, element('span', { className: 'muted' }, ' — ', ...partsNodes(parts.detail)));
}
// The Last line: "Last: fable in “No header bar, and the side rail…”", the
// title one line long and cut with an ellipsis where it does not fit. A topic
// is a link when open is given; plain words otherwise.
function lastNode(answer, open, tag = 'p', hold = (key, node) => node) {
  const line = lastLine(answer);
  if (!line) return null;
  if (!line.link) return element(tag, { className: 'standing-last' }, ...partsNodes(line.text));
  const name = line.link.topic && open
    ? hold('last', topicLink(line.link, open))
    : element('span', { textContent: line.link.text });
  name.className = 'title';
  return element(tag, { className: 'standing-last' },
    element('span', { className: 'label' }, line.label), ' ', `${line.by ? `${line.by} in` : 'In'} “`, name, '”');
}

// The light's name and time. Waiting on questions, it is the way to them
// (item 148): a press opens the oldest at its message, each press after it the
// next (waiting-questions.mjs).
function stateWords(light, facts, open, place, hold) {
  const words = partsNodes(lightName(light)), asks = facts.filter(fact => fact?.kind === 'ask');
  if (light?.light !== 'waiting' || !asks.length || !open || !place) return element('span', {}, ...words);
  const button = hold('question', element('button', { type: 'button', className: 'state-question' }, ...words));
  button.onclick = () => {
    const ask = presses.next(place, asks);
    if (ask) open(ask.topic_id, ask.title + (ask.title_truncated ? '…' : ''), ask.message_id ?? null);
  };
  return button;
}

// "Where it stands", at the top of an outcome's page: the light with its name
// and time, and the Last line. That is the whole card; what the light is made
// of (the lead, the facts, the also-lines and where it comes from) opens in
// place from the small ⓘ, and stays open across the repaint on each commit.
// A control on the card that held focus (the ⓘ, a topic's link, Try again)
// keeps it when it is drawn again, and the page does not move to it; focus
// anywhere else is left alone. bringBack: given to the owner of an outcome he
// archived or completed (item 404), a Bring back word beside "tony archived it".
export function paintStanding(host, answer, { open, retry, outcome = '', place = null, bringBack = null, compact = false, bringingBack = false } = {}) {
  const light = answer?.light ?? null, facts = Array.isArray(answer?.facts) ? answer.facts : [], also = Array.isArray(answer?.also) ? answer.also : [];
  const unreadable = !light || light.light === null;
  const focused = globalThis.document.activeElement ?? null;
  const held = focused && host.contains(focused) ? focused.dataset?.hold : undefined;
  let refocus = null;
  const hold = (key, node) => { node.dataset.hold = key; if (key === held) refocus ??= node; return node; };
  const backButton = () => hold('bring-back', wordButton(document, {
    word: bringingBack ? BRING_BACK_BUSY : BRING_BACK, title: BRING_BACK_TITLE, key: 'bring-back', busy: bringingBack,
    onclick: button => {
      button.textContent = BRING_BACK_BUSY; button.setAttribute('aria-disabled', 'true');
      bringBack();
    },
  }));
  if (compact) {
    // Only an owner's ended target mounts this section inside the card.
    // A failed light read can offer a retry there, never a stale action.
    host.removeAttribute('data-standing-row');
    const ended = !unreadable && bringBack && ENDED.includes(answer?.lead?.kind);
    if (ended || (unreadable && retry)) {
      const heading = element('h2', { id: 'standing-heading', className: 'sr-only', textContent: 'Where it stands' });
      const state = element('span', { className: ended ? 'sr-only' : '' }, ...partsNodes(lightName(light)), '. ');
      if (ended) {
        const { kind, ms } = answer.lead;
        host.dataset.standingRow = kind;
        const summary = element('span', { className: 'end-summary' });
        summary.setAttribute('aria-hidden', 'true');
        summary.dataset.words = [kind === 'archived' ? 'Archived' : 'Completed', endDay(ms)].filter(Boolean).join(' · ');
        const attribution = element('span', { className: 'sr-only' }, ...partsNodes(lastLine(answer).text));
        // Keep a held press on the same button across independent light refreshes.
        repaint(host, heading, state, element('p', { className: 'standing-last with-end' }, summary, attribution, ' ', backButton()));
      } else {
        host.dataset.standingRow = 'retry';
        const again = hold('retry', element('button', { type: 'button', className: 'retry', textContent: 'Try again' }));
        on(again, 'onclick', retry);
        repaint(host, heading, state, again);
      }
      host.hidden = false;
      if (held === 'retry' || held === 'bring-back') host.querySelector('button')?.focus({ preventScroll: true });
      return;
    }
  }
  const more = [];
  const lead = leadWords(answer?.lead, facts, outcome);
  if (lead.length) more.push(element('p', { className: 'lead' }, ...partsNodes(lead)));
  if (facts.length) more.push(element('ul', { className: 'standing-facts' }, ...facts.map(fact => factItem(fact, open, hold))));
  for (const line of also) more.push(element('p', { className: 'also' }, ...partsNodes(alsoWords(line))));
  // A reached, archived or completed outcome's topics are kept to read: nothing more to say about them.
  if (!unreadable && !keptToRead(answer)) more.push(element('p', { className: 'muted source', textContent: SOURCE }));
  const shown = host.dataset.more === 'open';
  const details = element('div', { id: 'standing-more', className: 'standing-more', hidden: !shown }, ...more);
  const info = hold('info', element('button', { type: 'button', className: 'standing-info', textContent: 'i' }));
  info.setAttribute('aria-label', 'What this is made of'); info.setAttribute('aria-controls', 'standing-more');
  info.setAttribute('aria-expanded', String(shown));
  info.onclick = () => {
    const now = details.hidden;
    details.hidden = !now; info.setAttribute('aria-expanded', String(now));
    if (now) host.dataset.more = 'open'; else delete host.dataset.more;
  };
  const children = [
    element('div', { className: 'standing-head' }, element('h2', { id: 'standing-heading', textContent: 'Where it stands' }), info),
    element('p', { className: 'state-line' }, lightNode(light), stateWords(light, facts, open, place, hold)),
  ];
  const last = unreadable ? null : lastNode(answer, open, 'p', hold);
  if (last && bringBack && ENDED.includes(answer?.lead?.kind)) {
    last.classList.add('with-end');
    last.append(' ', backButton());
  }
  if (last) children.push(last);
  if (unreadable && retry) children.push(hold('retry', element('button', { type: 'button', className: 'retry', textContent: 'Try again', onclick: retry })));
  host.replaceChildren(...children, details);
  host.hidden = false;
  // Without moving the page: a reader who scrolled away from the card stays where they are.
  refocus?.focus({ preventScroll: true });
}

// The panel when its read failed: no light, no guess, and a way to try again.
export function paintStandingFailed(host, retry, compact = false) {
  paintStanding(host, { light: null, lead: { kind: 'unreadable' }, facts: [], also: [] }, { retry, compact });
}

// On an outcome's page, other outcomes' questions in one quiet line:
// "Also waiting on you: 2 in Building Theseus ›, 1 in Pitch deck ›", in the
// sidebar's order, each counted as that outcome's own row counts them.
// items null: the list could not be read, so there is no line. Returns how
// many outcomes the line names.
export function paintAlsoWaiting(host, items, current, open) {
  const others = (Array.isArray(items) ? items : []).filter(item => item.id !== current && item.light?.light === 'waiting' && item.light.short?.kind === 'asks');
  if (!others.length) { host.hidden = true; host.replaceChildren(); return 0; }
  const parts = ['Also waiting on you: '];
  others.forEach((item, index) => {
    if (index) parts.push(', ');
    const link = element('a', { href: '?workspace=' + encodeURIComponent(item.id), textContent: `${item.light.short.count} in ${item.title}${item.title_truncated ? '…' : ''} ›` });
    link.onclick = event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); open(item.id, item.title);
    };
    parts.push(link);
  });
  host.replaceChildren(...parts);
  host.hidden = false;
  return others.length;
}
