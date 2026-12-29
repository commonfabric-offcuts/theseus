import test from 'node:test';
import assert from 'node:assert/strict';
import { AskChoices, paintChoiceRows } from '../web/ask-choice-controls.mjs';
import { cardWordOptions, paintCardWords } from '../web/message-card-content.mjs';
import { drawnRevision, drawnText, sourcePosition, sourceSpan } from '../web/message-format.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const row = { ask_id: 'ask', actor_id: 'reader', revision: 4, can_choose: true, options: ['Tuesday', 'Friday'] };

function choiceHost() {
  const doc = miniDocument();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  return doc.createElement('div');
}

test('2063 card keeps the linked question in the authored words and the named answer group below', () => {
  const host = choiceHost();
  const text = 'Use the map for the visitor guide?';
  const linked = '**Use [the map](https://example.test/map) for the visitor guide?**';
  const choices = new AskChoices({});
  for (const title of [linked, text]) {
    const choice = Object.freeze({ ...row, text: title });
    for (const body of [linked, '> This concerns the whole plan.\n\n' + linked,
      '> Quoted words.\n\nDetails first.\n\n' + linked + '\n\nDetails last.']) {
      const ask = Object.freeze({ id: row.ask_id, body, author_kind: 'agent', reply_to: 'root' });
      paintChoiceRows(host, [choice], { viewer: row.actor_id, choices }, { ask, messageCard: true });
      assert.equal(host.querySelector('.ask-choice-question'), null, body);
      assert.equal(host.querySelector('.ask-choice-group').getAttribute('aria-label'), text);
      assert.deepEqual(host.querySelectorAll('.ask-choice-label').map(label => label.text), row.options);
      assert.ok(host.querySelector('.ask-choice-other'));
    }
  }
});

// These are the waits derived by aim_next.cli._ask_wait_text, including
// the Markdown heading marks that are absent from a parsed heading's words.
const mapQuestion = 'Use [the map](https://example.test/map) for the visitor guide?';
test('2063 the linked question stays strong in place without styling addresses, context or details', () => {
  const card = choiceHost();
  for (const address of ['', '@reader,\n\n', '@reader, ', '@reader\r\n']) {
    const body = '> Context.\n\n' + address + mapQuestion.replace(' for', '\nfor') + '\n\nDetails.';
    const ask = { id: row.ask_id, body, author_kind: 'agent', reply_to: 'root',
      question: { choice_rows: [{ ...row, text: mapQuestion }] } };
    const paint = item => paintCardWords(card, item, cardWordOptions(item, { revision: 4 }));
    const preview = paint(ask);
    const marked = preview.querySelectorAll('strong');
    assert.deepEqual(marked.map(n => n.text), ['Use the map\nfor the visitor guide?']);
    assert.equal(drawnText(preview), body);
    const link = marked[0].querySelector('a');
    assert.equal(sourceSpan(link).start, body.indexOf('['));
    assert.equal(sourcePosition(marked[0].children[0], 1), body.indexOf('Use') + 1);
    assert.equal(paint({ ...ask, question: null }).querySelector('strong'), null);
    assert.equal(paint({ ...ask, question: { choice_rows: [{ ...row, text: 'Another question?' }] } }).querySelector('strong'), null);
  }
});

for (const displayRules of [[], ['break-out-paragraphs']]) test('2063 an address-only line splits the question, display rules ' + displayRules.length, () => {
  const card = choiceHost();
  for (const [before, after] of [
    ['Intro.\n@reader,\n', ''],
    ['  @reader, ', ''],
    ['', '\n@reader:\nDetails.'],
    ['Intro.\r\n @reader,\r\n  @amy: ', '  \r\n@reader,\r\nDetails.'],
  ]) {
    const body = '> Context.\n\n' + before + mapQuestion.replace(' for', '\r\nfor') + after;
    const ask = { id: row.ask_id, body, author_kind: 'agent', reply_to: 'root',
      question: { choice_rows: [{ ...row, text: mapQuestion }] } };
    const preview = paintCardWords(card, ask, cardWordOptions(ask, { revision: 4, displayRules }));
    const marked = preview.querySelectorAll('strong');
    assert.equal(marked.map(n => n.text).join(''), 'Use the map\nfor the visitor guide?', body);
    assert.equal(drawnText(preview), body);
    assert.equal(sourceSpan(marked[0]).start, body.indexOf('Use'));
    assert.equal(sourceSpan(marked.at(-1)).end, body.indexOf('?') + 1);
    assert.equal(sourceSpan(marked[0].querySelector('a')).start, body.indexOf('['));
    assert.equal(preview.text, body.replaceAll('\r', '').replace('[the map](https://example.test/map)', 'the map')
      .replace('> Context.\n\n', 'Context.'));
  }
});

