import test from 'node:test';
import assert from 'node:assert/strict';
import { notSentLabel, sendFailureDetail, sendFailureReason } from '../web/send-failure.mjs';
import { Reader } from '../web/reader.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

test('1041 a known refusal gives a plain reason and accounts for where the writing is', () => {
  assert.equal(notSentLabel({ restoredWriting: true }, 2), 'Not sent ×2 — your words are back in the box');
  assert.equal(sendFailureReason({ code: 'REVISION_CONFLICT' }), 'This draft changed on another device.');
  assert.match(sendFailureReason({ code: 'FORBIDDEN', message: 'No permission for this topic' }), /can't post here any more/);
  const noDraft = sendFailureReason({ code: 'FORBIDDEN', message: 'No private draft for this actor' });
  assert.match(noDraft, /couldn't open this draft/);
  assert.doesNotMatch(noDraft, /can't post here any more/);
  const agent = sendFailureReason({ code: 'FORBIDDEN', message: 'This agent is no longer addressable from the topic' });
  assert.match(agent, /can't address this agent from this topic/);
  for (const code of ['OFFLINE', 'TIMEOUT']) assert.equal(sendFailureReason({ code }), 'No connection.');
});

test('1346 send refusals explain common failures and never print a machine code', () => {
  for (const [code, reason] of [
    ['INVALID_ARGUMENT', 'Check the message and its recipients.'],
    ['FORBIDDEN', "You don't have permission to send this message."],
    ['NOT_FOUND', 'Something this message refers to is missing.'],
    ['DATABASE_BUSY', 'Theseus is busy. Try again in a moment.'],
    ['INTERNAL_ERROR', 'Something went wrong in Theseus. Try again.'],
    ['NEW_CODE', "Theseus couldn't send this message."],
    ['FUTURE', "Theseus couldn't send this message."],
  ]) {
    for (const message of [undefined, code, '(' + code + ').', 'Error: ' + code, 'Failed with NEW_CODE']) {
      const error = Object.freeze({ code, message });
      assert.equal(sendFailureReason(error), reason);
      assert.equal(sendFailureDetail(error), '');
    }
  }
  assert.equal(sendFailureReason(null), "Theseus couldn't send this message.");
  assert.equal(sendFailureDetail(null), '');
});

test('1346 review keeps helpful detail once, including ordinary capitalized words', () => {
  const denied = { code: 'FORBIDDEN', message: 'FORBIDDEN: Only the author can post here' };
  assert.equal(sendFailureReason(denied), 'Only the author can post here.');
  assert.equal(sendFailureDetail(denied), '');
  assert.equal(sendFailureDetail({ code: 'FORBIDDEN', message: 'No permission for this topic' }), '');
  assert.equal(sendFailureDetail({ code: 'TIMEOUT', message: 'No connection' }), '');
  assert.equal(sendFailureDetail({ code: 'INVALID_ARGUMENT', message: 'INVALID_ARGUMENT: Check the URL.' }), 'Check the URL.');
  assert.equal(sendFailureDetail({ code: 'NEW_CODE', message: 'Choose a smaller PDF (NEW_CODE).' }), 'Choose a smaller PDF.');
  assert.equal(sendFailureDetail({ code: 'ARCHIVED', message: 'Door frame is archived. Bring it back.' }),
    'Door frame is archived. Bring it back.');
});

test('1346 the standalone Reader keeps the writing and uses the same refusal wording', t => {
  const saved = globalThis.document;
  t.after(() => { globalThis.document = saved; });
  const doc = globalThis.document = miniDocument(), host = doc.createElement('div');
  const item = { status: 'refused', snapshot: { body: 'My draft says NEW_CODE.' },
    receipt: { error: { code: 'FORBIDDEN', message: 'FORBIDDEN: Only the author can post here.' } } };
  Reader.prototype.paintPending.call({ $: () => host, callbacks: {}, paintStatus() {},
    sessions: { reply: { submissions: [item] } } });
  assert.equal(host.querySelector('pre').textContent, item.snapshot.body);
  assert.deepEqual(host.querySelectorAll('p').map(p => p.textContent), ['Only the author can post here.']);
});

test('1041 link refusal uses the readable topic name only when unambiguous', t => {
  const saved = globalThis.location;
  globalThis.location = new URL('https://example.test');
  t.after(() => { globalThis.location = saved; });
  const id = 't-'.padEnd(34, 'a'), other = 't-'.padEnd(34, 'b');
  const error = { code: 'LINK_UNOPENABLE', message: 'Recipient smarter-agent cannot open the destination. Use ?topic=TOPIC or a link printed by aim-next note link PAGE.' };
  const options = { topicName: id => id ? 'Secret plans' : null };
  const reason = sendFailureReason(error, { ...options, body: `Please check [the plans](?topic=${id}).` });
  assert.match(reason, /smarter-agent can't open the link to Secret plans/);
  assert.doesNotMatch(reason, /TOPIC|aim-next|follows/);
  assert.equal(sendFailureDetail(error), 'Recipient smarter-agent cannot open the destination.');
  assert.match(sendFailureReason(error, { ...options, body: `[one](?topic=${id}) and [two](?topic=${other})` }), /can't open a link in this message/);
  assert.match(sendFailureReason(error, { ...options, body: `[topic](?topic=${id}) and [page](?workspace=w&page=n-example)` }), /can't open a link in this message/);
});
