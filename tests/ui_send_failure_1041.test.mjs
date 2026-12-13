import test from 'node:test';
import assert from 'node:assert/strict';
import { notSentLabel, sendFailureDetail, sendFailureReason } from '../web/send-failure.mjs';

test('1041 a known refusal gives a plain reason and accounts for where the writing is', () => {
  assert.equal(notSentLabel({ restoredWriting: true }, 2), 'Not sent ×2 — your words are back in the box');
  assert.match(sendFailureReason({ code: 'REVISION_CONFLICT' }, { restored: true }), /draft changed on another device.*back in the box/);
  assert.match(sendFailureReason({ code: 'FORBIDDEN', message: 'No permission for this topic' }), /can't post here any more/);
  const noDraft = sendFailureReason({ code: 'FORBIDDEN', message: 'No private draft for this actor' });
  assert.match(noDraft, /couldn't open this draft/);
  assert.doesNotMatch(noDraft, /can't post here any more/);
  const agent = sendFailureReason({ code: 'FORBIDDEN', message: 'This agent is no longer addressable from the topic' });
  assert.match(agent, /can't address this agent from this topic/);
  for (const code of ['OFFLINE', 'TIMEOUT']) assert.match(sendFailureReason({ code }, { restored: true }), /no connection.*back in the box/);
  assert.match(sendFailureReason({ code: 'NEW_CODE' }), /Theseus refused it \(NEW_CODE\).*words are kept here/);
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
