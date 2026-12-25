import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TopicKnowledge } from '../web/topic-knowledge.mjs';
import { messageLink } from '../web/links.mjs';

function editor(t, fact = null) {
  const doc = miniDocument(), host = doc.byId('knowledge'), reads = [], writes = [];
  doc.defaultView = { crypto: globalThis.crypto };
  const create = doc.createElement;
  doc.createElement = tag => {
    const node = create(tag);
    if (tag === 'dialog') node.showModal = () => { node.open = true; };
    return node;
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const card = Object.assign(Object.create(TopicKnowledge.prototype), {
    doc, host, topic: { id: 't1', workspace_id: 'w1' }, active: () => true,
    pendingActions: new Map(), envelope: command => command,
    write: command => { writes.push(command); return new Promise(() => {}); },
    read: async (name, args) => {
      reads.push({ name, args });
      if (name === 'source') return { source_ref: args, title: 'Notes', body: 'A copied link' };
      return { groups: [{ kind: 'dossier', results: [
        { title: 'Dock survey', match: { message_id: 'm-dock' } },
        { title: 'Bridge survey', match: { message_id: 'm-bridge' } },
      ] }] };
    },
  });
  card.edit(fact);
  const form = host.querySelector('form'), [subject, words, input] = form.querySelectorAll('input');
  const kind = form.querySelector('select');
  const change = value => { kind.value = value; kind.listeners.change(); };
  change('message');
  subject.value = 'Harbor';
  words.value = 'The gates open at six.';
  const type = async value => {
    input.value = value;
    input.listeners.input();
    t.mock.timers.tick(201);
    await Promise.resolve();
  };
  const submit = () => { void form.onsubmit({ preventDefault() {} }); };
  const statuses = () => form.querySelectorAll('.knowledge-status').map(s => s.textContent).join('');
  return { card, host, form, input, type, change, submit, statuses, reads, writes };
}

for (const [limit, paste] of [
  ['24 words', 'quay-gate/'.repeat(13)],
  ['256 characters', 'Harbor ' + '🟢'.repeat(10) + 'é'.repeat(280)],
  ['both limits', '"Harbor entrance ' + 'crane and gantry '.repeat(25) + '"'],
]) {
  test('1289 message search bounds ' + limit + ' without changing the draft', async t => {
    const f = editor(t);
    await f.type(paste);
    assert.equal(f.input.value, paste);
    assert.equal(f.reads.length, 1);
    const { query, workspace_id, kinds } = f.reads[0].args;
    assert.equal(workspace_id, 'w1');
    assert.deepEqual(kinds, ['dossier']);
    assert.ok([...query].length <= 256 && query.length > 0);
    assert.ok(query.match(/[\p{L}\p{N}\p{M}\p{Co}]+/gu).length <= 24);
    assert.equal(query.split('"').length % 2, 1);
    assert.match(query, /quay|Harbor/);
  });
}

test('1289 selection clears missing and unselected warnings and sends only the chosen message once', async t => {
  const f = editor(t);
  f.submit();
  assert.match(f.statuses(), /source|message/i);
  await f.type('bridge survey');
  assert.equal(f.statuses(), '');
  f.submit();
  assert.match(f.statuses(), /select|choose/i);
  assert.equal(f.writes.length, 0);
  f.form.querySelectorAll('.knowledge-pick-result')[1].onclick();
  assert.equal(f.statuses(), '');
  assert.match(f.form.querySelector('.knowledge-picker-kept').text, /Bridge survey ×/);
  f.submit();
  f.submit();
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].kind, 'knowledge.add');
  assert.deepEqual(f.writes[0].args, {
    subject: 'Harbor', words: 'The gates open at six.',
    sources: [{ kind: 'message', ref: 'm-bridge', label: 'Bridge survey' }],
  });
});

