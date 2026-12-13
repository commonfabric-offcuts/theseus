import { cardImages, paintCardImages } from './card-images.mjs';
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

function leadPhoto(doc, item, loadImage) {
  const [attachment] = cardImages(item);
  if (!attachment) return null;
  const figure = element(doc, 'figure', 'design-family-photo');
  paintCardImages(figure, { ...item, attachments: [attachment] }, loadImage);
  return figure;
}

function drawPoster(doc, item, { title, loadImage, copy }) {
  const poster = element(doc, 'div', 'design-poster');
  const emphasis = titleTail(title, 1);
  if (emphasis) poster.append(element(doc, 'p', 'design-poster-word', `${emphasis}.`));
  const photo = leadPhoto(doc, item, loadImage);
  if (photo) poster.append(photo);
  poster.append(...copy.words('design-family-copy'), ...copy.links('design-poster-link'));
  return poster;
}

function drawClipping(doc, item, { title, loadImage, copy }) {
  const clipping = element(doc, 'div', 'design-clipping');
  const photo = leadPhoto(doc, item, loadImage);
  if (photo) clipping.append(photo);
  clipping.append(...copy.words('design-family-copy'), ...copy.links('design-clipping-link'));
  const stamp = titleTail(title, 2);
  if (stamp) clipping.append(element(doc, 'p', 'design-clipping-stamp', stamp));
  return clipping;
}

function drawEditorial(doc, item, { title, author, loadImage, copy }) {
  const editorial = element(doc, 'div', 'design-editorial');
  const site = copy.site();
  editorial.append(element(doc, 'p', 'design-editorial-kicker', site ? `World · ${site}` : 'World'));
  if (title) editorial.append(element(doc, 'h3', 'design-editorial-headline', title));

  const feature = element(doc, 'div', 'design-editorial-feature');
  const photo = leadPhoto(doc, item, loadImage);
  if (photo) feature.append(photo);
  const words = [...copy.words('design-family-copy'), ...copy.links('design-editorial-link')];
  if (words.length) {
    const column = element(doc, 'div', 'design-editorial-text');
    column.append(...words);
    feature.append(column);
  }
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
