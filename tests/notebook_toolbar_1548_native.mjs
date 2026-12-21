// Run from the checkout under test with an evidence directory and browser name.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, {recursive: true});
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['notebook-editor.mjs', 'message-edit-marks.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const {control, exit} = fixtureControl(fixture);
const bars = [], faults = [];
let browser;
try {
  const {origin} = await control({method: 'ready'});
  browser = await playwright[engine].launch({
    executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT
  });
  for (const width of [1280, 390]) {
    const phone = width === 390, item = 'toolbar-' + width;
    const created = await control({method: 'agent_page', topic_id: 't1', item_id: item, operation_id: item,
      title: 'Trail notes', body: '## Morning walk\n\nBring water for the hike.'});
    assert.equal(created.status, 'committed');
    const page = await browser.newPage({viewport: {width, height: phone ? 844 : 900},
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce'});
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => faults.push(error.message));
    const press = button => phone ? button.tap() : button.click();
    await page.goto(origin + (phone ? '/?topic=t1&page=' : '/?cards=') + item);
    await verifyPencilBuild(page, build);
    const host = page.locator(phone ? '#notebook-sheet-dialog[open]' : '#deck-page');
    for (const view of ['Text', 'Cards']) {
      if (view === 'Cards') {
        await press(host.locator('.notebook-views').getByRole('button', {name: 'Cards'}));
        await press(host.locator('.deck-title').first());
      }
      const field = host.locator(view === 'Text' ? '.notebook-text' : '.deck-editor');
      await press(field);
      const bar = host.locator('.notebook-editor-bar:visible');
      // Element.children would miss the text node created by append(undefined).
      const children = await bar.evaluate(el => [...el.childNodes].map(n => n.className ?? n.textContent));
      bars.push({width, view, children});
      const shot = stage => page.screenshot({path: out + '/' + engine + '-' + width + '-' + view + '-' + stage + '.png'});
      await shot('bar');
      const original = await field.evaluate(el => el.value);
      const start = original.indexOf('water');
      assert.ok(start >= 0);
      await field.evaluate((el, start) => el.setSelectionRange(start, start + 5), start);
      await press(bar.getByRole('button', {name: 'Link', exact: true}));
      const address = bar.getByRole('textbox', {name: 'Link address'});
      const error = bar.locator('form').getByRole('alert');
      await address.fill('not a URL');
      await address.press('Enter');
      assert.equal(await address.getAttribute('aria-invalid'), 'true');
      assert.equal(await address.getAttribute('aria-describedby'), await error.getAttribute('id'));
      assert.ok(await error.isVisible());
      assert.equal(await error.innerText(), 'Enter a valid URL.');
      await shot('error');
      await address.press('Escape');
      assert.equal(await field.evaluate(el => el.value), original);
      await press(bar.getByRole('button', {name: 'Done', exact: true}));
      await bar.waitFor({state: 'hidden'});
    }
    await page.close();
  }
  assert.deepEqual(faults, []);
  for (const {width, view, children} of bars) {
    assert.deepEqual(children, ['message-edit-toolbar', 'notebook-editor-actions'], width + ' ' + view);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(out + '/' + engine + '.json', JSON.stringify({build, bars, faults}, null, 2));
}
