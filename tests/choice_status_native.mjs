import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { fixtureControl } from './fixture_control.mjs';
import { Api } from '../web/api.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const channel = fixtureControl(fixture), { control } = channel;
const report = { engine, cases: [] };
const question = 'Which schedule should we send to the workshop group?';
const options = ['Keep the morning session', 'Move it to Friday afternoon'];
let browser;

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (url, opts) => fetch(new URL(url, facts.origin),
    { ...opts, headers: { ...opts?.headers, Origin: facts.origin } }));
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const theme of ['light', 'dark']) {
    const key = width + '-' + theme, mobile = width === 390;
    const committedFirst = mobile === (theme === 'light');
    const topic = 'choice-status-' + key, unrelated = topic + '-unrelated';
    const result = { width, theme, committedFirst, commands: [], failedReads: [], errors: [] };
    report.cases.push(result);
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop schedule' },
      { id: unrelated, title: 'Unrelated planning' }] });
    const ask = await control({ method: 'agent_message', operation_id: topic + '-ask', topic_id: topic,
      join: true, whole_topic: true, read: true, body: 'Please choose a schedule.',
      post_args: { intent: 'ask', go_ahead: false, addressees: [facts.actor],
        divergence_reason: 'Keep the schedule decision together.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor,
          text: question, options, default: options[0], reason: null }] } } });
    assert.equal(ask.status, 'committed');
    const id = ask.result.message_id;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme,
      reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile });
    const page = await context.newPage();
    page.on('pageerror', error => result.errors.push(error.message));
    page.setDefaultTimeout(10000);
    const press = target => mobile ? target.tap() : target.click();
    const answers = async () => (await api.view('topic_messages', { topic_id: topic })).items.filter(item => item.reply_to === id);
    let failReads = false, releaseRetry;
    const retryHold = new Promise(resolve => { releaseRetry = resolve; });
    try {
      await page.goto(facts.origin + '/?topic=' + topic);
      const cover = page.locator('#messages .dossier-cover').filter({ hasText: question }).first();
      const card = page.locator(`#messages .message-card[data-id="${id}"]`);
      const feedChoice = card.locator('.message-ask-choices').getByRole('button', { name: options[1], exact: true });
      const coverChoice = cover.getByRole('button', { name: options[1], exact: true });
      await coverChoice.waitFor();
      if (!await feedChoice.isVisible()) await press(card.locator('.stack-head .stack-who'));
      await feedChoice.waitFor();
      if (committedFirst) await press(cover.getByRole('link', { name: 'Waits on you' }));
      else {
        // Leave enough room below the fixture card to scroll its cover completely offscreen.
        await page.locator('#main').evaluate(main => { main.style.paddingBottom = innerHeight + 'px'; });
        await card.evaluate(node => node.scrollIntoView({ block: 'start' }));
        assert.ok(await cover.evaluate(node => node.getBoundingClientRect().bottom <= 0));
        const words = card.locator(':scope > .message-preview');
        await card.press('Space');
        const openReader = page.locator('#reader:modal');
        await card.locator(`#reply-${id}-writing-body`).or(openReader).first().waitFor({ state: 'attached' });
        if (!await openReader.count()) {
          await words.evaluate(node => node.scrollIntoView({ block: 'start' }));
          await card.press('Space');
        }
      }
      const reader = page.locator('#reader:modal');
      const choice = reader.getByRole('button', { name: options[1], exact: true });
      const uncertain = reader.locator('#reader-ask-choices .ask-choice-status').filter({ hasText: /^Answer unconfirmed/ });
      const notices = page.locator('.ask-choice-status').filter({ hasText: /^Answer unconfirmed/ });
      await choice.waitFor();
      assert.equal(await page.locator('#messages .ask-choice-status').count(), 2);

      await page.route('**/api/view', route => {
        if (!failReads) return route.continue();
        result.failedReads.push(route.request().postDataJSON());
        return route.fulfill({ status: 503, json: { instance_id: facts.instance_id,
          error: { code: 'REQUEST_UNCONFIRMED', message: 'Fixture read delay', retryable: true } } });
      });
      await page.route('**/api/command', async route => {
        const command = route.request().postDataJSON();
        if (command.kind !== 'message.choose') return route.continue();
        result.commands.push(command);
        if (result.commands.length === 1) {
          failReads = true;
          if (committedFirst) assert.equal((await (await route.fetch()).json()).status, 'committed');
          return route.abort();
        }
        await retryHold;
        return route.continue();
      });
      await press(choice);
      await uncertain.waitFor();
      assert.equal(await notices.count(), 1);
      assert.equal(await uncertain.getAttribute('role'), 'status');
      assert.equal((await answers()).length, committedFirst ? 1 : 0);
      for (const surface of [cover, card, reader]) {
        const picked = surface.locator('button.ask-choice-chip[data-result=chosen]').first();
        assert.equal(await picked.textContent(), '✓ ' + options[1]);
        assert.equal(await picked.isEnabled(), true);
      }
      for (const group of await page.locator('.ask-choice-group').all())
        assert.equal(await group.locator('button.ask-choice-chip[data-result=other]:disabled').count(), 2);

      const delayed = reader.locator('#updates-status').filter({ hasText: /Updates delayed/ });
      await delayed.waitFor();
      assert.equal(await page.locator('#updates-status').count(), 1);
      assert.equal(await page.locator('#page-notices #updates-status').count(), 0);
      assert.equal(await notices.count(), 1);
      const changes = result.failedReads.filter(read => read.name === 'changes' && read.args.scope.kind === 'topic');
      assert.ok(changes.length >= 3 && changes.length <= 4, JSON.stringify(changes));
      assert.ok(changes.every(read => read.args.scope.id === topic));
      assert.ok(result.failedReads.every(read => !JSON.stringify(read.args).includes(unrelated)));
      await page.screenshot({ path: join(output, key + '-choice-status.png') });

      let retryStatus = uncertain, retrySurface = reader, buttonArea = reader.locator('#reader-ask-choices');
      let confirmed = card.locator('.message-ask-choices [data-result="chosen"]');
      if (!committedFirst) {
        await press(reader.getByRole('button', { name: 'Close reader' }));
        await reader.waitFor({ state: 'hidden' });
        assert.equal(await card.evaluate(node => node === document.activeElement), true);
        const coverBottom = await cover.locator('button.ask-choice-chip[data-result=chosen]').evaluate(node => node.closest('.ask-choice-group').getBoundingClientRect().bottom);
        if (!mobile) assert.ok(coverBottom <= 0, `Cover choices should be above the viewport, got ${coverBottom}`);
        const cardChoicesInView = await card.locator('button.ask-choice-chip[data-result=chosen]').evaluate(node => {
          const { top, bottom } = node.closest('.ask-choice-group').getBoundingClientRect();
          return bottom > 0 && top < innerHeight;
        });
        if (!mobile) assert.equal(cardChoicesInView, true, 'The focused card choices should be in the viewport');
        // On a phone, closing the modal can restore scroll with the card choices below the viewport.
        retrySurface = cardChoicesInView ? card.locator('.message-ask-choices') : cover;
        buttonArea = retrySurface;
        retryStatus = retrySurface.locator('.ask-choice-status').filter({ hasText: /^Answer unconfirmed/ });
        confirmed = retrySurface.locator('[data-result="chosen"]');
        assert.equal(await page.locator('#page-notices #updates-status').count(), 1);
        assert.equal(await notices.count(), 1);
        assert.equal(await retryStatus.count(), 1, 'Reader close should put the unresolved choice on the visible surface');
        const onScreen = await retryStatus.evaluate(node => {
          const { top, bottom } = node.getBoundingClientRect();
          return bottom > 0 && top < innerHeight;
        });
        assert.equal(onScreen, true);
        result.closeBeforeRetry = { focusedCard: true, coverOffscreen: coverBottom <= 0,
          destination: cardChoicesInView ? 'card' : 'cover', statusOnScreen: onScreen };
        await page.screenshot({ path: join(output, key + '-focus-return.png') });
      }
      const retryChoice = buttonArea.locator('button.ask-choice-chip[data-result=chosen]');
      await press(retryChoice);
      assert.equal(await retryChoice.isDisabled(), true);
      assert.equal(await notices.count(), 1);
      assert.equal(await retryStatus.isVisible(), true);
      failReads = false;
      releaseRetry();
      if (committedFirst) {
        await reader.waitFor({ state: 'hidden' });
        assert.equal(await card.evaluate(node => node === document.activeElement), true);
      }
      await confirmed.waitFor({ state: 'attached' });
      await page.locator('#updates-status').waitFor({ state: 'hidden' });
      assert.equal(await notices.count(), 0);
      const canonical = await answers();
      assert.equal(canonical.length, 1);
      assert.equal(canonical[0].body, options[1]);
      assert.equal(result.commands.length, 2);
      assert.deepEqual(result.commands[1], result.commands[0]);
      assert.deepEqual(result.errors, []);
      assert.equal(await page.locator('#page-notices #updates-status').count(), 1);
    } catch (error) {
      await page.screenshot({ path: join(output, key + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      releaseRetry();
      await context.close();
    }
  }
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: !browser?.isConnected(), fixture: await channel.exit, errors: channel.errors() };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.cleanup.browserClosed, true);
assert.equal(report.cleanup.fixture.code, 0);
assert.equal(report.cleanup.errors, '');
