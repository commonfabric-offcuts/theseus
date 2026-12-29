import { forYouWords, mergeQuestionCode } from './for-you-row.mjs';
import { splitInlineSentence, wireCodeWords } from './message-format.mjs';
import { replyWords } from './reply-basis.mjs';
import { askPreview } from './ask-preview.mjs';

// Subtract the same parts that the current message contributed to the row.
// Older excerpt-only rows still use their displayed first sentence.
function explanation(doc, source, question, preview) {
  const body = replyWords(source.body, source.reply_basis, source.author_kind === 'agent' && Boolean(source.reply_to));
  const detail = doc.createElement('div');
  detail.className = 'wh-explanation';
  if (preview) {
    const full = askPreview(doc, { body }, preview.prompt);
    if (full) {
      // The verified read can include more than the original projection.
      // Keep the opening in its own slot and add only later paragraphs.
      question.replaceChildren(...preview.render(full).childNodes);
      if (full.rest) detail.append(...forYouWords(doc, full.rest.body.trim()));
    }
    wireCodeWords(detail, { doc });
    return detail;
  }
  const words = forYouWords(doc, body.trim());
  const [first, rest] = splitInlineSentence(doc, words);
  const lead = doc.createElement('span');
  lead.append(...first);
  const hrefs = el => JSON.stringify([...el.querySelectorAll('a')].map(a => a.href));
  const same = lead.textContent === question.textContent && hrefs(lead) === hrefs(question) &&
    mergeQuestionCode(question, lead, { wire: true });
  if (!same) detail.append(...first);
  else if (rest[0]?.nodeType === 3) rest[0].data = rest[0].data.trimStart();
  detail.append(...rest);
  wireCodeWords(detail, { doc });
  return detail;
}

async function loadDetail(panel, item, question, context, preview) {
  const { topicId, current, read, paintAttachments } = context;
  const doc = panel.ownerDocument;
  const ref = { kind: 'message', id: item.id };
  const showing = () => panel.isConnected && current();
  panel.setAttribute('aria-busy', 'true');
  panel.textContent = 'Loading…';
  try {
    const source = await read('source', ref);
    if (!showing()) return;
    if (source?.source_ref?.kind !== 'message' || source.source_ref.id !== item.id ||
        source.topic_id !== topicId || source.revision !== item.revision || source.withheld ||
        source.removal || source.withdrawal || typeof source.body !== 'string') {
      panel.textContent = 'Question unavailable';
      return;
    }
    const body = explanation(doc, source, question, preview);
    panel.replaceChildren();
    if (body.textContent.trim()) panel.append(body);
    const files = source.attachments?.filter(file => !file.removal);
    if (files?.length) {
      const strip = doc.createElement('div');
      strip.className = 'wh-files';
      panel.append(strip);
      paintAttachments(strip, files, ref, showing);
    }
  } catch (error) {
    if (showing()) {
      panel.textContent = 'Could not load the question. Close and reopen to try again.';
      context.status(error);
    }
  } finally { panel.removeAttribute('aria-busy'); }
}

// Keep the expanded panel itself, including any pending read or loaded media.
// Only the current visit owns it, and closing and reopening starts a new read.
export function topicQuestion({ node, entry, detail, description, actions, item, root, link, destination, prompt, canReply, context, renderPreview }) {
  const { visit, current } = context;
  // The source read can give a plain heading its only copyable code.
  // Keep that heading with its panel, including while the read is pending.
  const open = visit.disclosures;
  const key = item && JSON.stringify([item.revision, root, prompt, description.textContent,
    item.attachments?.map(file => [file.id, !!file.removal])]);
  const previous = item && open.get(item.id);
  if (previous && previous.key === key) description = previous.description;
  entry.append(detail, description, actions);
  if (!item) {
    if (root) actions.append(link(root, 'Open dossier ›', 'wh-dossier'));
    return;
  }
  if (canReply && !actions.querySelector('.ask-choice-other')) {
    const reply = node('button', 'wh-reply', 'Reply…');
    reply.type = 'button';
    reply.onclick = () => {
      if (reply.isConnected && current())
        context.reply({ ask_id: item.id, text: prompt || description.textContent }, reply);
    };
    actions.append(reply);
  }
  const button = node('button', 'wh-disclosure');
  button.type = 'button';
  // Share the choices' wrapping line so More can sit beside Snooze.
  const snooze = actions.querySelector('.ask-snooze');
  if (snooze) snooze.after(button);
  else actions.append(button);
  const draw = expanded => {
    button.setAttribute('aria-expanded', String(expanded));
    button.textContent = expanded ? 'Less' : 'More';
    const previous = open.get(item.id);
    if (!expanded) {
      if (previous && renderPreview) description.replaceChildren(...renderPreview().childNodes);
      previous?.section.remove();
      open.delete(item.id);
    } else if (previous?.key === key) {
      entry.append(previous.section);
    } else {
      const section = node('div', 'wh-expanded');
      const panel = node('div', 'wh-content');
      section.append(panel);
      if (root) section.append(link(root, 'Open dossier ›', 'wh-dossier', destination));
      open.set(item.id, { key, section, description });
      entry.append(section);
      void loadDetail(panel, item, description, context, renderPreview && { prompt: prompt || null, render: renderPreview });
    }
  };
  button.onclick = () => {
    if (button.isConnected && current()) draw(!open.has(item.id));
  };
  draw(open.has(item.id));
}
