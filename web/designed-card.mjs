// The feed frame consumes the optional human-facing message design record.
// The canonical message body and attachment controls stay on the original card.
import { cardImages, paintCardImages, dropCardImages } from './card-images.mjs';
import { composeFormattedWords, formatNodes } from './message-format.mjs';
import { revisionOf } from './message-edit-writing.mjs';

const hex = /^#[0-9a-f]{6}$/i;
const crops = new Set(['whole', 'photo', 'headline']);
const families = new Map([
  ['broadsheet', { faces: new Set(['playfair-display', 'dm-serif-display']), draw: drawBroadsheet }],
]);
const states = new WeakMap();
const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const ratio = 4.5;

const channels = color => color.slice(1).match(/../g).map(part => Number.parseInt(part, 16));
function luminance(color) {
  const weights = [0.2126, 0.7152, 0.0722];
  return channels(color).reduce((total, value, index) => {
    const channel = value / 255;
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    return total + linear * weights[index];
  }, 0);
}
function contrast(a, b) {
  const light = Math.max(a, b), dark = Math.min(a, b);
  return (light + 0.05) / (dark + 0.05);
}

// Check the rounded channels the browser will actually paint. A mid-tone
// ground can accept black or white. The one with more contrast sets the path.
export function designedInk(color, ground) {
  const behind = luminance(ground);
  if (contrast(luminance(color), behind) >= ratio) return color;
  const edge = contrast(0, behind) > contrast(1, behind) ? 0 : 255;
  const original = channels(color);
  for (let step = 1; step <= 100; step++) {
    const adjusted = original.map(channel => Math.round(channel + (edge - channel) * step / 100));
    const ink = '#' + adjusted.map(channel => channel.toString(16).padStart(2, '0')).join('');
    if (contrast(luminance(ink), behind) >= ratio) return ink;
  }
  return edge === 0 ? '#000000' : '#ffffff';
}

function appearance(record, family) {
  if (!family || !family.faces.has(record.face) || !crops.has(record.crop) ||
      !Number.isInteger(record.loudness) || record.loudness < 0 || record.loudness > 2 ||
      !Number.isSafeInteger(record.seed) || !record.palette) return null;
  const { ground, ink, accent } = record.palette;
  if (![ground, ink, accent].every(color => typeof color === 'string' && hex.test(color))) return null;
  return { ...record, palette: { ground, ink: designedInk(ink, ground), accent: designedInk(accent, ground) } };
}

function text(doc, tag, klass, words) {
  const node = doc.createElement(tag);
  node.className = klass;
  if (words !== undefined) node.textContent = words;
  return node;
}

