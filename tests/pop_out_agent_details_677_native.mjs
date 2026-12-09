import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only = ''] = process.argv.slice(2);
const width = 1280;
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const details = new Set(['workspace_team_cards', 'workspace_team_card_outputs']);
await mkdir(output, { recursive: true });
const results = [];
try {
  for (const theme of ['light', 'dark']) for (const waiting of [false, true]) {
    const label = `${theme}-${waiting ? 'waiting' : 'working'}`;
    if (!label.includes(only)) continue;
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const fixture = fixtureControl(child);
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors = [], reads = [], requests = new Map();
      let releaseDetails, sawBothDetails;
      const held = new Promise(resolve => { releaseDetails = resolve; });
      const dispatched = new Promise(resolve => { sawBothDetails = resolve; });
      page.on('pageerror', error => errors.push(error.message));
      page.on('response', response => {
        const read = requests.get(response.request());
        if (!read) return;
        read.receipt = response.ok() ? Promise.resolve({ status: response.status() })
          : response.json().then(body => ({ status: response.status(), code: body.error?.code }),
            () => ({ status: response.status() }));
      });
      page.on('requestfailed', request => {
        const read = requests.get(request);
        if (read && !read.receipt) read.receipt = Promise.resolve({ interrupted: request.failure()?.errorText });
      });
      await page.route('**/api/view', async route => {
        const request = route.request();
        const { name, args } = request.postDataJSON();
        if (details.has(name)) {
          const read = { name, ids: args.actor_ids, priority: request.headers()['x-aim-read-class'] };
          reads.push(read);
          requests.set(request, read);
          if (new Set(reads.map(read => read.name)).size === details.size) sawBothDetails();
          await held;
        }
        await route.continue();
      });
      const { origin } = await fixture.control({ method: 'ready' });
      const id = await fixture.control({ method: 'name-pill-details', waiting });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const pop = async source => {
        await source.locator(':scope > .message-author').hover();
        await page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' }).click();
      };
      const source = page.locator(`.message-card[data-id="${id}"]`);
      await pop(source);
      const pill = page.locator('.message-window').locator(`.message-card[data-id="${id}"] .author-name`);
      const card = page.locator('[data-window-agent-card]');

      const start = Date.now();
      await pill.click();
      await card.getByRole('heading', { name: 'Builder', exact: true }).waitFor();
      const firstVisibleMs = Date.now() - start;
      try {
        await card.getByRole('button', { name: 'Agent view ›', exact: true }).waitFor();
        await card.getByText(/Working · since/).waitFor();
        const queue = card.locator('.window-agent-queue');
        const outputs = card.locator('.window-agent-outputs');
        await outputs.locator('[data-pending]').first().waitFor();
        await queue.waitFor();
        if (waiting) {
          await card.getByRole('heading', { name: 'For you · 1', exact: true }).waitFor();
          await card.getByRole('button', { name: /^Wait.*default/ }).waitFor();
        } else assert.equal(await card.getByRole('heading', { name: /For you/ }).count(), 0);
        let timeout;
        try {
          await Promise.race([dispatched, new Promise((_, reject) => {
            timeout = setTimeout(() => reject(Error('Both background details should start while held.')), 8000);
          })]);
        } finally { clearTimeout(timeout); }
        const coldReads = reads.map(({ name, ids, priority }) => ({ name, ids, priority }));
        assert.deepEqual(coldReads, [
          { name: 'workspace_team_cards', ids: ['agent-a'], priority: 'background' },
          { name: 'workspace_team_card_outputs', ids: ['agent-a'], priority: 'background' },
        ]);
        await page.waitForFunction(() => document.querySelector('[data-window-agent-card]').getBoundingClientRect().height > 0);
        await page.screenshot({ path: join(output, `${label}-pending.png`) });
        const before = await card.boundingBox();
        releaseDetails();
        await card.getByRole('link', { name: 'Prepare the next build', exact: true }).waitFor();
        await outputs.getByRole('link', { name: /Browser check/ }).waitFor();
        assert.equal(await outputs.getByRole('link').count(), 2);
        assert.ok((await outputs.getByRole('link').allTextContents()).every(title => !title.includes('Build notes')));
        assert.match(await queue.textContent(), /messages to handle.*Build item 230/);
        const after = await card.boundingBox();
        assert.deepEqual(after, before, 'detail rows do not move or resize the popover');
        const coldAttempts = reads.length;
        assert.ok(reads.every(read => read.priority === 'background' && read.ids.join() === 'agent-a'));
        const coldReceipts = await Promise.all(reads.map(async read => ({ name: read.name, ...await read.receipt })));
        if (coldAttempts > 2) {
          assert.ok(coldReceipts.some(receipt => receipt.code === 'SERVER_BUSY' || receipt.interrupted),
            `a repeated cold read has a refused or interrupted attempt: ${JSON.stringify(coldReceipts)}`);
        }
        assert.ok(after.x >= 0 && after.y >= 0 && after.x + after.width <= width && after.y + after.height <= 900);
        await page.screenshot({ path: join(output, `${label}-ready.png`) });
        if (waiting) {
          const recorded = page.waitForResponse(response => response.url().endsWith('/api/command') &&
            response.request().postDataJSON()?.kind === 'message.choose' && response.request().postDataJSON()?.target?.message_id === id);
          await card.getByRole('button', { name: /^Ship/ }).click();
          assert.equal((await (await recorded).json()).status, 'committed');
          await card.getByRole('status').filter({ hasText: '✓ Ship' }).waitFor();
        }
        await page.keyboard.press('Escape');
        await card.waitFor({ state: 'detached' });
        const priorReads = reads.length;
        await pill.click();
        await card.getByRole('link', { name: 'Prepare the next build', exact: true }).waitFor();
        await card.locator('.window-agent-outputs').getByRole('link', { name: /Browser check/ }).waitFor();
        if (!waiting) assert.equal(reads.length, priorReads, 'unchanged scope reuses loaded details');
        await card.getByRole('button', { name: 'Agent view ›', exact: true }).click();
        await page.locator('[data-agent-view="agent-a"]').waitFor();
        await card.waitFor({ state: 'detached' });
        if (label === 'dark-working') {
          const back = page.getByRole('button', { name: '‹ Feed', exact: true }).last();
          await back.click();
          await page.locator('#topic-team-link').click();
          const relay = page.locator('.topic-agents-list [data-team-actor=relay]');
          await relay.locator('.agent-output-body[aria-busy=false]').waitFor();
          const relayReads = () => reads.filter(read => read.ids.includes('relay'));
          const warmed = relayReads();
          assert.deepEqual(new Set(warmed.map(read => read.name)), details);
          await back.click();
          const message = page.locator('#messages .message-card').filter({ hasText: 'The Windows check is ready' }).last();
          await pop(message);
          const relayPill = page.locator('.message-window .message-card').filter({ hasText: 'The Windows check is ready' })
            .locator('.author-name').last();
          await relayPill.click();
          await card.getByRole('heading', { name: 'Relay', exact: true }).waitFor();
          await card.getByText('No recent outputs', { exact: true }).waitFor();
          assert.equal(relayReads().length, warmed.length, 'the Agents grid supplies both completed detail rows to the popover');
        }
        assert.deepEqual(errors, []);
        results.push({ theme, waiting, width, firstVisibleMs, before, after, coldReads, coldReceipts });
        console.log(`PASS ${label} · visible after ${firstVisibleMs} ms`);
      } finally {
        releaseDetails();
      }
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, `${label}-failure.png`) }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
  await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await browser.close();
}