test('2063 a mention in a later sentence stays part of the question', () => {
  const card = choiceHost();
  const text = 'Check the plan? @alice should confirm?';
  for (const prefix of ['', '@reader, ']) for (const displayRules of [[], ['break-out-paragraphs']]) {
    const body = prefix + text;
    const ask = { id: row.ask_id, body, question: { choice_rows: [{ ...row, text }] } };
    const preview = paintCardWords(card, ask, cardWordOptions(ask, { revision: 4, displayRules }));
    const marked = preview.querySelectorAll('strong');
    assert.equal(marked.map(n => n.text).join(''), text);
    assert.equal(drawnText(preview), body);
    assert.equal(sourceSpan(marked[0]).start, prefix.length);
    if (displayRules.length) assert.equal(sourceSpan(marked[1]).start, body.indexOf('@alice'));
  }
});

test('2063 each displayed sentence gets only its share of a multi-sentence question', () => {
  const card = choiceHost();
  const body = 'Earlier.\r\n@reader,\r\nOne. Two? Three?\r\n@reader,\r\nAfter.';
  const ask = { id: row.ask_id, body, question: { choice_rows: [{ ...row, text: 'One. Two? Three?' }] } };
  const preview = paintCardWords(card, ask, cardWordOptions(ask, { revision: 4, displayRules: ['break-out-paragraphs'] }));
  const marked = preview.querySelectorAll('strong');
  assert.ok(marked.length > 1);
  assert.equal(marked.map(n => n.text).join(''), 'One. Two? Three?');
  for (const node of marked) {
    const { start, end } = sourceSpan(node);
    assert.equal(body.slice(start, end), node.text);
  }
});

