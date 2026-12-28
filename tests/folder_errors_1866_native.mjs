// Real rail gestures and HTTP fixture. Only the reader confirmation and
// explicit refusal/busy responses are controlled. Valid retries reach Core.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', filter = 'all', widthArg, look = engine === 'webkit' ? 'black' : 'paper'] = process.argv.slice(2);
const engines = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(out, { recursive: true });
const report = [];
const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of widthArg ? [Number(widthArg)] : [390, 1280]) {
    const phone = width === 390;
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    let page, release, record;
    try {
      const { origin, actor } = await control({ method: 'ready' });
      const [topic] = await control({ method: 'navigation_topics', topics: [{ id: 'recovery', title: 'Field notes' }] });
      assert.equal(topic.status, 'committed');
      let number = 0;
      const seed = async name => {
        const result = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
          args: { name }, operation_id: 'seed-' + ++number });
        assert.equal(result.status, 'committed');
        return result.result.folder.id;
      };
      const library = await seed('Library');
      for (const scenario of ['same', 'refused', 'recorded', 'unconfirmed', 'busy', 'exhausted', 'sign-out', 'other-reader', 'removed']) {
        for (const kind of ['folder.create', 'folder.rename', 'folder.move']) {
          const action = kind.slice(7);
          if (filter !== 'all' && !new RegExp(filter).test(scenario + '-' + action)) continue;
          const create = action === 'create', move = action === 'move';
          const removed = scenario === 'removed';
          if (removed && !move) continue;
          const signOut = scenario === 'sign-out' || removed;
          const dest = removed ? await seed('Archive') : library;
          const title = 'Ideas ' + ++number;
          const id = create ? null : await seed(move ? title : 'Draft ' + number);
          const refusal = scenario === 'refused' || scenario === 'recorded';
          const returning = signOut || scenario === 'same' || scenario === 'other-reader';
          const held = Promise.withResolvers(), started = Promise.withResolvers();
          release = held.resolve;
          const log = record = { width, scenario, kind, title, writes: [], errors: [], reads: [], checks: [] };
          report.push(log);
          page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
            hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
          page.setDefaultTimeout(7500);
          page.on('pageerror', error => log.errors.push(error.message));
          await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
          const screenshot = label => page.screenshot({ path: out + '/' + [width, scenario, action, label].join('-') + '.png' });
          let checking = false, retrying = false;
          await page.route('**/api/bootstrap', async route => {
            if (checking) {
              started.resolve();
              await held.promise;
              if (signOut) return route.fulfill({ status: 401, json: {
                error: { code: 'PERSON_SESSION_REQUIRED', message: 'Session ended.' },
              } });
            }
            const answer = await (await route.fetch()).json();
            answer.person = { actor_id: actor, name: 'Fixture reader' };
            if (checking && scenario === 'other-reader') answer.actor = 'another-reader';
            await route.fulfill({ json: answer });
          });
          if (signOut) await page.route(origin + '/', route => route.fulfill({
            contentType: 'text/html', body: '<meta name="theseus-sign-in" content="required">',
          }));
          await page.route('**/api/view', async route => {
            const { name, args } = route.request().postDataJSON();
            log.reads.push(name);
            if (name === 'operation' && scenario === 'unconfirmed') {
              log.checks.push(args.operation_id);
              if (!retrying) return route.fulfill({ status: 500, json: {
                error: { code: 'REQUEST_UNCONFIRMED', message: 'No confirmation.' },
              } });
            }
            await route.continue();
          });
          await page.route('**/api/command', async route => {
            const command = route.request().postDataJSON();
            if (command.kind !== kind) return route.continue();
            log.writes.push(command);
            if (scenario === 'unconfirmed' && log.writes.length === 1) return route.fulfill({
              status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED', message: 'No confirmation.' } },
            });
            if (!retrying && refusal) {
              started.resolve();
              await held.promise;
              if (scenario === 'recorded') return route.fulfill({ json: {
                instance_id: command.instance_id, operation_id: command.operation_id, kind,
                status: 'rejected', recorded: true, error: { code: 'FORBIDDEN', message: 'Folder edit declined.' },
              } });
              return route.fulfill({ status: 409, json: { recorded: false,
                error: { code: 'OPERATION_PAYLOAD_MISMATCH', message: 'The operation was used for a different change.' } } });
            }
            if (!retrying && (scenario === 'busy' && log.writes.length === 1 || scenario === 'exhausted'))
              return route.fulfill({ status: 503, json: { recorded: false, error: { code: 'DATABASE_BUSY' } } });
            await route.continue();
          });
          const rail = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
          const press = item => phone ? item.tap() : item.click();
          const open = async (folder = dest) => {
            await page.goto(origin + '/?topic=recovery');
            await page.locator('body[data-ready=true]').waitFor();
            if (phone && !await page.locator('#outline').isVisible()) await page.locator('#rail-open').tap();
            const disclosure = rail.locator('.ol-disclosure').first();
            if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
            await rail.locator('[data-folder-id="' + folder + '"]').waitFor();
          };
          await open();
          log.openReads = log.reads.slice();
          assert.ok(!log.openReads.includes('operation'));
          const row = rail.locator(create ? '.ol-folder[data-folder-draft]:not([data-folder-id])' :
            '.ol-folder[data-folder-id="' + id + '"]');
          const input = row.getByRole('textbox', { name: 'Folder name', exact: true });
          const feedback = row.locator('.ol-folder-draft-error:not([hidden]), .ol-folder-change-feedback:not([hidden])');
          // The outline assigns treeitem roles after paint. Target the native button across both states.
          const retry = feedback.locator('button').filter({ hasText: /^Try again$/ });
          const waitForStart = () => Promise.race([started.promise, delay(6500, null, { ref: false }).then(() => {
            throw Error('The hold was never reached.');
          })]);
          if (returning) {
            checking = true;
            // Exercise the same blur/focus listeners as a tab return without
            // relying on the headless browser to background a second page.
            await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
            await waitForStart();
          }
          const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
            response.request().postDataJSON().kind === kind && response.status() === 200 &&
            (scenario !== 'recorded' || retrying), { timeout: 20000 });
          saved.catch(() => {});
          if (create) {
            if (!phone) await rail.locator('.ol-name').first().hover();
            await press(rail.locator('#ol-folder-plus-w1'));
          } else {
            const heading = row.locator(':scope > .ol-folder-name');
            await heading.press('Shift+F10');
            await press(page.getByRole('menu', { name: 'This folder', exact: true })
              .getByRole('menuitem', { name: move ? /Move to/ : 'Rename folder' }));
            if (move) await press(page.getByRole('menu', { name: 'Move folder to' })
              .getByRole('menuitem', { name: removed ? 'Archive' : 'Library', exact: true }));
          }
          if (!move) {
            await input.fill(title);
            await input.press('Enter');
          }
          if (returning || refusal) {
            await waitForStart();
            await row.locator(move ? '.ol-move-clock' : '.ol-folder-change-dot:visible').waitFor();
            assert.equal(log.writes.length, returning ? 0 : 1);
            assert.equal(await feedback.count(), 0);
            assert.equal(await page.getByText('The folder change was refused.', { exact: true }).count(), 0);
            if (!move) {
              assert.equal(await input.inputValue(), title);
              const dot = await row.locator('.ol-folder-change-dot:visible').boundingBox();
              const field = await input.boundingBox();
              log.pending = { dot, field };
              assert.ok(dot.width >= 6 && dot.x >= field.x + field.width, JSON.stringify(log.pending));
            }
            await screenshot('held');
            release();
          }
          if (signOut || scenario === 'other-reader') {
            await page.locator('#people-signed-out').waitFor();
            assert.equal(await page.locator('#people-signed-out').count(), 1);
            assert.equal(log.writes.length, 0);
            if (scenario === 'other-reader') {
              assert.equal(await feedback.count(), 0);
              assert.equal(await row.isVisible(), false);
              await page.close();
              continue;
            }
            // The privacy curtain hides the previous reader's entire rail.
            await feedback.waitFor({ state: 'attached' });
            assert.equal(await feedback.getByText(/Sign in with a passkey/).count(), 1);
            if (removed) {
              // The destination disappears in Core before the same reader returns.
              const deletion = await control({ method: 'folder', kind: 'folder.delete', args: {},
                expected: { folder_revision: 1 }, target: { workspace_id: 'w1', folder_id: dest },
                operation_id: 'remove-archive' });
              assert.equal(deletion.status, 'committed');
            }
            checking = false;
            await open(library);
          }
          if (scenario === 'unconfirmed') {
            const check = row.locator('button').filter({ hasText: /^Check folder change$/ });
            await check.waitFor();
            assert.equal(await retry.count(), 0);
            assert.equal(log.writes.length, 1);
            assert.deepEqual(log.checks, [log.writes[0].operation_id]);
            await screenshot('check');
            retrying = true;
            await press(check);
          }
          if (refusal || scenario === 'exhausted' || signOut) {
            await retry.waitFor();
            const words = log.refusal = await feedback.getByRole('status').textContent();
            assert.ok(words.includes(title), words);
            assert.ok(words.includes(scenario === 'refused' ? 'different change' :
              scenario === 'recorded' ? 'Folder edit declined.' : scenario === 'exhausted' ? 'busy' : 'Sign in with a passkey'), words);
            if (!move) assert.equal(await input.inputValue(), title);
            else assert.equal(await row.evaluate(box => box.parentElement.closest('.ol-folder')?.dataset.folderId ?? null), null);
            assert.equal(log.writes.length, refusal ? 1 : scenario === 'exhausted' ? 4 : 0);
            assert.ok(log.writes.every(write => JSON.stringify(write) === JSON.stringify(log.writes[0])));
            if (phone && signOut) {
              // Measure the real drawer opening without scrolling the button into view for the app.
              log.restored = await row.evaluate(async box => {
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const header = document.querySelector('.ol-for-you').getBoundingClientRect();
                const field = box.querySelector('input') ?? box.querySelector(':scope > .ol-folder-name');
                const top = field.getBoundingClientRect().top;
                const bottom = box.querySelector('.ol-folder-draft-error:not([hidden]), .ol-folder-change-feedback:not([hidden])')
                  .getBoundingClientRect().bottom;
                return { top, bottom, header: header.bottom, footer: document.querySelector('.rail-foot').getBoundingClientRect().top };
              });
              const { top, bottom, header, footer } = log.restored;
              assert.ok(top >= header && bottom <= footer, JSON.stringify(log.restored));
            } else await retry.evaluate(button => button.scrollIntoView({ block: 'nearest', behavior: 'instant' }));
            await screenshot('refused');
            retrying = true;
            await press(retry);
            await retry.waitFor({ state: 'hidden' });
          }
          if (removed) {
            await feedback.getByText(`Couldn’t move “${title}”. “Archive” was removed. Drop the row somewhere else.`,
              { exact: true }).waitFor();
            assert.equal(await feedback.locator('button:visible').count(), 0);
            assert.deepEqual(log.writes, []);
            assert.deepEqual(log.errors, []);
            await screenshot('drop');
            await page.close();
            continue;
          }
          const receipt = await (await saved).json();
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          if (move) await rail.locator('[data-folder-id="' + dest + '"] [data-folder-id="' + id + '"]').waitFor({ state: 'attached' });
          else await rail.getByText(title, { exact: true }).first().waitFor();
          assert.equal(log.writes.length, ({ busy: 2, exhausted: 5, refused: 2, recorded: 2, unconfirmed: 2 })[scenario] ?? 1);
          if (scenario === 'busy' || scenario === 'unconfirmed') assert.deepEqual(log.writes[0], log.writes[1]);
          if (scenario === 'unconfirmed') assert.deepEqual(log.checks, Array(2).fill(log.writes[0].operation_id));
          else {
            if (retrying && log.writes.length > 1) assert.notEqual(log.writes[0].operation_id, log.writes.at(-1).operation_id);
            assert.ok(!log.reads.includes('operation'), 'definitive results need no receipt read');
          }
          if (scenario !== 'sign-out') {
            const extra = log.reads.slice(log.openReads.length).filter(name => name === 'topic' || name === 'topic_opening');
            assert.deepEqual(extra, [], 'folder feedback must not reload the topic');
          }
          assert.equal(await feedback.count(), 0);
          assert.deepEqual(log.errors, []);
          await page.close();
        }
      }
    } catch (error) {
      console.error(JSON.stringify(record));
      if (page && !page.isClosed()) await page.screenshot({ path: out + '/failure.png' });
      throw error;
    } finally {
      release?.();
      if (page && !page.isClosed()) await page.close();
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n');
}
