import { isPictureAttachment } from '../../web/api.mjs';

export const pinKey = pin => JSON.stringify([pin.kind, pin.id, pin.attachment_id]);
export const attachmentPin = kind => kind === 'picture' || kind === 'file';

export function pinTarget(topic_id, pin) {
  switch (pin.kind) {
    case 'link': return { topic_id, link_seq: Number(pin.id) };
    case 'wiki_page': return { topic_id, page_id: pin.id };
    case 'page': return { topic_id, item_id: pin.id };
    default: return { topic_id, message_id: pin.id, ...(attachmentPin(pin.kind) && { attachment_id: pin.attachment_id }) };
  }
}

export function attachmentToPin(messageId, attachment) {
  return { kind: attachment.inline === true && isPictureAttachment(attachment) ? 'picture' : 'file', id: messageId, attachment_id: attachment.id };
}

export function pinIsSaved(pins, pin) {
  return pins.some(saved => saved.kind === pin.kind && saved.id === pin.id && (saved.attachment_id ?? null) === (pin.attachment_id ?? null));
}

export function attachmentMenu(doc, item, attachment) {
  if (item.whisper || item.withdrawal || item.acts?.trashed || item.stack_position?.trashed) return null;
  const pin = attachmentToPin(item.id, attachment), title = pin.kind === 'picture' ? 'Picture' : 'File';
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'pin-piece-menu';
  button.textContent = '⋯';
  button.setAttribute('aria-label', title + ' menu for ' + (attachment.name || title.toLowerCase()));
  button.setAttribute('aria-haspopup', 'menu');
  button.dataset.pinKind = pin.kind;
  button.dataset.attachmentMenu = pin.kind;
  button.dataset.pinMessage = item.id;
  button.dataset.pinAttachment = pin.attachment_id;
  button.dataset.pinTopic = item.topic_id;
  return button;
}