for (const [name, body, text] of [
  ['wrapped question', mapQuestion.replace(' for', '\nfor'), mapQuestion],
  ['leading mention', '@reader, ' + mapQuestion, mapQuestion],
  ['heading above details', '## ' + mapQuestion + '\n\nDetails.', '## ' + mapQuestion],
  ['heading beside details', '## ' + mapQuestion + '\nDetails.', '## ' + mapQuestion + ' Details.'],
  ['address and wrap', '@amy: @reader, ' + mapQuestion.replace(' for', '  \r\n   for'), mapQuestion],
  ['address on its own line', '@reader\n' + mapQuestion + '\n\nDetails.', mapQuestion],
  ['inline code', '@reader: Use `Pier  7`\ntoday?', 'Use `Pier  7` today?'],
  ['wrapped code', '@reader Use `Pier\n@west gate`?', 'Use `Pier @west gate`?'],
  ['heading as decision', '## ' + mapQuestion + '\nDetails.', '## ' + mapQuestion],
]) test('2063 card recognizes the CLI wait for ' + name, () => {
  const host = choiceHost();
  const ask = { id: row.ask_id, body: '> Context.\n\n' + body, author_kind: 'agent', reply_to: 'root' };
  paintChoiceRows(host, [{ ...row, text }], { viewer: row.actor_id, readOnly: true }, { ask, messageCard: true });
  assert.equal(host.querySelector('.ask-choice-question'), null);
  const label = host.querySelector('.ask-choice-group').getAttribute('aria-label');
  assert.equal(label, text.replace(/^## /, '').replace('[the map](https://example.test/map)', 'the map'));
  assert.deepEqual(host.querySelectorAll('.ask-choice-label').map(label => label.text), row.options);
});

test('2063 emphasis preserves existing strong text, headings and inline code', () => {
  const card = choiceHost();
  const paint = (body, text) => {
    const ask = { body, question: { choice_rows: [{ ...row, text }] } };
    return paintCardWords(card, ask, cardWordOptions(ask, { revision: 4 }));
  };
  assert.equal(paint('**Map?**', 'Map?').querySelectorAll('strong').length, 1);
  const heading = paint('## Map?\nDetails.', '## Map? Details.');
  assert.equal(heading.querySelector('.md-heading').text, 'Map?');
  assert.equal(heading.querySelector('strong'), null);
  const text = 'Open `Pier 7` today?';
  const code = paint(text, text).querySelector('strong').querySelector('code');
  assert.equal(sourcePosition(code.children[0], 1), text.indexOf('Pier') + 1);
});

test('2063 CLI comparisons preserve different destinations, code, prose and cut blocks', () => {
  const host = choiceHost();
  for (const [body, text, preview = false] of [
    ['@reader ' + mapQuestion.replace('/map)', '/west)'), mapQuestion],
    ['@reader Use `Pier  7`\ntoday?', 'Use `Pier 7` today?'],
    ['@reader Use `Pier\n@west gate`?', 'Use `Pier gate`?'],
    ['@reader Use `Pier  \n  7`?', 'Use `Pier 7`?'],
    ['@reader Use\n\nthis map?', 'Use this map?'],
    ['@reader Use\n> Context.\nthis map?', 'Use this map?'],
    ['@reader Use\n@reader\nthis map?', 'Use this map?'],
    ['@reader Use\n- a guide\nthis map?', 'Use this map?'],
    ['@reader Use `Pier 7`\ntoday?', 'Use Pier 7 today?'],
    ['Send to @reader\ntoday?', 'Send to today?'],
    ['@reader ' + mapQuestion + ' More in this paragraph.', mapQuestion],
    ['@reader ' + mapQuestion, mapQuestion, true],
    ['## ' + mapQuestion, '## ' + mapQuestion, true],
  ]) {
    paintChoiceRows(host, [{ ...row, text }], { viewer: row.actor_id, readOnly: true },
      { ask: { id: row.ask_id, body, preview }, messageCard: true });
    assert.ok(host.querySelector('.ask-choice-question'), body);
  }
});

test('2063 a complete heading or paragraph counts even when later details are cut', () => {
  const host = choiceHost(), choice = { ...row, text: 'Use the map?' };
  const paint = (body, preview) => {
    paintChoiceRows(host, [choice], { viewer: row.actor_id, readOnly: true },
      { messageCard: true, ask: { id: row.ask_id, body, preview } });
    return host.querySelector('.ask-choice-question');
  };
  for (const words of ['## Use [the map](https://example.test/map)?', choice.text]) {
    assert.equal(paint(words + '\n\nDetails.', false), null);
    assert.ok(paint(words, true));
    assert.equal(paint('> Context\r\n\r\n' + words + '\r\n\r\nMore det', true), null);
    assert.ok(paint(words.slice(0, -1), true));
    assert.equal(paint(words, false), null);
  }
});

test('2063 card preserves a distinct question, its link and code, and changes back on repaint', () => {
  const host = choiceHost(), context = { viewer: row.actor_id, readOnly: true };
  const text = 'Use [the map](https://example.test/west) at `Pier 7`?';
  const choice = { ...row, text };
  const paint = (body, preview = false, rows = [choice]) =>
    paintChoiceRows(host, rows, context, { ask: { id: row.ask_id, body, preview }, messageCard: true });
  for (const body of ['Use [the map](https://example.test/east) at `Pier 7`?', 'Use the map at `Pier 7`?',
    '> ' + text, '~~~\n' + text + '\n~~~', '- ' + text, 'A separate detail.']) {
    paint(body);
    const question = host.querySelector('.ask-choice-question');
    assert.equal(question.text, 'Use the map at Pier 7?');
    const link = question.querySelector('a');
    assert.equal(link.href, 'https://example.test/west');
    assert.equal(link.rel, 'noopener noreferrer');
    assert.equal(drawnText(question), text);
    assert.equal(drawnRevision(question), row.revision);
    const { start, end, atomic } = sourceSpan(link);
    assert.deepEqual([start, end, atomic], [text.indexOf('['), text.indexOf(')') + 1, true]);
    assert.equal(sourcePosition(question.querySelector('code').children[0], 2), text.indexOf('Pier') + 2);
    paint(text);
    assert.equal(host.querySelector('.ask-choice-question'), null);
  }
  paint(text, true);
  assert.ok(host.querySelector('.ask-choice-question'));
  paint(text, false, [choice, { ...choice, actor_id: 'another' }]);
  assert.equal(host.querySelectorAll('.ask-choice-question').length, 2);
});

test('2063 card leaves rejected links, code, fences and options inert', () => {
  const host = choiceHost(), link = '[Map](https://example.test/map)';
  const text = '[No](javascript:bad) or `' + link + '`?\n~~~\n' + link + '\n~~~';
  paintChoiceRows(host, [{ ...row, text, options: [link, 'Wait'] }], { viewer: row.actor_id, readOnly: true },
    { ask: { body: 'Only a detail.' }, messageCard: true });
  assert.equal(host.querySelector('a'), null);
  assert.equal(host.querySelector('.ask-choice-label').text, link);
  assert.equal(host.querySelector('code').text, link);
});

test('1731 Other keeps its explicit reply action and consumes the card click', () => {
  const host = choiceHost(), calls = [];
  const choices = new AskChoices({ other: (question, button) => calls.push([question.ask_id, button]) });
  paintChoiceRows(host, [{ ...row, text: 'Which day?' }], { viewer: row.actor_id, choices });
  const other = host.querySelector('.ask-choice-other');
  assert.equal(other.textContent, 'Other…');
  other.onclick({ stopPropagation: () => calls.push('stopped') });
  assert.deepEqual(calls, ['stopped', [row.ask_id, other]]);
});

test('Ask choices remove paired emphasis from the question and accessible group name', () => {
  const host = choiceHost();
  const context = { viewer: row.actor_id, readOnly: true };
  for (const [text, expected, label = expected] of [
    ['**Summary.** Which day?', 'Summary. Which day?'],
    ['**Summary.** _Which day_ for `a ** b`?', 'Summary. Which day for a ** b?', 'Summary. Which day for `a ** b`?'],
    ['Which marker ends in **?', 'Which marker ends in **?'],
  ]) {
    const choice = Object.freeze({ ...row, text });
    paintChoiceRows(host, [choice], context);
    assert.equal(host.querySelector('.ask-choice-question').text, expected);
    assert.equal(host.querySelector('.ask-choice-group').getAttribute('aria-label'), label);
    assert.deepEqual(host.querySelectorAll('.ask-choice-label').map(chip => chip.textContent), row.options);
    assert.equal(choice.text, text);
  }
});

test('1697 Ask questions map inline code to its source and leave choice controls literal', () => {
  const host = choiceHost();
  const text = '🚢 Open `Pier 7` on [Friday](https://example.org) or `a_b`? **';
  const options = ['Open `Pier 7`', 'Wait'];
  paintChoiceRows(host, [{ ...row, text, options }], { viewer: row.actor_id, readOnly: true });
  const question = host.querySelector('.ask-choice-question');
  assert.equal(question.text, '🚢 Open Pier 7 on [Friday](https://example.org) or a_b? **');
  assert.equal(question.querySelector('a, em, strong, pre'), null);
  assert.equal(drawnText(question), text);
  assert.equal(drawnRevision(question), row.revision);
  const codes = question.querySelectorAll('code.md-code');
  assert.deepEqual(codes.map(code => code.text), ['Pier 7', 'a_b']);
  for (const code of codes) {
    const start = text.indexOf(code.text);
    assert.deepEqual(sourceSpan(code), { start: start - 1, end: start + code.text.length + 1 });
    assert.equal(sourcePosition(code.children[0], 2), start + 2);
  }
  assert.equal(host.querySelector('.ask-choice-group').getAttribute('aria-label'), text);
  assert.deepEqual(host.querySelectorAll('.ask-choice-label').map(chip => chip.text), options);
  assert.equal(host.querySelector('.ask-choice-group').querySelector('.md-code'), null);
});

test('1697 Ask questions keep fences literal, including code-like text inside them', () => {
  const host = choiceHost();
  for (const fence of ['```', '~~~']) {
    const block = fence + '\n`example`\n' + fence;
    const text = 'Use `Pier 7`?\r\n' + block + '\r\nOr `Pier 8`?';
    paintChoiceRows(host, [{ ...row, text }], { viewer: row.actor_id, readOnly: true });
    const question = host.querySelector('.ask-choice-question');
    assert.equal(question.text, 'Use Pier 7?\n' + block + '\nOr Pier 8?');
    const codes = question.querySelectorAll('code');
    assert.deepEqual(codes.map(node => node.text), ['Pier 7', 'Pier 8']);
    assert.equal(sourcePosition(codes[1].children[0], 3), text.indexOf('Pier 8') + 3);
  }
});

const receipt = request => ({ instance_id: 'fixture', operation_id: request.operation_id, kind: request.kind, status: 'committed', recorded: true, result: {
  message_id: row.ask_id, choice: { ordinal: request.args.ordinal, option: row.options[request.args.ordinal], reply_id: 'answer' }
} });
function setup(command, view, authority = () => ({ authority_id: 'fixture-authority', authority_epoch: 2 })) {
  return new AskChoices({
    instanceId: 'fixture', api: { command, view }, authority
  });
}

test('an uncertain choice retries the exact command and blocks a competing ordinal', async () => {
  const calls = [];
  const choices = setup(async request => {
    calls.push(request);
    if (calls.length === 1) throw Error('Connection lost after sending');
    return receipt(request);
  });
  const change = () => {};
  await choices.choose(row, 1, change);
  assert.equal(choices.state(row).notice, "Couldn't save your answer.");
  assert.equal(choices.state(row).canRetry, true);
  await choices.choose(row, 0, change);
  assert.equal(calls.length, 1);
  await choices.choose(row, 1, change);
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(calls[0].expected.message_revision, 4);
  assert.equal(choices.state(row).reply, 'answer');
  choices.learn({ ...row, answer: { reply_id: 'answer' } });
  assert.equal(choices.state(row), undefined);
});

test('a refreshed canonical answer clears pending and a late unconfirmed result cannot restore it', async () => {
  let finish;
  const choices = setup(() => new Promise(resolve => { finish = resolve; }));
  const pending = choices.choose(row, 0, () => {});
  assert.equal(choices.state(row).busy, true);
  choices.learn({ ...row, answer: { reply_id: 'other-tab-answer' } });
  finish(undefined);
  await pending;
  assert.equal(choices.state(row), undefined);
});

for (const learned of ['answer', 'another-answer']) {
  test('a choice completing after a refresh reports only its own accepted answer: ' + learned, async () => {
    let finish, saved, answered;
    const choices = setup(request => new Promise(resolve => {
      saved = receipt(request);
      finish = () => resolve(saved);
    }));
    const pending = choices.choose(row, 1, () => {}, null, result => { answered = result; });
    choices.learn({ ...row, answer: { reply_id: learned } });
    finish();
    await pending;
    assert.equal(answered, learned === 'answer' ? saved : undefined);
    assert.equal(choices.state(row), undefined);
  });
}

test('a saved choice completes only when its matching answer is drawn', async () => {
  let answered = 0;
  const choices = setup(async request => receipt(request));
  await choices.choose(row, 1, () => {}, null, () => { answered++; });
  assert.equal(answered, 1);
  choices.learn({ ...row, answer: { reply_id: 'answer' } });
  assert.equal(answered, 1);
  await Promise.resolve();
  assert.equal(answered, 1);
});

test('a newer open Ask enables fresh choices without accepting stale events', async () => {
  const sent = [], choices = setup(async request => {
    sent.push(request); throw Error('Connection lost');
  });
  await choices.choose(row, 1, () => {});
  const revised = { ...row, revision: 5 };
  choices.learn(revised);
  assert.equal(choices.state(revised), undefined);
  await choices.choose(revised, 0, () => {});
  choices.learn(row);
  assert.equal(choices.state(revised).request.expected.message_revision, 5);
  assert.notEqual(sent[0].operation_id, sent[1].operation_id);
});

test('a busy retry preserves the operation whose earlier answer was lost', async () => {
  const calls = [];
  const choices = setup(async request => {
    calls.push(request);
    if (calls.length === 1) throw Error('Connection lost after sending');
    if (calls.length === 2) return { instance_id: 'fixture', operation_id: request.operation_id, kind: request.kind,
      status: 'retryable', recorded: false, error: { code: 'DATABASE_BUSY' } };
    return receipt(request);
  });
  const change = () => {};
  await choices.choose(row, 1, change);
  await choices.choose(row, 1, change);
  await choices.choose(row, 0, change);
  assert.equal(calls.length, 2);
  await choices.choose(row, 1, change);
  assert.equal(calls.length, 3);
  for (const attempt of calls) assert.deepEqual(attempt, calls[0]);
});

const editedAsk = { ...row, can_choose: false, can_reply_after_edit: true };
const unknown = request => ({ instance_id: request.instance_id, operation_id: request.operation_id,
  status: 'unknown', recorded: false });

for (const order of ['before the response is lost', 'after the first operation read']) {
  test('Mark done recovers an exact choice when the live answer arrives ' + order, async () => {
    const closing = { ...row, closes: 0 }, archive = { root_id: 'root', through: 72, aside_revision: 2 };
    const updated = { ...closing, answer: { reply_id: 'answer', ordinal: 0, kind: 'choice' } };
    const requests = [], reads = [], archived = [];
    let rejected, announce;
    const presented = new Promise(resolve => { announce = resolve; });
    const beforeLoss = order === 'before the response is lost';
    const choices = new AskChoices({
      instanceId: 'fixture', authority: () => ({ authority_id: 'fixture-authority', authority_epoch: 2 }),
      prepareArchive: () => result => { archived.push(result.archived); announce(); },
      api: {
        command: request => { requests.push(request); return new Promise((_, reject) => { rejected = reject; }); },
        view: async (name, args) => {
          reads.push([name, args]);
          if (!beforeLoss && reads.length === 1) return unknown(requests[0]);
          const answer = receipt(requests[0]);
          return { ...answer, result: { ...answer.result, archived: archive } };
        },
      },
    });
    const answer = choices.choose(closing, 0, () => {});
    if (beforeLoss) choices.learn(updated);
    rejected(Error('Connection lost after the choice committed'));
    await answer;
    if (!beforeLoss) {
      assert.equal(choices.state(closing).request, requests[0]);
      choices.learn(updated);
      choices.learn(updated);
    }
    await Promise.race([presented, new Promise(resolve => setImmediate(resolve))]);
    assert.deepEqual(archived, [archive]);
    assert.equal(requests.length, 1);
    assert.deepEqual(reads, Array.from({ length: beforeLoss ? 1 : 2 }, () =>
      ['operation', { operation_id: requests[0].operation_id }]));
    assert.equal(choices.state(closing), undefined);
  });
}

test('For you runs a Wiki follow-up once even if the answered row disappears before repaint', async () => {
  const events = [];
  const choices = new AskChoices({
    instanceId: 'fixture', authority: () => ({ authority_id: 'fixture-authority', authority_epoch: 2 }),
    api: { command: async request => receipt(request) },
    choiceFollowUp: () => () => () => events.push('open'),
  });
  await choices.choose(row, 0, () => {}, null, null, () => events.push('settle'));
  assert.deepEqual(events, ['settle', 'open']);
  choices.learn({ ...row, answer: { reply_id: 'answer', ordinal: 0, kind: 'choice' } });
  await Promise.resolve();
  assert.deepEqual(events, ['settle', 'open']);
});

for (const learnedFirst of [true, false]) {
  test(`a confirmed choice runs its follow-up once after a lost response (learned first: ${learnedFirst})`, async () => {
    const updated = { ...row, answer: { reply_id: 'answer', ordinal: 0, kind: 'choice' } };
    const sent = [], lookedUp = [], followed = [];
    let reject, notify;
    const ran = new Promise(resolve => { notify = resolve; });
    const choices = new AskChoices({
      instanceId: 'fixture', authority: () => ({ authority_id: 'fixture-authority', authority_epoch: 2 }),
      choiceFollowUp: () => saved => () => { followed.push(saved.operation_id); notify(); },
      api: {
        command: request => { sent.push(request); return new Promise((_, fail) => { reject = fail; }); },
        view: async (name, args) => {
          lookedUp.push([name, args]);
          return !learnedFirst && lookedUp.length === 1 ? unknown(sent[0]) : receipt(sent[0]);
        },
      },
    });
    const choosing = choices.choose(row, 0, () => {});
    if (learnedFirst) choices.learn(updated);
    reject(Error('Connection lost after Core committed'));
    await choosing;
    choices.learn(updated);
    choices.learn(updated);
    await Promise.race([ran, new Promise(resolve => setImmediate(resolve))]);
    assert.deepEqual(followed, [sent[0].operation_id]);
    assert.equal(sent.length, 1);
    assert.deepEqual(lookedUp, Array.from({ length: learnedFirst ? 1 : 2 }, () =>
      ['operation', { operation_id: sent[0].operation_id }]));
  });
}

test('Mark done still recovers Undo after a busy retry of the original choice', async () => {
  const closing = { ...row, closes: 0 }, writes = [], reads = [], archived = [];
  const choices = new AskChoices({
    instanceId: 'fixture', authority: () => ({ authority_id: 'fixture-authority', authority_epoch: 2 }),
    prepareArchive: () => result => archived.push(result.archived),
    api: {
      command: async request => {
        writes.push(request);
        if (writes.length === 1) throw Error('Connection lost after commit');
        return { ...unknown(request), kind: request.kind, status: 'retryable', error: { code: 'DATABASE_BUSY' } };
      },
      view: async (name, { operation_id }) => {
        reads.push(operation_id);
        if (reads.length <= writes.length) return unknown(writes[0]);
        const saved = receipt(writes[0]);
        return { ...saved, result: { ...saved.result, archived: { root_id: 'root', through: 72, aside_revision: 2 } } };
      },
    },
  });
  await choices.choose(closing, 0, () => {});
  await choices.choose(closing, 0, () => {});
  assert.equal(writes.length, 2);
  assert.equal(writes[1], writes[0]);
  choices.learn({ ...closing, answer: { reply_id: 'answer', ordinal: 0, kind: 'choice' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(archived, [{ root_id: 'root', through: 72, aside_revision: 2 }]);
  assert.deepEqual(reads, Array(3).fill(writes[0].operation_id));
});

test('Mark done ignores an operation receipt for a different choice reply', async () => {
  const closing = { ...row, closes: 0 }, archived = [];
  let fail;
  const choices = new AskChoices({
    instanceId: 'fixture', authority: () => ({ authority_id: 'fixture-authority', authority_epoch: 2 }),
    prepareArchive: () => result => archived.push(result),
    api: {
      command: () => new Promise((_, reject) => { fail = () => reject(Error('Connection lost')); }),
      view: async () => {
        const saved = receipt(choices.state(closing).request);
        return { ...saved, result: { ...saved.result,
          choice: { ...saved.result.choice, reply_id: 'different-answer' },
          archived: { root_id: 'root', through: 72, aside_revision: 2 } } };
      },
    },
  });
  const answer = choices.choose(closing, 0, () => {});
  choices.learn({ ...closing, answer: { reply_id: 'answer', ordinal: 0, kind: 'choice' } });
  fail();
  await answer;
  assert.deepEqual(archived, []);
});

for (const [outcome, result, reply] of [
  ['absent', unknown, undefined],
  ['rejected', request => ({ ...receipt(request), status: 'rejected', result: null,
    error: { code: 'REVISION_CONFLICT' } }), undefined],
  ['saved', receipt, 'answer'],
]) test('checking an edited Ask reads the exact ' + outcome + ' choice without resending', async () => {
  const writes = [], reads = [];
  const choices = setup(async request => { writes.push(request); throw Error('Connection lost'); },
    async (...args) => { reads.push(args); return reads.length === 1 ? unknown(writes[0]) : result(writes[0]); });
  const change = () => {};
  await choices.choose(row, 1, change);
  await choices.checkEditedChoice(row, change);
  assert.equal(reads.length, 1);
  await choices.checkEditedChoice(editedAsk, change);
  assert.deepEqual(reads, Array(2).fill(['operation', { operation_id: writes[0].operation_id }, { readClass: 'foreground' }]));
  assert.equal(writes.length, 1);
  assert.equal(choices.state(row)?.request, undefined);
  assert.equal(choices.state(row)?.reply, reply);
});

test('an edited Ask keeps the exact choice blocked if confirmation fails or the runtime changes', async () => {
  let epoch = 2, request;
  const results = [
    () => unknown(request),
    () => { throw Error('Connection lost'); },
    () => ({ ...unknown(request), operation_id: 'another-operation' }),
    () => ({ ...receipt(request), result: null }),
    () => { epoch = 3; return unknown(request); },
    () => unknown(request),
  ];
  const choices = setup(async command => { request = command; throw Error('Connection lost'); },
    async () => results.shift()(), () => ({ authority_id: 'fixture-authority', authority_epoch: epoch }));
  const change = () => {};
  await choices.choose(row, 1, change);
  for (let index = 0; index < 4; index++) {
    await choices.checkEditedChoice(editedAsk, change);
    assert.equal(choices.state(row).request, request);
    assert.equal(choices.state(row).checkFailed, true);
  }
  await choices.checkEditedChoice(editedAsk, change);
  assert.equal(results.length, 1);
  epoch = 2;
  await choices.checkEditedChoice(editedAsk, change);
  assert.equal(choices.state(row), undefined);
});

for (const order of ['before', 'after']) test('an unsend observed ' + order + ' the receipt releases the same Ask revision', async () => {
  let finish, repaints = 0;
  const removed = new Set();
  const choices = new AskChoices({
    instanceId: 'fixture', authority: () => ({ authority_id: 'fixture-authority', authority_epoch: 2 }),
    removed: id => removed.has(id), api: { command: request => new Promise(resolve => { finish = () => resolve(receipt(request)); }) }
  });
  const choose = choices.choose(row, 0, () => { repaints++; });
  const unsend = () => { removed.add('answer'); choices.removeReply('answer'); };
  if (order === 'before') unsend();
  finish();
  await choose;
  if (order === 'after') unsend();
  assert.equal(choices.state(row), undefined);
  assert.ok(repaints >= 2);
});

const staleRow = { ...row, can_close_stale: true, stale_generation: 0 };
const staleReceipt = request => ({ ...receipt(request), result: {
  message_id: row.ask_id, choice: { reply_id: 'stale-reply', kind: 'stale', ordinal: null },
} });

test('a late stale close receipt cannot disable choices on the next waiting generation', async () => {
  let finish;
  const choices = setup(request => new Promise(resolve => { finish = () => resolve(staleReceipt(request)); }));
  const change = () => {};
  const closing = choices.changeStale(staleRow, {}, change);
  assert.equal(choices.staleState(staleRow).busy, true);
  const reopened = { ...staleRow, stale_generation: 1 };
  choices.learn(reopened);
  finish();
  await closing;
  assert.equal(choices.staleState(reopened), null);
  assert.equal(choices.staleState(staleRow), null);
});

test('an unconfirmed stale close keeps and retries its original operation', async () => {
  const calls = [], choices = setup(async request => {
    calls.push(request);
    if (calls.length === 1) throw Error('Connection lost after sending');
    return staleReceipt(request);
  });
  const change = () => {};
  const group = {};
  await choices.changeStale(staleRow, group, change);
  assert.match(choices.staleState(staleRow).notice, /unconfirmed/);
  await choices.choose(staleRow, 0, change, group);
  assert.equal(calls.length, 1);
  await choices.changeStale(staleRow, group, change);
  assert.deepEqual(calls[1], calls[0]);
  assert.deepEqual(calls[0].args, { generation: 0 });
  assert.equal(calls[0].expected.message_revision, row.revision);
});

test('a lost Record choice recovers the committed Wiki batch from its own operation without a second write', async () => {
  const ask = { ...row, options: ['Record', 'Leave proposed'] };
  const batch = { wiki_id: 'travel', wiki_name: 'Travel', facts: [{ fact_id: 'flight' }] };
  const writes = [], reads = [], notices = [];
  const choices = setup(async request => {
    writes.push(request);
    throw Error('Lost response after commit');
  }, async (name, target) => {
    reads.push([name, target]);
    const saved = receipt(writes[0]);
    saved.result.choice.option = ask.options[0];
    saved.result.wiki_record = batch;
    return saved;
  });
  choices.recordedFact = (doc, saved, request) => notices.push([saved.result.wiki_record, request]);
  await choices.choose(ask, 0, () => {});
  assert.equal(writes.length, 1);
  assert.deepEqual(reads, [['operation', { operation_id: writes[0].operation_id }]]);
  assert.deepEqual(notices, [[batch, writes[0]]]);
});

test('a stale wiki proposal shows a refusal and never reports a commitment', async () => {
  const ask = { ...row, options: ['Recorded in Travel', 'Leave proposed'] };
  const choices = setup(async request => ({ ...receipt(request), status: 'rejected', result: null,
    error: { code: 'REVISION_CONFLICT', current_versions: { fact_revision: 2 } } }));
  choices.recordedFact = () => assert.fail('The proposal was stale');
  await choices.choose(ask, 0, () => {});
  assert.match(choices.state(ask).notice, /Nothing was recorded/);
  assert.equal(choices.state(ask).canRetry, false);
  assert.equal(choices.state(ask).reply, undefined);
});
