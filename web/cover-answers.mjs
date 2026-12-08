// A linked wait uses the message's existing answer command and observed fence.
import { ANSWER_WORDS } from './reactions.mjs';
import { routeHref } from './topic-navigation.mjs';
let runtime = null;
export const configureCoverAnswers = provider => { runtime = provider; };

export function answerInConversation(doc, topicId, messageId, label = 'Answer in Conversation') {
  const link = doc.createElement('a');
  link.className = 'answer-in-conversation';
  link.textContent = label;
  link.href = routeHref({ kind: 'topic', id: topicId, message: messageId, land: 'waiting' });
  return link;
}

export function paintCoverAnswerState(host, state) {
  for (const button of host.querySelectorAll('button.cover-answer')) button.disabled = Boolean(state?.busy);
  const status = host.querySelector('.cover-answer-status');
  const words = state?.words ?? '';
  if (status.textContent !== words) status.textContent = words;
}

export function coverAnswers(doc, wait, context) {
  const { answerWait } = context;
  if (wait.ask_id && wait.actor_id === context.viewer && wait.go_ahead_changed)
    return answerInConversation(doc, context.topicId, wait.ask_id, 'Review edited Ask');
  if ((!runtime && !answerWait && !context.readOnly) || wait.actor_id !== context.viewer || wait.go_ahead !== true ||
      !Number.isSafeInteger(wait.answer_revision)) return null;
  const host = doc.createElement('span'); host.className = 'cover-answers';
  host.setAttribute('role', 'group'); host.setAttribute('aria-label', wait.text);
  if (answerWait) host.dataset.coverAnswer = wait.ask_id;
  const status = doc.createElement('span'); status.className = 'cover-answer-status'; status.setAttribute('role', 'status');
  const buttons = [];
  for (const answer of ['yes', 'no']) {
    const button = doc.createElement(context.readOnly ? 'span' : 'button'); button.className = 'cover-answer';
    button.textContent = ANSWER_WORDS[answer]; button.title = `${ANSWER_WORDS[answer]}: ${wait.text}`;
    if (context.readOnly) { host.append(button); continue; }
    button.type = 'button';
    button.onclick = async event => {
      event.stopPropagation();
      if (context.current?.() === false) return;
      if (answerWait) return answerWait(wait, answer);
      const current = runtime?.();
      if (!current?.reactions) return;
      const recorded = context.answering?.();
      for (const choice of buttons) choice.disabled = true;
      status.textContent = '';
      try {
        const receipt = await current.reactions.answer({
          id: wait.ask_id, revision: wait.revision,
          reactions: { version: 0, thumbs: [], answers: [], thumb_revision: 0, answer_revision: wait.answer_revision }
        }, answer);
        await recorded?.(receipt, answer);
      } catch (error) { status.textContent = error.message; }
      finally { for (const choice of buttons) choice.disabled = false; current?.changed(); }
    };
    // Keep the containing card's keyboard activation from also opening its Reader.
    button.onkeydown = event => event.stopPropagation();
    buttons.push(button); host.append(button);
  }
  if (!context.readOnly) {
    host.append(status);
    if (answerWait) paintCoverAnswerState(host, context.answerState);
  }
  return host;
}
