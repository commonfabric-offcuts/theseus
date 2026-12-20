import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['one-dossier-workflow.mjs', 'one-dossier-workflow.css']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const layouts = [];
const question = 'Which trail should we reopen first after the bridge inspection, and where should we post the detour signs for visitors arriving this weekend?';
const longToken = 'NorthRidgeTrail'.repeat(9);
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, long] of [[1440, false], [390, false], [1280, true], [390, true]]) for (const look of ['black', 'paper']) {
    const phone = width === 390, topic = `trail-${look}-${width}${long ? '-long' : ''}`;
    const [seed] = await control({ method: 'navigation_topics',
      topics: [{ id: topic, title: 'Trail plans', participants: [agent] }] });
    assert.equal(seed.status, 'committed');
    const ask = async text => {
      const receipt = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
        topic_id: topic, sender: agent, body: text, whole_topic: true, read: false,
        post_args: { intent: 'ask', addressees: [actor], divergence_reason: 'Separate trail decision.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [
            { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null },
          ] } } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const caught = page.locator('#messages .one-dossier-caught-up');
    const center = id => page.locator(`#messages [data-center-dossier][data-dossier="${id}"]`);
    const press = button => phone ? button.tap() : button.click();
    const shot = phase => page.screenshot({ path: join(out, `${topic}-${phase}.png`), animations: 'disabled' });
    const measure = async phase => {
      const sample = await caught.evaluate(section => {
        const box = section.getBoundingClientRect();
        const rail = document.querySelector('#things')?.getBoundingClientRect();
        const buttons = [...section.querySelectorAll('button')].map(button => {
          const { left, right, top, bottom, height } = button.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(button);
          const lines = [...range.getClientRects()];
          return { left, right, height, client: button.clientWidth, scroll: button.scrollWidth,
            lines: lines.length, aligned: lines.every(line => Math.abs(line.left - lines[0].left) <= 1),
            inside: lines.every(line => line.left >= left && line.right <= right + 1 &&
              line.top >= top && line.bottom <= bottom + 1) };
        });
        return { left: box.left, right: box.right, rail: rail?.left > 0 ? rail.left : null,
          page: document.documentElement.scrollWidth, viewport: innerWidth, buttons };
      });
      layouts.push({ topic, phase, width, long, ...sample });
      await shot(phase);
    };
    try {
      await page.goto(origin + '/?topic=' + topic);
      await caught.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
      await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.deepEqual(await caught.locator(':scope > *').allTextContents(), ['You’re all caught up']);
      await shot('quiet');
      const wheelhouse = page.locator('#messages .wheelhouse');
      await wheelhouse.waitFor();
      // The live caller omits openDock. Mount the renderer's optional button
      // in the quiet section, then remove it through its normal click handler.
      await caught.evaluate(async section => {
        const { caughtUpDossierPage } = await import('/one-dossier-workflow.mjs');
        const dock = caughtUpDossierPage(document, { choices: { passed: [] }, openDock: () => button.remove() });
        const button = dock.querySelector('button');
        section.append(button);
      });
      await measure('dock');
      await press(caught.getByRole('button', { name: 'Open Dossiers' }));
      await caught.locator('button').waitFor({ state: 'detached' });

      const firstTitle = long ? question : 'Which trail opens first?';
      const secondTitle = long ? longToken : 'Which ridge should we visit?';
      const first = await ask(firstTitle);
      await caught.locator('[data-dossier-arrival]').waitFor();
      assert.equal(await wheelhouse.count(), 0);
      await measure('arrival');
      await press(caught.locator('[data-dossier-arrival]'));
      await center(first).waitFor();
      await press(center(first).locator('button[data-center-put-away]'));
      await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
      await wheelhouse.waitFor();
      const line = 'One question still waits for you.';
      const labels = () => caught.locator(':scope > *').allTextContents();
      assert.deepEqual(await labels(), ['Nothing else is new', line, firstTitle]);
      await measure('waiting');
      const second = await ask(secondTitle);
      await caught.getByRole('button', { name: secondTitle }).waitFor();
      assert.deepEqual(await labels(), ['Something new', secondTitle, line, firstTitle]);
      assert.equal(await wheelhouse.count(), 0);
      await measure('both');
      const [arrival, description, waiting] = await caught.locator('button, p').evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().toJSON()));
      assert.ok(description.top - arrival.bottom > waiting.top - description.bottom);
      if (long) {
        await press(caught.locator('[data-dossier-arrival]'));
        await center(second).waitFor();
        await press(center(second).locator('button[data-center-put-away]'));
        await caught.getByText('2 questions still wait for you.').waitFor();
        await wheelhouse.waitFor();
        await measure('passed');
      }
      await press(caught.getByRole('button', { name: firstTitle }));
      await center(first).waitFor();
      assert.deepEqual(errors, []);
    } catch (error) {
      await shot('failed');
      console.error(topic, await caught.allTextContents(), errors);
      throw error;
    } finally { await page.close(); }
  }
  for (const sample of layouts) console.log(JSON.stringify(sample));
  for (const sample of layouts) {
    const { left, right, rail, page, viewport, width, buttons, phase } = sample;
    const detail = JSON.stringify(sample);
    assert.equal(viewport, width, detail);
    assert.ok(page <= viewport, detail);
    if (width > 390) assert.ok(rail > 0, detail);
    assert.equal(buttons.length, ['both', 'passed'].includes(phase) ? 2 : 1, detail);
    for (const button of buttons) {
      assert.ok(button.height >= 44 && button.left > left && button.right < right, detail);
      assert.ok(button.left >= 0 && button.right < (rail ?? viewport), detail);
      assert.ok(button.scroll <= button.client + 1 && button.inside, detail);
      if (sample.long && phase !== 'dock') assert.ok(button.lines > 1 && button.aligned, detail);
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
