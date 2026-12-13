import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const failures = [];
const resizeNotice = 'ResizeObserver loop completed with undelivered notifications.';

try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const agent = 'fixture-notebook-agent';
  const membership = await api.command({ v: 1, instance_id, kind: 'workspace.member_set', target,
    operation_id: '962-notebook-member', expected: { authority: { authority_id, authority_epoch }, workspace_revision: workspace.version },
    args: { actor_id: agent, present: true } });
  assert.equal(membership.status, 'committed');
  const coordinator = await api.command({ v: 1, instance_id, kind: 'workspace.coordinator_set', target,
    operation_id: '962-notebook-coordinator', expected: { authority: { authority_id, authority_epoch }, workspace_revision: membership.result.version },
    args: { actor_id: agent } });
  assert.equal(coordinator.status, 'committed');
  const { item_ids: [notebook] } = await control({ method: 'seed', memory_items: 1 });
  const longName = 'Bartholomew Alexander Catherine Montclair';
  await control({ method: 'actor_name', actor_id: agent, name: longName });

  for (const [engine, launcher, width, phone] of [
    ['webkit', webkit, 390, true], ['chromium', chromium, 1280, false], ['webkit', webkit, 1280, false],
  ]) {
    const key = engine + '-' + width;
    if (only && only !== key) continue;
    const topic = 'pencil-header-fit-' + key;
    await control({ method: 'navigation_topics', topics: [
      { id: topic, title: 'Header workshop', participants: phone ? [] : [agent] },
    ] });
    const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      const page = await browser.newPage({ viewport: { width, height: 940 }, hasTouch: phone, reducedMotion: 'reduce' });
      page.setDefaultTimeout(8000);
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      const sheet = page.locator('#new-message-sheet');
      const pencil = page.locator('#new-message');
      const close = sheet.locator('#new-message-close');
      const params = new URLSearchParams({ topic });
      if (!phone) params.set('page', notebook);
      await page.goto(origin + '/?' + params);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await pencil.tap();
      else {
        await page.locator('body.notebook-docked #notebook-sheet-dialog[open]').waitFor();
        await pencil.click();
      }
      const measure = () => sheet.evaluate(async element => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const pieces = {};
        for (const [name, selector] of Object.entries({
          tabs: '#inline-kind', to: '#inline-writing-to', who: '#inline-who-chip',
          save: '.compose-head > .save-status', close: '#new-message-close',
        })) {
          const node = element.querySelector(selector);
          const { left, right, top, bottom, width } = node.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(node);
          const textRight = range.getBoundingClientRect().right;
          const style = getComputedStyle(node);
          const contentRight = right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
          pieces[name] = { left, right, top, bottom, width, textRight, contentRight,
            ellipsis: style.textOverflow === 'ellipsis', words: node.textContent.trim() };
        }
        const { left, right, width } = element.getBoundingClientRect();
        return { left, right, width, ...pieces };
      });
      const narrow = await measure();
      await sheet.screenshot({ path: join(output, key + '.png'), animations: 'disabled' });
      console.log(JSON.stringify({ key, narrow }));
      assert.equal(narrow.to.words, 'To everyone here');
      assert.match(narrow.who.words, /Everyone here/);
      if (phone) {
        assert.ok(Math.abs(narrow.width - 390) <= 1, 'phone sheet fills the viewport');
        assert.ok(narrow.close.top < narrow.tabs.bottom && narrow.who.top >= narrow.tabs.bottom - 1,
          'phone Close stays on the tabs row');
        await close.tap();
      } else {
        await page.setViewportSize({ width: 1728, height: 940 });
        const wide = await measure();
        await sheet.screenshot({ path: join(output, key + '-700.png'), animations: 'disabled' });
        console.log(JSON.stringify({ key, wide }));
        await page.setViewportSize({ width: 1468, height: 940 });
        const crossover = await measure();
        await page.setViewportSize({ width, height: 940 });
        const resized = await measure();
        console.log(JSON.stringify({ key, resized: { width: resized.width, tabs: resized.tabs.top, who: resized.who.top }, pageErrors }));

        const retryGrid = await sheet.locator('#inline-composer').evaluate(composer => {
          // Expose the Retry state just for this CSS check.
          const retry = composer.querySelector('#inline-retry');
          const hidden = retry.hidden;
          retry.hidden = false;
          const grid = getComputedStyle(composer).gridTemplateAreas;
          retry.hidden = hidden;
          return grid;
        });
        assert.match(retryGrid, /"retry retry retry retry"/, 'Retry keeps its named grid area');
        const warning = await sheet.locator('#inline-save-state').evaluate(status => {
          // Measure the existing device warning at its narrow-sheet width.
          const sign = status.dataset.save;
          const words = status.textContent;
          status.dataset.save = 'attention';
          status.textContent = 'Recovery copy unavailable — keep this page open';
          const style = getComputedStyle(status);
          const measurement = { wraps: style.whiteSpace === 'normal', width: status.getBoundingClientRect().width,
            scrollHeight: status.scrollHeight, clientHeight: status.clientHeight };
          status.dataset.save = sign;
          status.textContent = words;
          return measurement;
        });

        assert.ok(Math.abs(narrow.width - 476) <= 1, 'Notebook leaves the Pencil sheet 476 px');
        for (const name of ['tabs', 'to', 'who', 'save', 'close']) {
          const part = narrow[name];
          assert.ok(part.left >= narrow.left && part.right <= narrow.right, name + ' stays inside the sheet');
        }
        for (const name of ['to', 'who']) {
          const part = narrow[name];
          assert.ok(part.textRight <= part.contentRight + 1, name + ' text is visible in full');
        }
        for (const snapshot of [narrow, resized]) {
          assert.ok(Math.abs(snapshot.width - 476) <= 2, 'the sheet reaches 476 px');
          for (const name of ['to', 'who', 'save', 'close']) {
            assert.ok(snapshot[name].top >= snapshot.tabs.bottom - 1, name + ' is below the tabs');
          }
        }
        assert.ok(Math.abs(crossover.width - 570) <= 2 && crossover.to.top >= crossover.tabs.bottom - 1,
          'the audience line still has its own row at 570 px');
        assert.ok(crossover.to.textRight <= crossover.to.contentRight + 1, 'the audience line fits at 570 px');
        assert.ok(warning.wraps && warning.width <= 128 && warning.scrollHeight <= warning.clientHeight,
          'a long save warning wraps and stays visible in its reserved space');
        assert.ok(Math.abs(wide.width - 700) <= 2, 'the sheet reaches 700 px');
        for (const name of ['to', 'who', 'save', 'close']) {
          assert.ok(wide[name].top < wide.tabs.bottom && wide[name].bottom > wide.tabs.top, name + ' returns to the tabs row');
        }

        const toggleRecipient = async () => {
          await sheet.locator('#inline-who-chip').click();
          await sheet.locator(`#inline-recipient-chips button[data-name="${agent}"]`).click();
          await sheet.locator('#inline-who-done').click();
        };
        await toggleRecipient();
        const named = await measure();
        assert.ok(named.who.words.includes(longName), 'the complete name stays available to assistive technology');
        assert.ok(named.who.ellipsis && named.who.textRight > named.who.contentRight,
          'the chip uses an ellipsis for a long name');
        assert.ok(named.who.width >= 130 && named.who.right < named.to.left && named.to.right < named.save.left &&
          named.save.right < named.close.left && named.close.right <= named.right, 'audience and save controls keep their own space');
        await sheet.locator('#inline-save-state[data-save=saved]').waitFor();
        await sheet.screenshot({ path: join(output, key + '-named.png'), animations: 'disabled' });
        await toggleRecipient();
        await sheet.getByText('To everyone here', { exact: true }).waitFor();
        await sheet.locator('#inline-save-state[data-save=saved]').waitFor();
        await close.click();
      }
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      // The unmodified WebKit page also emits this observer notice when its viewport is resized.
      assert.deepEqual(pageErrors.filter(message => engine !== 'webkit' || phone || message !== resizeNotice), [],
        key + ' has no unexpected page errors');
      console.log(key + ': header layout passed');
    } catch (error) {
      failures.push(error);
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
}
