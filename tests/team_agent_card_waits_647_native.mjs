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
        const prose = block.locator('.agent-card-wait-source');
        const order = () => grid.locator(':scope > [data-team-actor]').evaluateAll(nodes => nodes.map(node => node.dataset.teamActor));
        await prose.filter({ hasText: 'When should this ship?' }).waitFor();
        const addReviewer = page.getByRole('button', { name: 'Add Reviewer', exact: true });
        await press(page.locator('.topic-roster-toggle[aria-expanded=false]'));
        await addReviewer.waitFor();
        const headerPeople = page.locator('#participants .chips, .topic-header-folded-pills');
        const reviewerVisitor = headerPeople.locator('[data-topic-team="agent-b"][data-visiting][data-agent-waiting="1"]');
        await reviewerVisitor.waitFor({ state: 'attached' });
        assert.deepEqual(await headerPeople.locator('[data-agent-waiting]').evaluateAll(nodes =>
          nodes.map(node => [node.dataset.topicTeam, node.dataset.agentWaiting])),
        [['agent-a', '3'], ['agent-b', '1']], 'the header counts the waiting participant and visitor before joining');
        if (width === 390) {
          await reviewerVisitor.waitFor({ state: 'visible' });
          assert.ok(await reviewerVisitor.evaluate(node => {
            const pill = node.closest('.person-pill');
            return pill.previousElementSibling?.matches('.person-pill:not([data-visiting])') &&
              pill.nextElementSibling?.classList.contains('add-chip');
          }), 'the waiting visitor appears after the participants and immediately before Add');
        } else if (!await reviewerVisitor.isVisible()) {
          const morePeople = page.locator('.topic-header-more');
          await morePeople.click();
          await reviewerVisitor.waitFor({ state: 'visible' });
          await morePeople.click();
        }
        assert.equal(await grid.locator('[data-team-actor="agent-b"]').count(), 0, 'Reviewer is still a visitor');
        await press(addReviewer);
        await grid.locator('[data-team-actor="agent-b"]').waitFor();
        assert.deepEqual((await order()).slice(0, 2), ['agent-a', 'agent-b'], id);
        assert.equal(await block.locator('h3').textContent(), 'For you · 3');
        const more = block.getByRole('button', { name: 'All 3 ›', exact: true });
        await more.waitFor();
        await grid.locator('[data-team-actor="agent-b"]').getByRole('button', { name: 'Agent view ›', exact: true }).waitFor();
        const headers = await grid.locator('.agent-card-waits-head').evaluateAll(nodes => nodes.map(node => {
          const title = node.querySelector('h3'), link = node.querySelector('button');
          return { title: title.textContent, plain: title.childElementCount === 0,
            linkAtRight: link.getBoundingClientRect().left >= title.getBoundingClientRect().right };
        }));
        assert.deepEqual(headers, [
          { title: 'For you · 3', plain: true, linkAtRight: true },
          { title: 'For you · 1', plain: true, linkAtRight: true },
        ]);
        const pill = page.locator('[data-topic-team="agent-a"][data-agent-waiting]');
        assert.equal(await pill.getAttribute('data-agent-waiting'), '3');
        const reviewerPill = page.locator('[data-topic-team="agent-b"][data-agent-waiting="1"]:not(.topic-header-measure *)');
        await reviewerPill.waitFor({ state: 'attached' });
        assert.equal(await reviewerPill.count(), 1, 'the roster counts the same Reviewer wait as the grid');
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
            assert.equal(await block.locator('h3').getAttribute('title'), '2 questions · 1 to accept');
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
            assert.equal(await heading.getAttribute('title'), '2 questions · 1 to accept');
            await press(choice);
            await sent;
            assert.equal(await heading.getAttribute('title'), '1 question · 2 to accept');
            assert.equal(await pill.getAttribute('data-agent-waiting'), '3');
            await block.screenshot({ path: join(output, `${id}-mixed-held.png`) });
          } finally { release(); }
          await choice.waitFor({ state: 'visible' });
          assert.equal(await heading.getAttribute('title'), '2 questions · 1 to accept');
          assert.equal(await pill.getAttribute('data-agent-waiting'), '3');
          await block.screenshot({ path: join(output, `${id}-mixed-restored.png`) });
          await page.unroute('**/api/command');
          const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
            choose(response.request().postDataJSON()));
          await press(choice);
          assert.equal((await (await saved).json()).status, 'committed');
          await prose.filter({ hasText: 'Review the mock in this dossier' }).waitFor();
          assert.equal(await heading.getAttribute('title'), '1 question · 2 to accept');
          assert.equal(await pill.getAttribute('data-agent-waiting'), '3');
          report.push({ id, mixedHeld: true, restored: true, retried: true });
          continue;
        }
        assert.equal(await block.locator('.agent-card-wait-meta').innerText().then(text => text.split(' · ').slice(0, 2).join(' · ')),
          'Question · When should this ship?');
        assert.equal(await block.evaluate(section =>
          section.previousElementSibling?.classList.contains('agent-card-where') &&
          section.nextElementSibling?.classList.contains('agent-card-queue')), true);
        const layout = await choice.evaluate(node => ({
          chipHeight: node.getBoundingClientRect().height,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          agentColor: getComputedStyle(node).borderInlineStartColor,
          fill: getComputedStyle(node).backgroundColor,
          section: getComputedStyle(node.closest('.agent-card-waits')).backgroundColor,
          ruleWidth: getComputedStyle(node.closest('.agent-card-wait-row')).borderInlineStartWidth,
        }));
        assert.equal(layout.overflow, false, id);
        assert.equal(layout.section, 'rgba(0, 0, 0, 0)');
        assert.equal(layout.ruleWidth, '2px');
        assert.equal(layout.fill, layout.agentColor, 'the default choice uses the agent’s tag color');
        if (width === 390) assert.ok(layout.chipHeight >= 44, id);
        await page.locator('.topic-participation-undo').waitFor({ state: 'hidden' });
        await agent.screenshot({ path: join(output, `${id}-waiting.png`) });
        const openWait = block.locator('.agent-card-wait-open');
        const title = 'Workshop dates and room list '.repeat(6).trim();
        if (width !== 390) await openWait.focus();
        await fixture.control({ method: 'agent-card-name-wait', root: sources.first, title });
        await block.locator('.agent-card-wait-dossier').filter({ hasText: title }).waitFor();
        assert.equal(await block.locator('.agent-card-wait-meta').evaluate(meta =>
          getComputedStyle(meta).textOverflow === 'ellipsis' && meta.scrollWidth > meta.clientWidth), true, id);
        if (width !== 390) assert.equal(await openWait.evaluate(node => node === document.activeElement), true);
        if (width === 390) await press(openWait);
        else await openWait.press('Space');
        const focusedAsk = page.locator(`[data-id="${sources.first}"]:focus, [data-question-source="${sources.first}"]:focus`);
        await focusedAsk.waitFor();
        await press(page.locator('#topic-team-link'));
        if (width === 1280) {
          const otherChoice = await block.getByRole('button', { name: 'Other…', exact: true }).boundingBox();
          // Between the choices and the small close button is part of the row's open target.
          await page.mouse.click(otherChoice.x + otherChoice.width + 5, otherChoice.y + otherChoice.height / 2);
          await focusedAsk.waitFor();
          await press(page.locator('#topic-team-link'));
        }
        await press(more);
        const day = page.locator('[data-agent-view="agent-a"]');
        await day.locator(`[data-dossier="${sources.first}"]`).getByText('When should this ship?', { exact: true }).first().waitFor();
        await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
        if (width !== 390) await choice.hover();
        for (const [kind, message, button, receipt] of [
          ['message.choose', sources.first, choice, '✓ Tonight'],
          ['message.answer', sources.go, block.getByRole('button', { name: '✅ Go ahead', exact: true }), '✓ Go ahead'],
          ['message.thumb', sources.preview, block.getByRole('button', { name: 'Accept', exact: true }), '✓ Accepted'],
        ]) {
          await button.waitFor();
          if (kind === 'message.thumb') {
            const fallbackTitle = await block.locator('.agent-card-wait-dossier').textContent();
            assert.match(fallbackTitle, /^Review the mock for the workshop notes and room list/);
            assert.equal(fallbackTitle.length, 180, 'the long opening uses the rail’s 180-character title');
            assert.ok(await block.locator('.agent-card-wait-meta').evaluate(meta =>
              getComputedStyle(meta).textOverflow === 'ellipsis' && meta.scrollWidth > meta.clientWidth), id);
            await block.screenshot({ path: join(output, `${id}-preview.png`) });
            await press(block.locator('.agent-card-wait-open'));
            await page.locator(`.message-card[data-id="${message}"]:focus`).waitFor();
            await press(page.locator('#topic-team-link'));
            await button.waitFor();
          }
          const before = await order();
          const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
            response.request().postDataJSON()?.kind === kind &&
            response.request().postDataJSON()?.target?.message_id === message);
          if (width === 390) await press(button);
          else { await button.focus(); await page.keyboard.press('Enter'); }
          assert.equal((await (await saved).json()).status, 'committed', `${id} ${kind}`);
          await block.getByRole('status').filter({ hasText: `${receipt} · You · just now` }).waitFor();
          if (width !== 390) {
            assert.deepEqual(await order(), before, `${kind}: the card stays in place under the pointer or focus`);
            assert.ok(await block.evaluate(node => node.contains(document.activeElement)), `${kind}: the receipt keeps focus on the card`);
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
        await prose.filter({ hasText: 'The summary is ready for your reply.' }).waitFor();
        const snippet = block.locator('button.agent-card-wait-open > span.agent-card-wait-source');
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
        await prose.filter({ hasText: 'The notes are ready for your review.' }).waitFor();
        assert.equal(await pill.getAttribute('data-agent-waiting'), '1');
        const gave = page.waitForResponse(response => response.url().endsWith('/api/command') &&
          response.request().postDataJSON()?.kind === 'message.thumb' &&
          response.request().postDataJSON()?.target?.message_id === followup.written[1]);
        await press(read);
        assert.equal((await (await gave).json()).status, 'committed', id);
        await block.waitFor({ state: 'hidden' });
        assert.equal(await pill.count(), 0);
        await page.mouse.move(1, 1);
        await page.getByRole('tab', { name: 'Agents', exact: true }).focus();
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
