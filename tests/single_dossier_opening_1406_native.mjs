// Hold responses independently. The center can paint from the opening,
// but neither an empty list nor an empty summary may be inferred.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const engine = process.argv[2] ?? 'chromium';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['single-dossier.mjs', 'open-dossiers.mjs', 'one-dossier-workflow.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const preference = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(preference.status, 'committed');
  const [created] = await control({ method: 'navigation_topics', topics: [
    { id: 'trails', title: 'Trail plans', participants: [agent] }, { id: 'quiet', title: 'Equipment', participants: [agent] },
  ] });
  const root = created.result.message_id, text = 'Which trail should we open?';
  const ask = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
    topic_id: 'trails', sender: agent, body: text, whole_topic: true, read: true,
    post_args: { reply_to: root, reply_without_quote: 'Decide the whole trail plan.',
      intent: 'ask', addressees: [actor], ask_wait: { root_id: root, cover_revision: 0, questions: [
        { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null },
      ] } } });
  assert.equal(ask.status, 'committed');
  // Until the Dock arrives this post might be grouped with other Notices.
  const notice = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
    topic_id: 'quiet', sender: agent, body: 'The new maps are here.', whole_topic: true, read: true,
    post_args: { intent: 'tell', addressees: [actor], divergence_reason: 'A separate report.' } });
  assert.equal(notice.status, 'committed');
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    const original = window.fetch;
    const holds = new Map();
    const reads = ['topic_open_dossiers', 'topic_pulse'];
    if (location.search.includes('at=latest')) reads.push('marks');
    for (const name of reads) {
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      holds.set(name, { gate, release });
    }
    window.held = {};
    window.flashes = [];
    window.fetch = async function(input, init) {
      if (String(input).endsWith('/api/view')) {
        const { name } = JSON.parse(init.body);
        if (holds.has(name)) {
          window.held[name] = holds.get(name).release;
          await holds.get(name).gate;
        }
      }
      return original.apply(this, arguments);
    };
    new MutationObserver(() => {
      const list = document.querySelector('#messages');
      if (!window.listReleased && list?.querySelector('.one-dossier-caught-up, .wheelhouse'))
        window.flashes.push('premature caught up');
      if (!window.pulseReleased && list?.querySelector('.wh-empty')) window.flashes.push('premature empty');
    }).observe(document, { childList: true, subtree: true });
  });
  const releaseList = () => page.evaluate(() => { window.listReleased = true; window.held.topic_open_dossiers(); });
  // Test the empty landing before at=latest leaves a saved center in this tab.
  for (const address of ['trails', 'trails&message=' + ask.result.message_id + '&land=waiting', 'quiet', 'quiet&at=latest']) {
    await page.goto(origin + '/?topic=' + address);
    await page.waitForFunction(() => window.held?.topic_open_dossiers !== undefined);
    await verifyPencilBuild(page, build);
    assert.deepEqual(await page.evaluate(() => window.flashes), []);
    assert.equal(await page.evaluate(() => Boolean(window.held.topic_pulse)), false);
    if (address === 'quiet&at=latest') {
      await page.waitForFunction(() => Boolean(window.held.marks));
      await releaseList();
      await page.locator('#things [data-open-dossier="' + notice.result.message_id + '"]').waitFor();
      await page.locator('#messages .one-dossier-loading:visible').waitFor();
      assert.equal(await page.evaluate(() => Boolean(window.held.topic_pulse)), false);
      await page.evaluate(() => window.held.marks());
      await page.locator('#messages [data-center-dossier][data-dossier="' + notice.result.message_id + '"]').waitFor();
    } else if (address === 'quiet') {
      await page.locator('#messages .one-dossier-loading:visible').waitFor();
      await releaseList();
      await page.waitForFunction(() => window.held.topic_pulse !== undefined);
      await page.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
      await page.evaluate(() => { window.pulseReleased = true; window.held.topic_pulse(); });
      await page.locator('#messages .wh-empty:visible').waitFor();
    } else {
      const center = page.locator('#messages [data-center-dossier][data-dossier="' + root + '"]');
      await center.locator('.stack-head:not(.stack-tab-details):visible').waitFor();
      assert.ok((await center.innerText()).includes(text));
      await releaseList();
    }
    assert.deepEqual(await page.evaluate(() => window.flashes), []);
    console.log(engine, address, 'passed');
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
