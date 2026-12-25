import { formatWords } from './message-format.mjs';
import { glyph } from './glyphs.mjs';
import { shownTime } from './times.mjs';
import { wikiFactParts } from './wiki-fact-words.mjs';

// Pinned and Knowledge supply their own actions and source checks.
export function pinPanel(owner, symbol) {
  const panel = owner.node('div', 'topic-pin-panel');
  panel.hidden = true;
  const head = owner.node('div', 'topic-pin-head');
  const heading = owner.node('span', 'topic-pin-heading');
  const headIcon = owner.node('span', 'topic-pin-head-icon');
  headIcon.append(glyph(symbol, owner.doc));
  head.append(headIcon, heading);
  return { panel, head, headIcon, heading };
}

export function pinPagePreview(owner, page, edited) {
  const node = owner.node.bind(owner);
  const preview = node('div', 'topic-pin-preview');
  // Clip the rendered preview too. Even a single line may be very long.
  const text = page.body.slice(0, 4096).split(/\r?\n/, 16).join('\n');
  formatWords(preview, text);
  // A clipped action must not take focus. Keep the excerpt itself readable.
  for (const link of preview.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  for (const button of preview.querySelectorAll('button')) button.remove();
  let lines = page.body ? 1 : 0;
  for (let i = page.body.indexOf('\n'); i >= 0; i = page.body.indexOf('\n', i + 1)) lines++;
  const words = lines + (lines === 1 ? ' line' : ' lines') +
    (Number.isFinite(edited) ? ' · edited ' + shownTime(edited) : '');
  const foot = node('div', 'topic-pin-page-foot');
  foot.append(node('span', 'muted', words));
  const fade = () => preview.toggleAttribute('data-fade', preview.scrollHeight > preview.clientHeight || text.length < page.body.length);
  return { preview, foot, fade };
}

// The wiki read is bounded. Keep its sections and facts readable and use
// the full page for additional records, sources and editing.
export function pinWikiPreview(owner, { page, items, next_cursor }) {
  const node = owner.node.bind(owner);
  const preview = node('div', 'topic-pin-wiki');
  let section;
  for (const fact of items) {
    const name = fact.section || 'About';
    if (section !== name) {
      section = name;
      preview.append(node('h3', 'muted', name));
    }
    const line = node('div', 'topic-pin-fact');
    if (fact.field && fact.field !== fact.words) line.append(node('b', '', fact.field), ' ');
    line.append(...wikiFactParts(owner.doc, fact.words || fact.value || fact.subject));
    preview.append(line);
  }
  if (!items.length) preview.append(node('span', 'muted', 'No facts yet.'));
  const foot = node('div', 'topic-pin-page-foot');
  foot.append(node('span', 'muted', next_cursor ? page.kind + ' · More on page' : page.kind));
  return { preview, foot };
}
