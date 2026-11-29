// Real keyboard actions against the isolated topic fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [out, ...only] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['inline-composer.mjs', 'pencil-keys.mjs', 'interaction-guide.mjs', 'pane-keys.mjs']);
const results = [];
const cleanup = {};
let browser;

function keyboard(page) {
  const sheet = page.locator('#new-message-sheet');
  const field = sheet.locator('#inline-writing-body');
  const tab = name => sheet.getByRole('tab', { name, exact: true });
  const focus = () => page.evaluate(() => document.activeElement?.id);
  const caret = (start, end = start) => field.evaluate((node, [start, end]) => {
    node.focus();
    node.setSelectionRange(start, end, 'backward');
  }, [start, end]);
  const writing = () => field.evaluate(node => [node.value, node.selectionStart, node.selectionEnd, node.selectionDirection]);
  return { sheet, field, tab, focus, caret, writing };
}

const cases = {
  'Tab cycles from the field only': async ({ page, field, tab, focus, caret, writing }) => {
    await field.fill('A title\nKeep the draft exactly');
    await caret(2, 6);
    const before = await writing();
    await page.keyboard.press('Tab');
    assert.equal(await tab('Note').getAttribute('aria-selected'), 'true');
    assert.equal(await focus(), 'inline-writing-body');
    assert.deepEqual(await writing(), before);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await tab('Dossier').getAttribute('aria-selected'), 'true');
    assert.equal(await focus(), 'inline-writing-body');
    assert.deepEqual(await writing(), before);
    await tab('Note').click();
    await tab('Note').focus();
    await page.keyboard.press('Tab');
    assert.equal(await focus(), 'inline-note-page');
    assert.equal(await tab('Note').getAttribute('aria-selected'), 'true');
  },
  'Arrows leave the field at the ends': async ({ page, field, focus, caret }) => {
    const draft = 'A title\nKeep the draft exactly';
    await field.fill(draft);
    await caret(0);
    await page.keyboard.press('ArrowUp');
    assert.equal(await focus(), 'inline-kind-message');
    await caret(draft.length);
    await page.keyboard.press('ArrowDown');
    assert.ok(['inline-plus-button', 'inline-send'].includes(await focus()), 'Down reaches a composer footer control');
    await caret(4);
    await page.keyboard.press('ArrowUp');
    assert.equal(await focus(), 'inline-writing-body');
    await caret(0, draft.length);
    await page.keyboard.press('ArrowDown');
    assert.equal(await focus(), 'inline-writing-body');
    assert.equal(await field.inputValue(), draft);
  },
  'A sibling control owns Return': async ({ page, sheet, field, focus }) => {
    const draft = 'Keep this draft while using another sheet control';
    await field.fill(draft);
    const writes = [];
    page.on('request', request => {
      try {
        const kind = request.postDataJSON()?.kind;
        if (kind === 'message.send' || kind === 'memory.create') writes.push(kind);
      } catch {}
    });
    await sheet.evaluate(node => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'fixture-sheet-action';
      button.textContent = 'Run the fixture action';
      button.addEventListener('click', () => { button.dataset.activated = 'true'; });
      node.append(button);
    });
    const action = sheet.locator('#fixture-sheet-action');
    await action.focus();
    assert.equal(await focus(), 'fixture-sheet-action');
    await page.keyboard.press('Enter');
    assert.equal(await action.getAttribute('data-activated'), 'true');
    assert.equal(await field.inputValue(), draft);
    assert.equal(await sheet.evaluate(node => node.open), true);
    assert.deepEqual(writes, []);
  },
  'Tab picks a mention first': async ({ page, field, tab, focus, agent }) => {
    await field.fill('Ask @fixture-notebook');
    await page.locator('#inline-writing-body-mentions [role=option]').first().waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await field.inputValue(), 'Ask @' + agent + ' ');
    assert.equal(await tab('Dossier').getAttribute('aria-selected'), 'true');
    assert.equal(await focus(), 'inline-writing-body');
  },
  'Tab picks an image first': async ({ page, field, tab, focus }) => {
    await field.fill('Keep #imgpencil-picker');
    await page.locator('#inline-writing-body-images [role=option]').first().waitFor();
    await page.keyboard.press('Tab');
    await page.locator('#inline-attachments .image-choice').first().waitFor();
    assert.equal(await field.inputValue(), 'Keep ');
    assert.equal(await tab('Dossier').getAttribute('aria-selected'), 'true');
    assert.equal(await focus(), 'inline-writing-body');
  },
};

try {
  const { origin, agent } = await control({ method: 'ready' });
  const seeded = await control({
    method: 'agent_message', operation_id: '145-fixture-image', body: 'An image for the keyboard test.',
    reply_without_quote: 'The fixture image is independent of the source text.',
    attachments: [{ name: 'pencil-picker.png', png: [32, 24] }],
  });
  assert.equal(seeded.status, 'committed');
  const names = only.length ? only : Object.keys(cases);
  assert.ok(names.every(name => Object.hasOwn(cases, name)));
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const name of names) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const result = { name, errors: [] };
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      page.on('pageerror', error => result.errors.push(error.message));
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      result.served = await verifyPencilBuild(page, build);
      await page.locator('#new-message').click();
      await cases[name]({ page, agent, ...keyboard(page) });
      assert.deepEqual(result.errors, []);
      result.passed = true;
    } catch (error) {
      result.passed = false;
      result.failure = error.stack;
    } finally {
      await context.close();
    }
    results.push(result);
    console.log(JSON.stringify({ name, passed: result.passed, error: result.failure?.split('\n')[0] }));
  }
} finally {
  try {
    if (browser) {
      await browser.close();
      cleanup.browserClosed = !browser.isConnected();
    }
  } finally {
    fixture.stdin.end();
    cleanup.fixtureExit = await exit;
    cleanup.fixtureErrors = errors();
    await writeFile(out + '/results.json', JSON.stringify({ build, results, cleanup }, null, 2));
  }
}
assert.equal(cleanup.browserClosed, true);
assert.deepEqual(cleanup.fixtureExit, { code: 0, signal: null });
assert.equal(cleanup.fixtureErrors, '');
assert.ok(results.length && results.every(result => result.passed), 'inspect the retained case receipts');
