// Run the same driver from either checkout. Only the loopback fixture supplies messages.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out, side] = process.argv.slice(2);
assert(['chromium', 'webkit'].includes(engine) && ['base', 'head'].includes(side));
await mkdir(out, { recursive: true });
const core = process.env.AIM_PLAYWRIGHT_CORE;
const pw = await import((await stat(core)).isDirectory() ? join(core, 'index.mjs') : core);
const build = pencilBuild(['reply-stacks.mjs', 'dossier-fill.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, side, cases: [] };
let browser;

async function seed({ actor, agent }, count) {
  const topic = 't-' + String(count).padStart(32, '0');
  const [created] = await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Orchard plan ' + count, participants: [agent] }] });
  assert.equal(created.status, 'committed');
  async function post(index, body, fields) {
    const receipt = await control({ method: 'agent_message', topic_id: topic, operation_id: topic + '-' + index,
      whole_topic: true, body, ...fields });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  }
  const root = created.result.message_id;
  const plain = count === 25 ? await post(0, 'First note to everyone.', {
    sender: agent, post_args: { reply_to: root, reply_without_quote: 'This concerns the whole plan.' },
  }) : null;
  const ids = [];
  for (let i = 1; i <= count + 2; i++) {
    ids.push(await post(i, i <= count ? 'Note for you ' + i : 'Orchard update ' + i,
      { sender: agent, read: i === count + 2,
        post_args: { reply_to: root, reply_without_quote: 'This note concerns the whole plan.',
          ...(i <= count ? { addressees: [actor], intent: 'tell' } : {}) } }));
  }
  return { root, topic, plain, addressed: ids.slice(0, count), newest: ids.at(-1) };
}

async function check(origin, { root, topic, plain, addressed, newest }, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone,
    isMobile: phone && engine === 'chromium', reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  const record = { topic, width, reads: [], commands: [], sightings: [], errors: [], steps: [], timing: [] };
  report.cases.push(record);
  page.on('pageerror', error => record.errors.push(error.message));
  const pending = new Set();
  for (const event of ['requestfinished', 'requestfailed']) page.on(event, request => pending.delete(request));
  page.on('request', request => {
    if (/\/api\/(?:command|view)$/.test(request.url())) pending.add(request);
    if (request.url().endsWith('/api/command')) {
      const { kind, args } = request.postDataJSON();
      record.commands.push(kind);
      // Both builds report visible cards as seen. No sighting can cover
      // an address which is still waiting behind the paging control.
      if (kind === 'topic.read_through') record.sightings.push(
        Object.keys(args.seen_revisions).map(id => addressed.indexOf(id) + 1).filter(Boolean));
      if (kind === 'performance.record') for (const row of args.records) {
        if (row.kind === 'topic_open' && row.topic_id === topic) record.timing.push({
          cards: row.messages, cardAfterReads: row.first_card_ms - row.burst_ms,
          readyAfterReads: row.ready_ms - row.burst_ms, opening: row.opening,
        });
      }
    }
    if (request.url().endsWith('/api/view')) {
      const { name, args } = request.postDataJSON();
      if (name === 'topic_messages' && args.dossier_id === root) record.reads.push(args.cursor);
    }
  });
  const section = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
  const inspect = async label => {
    const step = await section.evaluate((node, ids) => {
      const cards = [...node.querySelectorAll('.message-card[data-id]')].filter(el => el.getClientRects().length);
      const whole = cards.filter(el => ids.includes(el.dataset.id) && el.dataset.folded !== 'true')
        .map(el => ids.indexOf(el.dataset.id) + 1);
      const counts = [...node.querySelectorAll('button.stack-earlier')].filter(el => el.getClientRects().length)
        .flatMap(el => [...el.innerText.matchAll(/(\d+) to you/g)].map(m => Number(m[1])));
      return { whole, counts };
    }, addressed);
    record.steps.push({ label, ...step });
    const missing = addressed.length - step.whole.length;
    assert.deepEqual(step.whole, addressed.slice(missing).map((_, n) => missing + n + 1));
    assert.deepEqual(step.counts, side === 'head' && missing ? [missing] : []);
    return missing;
  };
  try {
    const expected = side === 'base' ? addressed.length : Math.max(0, addressed.length - 29);
    for (let pass = 0; pass < 3; pass++) {
      const timing = page.waitForRequest(request => {
        if (!request.url().endsWith('/api/command')) return false;
        const { kind, args } = request.postDataJSON();
        return kind === 'performance.record' && args.records.some(row => row.kind === 'topic_open' && row.topic_id === topic);
      }).catch(() => null);
      if (pass) {
        // Wait for the receipt and any follow-up views before navigating
        // away. Otherwise WebKit reports their cancellation as a page error.
        await page.waitForFunction(() => document.readyState === 'complete');
        for (let n = 0; n < 80 && pending.size; n++) await page.waitForTimeout(50);
        assert.equal(pending.size, 0);
        await page.reload();
      } else await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await section.waitFor();
      report.served ??= await verifyPencilBuild(page, build);
      assert.equal(await inspect('open-' + pass), expected);
      assert.ok(await timing, 'the served page reported its opening times');
      assert.ok(record.sightings.flat().every(index => index > expected));
    }
    const shoot = label => page.screenshot({ path: join(out, topic + '-' + width + '-' + label + '.png') });
    await shoot('reload');
    if (side === 'head' && plain) {
      const earlier = section.locator('button.stack-earlier:visible').first();
      if (phone) await earlier.tap();
      else await earlier.click();
      await section.locator('.message-card[data-id="' + plain + '"]:visible').waitFor();
      assert.equal(record.reads.length, 3, 'one press crossed two pages without a count');
      assert.equal(await inspect('plain-reply'), 0);
      await shoot('plain');
    }
    if (side === 'head' && expected) {
      let missing = expected;
      for (let i = 0; missing && i < 5; i++) {
        const more = section.locator('button.stack-earlier:visible').filter({ hasText: /\d+ to you/ });
        assert.equal(await more.count(), 1);
        const read = page.waitForResponse(r => r.url().endsWith('/api/view') &&
          r.request().postDataJSON().args?.dossier_id === root);
        if (phone) await more.tap();
        else await more.click();
        const response = await read;
        assert.equal(response.status(), 200);
        // A single press may read several duplicate pages before painting.
        await section.locator('.message-card[data-id="' + addressed[missing - 1] + '"]:visible').waitFor();
        const remaining = await inspect('page-' + i);
        assert.ok(remaining < missing, 'one press gets past a fully overlapping page');
        missing = remaining;
      }
      assert.equal(missing, 0);
      assert.equal(new Set(record.reads).size, record.reads.length);
      await shoot('loaded');
    }
    if (!phone) {
      const toggle = section.locator('.stack-toggle').first();
      await toggle.hover();
      await page.waitForFunction(() => document.activeElement?.matches('.stack-toggle'));
      await page.keyboard.press('Enter');
      await page.locator('#reply-' + newest + '-writing-body:focus').waitFor();
      record.returnToNewest = true;
    }
    assert.ok(!record.commands.includes('message.fold'));
    assert.deepEqual(record.errors, []);
  } catch (error) {
    await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await page.close(); }
}

try {
  const setup = await control({ method: 'ready' });
  assert.equal(new URL(setup.origin).hostname, '127.0.0.1');
  browser = await pw[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const count of [4, 43, 25]) {
    const scene = await seed(setup, count);
    for (const width of [390, 1280]) await check(setup.origin, scene, width);
  }
  report.passed = true;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.exit = await exit;
  await writeFile(join(out, 'reload.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(report.exit, { code: 0, signal: null }, errors());
}
