import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = '', variant] = process.argv.slice(2);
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
        assert.match(await block.locator('h3').textContent(), /For you · 2 questions · 1 to accept/);
        const more = block.getByRole('button', { name: '+2 more ›', exact: true });
        await more.waitFor();
        await grid.locator('[data-team-actor="agent-b"]').getByRole('button', { name: 'Agent view ›', exact: true }).waitFor();
        const headers = await grid.locator('.agent-card-waits-head').evaluateAll(nodes => nodes.map(node => {
          const title = node.querySelector('h3'), link = node.querySelector('button');
          return { title: title.textContent, plain: title.childElementCount === 0,
            linkAtRight: link.getBoundingClientRect().left >= title.getBoundingClientRect().right };
        }));
        assert.deepEqual(headers, [
          { title: 'For you · 2 questions · 1 to accept', plain: true, linkAtRight: true },
          { title: 'For you · 1', plain: true, linkAtRight: true },
        ]);
        const pill = page.locator('[data-topic-team="agent-a"][data-agent-waiting]');
        assert.equal(await pill.getAttribute('data-agent-waiting'), '3');
        const reviewerPill = page.locator('#participants [data-topic-team="agent-b"][data-agent-waiting="1"]');
        await reviewerPill.waitFor();
        const people = page.locator('#participants .chips');
        assert.deepEqual(await people.locator('[data-agent-waiting]').evaluateAll(nodes =>
          nodes.map(node => [node.dataset.topicTeam, node.dataset.agentWaiting])),
        [['agent-a', '3'], ['agent-b', '1']], 'the header pills name the same agents and counts as the grid');
        assert.ok(await reviewerPill.evaluate(node => node.closest('.person-pill').nextElementSibling?.classList.contains('add-chip')),
          'the waiting visitor appears after participants and before Add');
        const choice = block.getByRole('button', { name: /Tonight.*default/ });
        assert.equal(await block.getByRole('button', { name: 'Other…', exact: true }).count(), 1);
        if (variant === 'paired-waits') {
          await fixture.control({ method: 'agent-card-second-wait', first: sources.first });
          await block.getByRole('button', { name: '+1 more here ›', exact: true }).waitFor();
          let requestSent, release;
          const sent = new Promise(resolve => { requestSent = resolve; });
          const held = new Promise(resolve => { release = resolve; });
          await page.route('**/api/command', async route => {
            const request = route.request().postDataJSON();
            if (request?.kind === 'message.choose' && request.target?.message_id === sources.first) {
              requestSent();
              await held;
            }
            await route.continue();
          });
          try {
            await press(choice);
            await sent;
            assert.equal(await block.locator('h3').textContent(), 'For you · 2 questions · 1 to accept');
            await block.locator('[data-result="chosen"]').filter({ hasText: '✓ Tonight' }).waitFor();
            await block.screenshot({ path: join(output, `${id}-paired-held.png`) });
          } finally { release(); }
          report.push({ id, pairedHeld: true });
          continue;
        }
        if (variant === 'mixed-waits') {
          await fixture.control({ method: 'agent-card-preview-with-question', first: sources.first });
          await block.getByRole('button', { name: '+1 more here ›', exact: true }).waitFor();
          const heading = block.locator('h3');
          const choose = request => request?.kind === 'message.choose' && request.target?.message_id === sources.first;
          let requestSent, release;
          const sent = new Promise(resolve => { requestSent = resolve; });
          const held = new Promise(resolve => { release = resolve; });
          await page.route('**/api/command', async route => {
            const request = route.request().postDataJSON();
            if (!choose(request)) return route.continue();
            requestSent();
            await held;
            return route.fulfill({ status: 409, json: { instance_id: request.instance_id,
              operation_id: request.operation_id, kind: request.kind, status: 'rejected', recorded: false,
              result: null, affected: [], error: {
                code: 'REVISION_CONFLICT', message: 'The fixture refused the choice.', retryable: false,
              } } });
          });
          try {
            assert.equal(await heading.textContent(), 'For you · 2 questions · 1 to accept');
            await press(choice);
            await sent;
            assert.equal(await heading.textContent(), 'For you · 1 question · 2 to accept');
            assert.equal(await pill.getAttribute('data-agent-waiting'), '3');
            await block.screenshot({ path: join(output, `${id}-mixed-held.png`) });
          } finally { release(); }
          await choice.waitFor({ state: 'visible' });
          assert.equal(await heading.textContent(), 'For you · 2 questions · 1 to accept');
          assert.equal(await pill.getAttribute('data-agent-waiting'), '3');
          await block.screenshot({ path: join(output, `${id}-mixed-restored.png`) });
          await page.unroute('**/api/command');
          const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
            choose(response.request().postDataJSON()));
          await press(choice);
          assert.equal((await (await saved).json()).status, 'committed');
          await block.getByText('Review the mock in this dossier', { exact: true }).waitFor();
          assert.equal(await heading.textContent(), 'For you · 1 question · 2 to accept');
          assert.equal(await pill.getAttribute('data-agent-waiting'), '3');
          report.push({ id, mixedHeld: true, restored: true, retried: true });
          continue;
        }
        const layout = await choice.evaluate(node => ({
          chipHeight: node.getBoundingClientRect().height,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
        }));
        assert.equal(layout.overflow, false, id);
        if (width === 390) assert.ok(layout.chipHeight >= 44, id);
        await page.screenshot({ path: join(output, `${id}-waiting.png`), fullPage: true });
        await press(more);
        const day = page.locator('[data-agent-view="agent-a"]');
        await day.locator(`[data-dossier="${sources.first}"]`).getByText('When should this ship?', { exact: true }).first().waitFor();
        await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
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
        const followup = await fixture.control({ method: 'agent-card-written-waits' });
        const reply = block.getByRole('button', { name: '↩ Reply', exact: true });
        await reply.waitFor();
        assert.equal(await pill.getAttribute('data-agent-waiting'), '2');
        await block.getByText('The summary is ready for your reply.', { exact: false }).waitFor();
        const snippet = block.locator('button.agent-card-wait-message > span.agent-card-wait-source');
        assert.ok(await snippet.evaluate(node => getComputedStyle(node).webkitLineClamp === '2' &&
          node.scrollHeight > node.clientHeight && document.documentElement.scrollWidth <= innerWidth + 1),
        'the long written snippet clamps inside the button without widening the page');
        await block.screenshot({ path: join(output, `${id}-written.png`) });
        await press(reply);
        const composer = block.locator('.agent-card-wait-reply .card-reply-composer');
        const field = composer.getByRole('textbox', { name: 'Reply', exact: true });
        await field.waitFor();
        const words = 'Thanks!';
        await field.fill(words);
        const send = composer.locator('button[id$="-send"]');
        await send.waitFor({ state: 'visible' });
        await block.screenshot({ path: join(output, `${id}-inline-reply.png`) });
        const sent = page.waitForResponse(response => response.request().method() === 'POST' &&
          response.request().postDataJSON()?.kind === 'message.send');
        sent.catch(() => {});
        if (width === 390) await press(send);
        else await field.press('Meta+Enter');
        assert.equal((await (await sent).json()).status, 'committed', id);
        const replies = await fixture.control({ method: 'agent-day-messages' });
        assert.ok(replies.some(reply => reply.body === words && reply.reply_to === followup.written[0]), id);
        const read = block.getByRole('button', { name: 'Thumbs up, mark read' });
        await block.getByText('The notes are ready for your review.', { exact: false }).waitFor();
        assert.equal(await pill.getAttribute('data-agent-waiting'), '1');
        const gave = page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'message.thumb' &&
          response.request().postDataJSON()?.target?.message_id === followup.written[1]);
        await press(read);
        assert.equal((await (await gave).json()).status, 'committed', id);
        await block.waitFor({ state: 'hidden' });
        assert.equal(await pill.count(), 0);
        await page.mouse.move(1, 1);
        await page.locator('.topic-agents-list .team-back').focus();
        await page.waitForFunction(() => document.querySelector('.topic-agents-list .team-grid > [data-team-actor]')?.dataset.teamActor === 'agent-b');
        const visitorSaved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'message.choose' &&
          response.request().postDataJSON()?.target?.message_id === sources.other);
        visitorSaved.catch(() => {});
        await press(grid.locator('[data-team-actor="agent-b"]').getByRole('button', { name: /First.*default/ }));
        assert.equal((await (await visitorSaved).json()).status, 'committed', id);
        await reviewerPill.waitFor({ state: 'detached' });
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
