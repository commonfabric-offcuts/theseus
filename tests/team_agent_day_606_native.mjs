import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only] = process.argv.slice(2);
const cases = [390, 1280].flatMap(width => ['light', 'dark'].flatMap(theme =>
  ['quiet', 'vivid'].map(strength => ({ width, theme, strength }))));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const report = [];
try {
  for (const { width, theme, strength } of cases) {
    const id = `${width}-${theme}-${strength}`;
    if (only && !id.includes(only)) continue;
    const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme: theme, hasTouch: width === 390 });
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--long-agent']);
    const fixture = fixtureControl(child);
    try {
      if (strength === 'vivid') await context.addInitScript(() => localStorage.setItem('theseus-agent-colors', 'vivid'));
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const errors = [], reads = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view') {
          const query = request.postDataJSON();
          reads.push(query.view ?? query.name);
        }
      });
      const press = locator => width === 390 ? locator.tap() : locator.click();
      const { origin } = await fixture.control({ method: 'ready' });
      const { root, working, distant, distant_ask } = await fixture.control({ method: 'agent-day' });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await press(page.locator('#topic-team-link'));
      const agent = page.locator('[data-team-actor="agent-a"]');
      await press(agent.getByRole('button', { name: 'Agent view ›', exact: true }));
      const day = page.locator('[data-agent-view="agent-a"]');
      const waiting = day.locator(`[data-dossier="${root}"]`);
      const work = day.locator(`[data-dossier="${working}"]`);
      await waiting.getByText('Ready for the next check?', { exact: true }).first().waitFor();
      await work.getByText('Preparing the next comparison.', { exact: true }).first().waitFor();
      await day.getByText('Two weeks', { exact: true }).waitFor();
      await day.locator('.agent-output-grid .file-tile').first().waitFor();
      await day.getByRole('button', { name: '1 Build item', exact: true }).waitFor();
      await day.locator('.agent-day-waits').getByRole('link', { name: 'Check the fixture' }).waitFor();
      assert.equal(await day.locator('h2.agent-day-pill').textContent(), 'smarter-agent');
      assert.match(await day.locator('.agent-day-turn').textContent(), /In a turn now/);
      assert.equal(await page.locator('#messages').isVisible(), false);
      assert.ok(await waiting.evaluate(node => node.contains(document.activeElement)), 'the attention entry focuses its first dossier');
      const layout = await day.evaluate(node => {
        const columns = node.querySelector('.agent-day-columns');
        const pill = node.querySelector('.agent-day-pill'), headerPill = document.querySelector('[data-topic-team="agent-a"]').closest('.person-pill');
        const outputs = node.querySelector('.agent-card-outputs'), tiles = outputs.querySelector('.agent-output-grid');
        const queue = node.querySelector('.agent-day-now');
        const range = document.createRange();
        range.selectNodeContents(pill);
        return { overflow: document.documentElement.scrollWidth > innerWidth + 1,
          columns: getComputedStyle(columns).gridTemplateColumns.split(' ').length,
          pillColor: getComputedStyle(pill).backgroundColor,
          headerColor: getComputedStyle(headerPill).backgroundColor,
          pillHeight: pill.offsetHeight,
          pillPadding: pill.offsetWidth - range.getBoundingClientRect().width,
          tileHeight: tiles.getBoundingClientRect().height,
          outputsHeight: outputs.getBoundingClientRect().height,
          queueFont: parseFloat(getComputedStyle(queue).fontSize),
          outgoingFont: parseFloat(getComputedStyle(node.querySelector('.agent-day-waits li a')).fontSize),
          unused: innerWidth - node.closest('#main').getBoundingClientRect().right,
          rightRail: getComputedStyle(document.querySelector('#things')).display,
          strength: document.documentElement.dataset.agentColors ?? '' };
      });
      assert.equal(layout.overflow, false, id);
      assert.equal(layout.columns, 1, id);
      assert.equal(layout.pillColor, layout.headerColor, id);
      assert.equal(layout.pillHeight, 32, id);
      assert.ok(layout.pillPadding < 30, `the pill fits its name (${layout.pillPadding}px extra)`);
      assert.ok(layout.tileHeight < 112 && layout.outputsHeight < 175, `outputs fit the known single tile (${layout.outputsHeight}px)`);
      assert.ok(layout.queueFont < 16, `the Now text uses body sizing (${layout.queueFont}px)`);
      assert.equal(layout.outgoingFont, layout.queueFont, 'Waiting on others and Now use the same size');
      if (width === 1280) {
        assert.ok(layout.unused > 200, `the right rail keeps its space (${layout.unused}px)`);
        assert.notEqual(layout.rightRail, 'none');
      }
      assert.equal(layout.strength, strength === 'vivid' ? 'vivid' : '');
      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({ path: join(output, `${id}-view.png`), fullPage: true });

      const gear = day.getByRole('button', { name: 'Agent setup', exact: true });
      await press(gear);
      const side = day.locator('.agent-day-setup');
      const color = side.getByRole('button', { name: 'blue', exact: true });
      await color.waitFor();
      const setup = await side.locator('.team-inline-setup').boundingBox(), colorBox = await color.boundingBox();
      assert.ok(setup.height > 0 && setup.y + setup.height >= colorBox.y + colorBox.height, 'Setup shows its actions at once');
      assert.equal(await day.locator('.agent-day-activity').isVisible(), false);
      await page.screenshot({ path: join(output, `${id}-setup.png`), fullPage: true });
      if (await color.getAttribute('aria-pressed') !== 'true') {
        const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'color.set');
        await press(color);
        assert.equal((await (await saved).json()).status, 'committed');
      }
      await press(side.getByRole('button', { name: 'Done', exact: true }));
      await day.locator('.agent-day-activity').waitFor();
      assert.equal(await gear.evaluate(node => node === document.activeElement), true);

      if (strength === 'quiet') {
        await press(waiting.getByRole('button', { name: 'Other…', exact: true }));
        const reader = page.locator('#reader');
        await reader.waitFor();
        assert.equal(await day.isVisible(), true);
        await page.keyboard.press('Escape');
        await reader.waitFor({ state: 'hidden' });
        await press(day.locator(`[data-dossier="${distant}"]`).getByRole('button', { name: 'Reply', exact: true }));
        await reader.waitFor();
        await reader.locator('#writing-body').fill('Checked the other topic.');
        await press(reader.locator('#send-reply'));
        const confirm = page.locator('#reply-target-confirm');
        await confirm.getByText('Other coordination', { exact: false }).first().waitFor();
        const posted = page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'message.send');
        await press(confirm.getByRole('button', { name: 'Send reply', exact: true }));
        const receipt = await (await posted).json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        const afterReply = await fixture.control({ method: 'agent-day-messages' });
        assert.deepEqual(afterReply.filter(record => record.body === 'Checked the other topic.'),
          [{ body: 'Checked the other topic.', to: ['agent-a'], reply_to: distant_ask, topic: 't-agent-other' }]);
        await page.keyboard.press('Escape');
        await reader.waitFor({ state: 'hidden' });

        const message = day.getByRole('textbox', { name: 'Message smarter-agent', exact: true });
        const send = day.getByRole('button', { name: /^(Send|Tell)/ });
        const words = '@agent-b Start the next dossier for both agents.';
        await message.fill(words);
        await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
        await day.waitFor({ state: 'detached' });
        await press(agent.getByRole('button', { name: 'Agent view ›', exact: true }));
        await message.waitFor();
        assert.equal(await message.inputValue(), words);
        const sent = page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'message.send');
        if (width === 390) await press(send);
        else await message.press('Meta+Enter');
        const sendReceipt = await (await sent).json();
        assert.equal(sendReceipt.status, 'committed', JSON.stringify(sendReceipt));
        await day.getByText('The reply comes back in that dossier.', { exact: false }).waitFor();
        const records = await fixture.control({ method: 'agent-day-messages' });
        assert.deepEqual(records.filter(record => record.body === words),
                         [{ body: words, to: ['agent-a', 'agent-b'], reply_to: null, topic: 't1' }]);
      }
      await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
      await day.waitFor({ state: 'detached' });
      assert.equal(await agent.isVisible(), true);
      await press(page.getByRole('tab', { name: 'Feed', exact: true }));
      await page.locator('#messages').waitFor();
      assert.deepEqual(errors, []);
      report.push({ id, layout, reads });
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, `${id}-failure.png`), fullPage: true }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally {
  await browser.close();
}
await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
