import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const report = [];
for (const [engine, launcher] of [['chromium', chromium], ['webkit', webkit]]) {
  const cases = [390, 1280].flatMap(width => ['light', 'dark'].map(theme => ({ width, theme })))
    .filter(({width, theme}) => `${engine}-${width}-${theme}`.includes(filter));
  if (!cases.length) continue;
  const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const { width, theme } of cases) {
      const id = `${engine}-${width}-${theme}`;
      const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme: theme, hasTouch: width === 390 });
      const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
      const fixture = fixtureControl(child);
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const press = locator => width === 390 ? locator.tap() : locator.click();
        const { origin } = await fixture.control({ method: 'ready' });
        const sources = await fixture.control({ method: 'agent-card-waits' });
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await press(page.locator('#topic-team-link'));
        const grid = page.locator('.topic-agents-list .team-grid');
        const agent = grid.locator('[data-team-actor="agent-a"]');
        const block = agent.locator('.agent-card-waits');
        const order = () => grid.locator(':scope > [data-team-actor]').evaluateAll(nodes => nodes.map(node => node.dataset.teamActor));
        await block.getByText('When should this ship?', { exact: true }).waitFor();
        assert.deepEqual((await order()).slice(0, 2), ['agent-a', 'agent-b'], id);
        assert.match(await block.locator('h3').textContent(), /Waiting on you · 3/);
        await block.getByRole('button', { name: '+2 more ›', exact: true }).waitFor();
        await grid.locator('[data-team-actor="agent-b"]').getByRole('button', { name: 'Agent view ›', exact: true }).waitFor();
        const headers = await grid.locator('.agent-card-waits-head').evaluateAll(nodes => nodes.map(node => {
          const title = node.querySelector('h3'), link = node.querySelector('button');
          return { title: title.textContent, plain: title.childElementCount === 0,
            linkAtRight: link.getBoundingClientRect().left >= title.getBoundingClientRect().right };
        }));
        assert.deepEqual(headers, [
          { title: 'Waiting on you · 3', plain: true, linkAtRight: true },
          { title: 'Waiting on you · 1', plain: true, linkAtRight: true },
        ]);
        const choice = block.getByRole('button', { name: /Tonight.*default/ });
        assert.equal(await block.getByRole('button', { name: 'Other…', exact: true }).count(), 1);
        const layout = await choice.evaluate(node => ({
          chipHeight: node.getBoundingClientRect().height,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
        }));
        assert.equal(layout.overflow, false, id);
        if (width === 390) assert.ok(layout.chipHeight >= 44, id);
        await page.screenshot({ path: join(output, `${id}-waiting.png`), fullPage: true });
        if (width !== 390) await choice.hover();
        for (const [kind, message, button, receipt] of [
          ['message.choose', sources.first, choice, '✓ Tonight'],
          ['message.answer', sources.go, block.getByRole('button', { name: /Go ahead/ }), '✓ Go ahead'],
          ['message.thumb', sources.preview, block.getByRole('button', { name: 'Accept', exact: true }), '✓ Accepted'],
        ]) {
          await button.waitFor();
          const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
            response.request().postDataJSON()?.kind === kind &&
            response.request().postDataJSON()?.target?.message_id === message);
          if (width === 390) await press(button);
          else { await button.focus(); await page.keyboard.press('Enter'); }
          assert.equal((await (await saved).json()).status, 'committed', `${id} ${kind}`);
          await block.getByRole('status').filter({ hasText: receipt }).waitFor();
          if (width !== 390) {
            assert.deepEqual((await order()).slice(0, 2), ['agent-a', 'agent-b'], 'the card stays in place under the pointer or focus');
            assert.ok(await block.evaluate(node => node.contains(document.activeElement)), 'the receipt keeps focus on the card');
          }
          if (kind === 'message.choose') {
            await page.screenshot({ path: join(output, `${id}-receipt.png`), fullPage: true });
          }
        }
        await block.waitFor({ state: 'hidden' });
        await page.mouse.move(1, 1);
        await page.locator('.topic-agents-list .team-back').focus();
        await page.waitForFunction(() => document.querySelector('.topic-agents-list .team-grid > [data-team-actor]')?.dataset.teamActor === 'agent-b');
        assert.deepEqual(errors, [], id);
        report.push({ id, chipHeight: layout.chipHeight, passed: true });
        console.log(`PASS ${id}`);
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
}
assert.ok(report.length, 'Select at least one test case');
await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
