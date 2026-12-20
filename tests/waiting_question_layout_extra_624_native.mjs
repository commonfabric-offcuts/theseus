import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = 'waiting-question-layout-extra';
const commit = async request => {
  const result = await control(request);
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result.result;
};
const send = async (key, body, sender, post_args, join = false) => (await commit({
  method: 'agent_message', topic_id: topic, whole_topic: true, operation_id: topic + key, body, sender, post_args, join,
  read: key === '-arrival',
})).message_id;
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop questions' }] });
  const root = await send('-root', 'Plan the workshop.', 'person');
  const reply = (recipient, parent, fields = {}) => ({
    reply_to: parent, reply_without_quote: 'Follow up in this dossier.',
    intent: 'tell', addressees: [recipient], ...fields,
  });
  const rooms = await send('-rooms', 'Rooms are ready.', agent, reply(actor, root, { exchange: 'Rooms' }), true);
  const signs = await send('-signs', 'The signs are ready.', agent, reply(actor, root, { exchange: 'Signs' }));
  const ending = 'Can I reserve the large room on Saturday?';
  const words = ['How do we open the room?', 'We are planning the workshop. '.repeat(300), ending].join('\n\n');
  const ask = await send('-ask', words, 'person', reply(agent, rooms, { intent: 'ask' }));
  await send('-signs1', 'Put the first sign by the entrance.', agent, reply(actor, signs));
  await send('-signs2', 'Put the second sign at the side door.', agent, reply(actor, signs));
  await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
    operation_id: topic + '-cover', args: { nature: 'Question', stands: 'The signs and rooms are ready.' } });
  await commit({ method: 'stack_act', kind: 'stack.level', sender: actor, message_id: root,
    operation_id: topic + '-fold', args: { level: 'folded' } });
  await send('-arrival', 'A separate workshop announcement.', 'person');
  const feed = await control({ method: 'agent_view', actor, name: 'topic_dossiers', args: { topic_id: topic } });
  const extra = feed.items.find(item => item.id === ask);
  assert.equal(extra?.dossier_layout_extra, true, JSON.stringify(feed.items.map(item =>
    [item.id, item.exchange, item.dossier_layout_extra, item.yours?.reply, item.awaiting_ask_reply])));

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1280, height: 980 } });
  page.setDefaultTimeout(8_000);
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const dossier = page.locator(`.reply-stack[data-dossier="${root}"]`);
  if (await dossier.getAttribute('data-fold') === 'open') await dossier.locator(':scope > .stack-toggle').click();
  const question = dossier.getByRole('button', { name: /You asked:.*How do we open the room/ });
  await question.waitFor();
  const entry = dossier.locator(`[data-id="${ask}"]`).first();
  const isDeferred = () => entry.evaluate(node => Object.hasOwn(node.dataset, 'exchangePlaceholder'));
  assert.equal(await isDeferred(), true, 'the older question starts as a deferred layout card');
  await question.press('Enter');
  await entry.locator('.message-preview').waitFor();
  assert.equal(await entry.evaluate(node => node.contains(document.activeElement)), true, 'the current card receives focus');
  await entry.getByText(ending, { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await dossier.getAttribute('data-fold'), 'folded');
  assert.equal(await dossier.locator('.stack-answer-waiting').isVisible(), true);
  await page.reload();
  await page.locator('body[data-ready=true]').waitFor();
  await question.waitFor();
  assert.equal(await isDeferred(), true);
  await question.press('e');
  const field = entry.locator('.message-edit-in-card .message-edit-field');
  await field.waitFor();
  assert.equal(await field.evaluate(input => input === document.activeElement), true);
  assert.ok((await field.evaluate(el => el.value)).endsWith(ending), 'Edit opens the whole deferred question');
  await field.press('Escape');
  await field.waitFor({ state: 'detached' });
  assert.equal(await dossier.locator('.stack-answer-waiting').isVisible(), true);
  console.log('The deferred waiting question focused its current card and loaded the whole message.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
