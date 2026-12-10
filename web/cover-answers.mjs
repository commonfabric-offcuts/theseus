// A linked wait uses the message's existing answer command and observed fence.
import { ANSWER_WORDS, CHOSEN_ANSWER_WORDS } from './reactions.mjs';
import { answerFeedback, watchAnswerFeedback } from './answer-feedback.mjs';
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
  const chosen = state?.phase && state.phase !== 'refused' ? state.selection : null;
  for (const button of host.querySelectorAll('button.cover-answer')) {
    const answer = button.dataset.answer;
    const selected = chosen === answer;
    button.disabled = Boolean(state?.busy || state?.phase === 'sending' || state?.phase === 'saved' ||
      state?.phase === 'uncertain' && !selected);
    if (chosen) button.dataset.result = selected ? 'chosen' : 'other';
    else delete button.dataset.result;
    button.setAttribute('aria-pressed', String(selected));
    const label = selected ? CHOSEN_ANSWER_WORDS[answer] : ANSWER_WORDS[answer];
    if (label && button.textContent !== label) button.textContent = label;
  }
  const status = host.querySelector('.cover-answer-status');
  const words = state?.slow ? 'Saving…' : state?.words ?? '';
  if (status.textContent !== words) status.textContent = words;
  const retry = host.querySelector('.cover-answer-retry');
  if (retry) retry.hidden = state?.phase !== 'refused' || !state.canRetry;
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
    button.type = 'button'; button.dataset.answer = answer;
    button.onclick = async event => {
      event.stopPropagation();
      if (context.current?.() === false) return;
      const focused = doc.activeElement === button;
      const restoreFocus = () => {
        if (focused && button.isConnected && (doc.activeElement === doc.body || doc.activeElement === button) &&
            answerFeedback(doc, wait.ask_id, context.viewer, wait.revision)?.phase === 'refused') button.focus({ preventScroll: true });
      };
      const recorded = context.answering?.();
      if (answerWait) {
        try {
          const receipt = await answerWait(wait, answer);
          await recorded?.(receipt, answer);
          return receipt;
        } finally { restoreFocus(); }
      }
      const current = runtime?.();
      if (!current?.reactions) return;
      for (const choice of buttons) choice.disabled = true;
      status.textContent = '';
      try {
        const receipt = await current.reactions.answer({
          id: wait.ask_id, revision: wait.revision,
          reactions: { version: 0, thumbs: [], answers: [], thumb_revision: 0, answer_revision: wait.answer_revision }
        }, answer);
        await recorded?.(receipt, answer);
      } catch (error) { status.textContent = error.message; }
      finally {
        const feedback = answerFeedback(doc, wait.ask_id, context.viewer, wait.revision);
        if (feedback) paintCoverAnswerState(host, feedback);
        else for (const choice of buttons) choice.disabled = false;
        restoreFocus();
        current?.changed();
      }
    };
    // Keep the containing card's keyboard activation from also opening its Reader.
    button.onkeydown = event => event.stopPropagation();
    buttons.push(button); host.append(button);
  }
  if (!context.readOnly) {
    const retry = doc.createElement('button'); retry.type = 'button';
    retry.className = 'cover-answer-retry'; retry.textContent = 'Try again'; retry.hidden = true;
    const feedback = () => answerFeedback(doc, wait.ask_id, context.viewer, wait.revision);
    retry.onclick = event => {
      event.stopPropagation();
      if (!retry.hidden) buttons.find(button => button.dataset.answer === feedback()?.selection)?.click();
    };
    host.append(status, retry);
    watchAnswerFeedback(host, () => paintCoverAnswerState(host, feedback() ?? context.answerState));
  }
  return host;
}
