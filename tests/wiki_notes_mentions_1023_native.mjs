import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { shownTime } from '../web/times.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const report = { engine, checks: [], pageErrors: [] };
let browser, page, stopFixture, releasePause;
try {
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py',
      '--freshness', '--live', '--wiki-frame-fixture']);
    const { control, exit, errors } = fixtureControl(fixture);
    stopFixture = async () => {
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    };
    const { origin } = await control({ method: 'ready' });
    const seed = await control({ method: 'wiki_frame_setup', notes: true, mentions: true });
    const mentions = () => control({ method: 'agent_view', actor: seed.owner, name: 'knowledge_page_note_mentions',
      args: { page_id: seed.notes_page } });
    const note = () => control({ method: 'agent_view', actor: seed.owner, name: 'memory_current',
      args: { item_id: seed.note } });
    page = await browser.newPage({
      viewport: { width, height: 900 }, hasTouch: width === 390, reducedMotion: width === 390 ? 'reduce' : 'no-preference',
    });
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => report.pageErrors.push(error.message));
    const reads = [];
    page.on('request', request => {
      if (request.url().endsWith('/api/view')) reads.push(request.postDataJSON().name);
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.ok(!reads.includes('knowledge_page_note_mentions'));
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    await page.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
    const frame = page.locator('.wiki-page-frame');
    assert.ok(!reads.includes('knowledge_page_note_mentions'));
    if (width === 390) await frame.getByRole('button', { name: /^Contents · 6/ }).tap();
    await frame.getByRole('link', { name: seed.project_name + ' New ✓ done' }).click();
    await frame.getByRole('tab', { name: 'Notes', exact: true }).click();
    const editor = frame.locator('.wiki-notes-editor');
    const view = async mode => {
      await editor.getByRole('button', { name: 'This page', exact: true }).click();
      await page.locator('[data-notebook-action="' + mode + '"]').click();
    };
    const cards = () => view('cards');
    const text = () => view('text');
    const writing = editor.getByLabel('Notebook writing', { exact: true });
    await editor.locator('.deck-opening').getByText('The survey ends here.').waitFor();
    const watcher = width === 1280 ? await browser.newPage() : null;
    const before = (await note()).body;
    const pause = () => page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === 'knowledge.page_notes_pause').then(response => response.json());
    await text();
    await writing.fill(before + '\n\n🌿 Please ask ');
    await writing.pressSequentially('@fixture-notebook');
    const agentOption = editor.getByRole('option', { name: '@' + seed.mention_agent, exact: true });
    await agentOption.waitFor();
    await writing.press('Enter');
    const agentParagraph = `🌿 Please ask @${seed.mention_agent} about the pier, then tell @${seed.mention_namesake}.`;
    await writing.fill(before + '\n\n' + agentParagraph + '\n\nAlso ask ');
    await writing.pressSequentially('@Notes');
    const personOption = editor.getByRole('option', { name: '@Notes reader', exact: true });
    await personOption.waitFor();
    if (width === 390) await personOption.tap(); else await writing.press('Tab');
    assert.ok((await writing.inputValue()).endsWith(`@${seed.mention_person} `));
    const personParagraph = `Also ask @${seed.mention_person} about the tide and thank @${seed.mention_person}.`;
    if (watcher) {
      const allowPause = new Promise(resolve => { releasePause = resolve; });
      await page.route('**/api/command', async route => {
        if (route.request().postDataJSON().kind === 'knowledge.page_notes_pause') await allowPause;
        await route.continue();
      });
    }
    const savedPause = pause();
    const edited = watcher && page.waitForResponse(response => {
      if (!response.url().endsWith('/api/command')) return false;
      const command = response.request().postDataJSON();
      return command.kind === 'memory.revise' && command.args?.body?.includes(personParagraph);
    }).then(response => response.json());
    await writing.fill(before + '\n\n' + agentParagraph + '\n\n' + personParagraph);
    if (watcher) {
      assert.equal((await edited).status, 'committed');
      await watcher.goto(origin + '/?topic=t1');
      await watcher.locator('body[data-ready=true]').waitFor();
      await watcher.getByRole('tab', { name: /^Knowledge/ }).click();
      await watcher.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
      await watcher.getByRole('link', { name: seed.project_name + ' New ✓ done' }).click();
      await watcher.getByRole('tab', { name: 'Notes', exact: true }).click();
      await watcher.locator('.wiki-notes-editor .deck-opening').getByText(agentParagraph, { exact: true }).waitFor();
      assert.equal(await watcher.locator('.wiki-notes-mention').count(), 0);
      releasePause();
      releasePause = null;
    }
    assert.equal((await savedPause).status, 'committed');
    await cards();
    const row = editor.locator('.wiki-notes-mention-row');
    await row.getByText('working…', { exact: true }).waitFor();
    assert.equal(await row.count(), 1);
    assert.equal(await editor.locator('.wiki-notes-agent-pill').textContent(), '@' + seed.mention_agent);
    const plain = editor.locator('.wiki-notes-person-name');
    assert.deepEqual(await plain.allTextContents(), [seed.mention_agent, 'Notes reader', 'Notes reader']);
    assert.equal(await plain.locator('.wiki-notes-agent-pill').count(), 0);
    assert.equal(await frame.getByRole('link', { name: 'Open thread ›' }).count(), 1);
    const [paragraphBox, cardBox] = await Promise.all([
      row.locator('.wiki-notes-mention-words').boundingBox(), row.locator('.wiki-notes-mention').boundingBox(),
    ]);
    assert.ok(width === 390 ? cardBox.y >= paragraphBox.y + paragraphBox.height - 1 : cardBox.x > paragraphBox.x);
    if (width === 390) {
      assert.equal(await row.locator('.wiki-notes-mention-working').evaluate(node =>
        getComputedStyle(node, '::before').animationName), 'none');
    }
    const initial = (await mentions()).items;
    assert.equal(initial.length, 3);
    const agent = initial.find(item => item.recipient === seed.mention_agent);
    assert.ok(agent);
    const timestamp = row.locator('time.wiki-notes-mention-time');
    assert.equal(await timestamp.getAttribute('datetime'), new Date(agent.sent_ms).toISOString());
    assert.equal(await timestamp.textContent(), shownTime(agent.sent_ms));
    const url = new URL(await row.getByRole('link', { name: 'Open thread ›' }).getAttribute('href'), origin);
    assert.equal(url.searchParams.get('message'), agent.message_id);
    if (watcher) await watcher.locator('.wiki-notes-mention').getByText('working…', { exact: true }).waitFor({ timeout: 12000 });

    await control({ method: 'agent_message', operation_id: 'wiki-notes-mentions-answer',
      reply_to: agent.message_id,
      body: ['The pier opens at dawn.', ...Array.from({ length: 12 }, (_, index) =>
        `The harbor log records observation ${index + 1}.`)].join('\n\n'),
      reply_without_quote: 'Answer from the harbor guide.' });
    const folded = row.locator('summary');
    await folded.waitFor();
    assert.match(await folded.textContent(), /answered/);
    const answer = row.getByText('The pier opens at dawn.', { exact: true });
    await answer.waitFor();
    if (watcher) {
      await watcher.locator('.wiki-notes-mention').getByText('The pier opens at dawn.', { exact: true }).waitFor({ timeout: 12000 });
      await watcher.close();
    }
    await folded.click();
    await answer.waitFor({ state: 'hidden' });
    await folded.click();
    await answer.waitFor();

    await text();
    const moved = pause();
    await writing.fill(before + '\n\n## Follow-up\n\n' + agentParagraph + '\n\n' + personParagraph);
    assert.equal((await moved).status, 'committed');
    await cards();
    await row.getByText('The pier opens at dawn.', { exact: true }).waitFor();
    const movedCard = editor.locator('.deck-card').filter({ hasText: 'Follow-up' });
    const movedAnswer = movedCard.getByText('The pier opens at dawn.', { exact: true });
    await movedAnswer.waitFor();
    await movedCard.locator('summary').press('Enter');
    await movedAnswer.waitFor({ state: 'hidden' });
    assert.equal(await editor.locator('.deck-writing').count(), 0);
    await movedCard.locator('summary').click();
    await movedAnswer.waitFor();
    assert.equal(await editor.locator('.deck-writing').count(), 0);
    const layout = await movedCard.evaluate(card => {
      const words = card.querySelector('.deck-words');
      const answer = card.querySelector('.wiki-notes-mention-answer');
      const link = card.querySelector('.wiki-notes-mention-link');
      const answerBox = answer.getBoundingClientRect();
      const linkBox = link.getBoundingClientRect();
      return {
        noteClips: getComputedStyle(words).overflowY === 'hidden',
        answerLines: getComputedStyle(answer).webkitLineClamp,
        answerClips: answer.scrollHeight > answer.clientHeight,
        linkBelow: linkBox.top >= answerBox.bottom - 1,
        linkInsideNote: linkBox.bottom <= words.getBoundingClientRect().bottom + 1,
      };
    });
    assert.deepEqual(layout, {
      noteClips: false, answerLines: '10', answerClips: true, linkBelow: true, linkInsideNote: true,
    });
    assert.deepEqual(new Set((await mentions()).items.map(item => item.message_id)),
      new Set(initial.map(item => item.message_id)));
    await page.screenshot({ path: join(output, `mentions-${width}.png`) });

    await text();
    const removed = pause();
    await writing.fill(before + '\n\n' + personParagraph);
    assert.equal((await removed).status, 'committed');
    await cards();
    const earlier = frame.locator('details.wiki-notes-earlier-mentions');
    await earlier.getByText('Earlier mentions · 1', { exact: true }).waitFor();
    assert.equal(await row.count(), 0);
    await earlier.locator(':scope > summary').click();
    await earlier.getByText('The pier opens at dawn.', { exact: true }).waitFor();
    assert.equal((await mentions()).items.find(item => item.message_id === agent.message_id).earlier, true);
    if (width === 1280) {
      await frame.evaluate(host => {
        const sentence = document.createElement('span');
        sentence.tabIndex = 0;
        sentence.setAttribute('role', 'button');
        sentence.style.outline = 'none';
        sentence.textContent = 'Open fact';
        sentence.addEventListener('keydown', event => {
          if (event.key === 'Enter') sentence.textContent = 'Fact opened';
        });
        host.append(sentence);
      });
      const sentence = frame.getByRole('button', { name: 'Open fact', exact: true });
      await sentence.press('Enter');
      await frame.getByRole('button', { name: 'Fact opened', exact: true }).waitFor();
      assert.equal(await page.locator('#new-message-sheet').isVisible(), false);
    }
    report.checks.push({ width, oneNoticePerMention: true, moved: true, earlier: true });
    await page.close();
    await stopFixture();
    stopFixture = null;
  }
  assert.deepEqual(report.pageErrors, []);
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) {
    report.text = await page.locator('#topic-knowledge').innerText().catch(() => null);
    await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  }
  throw error;
} finally {
  releasePause?.();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  await stopFixture?.();
}
