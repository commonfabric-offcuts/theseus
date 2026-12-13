import { cardImages, paintCardImages } from './card-images.mjs';

const sheets = new WeakSet();
const layoutStyle = 'designed-card-layouts-826.css';
const frameStyle = 'link[rel~="stylesheet"][href$="/designed-card.css"]';
const svgNamespace = 'http://www.w3.org/2000/svg';
let inkFilterId = 0;
const pressDate = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const pressTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayNumber = new Intl.DateTimeFormat(undefined, { day: 'numeric' });

function element(doc, tag, className, words) {
  const node = doc.createElement(tag);
  node.className = className;
  if (words !== undefined) node.textContent = words;
  return node;
}

function layout(doc, family) {
  if (!sheets.has(doc)) {
    const supplied = [...doc.querySelectorAll('link[rel~="stylesheet"][href]')].some(link =>
      link.href.split(/[?#]/, 1)[0].split('/').pop() === layoutStyle);
    if (!supplied) {
      const stylesheet = doc.createElement('link');
      stylesheet.rel = 'stylesheet';
      const frame = doc.querySelector(frameStyle) ?? globalThis.document?.querySelector(frameStyle);
      const base = frame?.href || globalThis.document?.baseURI || doc.baseURI;
      stylesheet.href = URL.canParse(layoutStyle, base) ? new URL(layoutStyle, base).href : layoutStyle;
      doc.head.append(stylesheet);
    }
    sheets.add(doc);
  }
  return element(doc, 'div', `designed-edition designed-${family}`);
}

function photo(doc, item, loadImage) {
  const attachment = cardImages(item)[0];
  if (!attachment) return null;
  const picture = element(doc, 'figure', 'designed-edition-photo');
  paintCardImages(picture, { ...item, attachments: [attachment] }, loadImage);
  return picture;
}

function drawSwiss(doc, item, { title, loadImage, copy }) {
  const sheet = layout(doc, 'swiss');
  const column = element(doc, 'div', 'design-swiss-copy');
  if (Number.isFinite(item.sent_ms)) {
    const date = element(doc, 'time', 'design-swiss-date', dayNumber.format(item.sent_ms));
    date.dateTime = new Date(item.sent_ms).toISOString();
    date.setAttribute('aria-label', pressDate.format(item.sent_ms));
    column.append(date);
  }
  if (title) column.append(element(doc, 'h3', 'design-swiss-headline', title));
  column.append(...copy.words('designed-edition-words'), ...copy.links('design-swiss-link'));
  sheet.append(column);
  const picture = photo(doc, item, loadImage);
  if (picture) sheet.append(picture);
  return sheet;
}

const channels = hex => hex.slice(1).match(/../g).map(channel => Number.parseInt(channel, 16));

function luminance(rgb) {
  const weights = [.2126, .7152, .0722];
  return rgb.reduce((sum, value, index) => {
    const component = value / 255;
    return sum + weights[index] * (component <= .04045
      ? component / 12.92 : ((component + .055) / 1.055) ** 2.4);
  }, 0);
}

// The gradient gets more opaque from its start behind the first line to solid
// paper. Black and white bound every image colour behind this minimum opacity.
export function nightOpacity(ground, inks) {
  const base = channels(ground), text = inks.map(color => luminance(channels(color)));
  for (let percent = 68; percent <= 99; percent++) {
    const alpha = percent / 100;
    const darkest = luminance(base.map(value => Math.floor(value * alpha)));
    const lightest = luminance(base.map(value => Math.ceil(value * alpha + 255 * (1 - alpha))));
    if (text.every(ink => (darkest + .05) / (ink + .05) >= 4.5 || (ink + .05) / (lightest + .05) >= 4.5)) {
      return alpha;
    }
  }
  // The shared frame already corrects ink against the solid paper.
  return 1;
}

function drawNight(doc, item, { title, author, loadImage, copy }, adjustInk) {
  const sheet = layout(doc, 'night');
  const { ground, ink, accent } = item.design.palette;
  const alpha = nightOpacity(ground, [adjustInk(ink, ground), adjustInk(accent, ground)]);
  sheet.style.setProperty('--night-paper', channels(ground).join(' '));
  sheet.style.setProperty('--night-opacity', String(alpha));
  const picture = photo(doc, item, loadImage);
  if (picture) sheet.append(picture);
  const column = element(doc, 'div', 'design-night-copy');
  if (author) column.append(element(doc, 'div', 'design-night-kicker', author));
  if (title) column.append(element(doc, 'h3', 'design-night-headline', title));
  column.append(...copy.words('designed-edition-words'), ...copy.links('design-night-link'));
  sheet.append(column);
  return sheet;
}

// Map grayscale coverage to this edition's selected first ink and paper.
function printInFirstInk(doc, picture, ground, ink) {
  const id = 'riso-ink-' + ++inkFilterId;
  const svg = doc.createElementNS(svgNamespace, 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const defs = doc.createElementNS(svgNamespace, 'defs');
  const filter = doc.createElementNS(svgNamespace, 'filter');
  filter.id = id;
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  const blend = doc.createElementNS(svgNamespace, 'feComponentTransfer');
  const from = channels(ink), to = channels(ground);
  for (const [index, channel] of ['R', 'G', 'B'].entries()) {
    const component = doc.createElementNS(svgNamespace, 'feFunc' + channel);
    component.setAttribute('type', 'table');
    component.setAttribute('tableValues', `${from[index] / 255} ${to[index] / 255}`);
    blend.append(component);
  }
  filter.append(blend);
  defs.append(filter);
  svg.append(defs);
  picture.prepend(svg);
  picture.style.setProperty('--riso-ink-filter', `url("#${id}")`);
}

function drawRiso(doc, item, { title, loadImage, copy }, adjustInk) {
  const sheet = layout(doc, 'riso');
  const last = /\S+(?=\s*$)/u.exec(title);
  if (last) {
    const headline = element(doc, 'h3', 'design-riso-headline');
    headline.append(title.slice(0, last.index), element(doc, 'span', 'design-riso-lift', last[0]), title.slice(last.index + last[0].length));
    sheet.append(headline);
  }
  const picture = photo(doc, item, loadImage);
  if (picture) {
    const { ground, ink } = item.design.palette;
    printInFirstInk(doc, picture, ground, adjustInk(ink, ground));
    sheet.append(picture);
  }
  sheet.append(...copy.words('designed-edition-words'), ...copy.links('design-riso-link'));
  return sheet;
}

function drawTelegram(doc, item, { author, loadImage, copy }) {
  const sheet = layout(doc, 'telegram');
  const header = element(doc, 'header', 'design-telegram-header', 'Telegram');
  if (Number.isFinite(item.sent_ms)) {
    const timestamp = element(doc, 'time', 'design-telegram-time',
      `${pressDate.format(item.sent_ms)} · ${pressTime.format(item.sent_ms)}`);
    timestamp.dateTime = new Date(item.sent_ms).toISOString();
    header.append(' · ', timestamp);
  }
  const address = element(doc, 'div', 'design-telegram-address', `To: you / From: ${author}`);
  sheet.append(header, address, ...copy.words('designed-edition-words'), ...copy.links('design-telegram-link'));
  const picture = photo(doc, item, loadImage);
  if (picture) sheet.append(picture);
  sheet.append(element(doc, 'span', 'design-telegram-stamp', 'Received'));
  return sheet;
}

export function additionalCardFamilies(adjustInk) {
  return [
    ['swiss', { faces: new Set(['archivo-black']), draw: drawSwiss }],
    ['night', { faces: new Set(['dm-serif-display', 'playfair-display']), draw: (doc, item, context) =>
      drawNight(doc, item, context, adjustInk) }],
    ['riso', { faces: new Set(['archivo-black', 'anton']), draw: (doc, item, context) =>
      drawRiso(doc, item, context, adjustInk) }],
    ['telegram', { faces: new Set(['special-elite']), draw: drawTelegram }],
  ];
}
