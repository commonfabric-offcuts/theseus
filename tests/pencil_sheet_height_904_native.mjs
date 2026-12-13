import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
const chrome = process.env.AIM_CHROME_FOR_TESTING;
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;

const near = (value, expected, label) => assert.ok(Math.abs(value - expected) <= 1, `${label}: ${value} versus ${expected}`);
const heightKey = 'theseus-pencil-height';

try {
  const { origin, instance_id: instance, token, agent } = await control({ method: 'ready' });
  const topic = 't-height-904';
  await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Aperture height' }, { id: 't-height-904-phone', title: 'Pencil on a phone' },
  ] });
  for (let i = 0; i < 12; i++) {
    await control({ method: 'agent_message', operation_id: `904-search-${i}`, topic_id: topic, whole_topic: true,
      sender: 'person', body: `Aperture record ${i} from the field station.`,
      post_args: { divergence_reason: 'Populate the isolated pencil search fixture.' } });
  }
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, version, args) => api.command({ v: 1, instance_id: instance,
    operation_id: `904-${kind}`, kind, target,
    expected: { authority: { authority_id, authority_epoch }, workspace_revision: version }, args });
  const member = await command('workspace.member_set', workspace.version, { actor_id: agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', member.result.version, { actor_id: agent });
  assert.equal(coordinator.status, 'committed');
  browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 920 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  await page.addInitScript(key => localStorage.setItem(key, 'false'),
    'theseus-design-topic-preference:' + JSON.stringify([instance, 'fixture-person', topic]));
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const sheet = page.locator('#new-message-sheet');
  const open = () => page.locator('#new-message').click();
  const tab = name => sheet.getByRole('tab', { name, exact: true });
  const box = async (node = sheet) => {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const bounds = await node.boundingBox();
    assert.ok(bounds);
    return bounds;
  };
  const writing = sheet.locator('#inline-writing-body');
  const taller = sheet.locator('#inline-taller-field');
  const edge = sheet.getByRole('separator', { name: 'Sheet height' });
  const drag = async target => {
    const from = await box(edge);
    const before = await box();
    const x = from.x + from.width / 2, y = from.y + from.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + before.height - target, { steps: 10 });
    await page.mouse.up();
    const after = await box();
    near(after.y + after.height, before.y + before.height, 'drag holds the bottom edge');
    near(after.width, before.width, 'height drag holds the width');
    assert.equal(await page.evaluate(() => getSelection().isCollapsed), true);
    return after.height;
  };
  const showResults = async () => {
    await tab('Search').click();
    await sheet.getByRole('combobox').fill('aperture');
    await sheet.getByRole('option').nth(7).waitFor();
    return box(sheet.locator('#inline-search-results'));
  };
  await open();
  await edge.waitFor({ state: 'visible' });
  assert.equal(await edge.getAttribute('aria-orientation'), 'horizontal');
  assert.equal(await edge.getAttribute('tabindex'), '0');
  near((await box(edge)).height, 8, 'top-edge hit target height');
  await tab('Note').click();
  const originalNote = (await box(writing)).height;
  const originalSearch = (await showResults()).height;
  await sheet.locator('#new-message-close').click();
  await open();
  await writing.fill(Array.from({ length: 11 }, (_, i) => `Writing line ${i + 1}.`).join('\n'));
  await sheet.locator('#inline-save-state[data-save="saved"]').waitFor();
  await taller.waitFor();
  if (await taller.getAttribute('aria-pressed') === 'true') await taller.click();
  await taller.click();
  assert.equal(await taller.getAttribute('aria-pressed'), 'true');
  const oldDraftHeight = await page.evaluate(() => Object.entries(localStorage).filter(([key]) =>
    key.startsWith('theseus-compose-height:')));
  assert.ok(oldDraftHeight.length);
  near(await drag(600), 600, 'the sheet can be dragged to 600 px');
  assert.equal(await page.evaluate(key => localStorage.getItem(key), heightKey), '600');
  await taller.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => Object.entries(localStorage).filter(([key]) =>
    key.startsWith('theseus-compose-height:'))), oldDraftHeight);
  await tab('Note').click();
  assert.ok((await box()).height >= 599);
  assert.ok((await box(writing)).height > originalNote + 80, 'the Note writing takes the extra room');
  await page.screenshot({ path: out + '/note-600.png' });
  assert.ok((await showResults()).height > originalSearch + 40, 'Search results take the extra room');
  assert.ok((await box()).height >= 599);
  await page.screenshot({ path: out + '/search-600.png' });
  await tab('Dossier').click();
  await edge.focus();
  assert.equal(await edge.getAttribute('aria-valuenow'), '600');
  await page.keyboard.press('ArrowUp');
  near((await box()).height, 624, 'Arrow Up adds 24 px');
  await page.keyboard.press('ArrowDown');
  near((await box()).height, 600, 'Arrow Down removes 24 px');
  await tab('Note').click();
  await edge.focus();
  await page.keyboard.press('Home');
  const home = (await box()).height;
  assert.ok(home < 400, 'Home can shrink past the held height');
  const action = await box(sheet.locator('#inline-send'));
  const compact = await box();
  assert.ok(action.y >= compact.y && action.y + action.height <= compact.y + compact.height,
    'the compact height keeps the action in view');
  await showResults();
  const grown = (await box()).height;
  assert.ok(grown > home, `a mode can grow above the dragged floor (${home} → ${grown})`);
  await tab('Note').click();
  near((await box()).height, grown, 'the opening retains that growth when changing modes again');
  await edge.focus();
  await page.keyboard.press('End');
  near((await box()).y, 16, 'End leaves one rem above the sheet');
  near(await drag(600), 600, 'drag down can shrink the sheet again');
  await tab('Dossier').click();
  const draft = await writing.inputValue();
  await page.waitForFunction(words => {
    const writing = document.querySelector('#inline-writing-body');
    return writing.value === words && document.querySelector('#inline-save-state').dataset.save === 'saved';
  }, draft);

  await page.reload();
  await page.locator('body[data-ready=true]').waitFor();
  await open();
  near((await box()).height, 600, 'reopening after reload restores the device height');
  await taller.waitFor({ state: 'hidden' });
  const panel = await box(sheet.locator('#inline-composer'));
  const grip = await box(edge);
  near(grip.x + grip.width / 2, panel.x + panel.width / 2, 'the grip centers on the Dossier writing panel');
  near(grip.width, panel.width, 'the resize target spans the writing panel');
  const preview = sheet.locator('#inline-design-preview');
  const design = sheet.locator('#inline-design');
  const openDesign = !await preview.isVisible();
  if (openDesign) await design.click();
  await preview.waitFor();
  const beside = await box(preview);
  const hover = { x: beside.x + beside.width / 2, y: beside.y + 4 };
  await page.mouse.move(hover.x, hover.y);
  const cursor = await page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)).cursor, hover);
  assert.notEqual(cursor, 'ns-resize', 'the top edge of the preview does not offer height resize');
  await edge.hover();
  await page.screenshot({ path: out + '/height-grip.png' });
  if (openDesign) await design.click();
  await edge.dblclick();
  await taller.waitFor({ state: 'visible' });
  assert.equal(await taller.getAttribute('aria-pressed'), 'true', 'reset restores the draft’s Taller choice');
  assert.equal(await page.evaluate(key => localStorage.getItem(key), heightKey), null);
  assert.ok((await box()).height < 600, 'reset goes back to the content height');

  near(await drag(600), 600, 'dragging again can restore the larger room');
  await tab('Conversation').click();
  await writing.fill('A question for the isolated Conversation height test.');
  await sheet.getByRole('button', { name: 'Send', exact: true }).click();
  const thread = sheet.locator('#inline-sheet-dossier [data-dossier-scroll]');
  await thread.locator('article').first().waitFor();
  const reply = sheet.locator('.sheet-dossier-reply');
  await reply.getByRole('textbox', { name: 'Reply', exact: true }).waitFor();
  await reply.getByText('Reading reply draft…', { exact: true }).waitFor({ state: 'hidden' });
  const threadHeight = (await box(thread)).height;
  await page.screenshot({ path: out + '/conversation-600.png' });
  near(await drag(500), 500, 'the sheet can shrink while the Conversation thread is open');
  near(threadHeight - (await box(thread)).height, 100, 'the Conversation thread takes the extra room');
  assert.deepEqual(faults, []);
  await page.close();

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await phone.addInitScript(key => localStorage.setItem(key, '600'), heightKey);
  await phone.goto(origin + '/?topic=t-height-904-phone');
  await phone.locator('body[data-ready=true]').waitFor();
  await phone.locator('#new-message').tap();
  const phoneSheet = phone.locator('#new-message-sheet[open]');
  await phoneSheet.waitFor();
  assert.equal(await phoneSheet.locator('.pencil-height-edge').isVisible(), false);
  assert.equal(await phoneSheet.getAttribute('data-pencil-height'), null);
  assert.equal(await phone.evaluate(key => localStorage.getItem(key), heightKey), '600');
  await phone.close();
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
console.log('PASS desktop height drag, shared mode height, keyboard, reload and reset, with no grip on phone');
