import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const pencilOnly = process.argv.includes('--pencil-only');
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const build = pencilBuild(['inline-composer.mjs', 'pencil-keys.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const errors = [];
let browser;
try {
  const { origin, token, instance_id, agent, actor } = await control({ method: 'ready' });
  const topic_id = 'station-notes';
  const [topic] = await control({ method: 'navigation_topics',
    topics: [{ id: topic_id, title: 'Station notes', participants: [agent] }] });
  assert.equal(topic.status, 'committed');
  const root = topic.result.message_id;
  const arrival = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id,
    reply_to: root, reply_without_quote: 'This photo is for the station record.', addressees: [actor],
    body: 'The station is open.', attachments: [{ name: 'station.png', png: [32, 24] }] });
  assert.equal(arrival.status, 'committed', JSON.stringify(arrival.error));

  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  async function openPage(query) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/?' + query);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    return page;
  }

  // The same reply editor also runs in the Feed, pop-outs and the closed sheet.
  async function nativeTab(host) {
    const editor = host.locator('.card-reply-composer textarea[id$="-writing-body"]');
    await editor.evaluate(node => node.addEventListener('keydown', event => {
      if (event.key === 'Tab') node.lastTab = event;
    }));
    for (const key of ['Tab', 'Shift+Tab']) {
      await editor.press(key);
      assert.deepEqual(await editor.evaluate(node => [node.lastTab.defaultPrevented, node.lastTab.shiftKey]),
        [false, key === 'Shift+Tab']);
      assert.equal(await editor.evaluate(node => node === document.activeElement), false, key);
    }
  }
  if (!pencilOnly) {
    const feed = await openPage('topic=' + topic_id);
    const stack = feed.locator('#messages .reply-stack[data-dossier="' + root + '"]');
    await stack.locator('.stack-head:visible').first().hover();
    await stack.locator(':scope > .stack-tools [data-tool="reply"]').click();
    await nativeTab(stack);
    const id = arrival.result.message_id;
    const card = stack.locator('.message-card[data-id="' + id + '"]');
    await card.locator('.message-author').hover();
    await card.getByRole('button', { name: 'Pop out message', exact: true }).click();
    const panel = feed.locator('[data-window-message="' + id + '"]');
    await nativeTab(panel);
    console.log(engine, 'Feed and pop-out Tab and Shift+Tab retained native focus movement');
    await feed.close();
  }

  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: randomUUID(), kind: 'dossier_order.set',
    target: {}, args: { enabled: true }, expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed', JSON.stringify(order.error));
  const update = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id,
    whole_topic: true, body: 'The next report is ready.', post_args: {
      intent: 'tell', addressees: [actor], reply_to: root, reply_without_quote: 'Another station report.',
    } });
  assert.equal(update.status, 'committed', JSON.stringify(update.error));
  const page = await openPage('topic=' + topic_id);
  const shot = label => page.screenshot({ path: out + '/' + engine + '-' + label + '.png', animations: 'disabled' });
  await page.locator('[data-single-dossier-view] [data-center-dossier][data-dossier="' + root + '"]').waitFor();
  await nativeTab(page.locator('#new-message-sheet:not([open]) #inline-center-dossier-reply'));
  await page.locator('#new-message').click();
  const sheet = page.locator('#new-message-sheet[open]');
  const reply = sheet.locator('#inline-center-dossier-reply .card-reply-composer');
  const field = reply.locator('textarea[id$="-writing-body"]');
  const selected = () => sheet.locator('#inline-kind [aria-selected=true]').innerText();
  async function check(name) {
    assert.equal(await selected(), name);
    const target = name === 'Reply' ? field : sheet.locator(name === 'Search' ? '#inline-search-query' : '#inline-writing-body');
    assert.equal(await target.evaluate(node => node === document.activeElement), true, name + ' should own focus');
  }
  await check('Dossier');
  await shot('default-dossier');
  await sheet.getByRole('tab', { name: 'Reply', exact: true }).click();
  await field.waitFor();
  await check('Reply');
  await field.fill('Keep the morning report');
  await shot('reply');
  for (let round = 0; round < 2; round++) {
    for (const name of ['Dossier', 'Note', 'Search', 'Conversation', 'Reply', 'Dossier']) {
      await page.keyboard.press('Tab');
      await check(name);
    }
    if (!round) await shot('dossier');
    for (const name of ['Reply', 'Conversation', 'Search', 'Note', 'Dossier', 'Reply']) {
      await page.keyboard.press('Shift+Tab');
      await check(name);
    }
    assert.equal(await field.inputValue(), 'Keep the morning report');
  }
  await shot('returned');
  console.log(engine, 'two continuous forward and reverse cycles preserved Reply and focus');

  await field.fill('Check #station');
  const destinations = reply.getByRole('listbox', { name: 'Topics and outcomes' });
  await destinations.getByRole('option').first().waitFor();
  await shot('destinations');
  await page.keyboard.press('Tab');
  assert.equal(await selected(), 'Reply');
  await destinations.waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), 'Check #station');

  await field.fill('Ask @fixture-notebook');
  await reply.locator('[id$="-mentions"] [role=option]').first().waitFor();
  await page.keyboard.press('Tab');
  await check('Reply');
  assert.equal(await field.inputValue(), 'Ask @' + agent + ' ');

  await field.fill('Keep #imgstation');
  await reply.getByRole('listbox', { name: 'Images to add' }).getByRole('option').first().waitFor();
  await page.keyboard.press('Tab');
  await reply.locator('.image-choice').first().waitFor();
  await check('Reply');
  assert.equal(await field.inputValue(), 'Keep ');
  assert.deepEqual(errors, []);
  console.log(engine, 'destination, mention and image pickers kept priority');

  const dock = page.locator('#new-message-sheet:not([open]) #inline-composer');
  const dockedReply = dock.locator('#inline-center-dossier-reply textarea[id$="-writing-body"]');
  async function closeTo(kind) {
    await sheet.locator('#new-message-close').click();
    await dock.locator(`#inline-kind [aria-selected=true]:text-is("${kind}")`).waitFor();
  }
  await closeTo('Reply');
  await dockedReply.waitFor();
  assert.equal(await dockedReply.inputValue(), 'Keep ');
  for (const [key, name] of [['Alt+d', 'Dossier'], ['Alt+s', 'Search'], ['Alt+n', 'Note'], ['Alt+c', 'Conversation']]) {
    await page.locator('#new-message').focus();
    await page.keyboard.press(key);
    await sheet.waitFor();
    await sheet.getByRole('tab', { name, exact: true, selected: true }).waitFor();
    await closeTo('Reply');
  }

  await dock.getByRole('tab', { name: 'Dossier', exact: true }).click();
  const dockedDossier = dock.locator('#inline-writing-body');
  await dockedDossier.fill('An intentionally docked dossier draft.');
  await page.locator('#new-message').click();
  await check('Dossier');
  await closeTo('Dossier');
  assert.equal(await dockedDossier.inputValue(), 'An intentionally docked dossier draft.');

  await page.locator('#new-message').click();
  await check('Dossier');
  await page.keyboard.press('Meta+Enter');
  await sheet.waitFor({ state: 'hidden' });
  await page.locator('[data-single-dossier-view] [data-center-dossier] .message-card')
    .getByText('An intentionally docked dossier draft.', { exact: true }).first().waitFor();
  await dock.getByRole('tab', { name: 'Reply', exact: true, selected: true }).waitFor();
  await shot('docked-reply');

  const outcome = await openPage('workspace=w1');
  await outcome.getByRole('button', { name: 'New message', exact: true }).click();
  await outcome.locator('#new-message-sheet[open]').getByRole('tab',
    { name: 'Conversation', exact: true, selected: true }).waitFor();
  await outcome.screenshot({ path: out + '/' + engine + '-outcome-conversation.png', animations: 'disabled' });
  assert.deepEqual(errors, []);
  console.log(engine, 'floating defaults, shortcuts, docked drafts and Cmd-Return passed');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
