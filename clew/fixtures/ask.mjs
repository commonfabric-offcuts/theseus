// Synthetic browser fixture. The product card's callbacks are injectable.
// This page has no authenticated API, session or route into the live feed.
import { mountAsk } from '../src/ask.mjs';

const test = new URLSearchParams(location.search);
const mode = test.get('mode') ?? 'choices';
const byId = id => document.getElementById(id);
const host = byId('ask-card');
const mark = byId('topic-mark');
const answer = byId('answer');
const field = byId('answer-text');
const receipts = new Map();
const life = new AbortController();
const fixture = { commands: [], reads: [], results: [], replyIds: [], refreshIds: [],
  authority: { authority_id: 'garden-reader', authority_epoch: 1 },
  retire: () => life.abort(),
};
window.askFixture = fixture;

const permission = mode.startsWith('permission');
const plain = mode === 'text';
const ask = {
  id: 'm-garden',
  revision: 3,
  answerRevision: mode === 'permission' ? undefined : 4,
  author: permission ? 'sol' : 'rowan',
  question: permission ? 'South wall before rain so we cut?' : 'A long rail by the south?',
  description: permission || plain ? '' : 'Sand paint and hang them near the old gate while the garden bed.',
  options: permission || plain ? [] : [
    'Waits for spring water the oak shelf holds six pans and a long',
    'Water the oak shelf holds six pans and a long rail by the south wall before',
    'Rain so we cut two more boards then sand paint',
  ],
  canChoose: !plain,
  canWrite: true,
  canSnooze: true,
  goAhead: permission ? mode === 'permission-design'
    ? { yes: 'More boards then sand', no: 'Not this, try another' } : {} : null,
  otherwise: permission || plain ? '' : 'Shelf holds six pans and a long rail by the south wall before rain so we cut.',
};
fixture.editOptions = () => {
  ask.revision++;
  [ask.options[0], ask.options[1]] = [ask.options[1], ask.options[0]];
};
const originalOptions = [...ask.options];

function receipt(request) {
  const { operation_id, instance_id, kind, args } = request;
  const result = { message_id: ask.id };
  if (kind === 'message.choose') {
    result.choice = { ordinal: args.ordinal, option: originalOptions[args.ordinal], reply_id: 'r-choice' };
  } else if (kind === 'message.answer') {
    Object.assign(result, { answer: args.answer, answer_revision: (ask.answerRevision ?? 0) + 1,
      reply_id: 'r-permission' });
  } else if (kind === 'ask.snooze') {
    result.until_ms = args.until_ms;
  }
  return { operation_id, instance_id, kind, status: 'committed', recorded: true, result };
}

function settled(result) {
  fixture.results.push(result);
  mark.hidden = true;
}

const api = {
  async command(request, { beforeCommand }) {
    if (mode === 'deferred-retire') await new Promise(resolve => { fixture.release = resolve; });
    beforeCommand();
    fixture.commands.push(request);
    const prior = receipts.get(request.operation_id);
    if (prior) return prior;
    const first = fixture.commands.length === 1;
    if (first && (mode === 'delayed' || mode === 'retired')) {
      await new Promise(resolve => { fixture.release = resolve; });
    }
    if (first && mode === 'uncertain') throw Error('Network disconnected.');
    let saved = receipt(request);
    if (first && mode === 'permission-stale') throw Object.assign(Error('The question changed.'), {
      details: { ...saved, status: 'rejected', result: null, recorded: false, error: { code: 'QUESTION_CHANGED' } },
    });
    if (first && mode === 'refusal') {
      saved = { ...saved, status: 'rejected', result: null, error: { code: 'FORBIDDEN' } };
    }
    receipts.set(request.operation_id, saved);
    if (first && mode === 'lost') throw Error('The response was lost.');
    if (first && mode === 'wrong') return { ...saved, operation_id: 'unrelated' };
    return saved;
  },
  async view(name, args) {
    fixture.reads.push({ name, ...args });
    return receipts.get(args.operation_id);
  },
};

const show = () => mountAsk(host, { ask, api, instanceId: 'garden-fixture',
  authority: () => fixture.authority, signal: life.signal,
  openReply(id) {
    fixture.replyIds.push(id);
    answer.hidden = false;
    answer.dataset.replyTo = id;
    const author = ask.author[0].toUpperCase() + ask.author.slice(1);
    answer.querySelector('label').textContent = 'Answering ' + author + '’s Ask';
    field.focus();
  },
  settled,
  refreshAsk: id => fixture.refreshIds.push(id),
});
fixture.remount = show;
show();

answer.addEventListener('submit', event => {
  event.preventDefault();
  if (!field.value.trim()) return;
  const notice = answer.querySelector('[role=status]');
  if (fixture.typedRefused !== true) {
    fixture.typedRefused = true;
    notice.textContent = 'Couldn’t save your reply. Your writing is kept.';
    return;
  }
  const reply = { message_id: answer.dataset.replyTo, body: field.value };
  if (permission || field.value.includes('?')) fixture.results.push(reply);
  else settled(reply);
  field.value = '';
  notice.textContent = 'Answer saved.';
});
