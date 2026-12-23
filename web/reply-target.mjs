import { inlineWords, parseBlocks } from './message-format.mjs';

function excerptWords(blocks) {
  return blocks.map(block => {
    if (block.kind === 'code') return block.words.text;
    if (block.kind === 'quote' && block.blocks) return excerptWords(block.blocks);
    if (block.kind === 'list') return block.items.map(item => inlineWords(item.words)).join(' ');
    if (block.kind === 'table') return [block.head, ...block.rows]
      .flatMap(row => row.cells.map(cell => inlineWords(cell))).join(' ');
    return block.words ? inlineWords(block.words) : '';
  }).join(' ');
}

export function replyTarget(presentation, { sourceRef, topicId }, topic) {
  const source = presentation?.source;
  if (sourceRef?.kind !== 'message' || source?.source_ref?.id !== sourceRef.id) return null;
  const words = excerptWords(parseBlocks(source.body?.slice(0, 512))).trim().replace(/\s+/gu, ' ');
  const excerpt = words || source.attachments?.[0]?.name || '';
  const characters = Array.from(excerpt);
  return {
    title: topic?.title || topicId,
    excerpt: characters.length > 112 ? characters.slice(0, 111).join('') + '…' : excerpt,
    archived: topic?.archived === true,
  };
}

export function paintReplyTarget(host, target, dossier = null) {
  host.hidden = !target;
  if (!target) { host.replaceChildren(); return; }
  const title = host.ownerDocument.createElement('strong');
  title.textContent = dossier && dossier !== target.excerpt ? target.title + ' › ' + dossier : target.title;
  host.replaceChildren('Reply in ', title, target.archived ? ' · Archived' : '',
    ' · ', target.excerpt ? `“${target.excerpt}”` : 'Attached or empty message');
}

export function confirmReplyTarget(dialog, target, currentTopic) {
  const title = dialog.querySelector('h2'), detail = dialog.querySelector('[data-reply-confirm-detail]');
  title.textContent = target.archived ? 'Send to an archived topic?' : 'Send to a different topic?';
  detail.textContent = target.archived
    ? `“${target.title}” is archived.${currentTopic ? ` You’re viewing “${currentTopic}”.` : ''}`
    : `You’re viewing “${currentTopic}”. This reply goes to “${target.title}”.`;
  dialog.querySelector('.reply-target').textContent = target.excerpt
    ? `In reply to “${target.excerpt}”` : 'In reply to the message in your composer.';
  const cancel = dialog.querySelector('[value=cancel]');
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'send'), { once: true });
    dialog.showModal();
    cancel.focus();
  });
}