test('1289 correction resolves the exact link before search and never saves an unselected result', async t => {
  const f = editor(t, { workspace_id: 'w1', fact_id: 'k1', fact_revision: 2 });
  const id = 'm-' + 'a'.repeat(32);
  globalThis.location = new URL('https://fixture.example/');
  t.after(() => { delete globalThis.location; });
  const link = messageLink('t1', id);
  await f.type(link);
  assert.deepEqual(f.reads, [{ name: 'source', args: { kind: 'message', id } }]);
  f.submit();
  assert.match(f.statuses(), /select|choose/i);
  f.form.querySelector('.knowledge-pick-result').onclick();
  assert.equal(f.statuses(), '');
  f.submit();
  assert.equal(f.writes[0].kind, 'knowledge.supersede');
  assert.equal(f.writes[0].args.sources[0].ref, id);
  assert.equal(f.writes[0].expected.fact_revision, 2);
});

test('1289 short quoted searches and Unicode at the exact boundary stay intact', async t => {
  const f = editor(t);
  for (const query of ['"dock 12" bridge', 'é '.repeat(23) + '𐐀'.repeat(210)]) {
    await f.type(query);
    assert.equal(f.reads.at(-1).args.query, query);
  }
});

test('1289 an optional source can be blank, but cannot discard a typed message search', async t => {
  const { card, host } = editor(t);
  const picker = card.sourcePicker('w1');
  host.append(picker.host);
  const kind = picker.host.querySelector('select'), input = picker.host.querySelector('input');
  kind.value = 'message';
  kind.listeners.change();
  assert.deepEqual(picker.value(), []);
  input.value = 'gate';
  input.listeners.input();
  assert.equal(picker.value(), null);
  assert.match(picker.host.text, /select|choose/i);
  input.value = '';
  input.listeners.input();
  assert.deepEqual(picker.value(), []);
  picker.dispose();
});

test('1289 changing a refused query clears its warning and ignores a late response', async t => {
  const f = editor(t);
  const read = f.card.read;
  let rejectOld;
  f.card.read = async () => { throw Object.assign(Error('raw refusal'), { details: { error: { code: 'INVALID_ARGUMENT' } } }); };
  await f.type('""');
  assert.match(f.statuses(), /short phrase/);
  f.card.read = () => new Promise((_, reject) => { rejectOld = reject; });
  await f.type('dock');
  assert.equal(f.statuses(), '');
  f.card.read = read;
  await f.type('bridge');
  f.form.querySelectorAll('.knowledge-pick-result')[1].onclick();
  rejectOld(Error('late search error'));
  await Promise.resolve();
  assert.equal(f.statuses(), '');
  assert.equal(f.form.querySelectorAll('.knowledge-pick-result').length, 0);
  f.submit();
  assert.equal(f.writes[0].args.sources[0].ref, 'm-bridge');
});

test('1289 changing source type drops stale message guidance and keeps manual validation local', async t => {
  const f = editor(t);
  await f.type('bridge');
  f.submit();
  assert.match(f.statuses(), /Select/);
  f.change('path');
  assert.equal(f.statuses(), '');
  assert.ok(f.form.querySelector('.knowledge-picker-hint').hidden);
  await f.type('notes.md:0');
  f.submit();
  assert.match(f.statuses(), /positive line/);
  await f.type('notes.md:8');
  assert.equal(f.statuses(), '');
  f.submit();
  assert.deepEqual(f.writes[0].args.sources, [{ kind: 'path', ref: 'notes.md:8' }]);
});

test('1289 correcting a whitespace-only subject clears only the draft warning', async t => {
  const f = editor(t);
  await f.type('bridge');
  f.form.querySelectorAll('.knowledge-pick-result')[1].onclick();
  const subject = f.form.querySelector('input');
  subject.value = ' ';
  f.submit();
  assert.match(f.statuses(), /subject/);
  subject.value = 'West gate';
  f.form.listeners.input();
  assert.equal(f.statuses(), '');
  assert.equal(f.writes.length, 0);
  const status = f.form.querySelectorAll('.knowledge-status').at(-1);
  status.textContent = 'This fact changed. Review your correction and save again.';
  f.form.listeners.input();
  assert.match(f.statuses(), /fact changed/);
});
