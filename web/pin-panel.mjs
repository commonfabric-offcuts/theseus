import { stripDetails } from './card-details.mjs';
import { formatWords } from './message-format.mjs';
import { imageStandIn, imageStandIns, lineImage } from './deck.mjs';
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

// A Knowledge tile has a bounded Notebook prefix. Project that prefix first
// and leave the existing title on its own if there are no words to show.
export function pinSheetExcerpt(item) {
  const visible = imageStandIns(item.body, { partial: item.preview === true });
  return Array.from(visible).slice(0, 160).join('');
}

export function pinPagePreview(owner, page, edited) {
  const node = owner.node.bind(owner);
  const preview = node('div', 'topic-pin-preview');
  // Clip the rendered preview too. Even a single line may be very long.
  const body = page.body.includes('<!-- theseus-card: ') ? stripDetails(page.body) : page.body;
  const prefix = body.slice(0, 4096).split('\n', 16).join('\n');
  const text = prefix.replace(/\r\n/g, '\n');
  const last = text.lastIndexOf('\n') + 1;
  // The final line may be cut inside an attachment address. Classify the
  // full line, and let the formatter keep image syntax in quotes and fences literal.
  const cutLine = prefix.length === 4096 && body.length > prefix.length && !/[\r\n]/.test(body[prefix.length]);
  const nextLine = cutLine ? body.indexOf('\n', prefix.length) : -1;
  const clipped = cutLine ? lineImage(body.slice(prefix.lastIndexOf('\n') + 1, nextLine < 0 ? undefined : nextLine)) : null;
  formatWords(preview, text, { images: {
    of: (line, start) => cutLine && start === last ? clipped : lineImage(line),
    node: (image, doc) => {
      const caption = imageStandIn(image.name);
      return doc.createTextNode(image === clipped ? Array.from(caption).slice(0, text.length - last).join('') : caption);
    },
  } });
  // A clipped action must not take focus. Keep the excerpt itself readable.
  for (const link of preview.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  for (const button of preview.querySelectorAll('button')) button.remove();
  let lines = body ? 1 : 0;
  for (let i = body.indexOf('\n'); i >= 0; i = body.indexOf('\n', i + 1)) lines++;
  const words = lines + (lines === 1 ? ' line' : ' lines') +
    (Number.isFinite(edited) ? ' · edited ' + shownTime(edited) : '');
  const foot = node('div', 'topic-pin-page-foot');
  foot.append(node('span', 'muted', words));
  const fade = () => preview.toggleAttribute('data-fade', preview.scrollHeight > preview.clientHeight || prefix.length < body.length);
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
