import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['app.mjs', 'one-dossier-workflow.mjs', 'wheelhouse.mjs', 'wheelhouse.css']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
const unexpectedFooters = [];

try {
  const { origin, token, instance_id, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  assert.equal((await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } })).status, 'committed');
  await control({ method: 'coordinator', operation_id: '1418-coordinator', coordinator: agent });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const [width, look] of [[390, 'paper'], [1280, 'black']]) {
    for (const state of ['reached', 'archived', 'replaced']) {
      for (const written of [false, true]) {
        const topic = ['1418', state, written ? 'written' : 'empty', width].join('-');
        const [seed] = await control({ method: 'navigation_topics',
          topics: [{ id: topic, title: 'After the trail', participants: [agent] }] });
        assert.equal(seed.status, 'committed');
        const headline = 'The trail is ready.';
        // A recent post from someone else gives the written card an At work
        // row. The other cases have no workers and should lose the whole footer.
        const atWork = written && state === 'replaced';
        if (atWork) {
          const post = await control({ method: 'agent_message', operation_id: topic + '-work',
            topic_id: topic, sender: agent, body: 'The trail is open.', whole_topic: true, read: true,
            post_args: { divergence_reason: 'Separate trail status report.' } });
          assert.equal(post.status, 'committed', JSON.stringify(post));
        }
        if (written) {
          const pulse = await control({ method: 'agent_pulse', operation_id: topic + '-pulse',
            topic_id: topic, sender: agent, revision: 0, args: { headline } });
          assert.equal(pulse.status, 'committed', JSON.stringify(pulse));
        }
        if (state === 'archived') {
          const archived = await control({ method: 'topic_state', operation_id: topic + '-archive',
            topic_id: topic, args: { archived: true } });
          assert.equal(archived.status, 'committed', JSON.stringify(archived));
        }

        const page = await browser.newPage({ viewport: { width, height: 880 },
          isMobile: width === 390, hasTouch: width === 390, reducedMotion: 'reduce' });
        page.setDefaultTimeout(7000);
        const errors = [];
        const reads = { pulse: 0, replacement: 0 };
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        let releaseLight;
        const lateLight = new Promise(resolve => { releaseLight = resolve; });
        await page.route('**/api/view', async route => {
          const { name, args } = route.request().postDataJSON();
          if (name === 'outcome_light' && state === 'reached') {
            const response = await route.fetch();
            const light = await response.json();
            await lateLight;
            await route.fulfill({ response, json: { ...light, lead: { kind: 'reached' } } });
            return;
          }
          if (state === 'replaced' && args.topic_id === topic && ['topic', 'topic_opening'].includes(name)) {
            const response = await route.fetch();
            const body = await response.json();
            const header = name === 'topic_opening' ? body.header : body;
            if (header?.topic?.id === topic) {
              header.topic.replaced_by = 't1';
              reads.replacement++;
            }
            await route.fulfill({ response, json: body });
            return;
          }
          if (name === 'topic_pulse' && args.topic_id === topic) reads.pulse++;
          await route.continue();
        });
        try {
          const isPulseResponse = response => {
            const request = response.request();
            return request.url().endsWith('/api/view') && request.postDataJSON()?.name === 'topic_pulse';
          };
          const [, pulseResponse] = await Promise.all([
            page.goto(origin + '/?topic=' + topic),
            page.waitForResponse(isPulseResponse),
          ]);
          await verifyPencilBuild(page, build);
          const heading = page.locator('#messages .one-dossier-caught-up h2');
          const card = page.locator('#messages > .wheelhouse');
          await heading.waitFor();
          assert.equal(await heading.textContent(), 'You’re all caught up');
          if (state === 'reached') {
            if (written) await card.getByRole('heading', { name: headline }).waitFor();
            else await card.locator('.wh-empty').waitFor();
            await card.getByRole('button', { name: 'Update now', exact: true }).waitFor();
            if (written) assert.equal(await card.locator('.wh-next').textContent(), 'Updates by hand');
            if (!written && width === 390) {
              await card.getByRole('button', { name: 'Wheelhouse updates · By hand' }).press('ArrowDown');
              const option = card.getByRole('menuitemradio', { name: /^By hand/ });
              assert.equal(await option.evaluate(node => document.activeElement === node), true);
            } else await heading.focus();
            releaseLight();
          }
          if (written) {
            await card.getByRole('heading', { name: headline }).waitFor();
            await card.locator('.wh-update').waitFor({ state: 'detached' });
            assert.equal(await card.locator('.wh-empty').count(), 0);
            const footer = card.locator('.wh-people');
            if (atWork) {
              assert.equal(await footer.locator('.wh-label').textContent(), 'At work');
              assert.ok((await footer.locator('.wh-person').textContent()).includes(agent));
            }
            if (await card.locator('.wh-next').count() || await footer.count() !== Number(atWork)) {
              unexpectedFooters.push({ topic, footer: await footer.allTextContents() });
            }
            await card.screenshot({ path: join(out, topic + '-card.png'), animations: 'disabled' });
          } else {
            if (state !== 'reached') {
              await pulseResponse.finished();
              await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            }
            await card.waitFor({ state: 'detached' });
            assert.equal(await heading.evaluate(node => getComputedStyle(node).clipPath), 'none');
          }
          if (state === 'reached') {
            assert.equal(await heading.evaluate(node => document.activeElement === node), true,
              'focus belongs on the caught-up heading after the reached response');
          }
          await heading.focus();
          assert.equal(await heading.evaluate(node => document.activeElement === node), true);
          assert.ok(reads.pulse >= 1);
          if (state === 'replaced') assert.ok(reads.replacement >= 1);
          assert.deepEqual(errors, []);
          await page.screenshot({ path: join(out, topic + '.png'), animations: 'disabled' });
          console.log(engine, width, look, state, written ? 'summary kept' : 'focusable heading only');
        } finally {
          releaseLight();
          await page.close();
        }
      }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
assert.deepEqual(unexpectedFooters, [], 'Read-only cards retain only an occupied At work row');
