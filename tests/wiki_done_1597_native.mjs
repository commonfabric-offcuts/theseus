// Run against the checkout under test with OUT chromium|webkit [--before].
// For the control, overlay only the new test fixtures on the old checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['app.mjs', 'reader.mjs', 'message-menu.mjs', 'aim.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-done-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, cases: [], errors: [] };
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { wiki, first, second } = await control({ method: 'wiki_done_setup', before });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const sample = { width, look, checks: [] };
    report.cases.push(sample);
    for (const [id, counts] of [[first, '1 page · 1 fact'], [second, '2 pages · 3 facts · 1 waiting in Proposed']]) {
      for (const surface of ['feed', 'reader']) {
        const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, hasTouch: phone,
          reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
        page.setDefaultTimeout(10000);
        page.on('pageerror', error => report.errors.push(error.message));
        const press = button => phone ? button.tap() : button.click();
        try {
          await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
          const reader = surface === 'reader';
          // Reader can receive a source decorated with Feed subjects. Only
          // the receipt belongs above its selectable message body.
          const mixed = reader && id === second && look === 'paper';
          let decorated = false;
          if (mixed) await page.route('**/api/view', async route => {
            const { name, args } = route.request().postDataJSON();
            if (name !== 'source' || (args.source_ref ?? args).id !== id) return route.continue();
            const response = await route.fetch();
            const source = await response.json();
            source.subjects = [{ kind: 'fact', title: 'Pier' }, { kind: 'file', title: 'Map' }];
            decorated = true;
            await route.fulfill({ response, json: source });
          });
          await page.goto(origin + '/?topic=t1' + (reader ? '&message=' + id : ''));
          const host = page.locator(reader ? '#reader[open]' : `#messages .message-card[data-id="${id}"]`);
          await host.waitFor();
          if (reader) await host.locator('#source-body').waitFor();
          else if (!await host.locator(':scope > .message-preview').isVisible()) await press(host.locator('.stack-head .stack-who'));
          const button = host.locator('.message-data-subjects .message-data-subject');
          assert.equal(await page.locator('html').getAttribute('data-look'), look);
          sample.served ??= await verifyPencilBuild(page, build);
          const label = 'Wiki · Harbor routes · ' + counts;
          const check = { surface, label };
          sample.checks.push(check);
          if (mixed) { check.mixed = decorated; assert.ok(decorated); }
          if (before) {
            assert.equal(await button.count(), 0);
            check.absent = true;
            continue;
          }
          await button.waitFor();
          assert.equal(await button.count(), 1);
          assert.equal(await button.textContent(), label + ' ↗');
          for (const field of ['title', 'aria-label']) assert.equal(await button.getAttribute(field), label + ' · counted when sent');
          await page.evaluate(() => document.fonts.ready);
          await button.scrollIntoViewIfNeeded();
          check.box = await button.boundingBox();
          assert.ok(check.box.x >= 0 && check.box.x + check.box.width <= width + 1);
          assert.ok(check.box.height >= (phone ? 44 : 24));
          assert.ok(await button.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
          await page.screenshot({ path: join(out, [width, look, surface, id === first ? 'first' : 'proposed'].join('-') + '.png') });
          await press(button);
          await page.locator('#topic-knowledge .wiki-page-title').filter({ hasText: /^Harbor routes$/ }).waitFor();
          const url = new URL(page.url());
          assert.equal(url.searchParams.get('topic'), 'harbor');
          assert.equal(url.searchParams.get('wiki'), wiki);
          assert.equal(await page.locator('#reader[open]').count(), 0);
          check.opened = true;
        } catch (error) {
          await page.screenshot({ path: join(out, 'failure.png') });
          throw error;
        } finally { await page.close(); }
      }
    }
    console.log(engine, width, look, 'passed');
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} finally {
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  assert.equal(status.code, 0, errors());
}
