import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', ...only] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [], errors = [];
let browser, page;
try {
  const { origin, actor, agent, instance_id, token } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch } } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  // Enable before navigation. Rendering all dossiers first can read the
  // grouped notices before this test has a chance to advance to them.
  const { steady_dossier_order: preference } = await control({ method: 'agent_view', actor, name: 'capabilities', args: {} });
  const enabled = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: randomUUID(), kind: 'dossier_order.set', target: {},
    expected: { authority: { authority_id, authority_epoch }, order_revision: preference.revision }, args: { enabled: true },
  }) })).json();
  assert.equal(enabled.status, 'committed', JSON.stringify(enabled));
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      hasTouch: phone, isMobile: phone, colorScheme: phone ? 'light' : 'dark' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'paper' : 'black');
    for (const action of ['button', 'menu', 'key']) for (const scenario of ['undo', 'refused', 'last', 'cold', 'reduced']) {
      if (action !== 'button' && !['undo', 'refused'].includes(scenario)) continue;
      const key = [action, scenario, width].join('-');
      if (only.length && !only.includes(key)) continue;
      page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.on('pageerror', error => errors.push(error.message));
      const press = node => phone ? node.tap() : node.click();
      const center = id => page.locator(`#messages [data-center-dossier][data-dossier="${id}"]:visible`);
      const notice = page.locator('.kept-dossier-toast:visible').filter({ hasText: /Archived/ });
      const result = { key, phase: 'fixture', writes: [] };
      results.push(result);
      const topic = 'archive-' + key;
      const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail plans' }] });
      if (scenario === 'last') {
        const { message_id, seq } = seed.result;
        const saved = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
          v: 1, instance_id, operation_id: randomUUID(), target: { message_id }, kind: 'stack.aside',
          expected: { authority: { authority_id, authority_epoch }, aside_revision: 0 }, args: { through: seq, clear_new: true },
        }) })).json();
        assert.equal(saved.status, 'committed', JSON.stringify(saved));
      }
      const ask = async body => {
        const post = await control({ method: 'agent_message', topic_id: topic, operation_id: randomUUID(),
          sender: agent, whole_topic: true, join: true, body, read: true, post_args: {
            divergence_reason: 'Separate trail in this fixture.', intent: 'ask', addressees: [actor],
            ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: body,
              options: ['Open', 'Stay closed'], default: 'Stay closed', reason: null }] },
          } });
        assert.equal(post.status, 'committed', JSON.stringify(post));
        return post.result.message_id;
      };
      const next = scenario !== 'last' && await ask('Is the west trail ready?');
      const root = await ask('Is the north trail ready?');
      const reduced = scenario === 'reduced';
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      // Keep the next dossier out of the opening page and hold its real
      // member read longer than the flight, independently of the write.
      const cold = scenario === 'cold', members = Promise.withResolvers();
      if (cold) await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        if (request.name === 'topic_opening') {
          const response = await route.fetch();
          const opening = await response.json();
          const feed = await route.fetch({ postData: { name: 'topic_dossiers', args: { ...request.args, limit: 1 } } });
          opening.feed = await feed.json();
          return route.fulfill({ response, json: opening });
        }
        if (request.name === 'topic_dossiers') {
          if (request.args.cursor) await members.promise;
          request.args.limit = 1;
          return route.continue({ postData: JSON.stringify(request) });
        }
        if (request.name === 'topic_messages' && request.args.dossier_id === next) {
          result.heldNext = true;
          await members.promise;
        }
        await route.continue();
      });
      result.phase = 'ready';
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const stack = center(root);
      await stack.waitFor();
      const rows = page.locator(`button[data-open-dossier="${root}"]`);
      const restored = async () => {
        await stack.waitFor();
        // The closed phone rail stays off screen. Wait for the row's own
        // hidden flag without evaluating a polling expression under CSP.
        await page.locator(`:not([hidden]) > button[data-open-dossier="${root}"]`).first().waitFor({ state: 'attached' });
        if (!phone) await rows.filter({ visible: true }).first().waitFor();
      };
      await restored();
      // Observe the real flight at launch, including the hidden phone panel.
      await page.evaluate(id => {
        window.flights = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function(frames, options) {
          if (this.classList.contains('shelf-ghost')) {
            const rows = [...document.querySelectorAll('button[data-open-dossier]')].filter(b => b.dataset.openDossier === id);
            window.flights.push({ duration: options.duration, folded: rows.length > 0 && rows.every(b => b.parentElement.hidden) });
          }
          return animate.call(this, frames, options);
        };
      }, root);
      let release;
      const wait = new Promise(resolve => { release = resolve; });
      const aside = req => req.url().endsWith('/api/command') && req.postDataJSON()?.kind === 'stack.aside';
      const intercept = async route => {
        if (!aside(route.request())) return route.continue();
        const command = route.request().postDataJSON();
        result.writes.push({ id: command.target.message_id, through: command.args.through });
        if (result.writes.length === 1) {
          await wait;
          if (scenario === 'refused') {
            command.expected.aside_revision++;
            return route.continue({ postData: JSON.stringify(command) });
          }
        }
        await route.continue();
      };
      await page.route('**/api/command', intercept);
      result.phase = 'trigger';
      const start = page.waitForRequest(aside);
      start.catch(() => {});
      const response = () => page.waitForResponse(r => aside(r.request())).then(r => r.json());
      let saving;
      try {
        if (action === 'key') {
          await stack.locator('.message-card:visible').first().focus();
          await page.keyboard.press('Control+Meta+ArrowRight');
        } else {
          const trigger = stack.locator(`.stack-tools [data-tool=${action === 'menu' ? 'menu' : 'archive'}]`).first();
          if (phone) {
            const card = stack.locator('.message-card:visible').first();
            // Focus the message to reveal the touch toolbar. Its author
            // and body have their own navigation actions on a phone.
            await card.focus();
            await card.and(page.locator('.lit')).waitFor();
          } else await stack.hover();
          await trigger.scrollIntoViewIfNeeded();
          if (phone) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await press(trigger);
          if (action === 'menu') await press(page.getByRole('menu', { name: 'This dossier', exact: true })
            .getByRole('menuitem', { name: 'Archive', exact: true }));
        }
        await start;
        result.phase = 'save held';
        result.flights = await page.evaluate(() => window.flights);
        assert.deepEqual(result.flights, reduced ? [] : [{ duration: 440, folded: true }]);
        const destination = next ? center(next) : page.getByRole('heading', { name: 'You’re all caught up', exact: true });
        if (cold) {
          await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
          assert.equal(result.heldNext, true);
          assert.equal(await stack.count(), 0);
          assert.equal(await destination.count(), 0);
          members.resolve();
        }
        await destination.waitFor();
        if (action === 'button' && !reduced && !cold) {
          await page.evaluate(() => new Promise(resolve => {
            const sample = () => {
              const flight = document.querySelector('.shelf-ghost')?.getAnimations()[0];
              if (flight && flight.currentTime < 100) requestAnimationFrame(sample);
              else resolve();
            };
            sample();
          }));
          await page.screenshot({ path: join(out, key + '-flight.png') });
        }
        await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
        assert.equal(await stack.count(), 0);
        assert.equal(await rows.evaluateAll(nodes => nodes.every(b => b.parentElement.hidden)), true);
        assert.equal(await notice.count(), 0);
        assert.ok(await destination.isVisible());
        if (action === 'button') await page.screenshot({ path: join(out, key + '-held.png') });
        saving = response();
      } finally { members.resolve(); release(); }
      const receipt = await saving;
      if (scenario === 'refused') {
        result.phase = 'rejected';
        assert.equal(receipt.status, 'rejected');
        await restored();
        await page.getByText(/was not saved|An act did not commit/i).first().waitFor();
        assert.equal(await notice.count(), 0);
        assert.equal(result.writes.length, 1);
      } else {
        result.phase = 'undo';
        assert.equal(receipt.status, 'committed');
        const [undo] = await Promise.all([response(), press(notice.getByRole('button', { name: /Undo/ }))]);
        assert.equal(undo.status, 'committed');
        assert.equal(undo.result.through, null);
        await restored();
        assert.equal(result.writes.length, 2);
      }
      assert.ok(result.writes.every(write => write.id === root));
      assert.deepEqual(errors, []);
      if (action === 'button') await page.screenshot({ path: join(out, key + '-restored.png') });
      await page.unroute('**/api/command', intercept);
      await page.close();
      result.phase = 'passed';
      console.log(key, result.phase);
    }
    await context.close();
  }
  assert.ok(results.length);
} catch (error) {
  console.error(results.at(-1), errors);
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, results, errors }, null, 2));
}
