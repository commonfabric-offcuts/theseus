import { snoozeOwner } from './ask-choice-controls.mjs';
import { snoozeTime, wakeAsk } from './ask-snooze.mjs';
import { glyph } from './glyphs.mjs';
import { withoutInlineEmphasis } from './message-format.mjs';

const rendered = new WeakMap();

export function paintSnoozed(host, result, nameOf, key, current) {
  host.hidden = !result?.count;
  const doc = host.ownerDocument;
  if (host.hidden) {
    if (host.firstChild) host.replaceChildren();
    rendered.delete(host);
    return;
  }
  const labels = result.items.map(item => nameOf(item.asked_by));
  const signature = JSON.stringify([key, result, labels]);
  if (signature === rendered.get(host)) return;
  const focus = host.contains(doc.activeElement) && doc.activeElement;
  const rowFocus = focus?.dataset?.wake;
  const heading = doc.createElement('h3'), toggle = doc.createElement('button');
  heading.className = 'for-you-group';
  toggle.type = 'button';
  toggle.textContent = 'Snoozed · ' + result.count;
  heading.append(toggle);
  const list = doc.createElement('div');
  function fold(folded) {
    list.hidden = folded;
    toggle.setAttribute('aria-expanded', String(!folded));
  }
  let folded = false;
  try { folded = doc.defaultView.localStorage.getItem(key) === 'folded'; } catch { /* Storage is optional. */ }
  fold(folded);
  toggle.onclick = () => {
    fold(!list.hidden);
    try { doc.defaultView.localStorage.setItem(key, list.hidden ? 'folded' : 'open'); } catch { /* Keep this visit. */ }
  };
  let restore;
  result.items.forEach((item, index) => {
    const row = doc.createElement('div');
    row.className = 'snoozed-row';
    const copy = doc.createElement('div');
    const title = doc.createElement('strong'), detail = doc.createElement('span');
    title.textContent = labels[index] + ': ' + withoutInlineEmphasis(item.line);
    detail.textContent = item.topic_title + ' · until ' + snoozeTime(item.until_ms);
    copy.append(title, detail);
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = 'Wake now';
    button.dataset.wake = item.message_id;
    if (rowFocus === item.message_id) restore = button;
    button.onclick = async () => {
      const owner = snoozeOwner();
      if (button.disabled || !owner || !current()) return;
      button.disabled = true;
      try { await wakeAsk(doc, owner, item.message_id, item.until_ms); }
      finally { button.disabled = false; }
    };
    row.append(glyph('clock', doc, 15), copy, button);
    list.append(row);
  });
  host.replaceChildren(heading, list);
  rendered.set(host, signature);
  if (focus) (restore ?? toggle).focus({ preventScroll: true });
}