function firstExternalLink(prose) {
  for (const link of prose.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (/^https?:\/\//i.test(href) && URL.canParse(href)) return link;
  }
  return null;
}

function drawBroadsheet(doc, item, { title, author, loadImage }) {
  const paper = text(doc, 'div', 'broadsheet');
  const masthead = text(doc, 'header', 'broadsheet-masthead');
  const names = author.trim().split(/\s+/u);
  const surname = names.at(-1);
  const sentTime = Number.isFinite(item.sent_ms) ? time.format(item.sent_ms) : null;
  masthead.append(text(doc, 'span', 'broadsheet-name', surname ? `The Evening ${surname}` : 'The Evening'));
  if (sentTime) {
    const stamp = text(doc, 'time', 'broadsheet-edition', `${date.format(item.sent_ms)} · ${sentTime}`);
    stamp.dateTime = new Date(item.sent_ms).toISOString();
    masthead.append(stamp);
  }
  const prose = text(doc, 'div', 'broadsheet-prose');
  prose.append(...formatNodes(item.body, { doc, partial: item.preview === true }));
  const link = firstExternalLink(prose);
  const site = link ? new URL(link.href).hostname.replace(/^www\./i, '') : null;
  const linkLine = link?.closest('.md-p');
  const footerLink = linkLine && linkLine.textContent.trim() === link.textContent.trim() ? link : null;
  if (footerLink) {
    linkLine.remove();
    footerLink.classList.add('broadsheet-link');
  }
  const rule = text(doc, 'div', 'broadsheet-rule');
  for (const part of ['World', author && `From ${author}`, site].filter(Boolean)) {
    rule.append(text(doc, 'span', '', part));
  }
  const headline = text(doc, 'h3', 'broadsheet-headline', title);
  const columns = text(doc, 'div', 'broadsheet-columns');
  const picture = cardImages(item)[0];
  if (picture) {
    const figure = text(doc, 'figure', 'broadsheet-photo');
    paintCardImages(figure, { ...item, attachments: [picture] }, loadImage);
    const caption = `As ${names[0] || 'the author'} saw it`;
    figure.append(text(doc, 'figcaption', '', sentTime ? `${caption} · ${sentTime}` : caption));
    columns.append(figure);
  }
  const margin = text(doc, 'div', 'broadsheet-margin');
  margin.append(prose);
  if (footerLink) margin.append(footerLink);
  columns.append(margin);
  paper.append(masthead, rule, headline, columns);
  return paper;
}

export function placeDesignedCard(card) {
  const state = states.get(card);
  if (!state?.words) return;
  if (Object.hasOwn(card.dataset, 'designedPlain')) {
    if (state.words.getAttribute('hidden') === 'until-found') state.words.removeAttribute('hidden');
  } else state.words.setAttribute('hidden', 'until-found');
}

function showPlain(card, state, shown) {
  card.toggleAttribute('data-designed-plain', shown);
  placeDesignedCard(card);
  state.toggle.setAttribute('aria-expanded', String(shown));
  state.toggle.textContent = shown ? 'Hide the plain message' : 'See the plain message';
}

export function clearDesignedCard(card) {
  const state = states.get(card);
  if (!state) return false;
  showPlain(card, state, true);
  delete card.dataset.designed;
  delete card.dataset.designedPlain;
  dropCardImages(state.frame);
  state.frame.remove();
  state.toggle.remove();
  state.words?.removeEventListener('beforematch', state.match);
  states.delete(card);
  return false;
}

// The opening's frame and source toggle share one rendering contract in the
// feed, message windows, and the Reader's scrolling source article.
export function paintDesignedCard(card, item, context) {
  let state = states.get(card);
  const record = item.design;
  if (!state && !record) return false;
  const family = families.get(record?.family);
  const design = !item.withheld && !item.removal && !item.withdrawal && !item.reply_to && appearance(record, family);
  if (!design) return clearDesignedCard(card);
  const plain = state?.id === item.id && Object.hasOwn(card.dataset, 'designedPlain');
  if (state && (state.id !== item.id || state.frame.parentElement !== card)) {
    clearDesignedCard(card);
    state = null;
  }
  const revision = revisionOf(item);
  const key = JSON.stringify([record, item.body, revision, item.sent_ms, item.attachments, context.title, context.author]);
  if (state?.key === key) return false;
  if (!state) {
    const words = context.reader ? null : card.querySelector(':scope > .message-preview');
    if (!words && !context.reader) return false;
    const doc = card.ownerDocument;
    const frame = text(doc, 'section', 'designed-card');
    const toggle = text(doc, 'button', 'designed-card-toggle');
    toggle.type = 'button';
    if (words) words.id ||= `plain-message-${item.id}`;
    toggle.setAttribute('aria-controls', words?.id ?? card.id);
    state = { id: item.id, words, frame, toggle };
    state.match = () => {
      showPlain(card, state, true);
      state.loadPlain?.();
    };
    words?.addEventListener('beforematch', state.match);
    toggle.addEventListener('click', event => {
      event.stopPropagation();
      const reveal = !Object.hasOwn(card.dataset, 'designedPlain');
      showPlain(card, state, reveal);
      if (reveal) state.loadPlain?.();
    });
    frame.addEventListener('click', event => {
      if (event.target.closest('a, button, .card-image') || !doc.getSelection()?.isCollapsed) event.stopPropagation();
    });
    if (words) words.before(frame, toggle);
    else card.prepend(frame, toggle);
    states.set(card, state);
    showPlain(card, state, plain);
  }
  const frame = state.frame;
  card.dataset.designed = design.family;
  frame.dataset.family = design.family;
  frame.dataset.face = design.face;
  frame.dataset.crop = design.crop;
  frame.dataset.loudness = design.loudness;
  for (const [part, color] of Object.entries(design.palette)) frame.style.setProperty('--design-' + part, color);
  frame.style.setProperty('--design-dot-offset', (design.seed % 13) + 'px');
  state.loadPlain = item.preview ? context.loadPlain : null;
  dropCardImages(frame);
  const layout = family.draw(frame.ownerDocument, item, context);
  // The formatter put original offsets on these nodes. Keep them when the
  // layout moves a piece such as a standalone link to a separate surface.
  for (const words of layout.querySelectorAll('.broadsheet-prose, .broadsheet-link, .design-family-copy, .designed-edition-words')) {
    composeFormattedWords(words, item.body, revision, []);
    words.setAttribute('data-designed-words', '');
  }
  frame.replaceChildren(layout);
  state.key = key;
  return true;
}
