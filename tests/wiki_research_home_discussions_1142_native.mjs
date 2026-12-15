import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const withCli = process.env.AIM_1142_CLI === '1';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-research-home-fixture', ...(withCli ? ['--wiki-frame-fixture'] : [])]);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_research_home_setup' });
  const remote = await control({ method: 'wiki_research_home_other_topic', wiki: seeded.wiki, keeper: seeded.keeper });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const counts = new Map();
  for (const width of [1280, 390]) {
    for (const look of ['black', 'paper']) {
      const touch = width === 390;
      const paged = touch && look === 'paper';
      const heldPress = width === 1280 && look === 'black';
      const question = paged ? 'Did the inlet change?' : 'Why did the eelgrass return?';
      let expectedCount = counts.get(question) ?? 0;
      if (paged) {
        for (const count of [100, 96]) {
          const added = await control({ method: 'wiki_research_home_questions', wiki: seeded.wiki, batch: count, count });
          assert.equal(added.status, 'committed');
        }
      }
      const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: touch, hasTouch: touch });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const reads = [], pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON().name);
      });
      await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(reads.some(name => /knowledge_(research|subject|page_discussion)/.test(name)), false);
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      await page.getByRole('button', { name: 'Tidal ecology Learns' }).click();
      const home = page.locator('.research-home');
      const discussion = page.getByRole('button', { name: 'Discuss ' + question });
      const card = home.locator('[data-fact-row]').filter({ has: discussion });
      if (paged) {
        const more = home.getByRole('button', { name: 'More open questions', exact: true });
        const rows = home.locator('[data-fact-row]');
        await rows.first().waitFor();
        while (!await card.count()) {
          const loaded = await rows.count();
          await more.tap();
          await rows.nth(loaded).waitFor();
        }
      }
      const button = card.getByRole('button', { name: 'Discuss ' + question });
      await button.waitFor({ timeout: 5000 });
      assert.equal(await button.textContent(), expectedCount ? '💬 ' + expectedCount : '💬');
      assert.equal(await home.locator('.research-home-frontier .wiki-discussion-button').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (heldPress) {
        await button.scrollIntoViewIfNeeded();
        const box = await button.boundingBox();
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const added = page.waitForResponse(async response => {
          if (new URL(response.url()).pathname !== '/api/view' ||
              response.request().postDataJSON().name !== 'knowledge_research') return false;
          const data = await response.json().catch(() => ({}));
          return data.open_questions?.some(item => item.words === 'Survey question 1-0?');
        });
        void added.catch(() => {});
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        try {
          const result = await control({ method: 'wiki_research_home_questions', wiki: seeded.wiki, batch: 1, count: 1 });
          assert.equal(result.status, 'committed');
          await added;
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.ok(await button.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point),
            'A Research Home refresh must keep the held discussion button under the pointer');
        } finally {
          await page.mouse.up();
        }
      } else if (touch) {
        const box = await button.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44);
        await button.tap();
      } else {
        await button.click();
      }
      const thread = card.getByRole('region', { name: 'Discussion about ' + question });
      const composer = thread.getByRole('textbox', { name: 'Reply about ' + question + '…' });
      const questionWords = 'Which survey confirms this? ' + width + ' ' + look;
      await composer.fill(questionWords);
      await composer.press('Meta+Enter');
      await thread.getByText(questionWords, { exact: true }).waitFor();
      expectedCount++;
      await page.waitForFunction(({ element, count }) => element.textContent === '💬 ' + count,
        { element: await button.elementHandle(), count: expectedCount });

      const ref = await card.getAttribute('data-question-id');
      let homeRead = await view('knowledge_research', { wiki_id: seeded.wiki });
      while (homeRead.opening_question?.id !== ref &&
          !homeRead.open_questions.some(item => item.id === ref) && homeRead.next_cursor.open_questions) {
        homeRead = await view('knowledge_research', { wiki_id: seeded.wiki, section: 'open_questions',
          cursor: homeRead.next_cursor.open_questions });
      }
      const currentQuestion = homeRead.opening_question?.id === ref
        ? homeRead.opening_question : homeRead.open_questions.find(item => item.id === ref);
      assert.equal(currentQuestion.message_count, expectedCount);
      const subject = { topic_id: 't1', kind: 'fact', ref };
      const messages = await view('knowledge_subject_messages', subject);
      const parent = messages.items.find(item => item.excerpt === questionWords);
      assert.ok(parent, 'the Home composer tagged its message with the question');
      const draft = 'Keep these follow-up words while the agent replies.';
      await composer.fill(draft);
      const original = await composer.elementHandle();
      const tagged = 'A tagged update arrived. ' + width + ' ' + look;
      const posted = await control({ method: 'agent_message', operation_id: '1142-tagged-' + width + '-' + look,
        sender: seeded.keeper, whole_topic: true, body: tagged,
        post_args: { subjects: [{ kind: 'fact', ref }], divergence_reason: 'A separate survey update.' } });
      assert.equal(posted.status, 'committed');
      await thread.getByText(tagged, { exact: true }).waitFor();
      expectedCount++;
      if (withCli) {
        const reply = 'The CLI reply cites the spring survey. ' + width + ' ' + look;
        const result = await control({ method: 'wiki_frame_cli_reply', parent: parent.message_id, body: reply });
        const received = await view('topic_messages', { topic_id: 't1', message_ids: [result.message_id] });
        assert.equal(received.items[0].subjects?.some(tag => tag.kind === 'fact' && tag.ref === ref) ?? false, false);
        await thread.getByText(reply, { exact: true }).scrollIntoViewIfNeeded();
        expectedCount++;
      }
      if (paged) {
        const inserted = await control({ method: 'wiki_research_home_questions', wiki: seeded.wiki, batch: 2, count: 2 });
        assert.equal(inserted.status, 'committed');
        const name = 'Tidal ecology, revised';
        const renamed = await control({ method: 'wiki_research_home_rename', wiki: seeded.wiki, name });
        assert.equal(renamed.status, 'committed');
        await page.locator('.wiki-page-title').filter({ hasText: name }).waitFor();
        await thread.getByText(tagged, { exact: true }).waitFor();
      }
      await page.waitForFunction(({ element, count }) => element.textContent === '💬 ' + count,
        { element: await button.elementHandle(), count: expectedCount });
      assert.equal(await composer.evaluate((field, prior) => field === prior, original), true);
      assert.equal(await composer.inputValue(), draft);
      await composer.fill('');
      await composer.press('Escape');
      await thread.waitFor({ state: 'detached' });
      assert.equal(await button.getAttribute('aria-expanded'), 'false');
      if (withCli && heldPress) {
        const homeMark = page.locator('button.wiki-contents-row[data-page-key=""] .discussion-unread');
        const followUp = 'The home question now has a second CLI answer.';
        await control({ method: 'wiki_frame_cli_reply', parent: parent.message_id, body: followUp });
        await homeMark.filter({ hasText: '1 new' }).waitFor();
        await button.click();
        await thread.getByText(followUp, { exact: true }).scrollIntoViewIfNeeded();
        await homeMark.waitFor({ state: 'hidden' });
        await composer.press('Escape');
        await thread.waitFor({ state: 'detached' });
        expectedCount++;
      }
      if (width === 1280 && look === 'black') {
        const cross = home.getByRole('button', { name: 'Discuss ' + remote.words });
        await cross.click();
        const remoteThread = home.getByRole('region', { name: 'Discussion about ' + remote.words });
        const remoteComposer = remoteThread.getByRole('textbox', { name: 'Reply about ' + remote.words + '…' });
        await remoteComposer.waitFor();
        const remoteWords = 'The other inlet floods in winter.';
        const tagged = await control({ method: 'agent_message', operation_id: '1142-remote-reply', topic_id: remote.topic_id,
          sender: seeded.keeper, whole_topic: true, body: remoteWords,
          post_args: { subjects: [{ kind: 'fact', ref: remote.ref }], divergence_reason: 'Discuss the filed question.' } });
        assert.equal(tagged.status, 'committed');
        await remoteThread.getByText(remoteWords, { exact: true }).waitFor({ timeout: 6000 });
        assert.equal(await cross.textContent(), '💬 1');
        if (withCli) {
          const reply = 'The other field team confirms the winter flood.';
          await control({ method: 'wiki_frame_cli_reply', parent: tagged.result.message_id, body: reply });
          await remoteThread.getByText(reply, { exact: true }).scrollIntoViewIfNeeded();
          await cross.filter({ hasText: '💬 2' }).waitFor();
        }
        await remoteComposer.press('Escape');
        await remoteThread.waitFor({ state: 'detached' });
      }
      assert.deepEqual(pageErrors, []);
      counts.set(question, expectedCount);
      await context.close();
      console.log(engine + ' ' + width + ' ' + look + (withCli ? ' with CLI reply' : '') + ' passed');
    }
  }
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.stdin.end());
  await exit;
  if (errors()) process.stderr.write(errors());
}
