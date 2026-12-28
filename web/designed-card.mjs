// The feed frame consumes the optional human-facing message design record.
// The canonical message body and attachment controls stay on the original card.
import { cardImages, paintCardImages, layoutDesignedPictures, dropCardImages } from './card-images.mjs';
import { composeFormattedWords, formatDesignedWords, wireCodeWords } from './message-format.mjs';
import { designMentionRanges } from './at-names.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { designedCardFamilies } from './designed-card-families.mjs';
import { additionalCardFamilies } from './designed-card-layouts-826.mjs';

const hex = /^#[0-9a-f]{6}$/i;
const crops = new Set(['whole', 'photo', 'headline']);
const families = new Map([
  ['broadsheet', { faces: new Set(['playfair-display', 'dm-serif-display']), draw: drawBroadsheet }],
  ...designedCardFamilies,
  ...additionalCardFamilies(designedInk),
]);
const states = new WeakMap();
const date = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const ratio = 4.5;

export function cardDesignFamilies() {
  return [...families].map(([family, { faces }]) => ({ family, faces: [...faces] }));
}

export function isCardDesign(record) {
  return Boolean(record && appearance(record, families.get(record.family)));
}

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

function siteName(href) {
  return /^https?:\/\//i.test(href) && URL.canParse(href) ? new URL(href).hostname.replace(/^www\./i, '') : '';
}

function pictureFigure(doc, item, images, className, loadImage) {
  if (!images.length) return null;
  const figure = text(doc, 'figure', className);
  paintCardImages(figure, { ...item, attachments: images }, loadImage);
  return figure;
}

function designedText(doc, item, concealed, people, context) {
  const { prose, links } = formatDesignedWords(item.body, { doc, partial: item.preview === true, concealed, copyFences: true });
  return {
    title(fallback) {
      if (links.length) return (prose[0]?.textContent.trim().split('\n', 1)[0] ?? '').slice(0, 160);
      const ranges = designMentionRanges(fallback ?? '', people);
      let title = '', from = 0;
      for (const [start, end] of ranges) {
        title += fallback.slice(from, start);
        from = end;
      }
      return ranges.length ? (title + fallback.slice(from)).trim() || 'Dossier' : fallback;
    },
    words(className, headline) {
      if (!prose.length) return [];
      if (headline && prose.length === 1 && !prose[0].querySelector('a, button, [hidden]')) {
        const words = value => value.trim().replace(/\s+/gu, ' ');
        if (words(prose[0].textContent) === words(headline)) return [];
      }
      const host = text(doc, 'div', className);
      host.append(...prose);
      composeFormattedWords(host, item.body ?? '', revisionOf(item), []);
      wireCodeWords(host, { doc, designed: true, editable: context.editableCode, external: !context.reader });
      host.setAttribute('data-designed-words', '');
      return [host];
    },
    links(className) {
      return links.map(({ href, title, render }) => {
        const anchor = render(title || `${siteName(href)} ↗`);
        anchor.classList.add('design-story-link', className);
        composeFormattedWords(anchor, item.body ?? '', revisionOf(item), []);
        anchor.setAttribute('data-designed-words', '');
        return anchor;
      });
    },
    site() {
      if (links.length) return siteName(links[0].href);
      for (const block of prose) {
        for (const anchor of block.querySelectorAll('a[href]')) {
          const host = siteName(anchor.getAttribute('href'));
          if (host) return host;
        }
      }
      return '';
    },
  };
}

function drawBroadsheet(doc, item, { title, author, picture, whole, copy }) {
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
  const rule = text(doc, 'div', 'broadsheet-rule');
  for (const part of ['World', author && `From ${author}`, copy.site()].filter(Boolean)) {
    rule.append(text(doc, 'span', '', part));
  }
  const columns = text(doc, 'div', 'broadsheet-columns');
  const figure = picture('broadsheet-photo');
  if (figure) {
    const caption = `As ${names[0] || 'the author'} saw it`;
    figure.append(text(doc, 'figcaption', '', sentTime ? `${caption} · ${sentTime}` : caption));
    if (!whole) columns.append(figure);
  }
  const margin = text(doc, 'div', 'broadsheet-margin');
  margin.append(...copy.words('broadsheet-prose', whole && title), ...copy.links('broadsheet-link'));
  if (margin.childElementCount || !whole) columns.append(margin);
  paper.append(masthead, rule);
  if (title) paper.append(text(doc, 'h3', 'broadsheet-headline', title));
  if (whole && figure) paper.append(figure);
  if (columns.childElementCount) paper.append(columns);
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

export function clearDesignedCard(card, { retiring = false } = {}) {
  const state = states.get(card);
  if (!state) return false;
  if (!retiring) {
    showPlain(card, state, true);
    delete card.dataset.designed;
    delete card.dataset.designedPlain;
    dropCardImages(state.frame);
    state.frame.remove();
    state.toggle.remove();
  } else if (!card.contains(state.frame)) {
    // The owning pin or feed includes attached frames in its picture cleanup.
    dropCardImages(state.frame, { retiring });
  }
  state.words?.removeEventListener('beforematch', state.match);
  state.toggle.removeEventListener('click', state.togglePlain);
  state.frame.removeEventListener('click', state.frameClick);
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
  const people = context.mentionPeople ?? [];
  const concealed = designMentionRanges((item.body ?? '').replace(/\r\n/g, '\n'), people);
  const key = JSON.stringify([record, item.body, item.preview === true, revision, item.sent_ms, item.attachments,
    context.title, context.titleFromWords, context.author, context.editableCode, concealed]);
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
    state.togglePlain = event => {
      event.stopPropagation();
      const reveal = !Object.hasOwn(card.dataset, 'designedPlain');
      showPlain(card, state, reveal);
      if (reveal) state.loadPlain?.();
    };
    state.frameClick = event => {
      if (event.target.closest('a, button, .card-image') || !doc.getSelection()?.isCollapsed) event.stopPropagation();
    };
    toggle.addEventListener('click', state.togglePlain);
    frame.addEventListener('click', state.frameClick);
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
  const doc = frame.ownerDocument;
  const copy = designedText(doc, item, concealed, people, context);
  const title = context.titleFromWords ? copy.title(context.title) : context.title;
  const pictures = cardImages(item);
  const whole = design.crop === 'whole' && pictures.length > 0;
  const figure = whole ? pictureFigure(doc, item, pictures, 'design-whole-picture', context.loadImage) : null;
  const picture = className => figure ?? pictureFigure(doc, item, pictures.slice(0, 1), className, context.loadImage);
  const remaining = whole ? null : pictureFigure(doc, item, pictures.slice(1), 'design-other-pictures', context.loadImage);
  const layout = family.draw(doc, item, { ...context, title, copy, whole, picture, remaining });
  if (remaining && !remaining.parentElement) layout.append(remaining);
  frame.toggleAttribute('data-design-whole', whole);
  frame.replaceChildren(layout);
  if (figure || remaining) layoutDesignedPictures(figure ?? remaining, context.holdLayout);
  state.key = key;
  return true;
}
