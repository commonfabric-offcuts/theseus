// Run from the checkout with a disposable fixture and native keys. The normal
// topic shortcut is the positive control for the same key in a docked Notebook.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
if (only) assert.ok(['cards', 'text'].includes(only));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['notebook-editor.mjs', 'notebook-page.mjs']);
await mkdir(out, {recursive: true});
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const {control, exit, errors} = fixtureControl(fixture);
let browser;
try {
  const {origin, actor} = await control({method: 'ready'});
  const item = 'card-shortcut', body = '## Morning walk\n\nBring water.';
  const created = await control({method: 'outcome_reference', operation_id: item, item_id: item, title: 'Walk', body});
  assert.equal(created.status, 'committed');
  const current = () => control({method: 'agent_view', actor, name: 'memory_current', args: {item_id: item}});
  const before = await current();
  browser = await launcher.launch(engine === 'chromium' ? {executablePath: process.env.AIM_CHROME} : {});
  const pageErrors = [];
  const shot = (page, name) => page.screenshot({path: join(out, engine + '-' + name + '.png')});
  // Opening the second case in place can interrupt the topic's pending
  // reads, which WebKit reports as access-control errors.
  const open = async suffix => {
    const page = await browser.newPage({viewport: {width: 1280, height: 800}, reducedMotion: 'reduce'});
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin + '/?topic=t1' + suffix);
    await page.locator('body[data-ready=true]').waitFor();
    return page;
  };
  const topic = await open('');
  console.log(engine, await verifyPencilBuild(topic, build));
  await topic.keyboard.press('Meta+Enter');
  const composer = topic.locator('#new-message-sheet[open]');
  await composer.locator('#inline-writing-body:focus').waitFor();
  assert.equal(await topic.locator('dialog[open]').count(), 1);
  await shot(topic, 'topic');
  await topic.keyboard.press('Escape');
  await composer.waitFor({state: 'hidden'});
  console.log('Topic shortcut opened one composer and Escape closed it.');

  for (const mode of only ? [only] : ['cards', 'text']) {
    const page = await open('&page=' + item);
    let refused;
    await page.route('**/api/command', route => {
      const e = route.request().postDataJSON();
      if (e.kind !== 'memory.revise' || e.target.item_id !== item) return route.continue();
      refused = e.args.body;
      return route.fulfill({json: {instance_id: e.instance_id, operation_id: e.operation_id,
        kind: e.kind, status: 'rejected', recorded: false, error: {code: 'FORBIDDEN', message: 'Writing paused.'}}});
    });
    const sheet = page.locator('#notebook-sheet-dialog[open].notebook-docked');
    const field = mode === 'cards' ? '.deck-editor' : '.notebook-text';
    if (mode === 'cards') {
      await sheet.locator('button.notebook-menu').click();
      await page.locator('.notebook-palette [data-notebook-action="cards"]').click();
      await sheet.locator('.deck-card .deck-title').click();
    } else {
      await sheet.locator('.notebook-text[contenteditable=true]').click();
    }
    const editor = sheet.locator(field);
    await sheet.locator(field + ':focus').waitFor();
    await page.keyboard.insertText('Kept words');
    const retry = sheet.getByRole('button', {name: 'Try again', exact: true});
    await retry.waitFor();
    assert.ok(refused.includes('Kept words'));
    const state = () => editor.evaluate(el => [el.readOnly, el.value, el === document.activeElement]);
    const paused = await state();
    console.log('Refused', mode, paused);
    await page.keyboard.press('Meta+Enter');
    await shot(page, mode + '-refused');
    assert.equal(await page.locator('#new-message-sheet[open]').count(), 0, 'Command-Return stays in the Notebook');
    assert.deepEqual(await state(), [true, paused[1], true]);
    assert.ok(paused[1].includes('Kept words'));
    const after = await current();
    assert.deepEqual([after.body, after.source_ref.revision], [body, before.source_ref.revision]);
    await retry.click({trial: true});
    await page.keyboard.press('Tab');
    assert.equal((await state())[2], false, 'Tab can leave the paused editor');
  }
  assert.deepEqual(pageErrors, []);
  console.log('The editor kept its words, Core did not change and Try again was reachable.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
