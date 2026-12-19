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
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, topic = `trail-${look}-${width}`;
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
    try {
      await page.goto(origin + '/?topic=' + topic);
      await caught.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
      await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.deepEqual(await caught.locator(':scope > *').allTextContents(), ['You’re all caught up']);
      await shot('quiet');
      const first = await ask('Which trail opens first?');
      await press(caught.locator('[data-dossier-arrival]'));
      await center(first).waitFor();
      await press(center(first).locator('button[data-center-put-away]'));
      await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
      const line = 'One question still waits for you.';
      const labels = () => caught.locator(':scope > *').allTextContents();
      assert.deepEqual(await labels(), ['Nothing else is new', line, 'Which trail opens first?']);
      await shot('waiting');
      await ask('Which ridge should we visit?');
      await caught.getByRole('button', { name: 'Which ridge should we visit?' }).waitFor();
      await shot('both');
      assert.deepEqual(await labels(), ['Something new', 'Which ridge should we visit?', line, 'Which trail opens first?']);
      const [arrival, description, waiting] = await caught.locator('button, p').evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().toJSON()));
      assert.ok(description.top - arrival.bottom > waiting.top - description.bottom);
      for (const button of [arrival, waiting]) {
        assert.ok(button.height >= 44 && button.left >= 0 && button.right <= width);
      }
      await press(caught.getByRole('button', { name: 'Which trail opens first?' }));
      await center(first).waitFor();
      assert.deepEqual(errors, []);
      console.log(topic, 'passed');
    } catch (error) {
      await shot('failed');
      console.error(topic, await caught.allTextContents(), errors);
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
