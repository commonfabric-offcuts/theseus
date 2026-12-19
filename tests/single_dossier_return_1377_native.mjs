import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', ...only] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['single-dossier.mjs']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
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
  for (const width of [1440, 390]) for (const action of ['archive', 'trash']) {
    const topic = action + '-' + width, away = 'other-' + topic, phone = width === 390;
    if (only.length && !only.includes(topic)) continue;
    const [created, other] = await control({ method: 'navigation_topics', topics: [
      { id: topic, title: 'Trail plans', participants: [agent] }, { id: away, title: 'Equipment' },
    ] });
    assert.equal(created.status, 'committed');
    assert.equal(other.status, 'committed');
    const ask = async (text, read = true) => {
      const sent = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
        topic_id: topic, sender: agent, body: text, whole_topic: true, read,
        post_args: { intent: 'ask', addressees: [actor], divergence_reason: 'Separate trail decision.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [
            { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null },
          ] } } });
      assert.equal(sent.status, 'committed', JSON.stringify(sent));
      return sent.result;
    };
    const next = await ask('Which route should the afternoon group take?');
    const { message_id: root, seq } = await ask('Which route should the morning group take?', false);
    const context = await browser.newContext({ viewport: { width, height: 890 }, reducedMotion: 'reduce',
      hasTouch: phone, isMobile: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const row = { topic, root, next: next.message_id, errors: [], checks: [] };
    results.push(row);
    // WebKit reports fetch errors when a navigation cancels the departing
    // document's reads. Check the cancellation at the network boundary too.
    let departure = null;
    page.on('pageerror', error => {
      if (departure && engine === 'webkit' &&
          error.stack?.startsWith('Fetch API cannot load ' + origin + '/api/view due to access control checks.'))
        departure.errors++;
      else row.errors.push(error.message);
    });
    page.on('requestfailed', request => {
      if (departure && request.url() === origin + '/api/view' && request.failure()?.errorText === 'cancelled')
        departure.cancelled.push(request.postDataJSON().name);
    });
    const navigate = async action => {
      departure = { errors: 0, cancelled: [] };
      await action();
      if (departure.errors) {
        assert.ok(departure.cancelled.length, 'a departing view read must have been cancelled');
        (row.departures ??= []).push(departure);
      }
      departure = null;
    };
    await page.addInitScript(({ key, root, phone }) => {
      localStorage.setItem('theseus-look', phone ? 'paper' : 'black');
      // A prior visit saved the center before another device put it away.
      if (performance.getEntriesByType('navigation')[0]?.type === 'reload')
        sessionStorage.setItem(key, JSON.stringify({ root, id: root, offset: 100, cardTop: 160 }));
      window.centers = [];
      new MutationObserver(() => {
        const id = document.querySelector('#messages [data-center-dossier]')?.dataset.dossier;
        if (id && id !== window.centers.at(-1)) window.centers.push(id);
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-center-dossier'] });
    }, { key: JSON.stringify(['theseus.topicPlace', instance_id, actor, topic]), root, phone });
    const center = id => page.locator('#messages [data-center-dossier][data-dossier="' + id + '"]:visible');
    const press = button => phone ? button.tap() : button.click();
    const visit = async id => {
      if (phone) await press(page.locator('#rail-open'));
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
      await press(page.locator('#outline a[data-topic-id="' + id + '"]:visible').first());
      await page.waitForURL(url => url.searchParams.get('topic') === id);
    };
    const shot = phase => page.screenshot({ path: join(out, topic + '-' + phase + '.png'), animations: 'disabled' });
    const check = async phase => {
      row.phase = phase;
      await center(next.message_id).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const centers = await page.evaluate(() => window.centers);
      assert.ok(!centers.includes(root), 'retired dossier centered on ' + phase + ': ' + centers);
      assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 1);
      row.checks.push({ phase, centers });
      await shot(phase);
    };
    try {
      row.phase = 'initial';
      const url = origin + '/?topic=' + topic;
      const prefetched = await api.view('topic_opening', { topic_id: topic });
      assert.equal(prefetched.feed.oldest_unread?.id, root);
      await page.goto(url);
      await center(root).waitFor();
      await verifyPencilBuild(page, build);
      row.phase = 'leave';
      await visit(away);
      await page.locator('.one-dossier-caught-up').waitFor();
      await page.evaluate(() => { window.centers = []; });
      const archived = action === 'archive';
      const dismiss = async (message_id, through) => {
        const saved = await api.command({ v: 1, instance_id, kind: archived ? 'stack.aside' : 'stack.trash',
          operation_id: crypto.randomUUID(), target: { message_id },
          expected: { authority: { authority_id, authority_epoch }, [archived ? 'aside_revision' : 'trash_revision']: 0 },
          args: archived ? { through, clear_new: true, ...(message_id === next.message_id && { keep: true }) } : { trashed: true } });
        assert.equal(saved.status, 'committed', JSON.stringify(saved));
      };
      await dismiss(root, seq);
      await visit(topic);
      await check('return');
      await navigate(() => page.reload());
      await check('reload');
      const staleOpening = route => {
        const query = route.request().postDataJSON();
        if (query.name !== 'topic_opening' || query.args.topic_id !== topic) return route.continue();
        row.prefetched = true;
        return route.fulfill({ json: prefetched });
      };
      await page.route('**/api/view', staleOpening);
      await navigate(() => page.goto(url));
      await check('prefetch');
      assert.ok(row.prefetched);
      row.prefetched = false;
      await navigate(() => page.goto(url + '&at=latest'));
      await check('latest');
      assert.ok(row.prefetched);
      row.prefetched = false;
      await navigate(() => page.goto(url + '&at=unread'));
      await check('unread');
      await page.unroute('**/api/view', staleOpening);
      assert.ok(row.prefetched);
      await navigate(() => page.goto(url));
      await center(next.message_id).waitFor();
      await visit(away);
      await page.locator('.one-dossier-caught-up').waitFor();
      await navigate(() => page.goBack());
      await check('history');
      await navigate(() => page.goto(url + '&message=' + root + '&land=dossier'));
      await check('link');
      row.phase = 'reread';
      // Add a second eligible question after the link has landed. Wait for
      // the other client's post to reach the open list before retiring this one.
      let last;
      const refreshed = page.waitForResponse(async response => {
        if (!response.url().endsWith('/api/view') || response.request().postDataJSON().name !== 'topic_open_dossiers')
          return false;
        return (await response.json()).items.some(item => item.root_id === last?.message_id);
      });
      last = await ask('Which route should the evening group take?');
      await refreshed;
      await center(next.message_id).waitFor();
      await dismiss(next.message_id, next.seq);
      await center(last.message_id).waitFor();
      await shot('reread');
      row.checks.push({ phase: 'reread', centers: await page.evaluate(() => window.centers) });
      await dismiss(last.message_id, last.seq);
      row.phase = 'last';
      const caught = page.getByRole('heading', { name: 'You’re all caught up' });
      await caught.waitFor();
      assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 0);
      await shot('last');
      row.phase = 'caught-up';
      await navigate(() => page.reload());
      await caught.waitFor();
      assert.deepEqual(await page.evaluate(() => window.centers), []);
      await shot('caught-up');
      assert.deepEqual(row.errors, []);
      row.phase = 'passed';
      console.log(topic, 'passed');
    } catch (error) {
      await shot('failed');
      console.error(row.phase, await page.evaluate(() => window.centers), row.errors);
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
}
