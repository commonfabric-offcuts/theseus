import { cardImages, paintCardImages } from './card-images.mjs';
import { formatWords } from './message-format.mjs';
import { timeNode } from './times.mjs';

function element(doc, tag, className, words) {
  const node = doc.createElement(tag);
  node.className = className;
  if (words) node.textContent = words;
  return node;
}

function titleTail(title, count) {
  return title.trim().split(/\s+/u).filter(word => /[\p{L}\p{N}]/u.test(word))
    .slice(-count).join(' ').replace(/\p{P}+$/u, '');
}

function messageWords(doc, item) {
  return formatWords(element(doc, 'div', 'design-family-copy'), item.body ?? '', { partial: item.preview === true, showChanges: false });
}

function leadPhoto(doc, item, loadImage) {
  const [attachment] = cardImages(item);
  if (!attachment) return null;
  const figure = element(doc, 'figure', 'design-family-photo');
  paintCardImages(figure, { ...item, attachments: [attachment] }, loadImage);
  return figure;
}

function storySite(copy) {
  for (const link of copy.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (/^https?:\/\//i.test(href) && URL.canParse(href)) return new URL(href).hostname.replace(/^www\./i, '');
  }
  return '';
}

function drawPoster(doc, item, { title, loadImage }) {
  const poster = element(doc, 'div', 'design-poster');
  const emphasis = titleTail(title, 1);
  if (emphasis) poster.append(element(doc, 'p', 'design-poster-word', `${emphasis}.`));
  const photo = leadPhoto(doc, item, loadImage);
  if (photo) poster.append(photo);
  poster.append(messageWords(doc, item));
  return poster;
}

function drawClipping(doc, item, { title, loadImage }) {
  const clipping = element(doc, 'div', 'design-clipping');
  const photo = leadPhoto(doc, item, loadImage);
  if (photo) clipping.append(photo);
  clipping.append(messageWords(doc, item));
  const stamp = titleTail(title, 2);
  if (stamp) clipping.append(element(doc, 'p', 'design-clipping-stamp', stamp));
  return clipping;
}

function drawEditorial(doc, item, { title, author, loadImage }) {
  const editorial = element(doc, 'div', 'design-editorial');
  const copy = messageWords(doc, item);
  const site = storySite(copy);
  editorial.append(element(doc, 'p', 'design-editorial-kicker', site ? `World · ${site}` : 'World'));
  if (title) editorial.append(element(doc, 'h3', 'design-editorial-headline', title));

  const feature = element(doc, 'div', 'design-editorial-feature');
  const photo = leadPhoto(doc, item, loadImage);
  if (photo) feature.append(photo);
  feature.append(copy);
  editorial.append(feature);

  if (author) {
    const byline = element(doc, 'p', 'design-editorial-byline', `Sent by ${author}`);
    if (Number.isFinite(item.sent_ms)) byline.append(' at ', timeNode(item.sent_ms, doc));
    if (site) byline.append(', with the story');
    editorial.append(byline);
  }
  return editorial;
}

export const designedCardFamilies = [
  ['poster', { faces: new Set(['anton']), draw: drawPoster }],
  ['clipping', { faces: new Set(['caveat']), draw: drawClipping }],
  ['editorial', { faces: new Set(['fraunces', 'playfair-display']), draw: drawEditorial }],
];
