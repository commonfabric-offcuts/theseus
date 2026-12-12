import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [evidence] = process.argv.slice(2);
await mkdir(evidence, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [1280, 390]) {
    const topic = `closed-rows-${width}`;
    const unread = new Set([3, 5, 7, 9]);
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Closed dossier rows' }] });
    const ids = [];
    async function message(n, sender, parent) {
      const receipt = await control({ method: 'agent_message', operation_id: `${topic}-message-${n}`,
        topic_id: topic, sender, join: n === 3, body: n ? `Reply ${n}` : 'Dossier opening',
        ...(sender === agent ? { addressees: [actor] } : {}),
        ...(parent ? { reply_to: parent, reply_without_quote: 'A reply for the folded dossier.' } :
          { source: 'topic', divergence_reason: 'An independent folded dossier.' }) });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    }
    ids.push(await message(0, actor));
    for (let n = 1; n <= 11; n++) {
      const fresh = unread.has(n);
      ids.push(await message(n, fresh ? agent : actor, ids[0]));
    }
    for (const n of [...unread, 11]) {
      const receipt = await control({ method: 'stack_act', sender: actor, kind: 'message.fold', message_id: ids[n],
        args: { folded: true }, operation_id: `${topic}-fold-${n}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    }

    const star = await control({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: ids[11],
      args: { starred: true }, operation_id: `${topic}-star` });
    assert.equal(star.status, 'committed', JSON.stringify(star));

    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390 });
    let allowReads;
    const readsAllowed = new Promise(resolve => { allowReads = resolve; });
    try {
      // Hold the first read receipts while checking the folded layout.
      await context.route('**/api/command', async route => {
        if (route.request().postDataJSON()?.kind === 'topic.read_through') await readsAllowed;
        try { await route.continue(); }
        catch (error) { if (context.pages().length) throw error; }
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${origin}/?topic=${topic}`);
      await page.locator('body[data-ready=true]').waitFor();
      const section = page.locator(`#messages .reply-stack[data-stack="${ids[0]}"]`);
      const toggle = section.locator('.stack-toggle');
      const disclosure = section.locator('.stack-unread-disclosure');
      const rows = () => section.locator('.stack-replies > [data-id]:visible').evaluateAll(nodes => nodes.map(node => node.dataset.id));
      const matchRows = async expected => {
        const until = Date.now() + 7500;
        let actual = await rows();
        while (JSON.stringify(actual) !== JSON.stringify(expected) && Date.now() < until) {
          await page.waitForTimeout(50);
          actual = await rows();
        }
        assert.deepEqual(actual, expected);
      };
      if (await toggle.getAttribute('data-state') === 'open') await toggle.click();
      assert.equal(await toggle.getAttribute('data-state'), 'folded');
      // Allow the first paint to restore the canonical root and page its one
      // older reply. Measure the explicit re-collapse once that work settles.
      await page.locator('html[data-rails-reading]').waitFor({ state: 'detached' });
      await toggle.click();
      assert.equal(await toggle.getAttribute('data-state'), 'open');
      await toggle.click();
      assert.equal(await toggle.getAttribute('data-state'), 'folded');
      const previous = [3, 5, 7, 9, 11].map(n => ids[n]);
      try { await matchRows(previous); } catch (error) {
        console.error({ width, expected: previous.map(id => ids.indexOf(id)), actual: (await rows()).map(id => ids.indexOf(id)) });
        throw error;
      }
      assert.equal(await disclosure.count(), 0);
      await section.locator('.stack-new-action').filter({ hasText: /4 (new|for you)/ }).waitFor();
      await page.screenshot({ path: `${evidence}/${width}-new.png` });
      const readingReceipt = id => page.waitForResponse(response => {
        const request = response.request();
        if (!request.url().endsWith('/api/command')) return false;
        const command = request.postDataJSON();
        return command?.kind === 'topic.read_through' && command.args.seen_revisions?.[id] === 1;
      });
      const read = new Map([...unread].map(n => [n, readingReceipt(ids[n])]));
      allowReads();
      await page.bringToFront();
      for (const n of unread) {
        const card = section.locator(`.message-card[data-id="${ids[n]}"]`);
        assert.notEqual(await card.getAttribute('data-folded'), 'true', 'new cards show whole even when individually folded');
        await card.scrollIntoViewIfNeeded();
        assert.equal((await (await read.get(n)).json()).status, 'committed');
      }
      await section.locator('.stack-new-action').waitFor({ state: 'detached' });
      await matchRows(previous);
      const arrival = await message(12, agent, ids[0]);
      await section.locator(`.message-card[data-id="${arrival}"]`).waitFor();
      const shown = await rows();
      for (const n of unread) {
        assert.ok(shown.includes(ids[n]), 'another arrival leaves every reply read during this visit visible');
        const card = section.locator(`.message-card[data-id="${ids[n]}"]`);
        assert.notEqual(await card.getAttribute('data-folded'), 'true', 'retained replies stay whole during another arrival');
      }
      assert.equal(await toggle.getAttribute('data-state'), 'folded');
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await matchRows([ids[11], arrival]);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ width, shownWhileNew: previous.length, afterReload: (await rows()).length }));
      await page.screenshot({ path: `${evidence}/${width}.png` });
    } finally {
      allowReads();
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
