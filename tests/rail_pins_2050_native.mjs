import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const results = [];
let browser;
try {
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['paper', 'black']) {
    const phone = width === 390, label = [engine, width, look].join('-');
    const report = { label, errors: [], visits: [] };
    results.push(report);
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    try {
      const { origin, instance_id, actor, agent, token } = await control({ method: 'ready' });
      const view = (name, args = {}) => control({ method: 'agent_view', actor, name, args });
      const { authority: { authority_id, authority_epoch } } = await view('capabilities');
      let seq = 0;
      const topics = ['trail', 'harbor', 'garden'];
      const created = await control({ method: 'navigation_topics', topics: topics.map((id, i) =>
        ({ id, title: ['Field notes', 'Harbor walks', 'Orchard plans'][i], participants: [agent] })) });
      for (const receipt of created) assert.equal(receipt.status, 'committed');
      const post = async (topic_id, body, reply_to, sender = agent) => {
        const result = await control({ method: 'agent_message', operation_id: 'post-' + ++seq, sender, topic_id,
          body, source: 'topic', ...(sender === agent ? { addressees: [actor] } : {}),
          ...(reply_to ? { reply_to, ...(sender === agent ? { reply_without_quote: 'Fixture trail update.' } : {}) }
            : { divergence_reason: 'Independent trail record.' }) });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      };
      const pin = async (topic_id, message_id, kind) => {
        const response = await context.request.post(origin + '/api/command', {
          headers: { Authorization: 'Bearer ' + token, Origin: origin },
          data: { v: 1, operation_id: 'pin-' + ++seq, instance_id, kind: 'topic_pin.set',
            target: { topic_id, message_id }, args: { kind, pinned: true },
            expected: { authority: { authority_id, authority_epoch } } },
        });
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      };
      await post('trail', 'The west gate opens at nine.');
      await post('trail', 'The high path is clear.');
      const root = created[1].result.message_id, orchard = created[2].result.message_id;
      const named = await control({ method: 'stack_act', sender: actor, operation_id: 'name-harbor',
        kind: 'stack.name', message_id: root, args: { name: 'Harbor route' } });
      assert.equal(named.status, 'committed', JSON.stringify(named));
      const message = await post('garden', 'Meet by the plum trees.', orchard);
      const first = await post('harbor', 'Take the east path.', root);
      for (let n = 0; n < 32; n++) await post('harbor', 'Route note ' + n, first);
      const recent = await view('topic_messages', { topic_id: 'harbor', direction: 'before', limit: 30 });
      assert.equal(recent.items.length, 30);
      assert.ok(!recent.items.some(row => row.id === first));
      report.firstUnreadOutsideRecentPage = true;
      for (const body of ['Footbridge', 'Hill path', 'Wildflowers', 'Bird count', 'Picnic stops', 'Tide times', 'Trail map'])
        await pin('garden', await post('garden', body, orchard, 'person'), 'message');
      await pin('harbor', root, 'dossier');
      await pin('garden', message, 'message');
      const press = button => phone ? button.tap() : button.click();
      const dock = page.locator('#things .things-sec[data-key=dossiers]');
      const section = dock.locator('.rail-pins'), buttons = section.locator('li button');
      const open = async () => {
        await page.goto(origin + '/?topic=trail');
        await page.locator('body[data-ready=true]').waitFor();
        if (phone) await page.locator('#things-open').tap();
        await dock.waitFor();
        if (!await dock.evaluate(el => el.open)) await press(dock.locator('.things-disclosure'));
        await dock.locator('[data-open-notices]').waitFor();
        await section.getByRole('button', { name: 'Show all 9' }).waitFor();
      };
      for (let visit = 0; visit < 2; visit++) {
        await open();
        assert.equal(await page.evaluate(() => document.documentElement.dataset.look), look);
        assert.equal(await buttons.count(), 8);
        assert.ok(await section.evaluate(node =>
          Boolean(node.compareDocumentPosition(node.parentElement.querySelector('[data-open-notices]')) & Node.DOCUMENT_POSITION_FOLLOWING)));
        assert.match(await buttons.first().getAttribute('aria-label'), /Meet by the plum trees/);
        assert.match(await buttons.nth(1).getAttribute('aria-label'), /Harbor route.*Harbor walks/);
        const ids = () => buttons.evaluateAll(rows => rows.map(row => JSON.parse(row.dataset.railPin)[2]));
        const before = await ids();
        assert.deepEqual(before.slice(0, 2), [message, root]);
        const more = section.locator('.rail-pins-more');
        await press(more);
        await buttons.nth(8).waitFor();
        assert.equal(await buttons.count(), 9);
        await press(more);
        await section.getByText('Show all 9').waitFor();
        await post('harbor', 'Trip update ' + visit, first);
        const expected = (await view('rail_pins')).items[1];
        await page.waitForFunction(n => document.querySelectorAll('#things .rail-pins li button')[1]
          ?.getAttribute('aria-label').includes(n + ' new'), expected.unread);
        assert.deepEqual(await ids(), before);
        if (!visit) {
          await buttons.first().scrollIntoViewIfNeeded();
          await page.screenshot({ path: out + '/' + label + '.png' });
          assert.equal(expected.oldest_unread.id, first);
        }
        const target = expected.oldest_unread?.id ?? root;
        await press(buttons.nth(1));
        await page.waitForFunction(id => {
          const card = document.activeElement?.closest('.message-card');
          return new URL(location.href).searchParams.get('topic') === 'harbor' &&
            card?.dataset.id === id && card.getClientRects().length > 0;
        }, target);
        await open();
        await press(buttons.first());
        await page.waitForFunction(id => {
          const url = new URL(location.href);
          return url.searchParams.get('topic') === 'garden' && url.searchParams.get('message') === id &&
            document.body.dataset.ready === 'true';
        }, message);
        await page.getByText('Meet by the plum trees.', { exact: true }).filter({ visible: true }).first().waitFor();
        report.visits.push({ target, message });
      }
      assert.deepEqual(report.errors, []);
      report.passed = true;
    } catch (error) {
      report.failure = error.stack;
      await page.screenshot({ path: out + '/' + label + '-failure.png' }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      fixture.stdin.end();
      report.fixtureExit = await exit;
      assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
      assert.equal(errors(), '');
    }
  }
} finally {
  await browser?.close();
  await writeFile(out + '/results.json', JSON.stringify({ results, browser: browser?.version(),
    browserClosed: !browser?.isConnected() }, null, 2));
}
