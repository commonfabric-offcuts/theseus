import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const browsers = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, mode = 'candidate', engine = 'chromium', cell] = process.argv.slice(2);
const lostGoAhead = mode === 'lost-go-ahead';
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
const results = [];
try {
  const facts = await control({ method: 'ready' });
  await mkdir(output, { recursive: true });
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cases = lostGoAhead || ['baseline', 'immediate', 'surfaces', 'windows', 'read-first'].includes(mode) ? [[1280, 'light']]
    : mode === 'edit' ? [[390, 'light']] : mode === 'waits' ? [[390, 'dark'], [1280, 'light']]
    : [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']];
  for (const [width, theme] of cases) for (const goAhead of lostGoAhead ? [true] : ['edit', 'read-first'].includes(mode) ? [false] : [false, true]) {
    if (cell && cell !== `${width}-${theme}-${goAhead ? 'go-ahead' : 'option'}`) continue;
    const phone = width === 390, form = goAhead ? 'go-ahead' : 'option';
    const topic = `choice-press-${width}-${theme}-${form}`;
    const question = goAhead ? 'Send the plan?' : 'Which plan should we send?';
    const decline = goAhead && theme === 'dark';
    const label = goAhead ? decline ? "🚫 Don't" : '✅ Go ahead' : 'Ship';
    const kind = goAhead ? 'message.answer' : 'message.choose';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plan' }] });
    const receipt = await control({ method: 'agent_message', operation_id: topic + '-question', topic_id: topic, join: true,
      whole_topic: true, sender: facts.agent, read: true, body: question, post_args: { intent: 'ask', addressees: [facts.actor],
        go_ahead: goAhead, divergence_reason: 'The workshop decision belongs on its own cover.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: question,
          options: goAhead ? [] : ['Ship', 'Wait'], default: goAhead ? null : 'Wait', reason: goAhead ? 'The organizer must approve sending.' : null }] } } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const id = receipt.result.message_id;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, hasTouch: phone,
      reducedMotion: ['feedback', 'fast', 'uncertain', 'for-you'].includes(mode) ? 'no-preference' : 'reduce' });
    if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    await context.addInitScript(() => {
      const start = performance.now();
      const events = window.choiceTiming = [];
      const note = (name, detail = '') => events.push({ name, detail, ms: performance.now() - start });
      let active = false;
      document.addEventListener('click', event => {
        if (active || !event.target.closest('button.ask-choice-chip, button.cover-answer, .reaction-choice')) return;
        active = true; note('press');
        const chip = event.target.closest('button.ask-choice-chip, button.cover-answer, .reaction-choice');
        const watchMark = () => {
          const mark = chip.querySelector('.answer-mark');
          if (mark?.dataset.answerMark === 'saved') { note('check'); return; }
          if (mark && getComputedStyle(mark).visibility === 'visible' && !events.some(event => event.name === 'ring')) note('ring');
          if (chip.isConnected && performance.now() - start < 10000) requestAnimationFrame(watchMark);
        };
        requestAnimationFrame(watchMark);
        requestAnimationFrame(() => {
          const cover = document.querySelector('#messages .dossier-cover, [data-window-cover] .dossier-cover');
          const chosen = cover?.querySelector('[data-result="chosen"], .cover-answer.mine');
          note('first-frame', { chosen: chosen?.textContent.trim() ?? null,
            met: !!cover?.querySelector('.cover-wait-met'), saving: cover?.textContent.includes('Saving…') ?? false });
        });
      }, true);
      const fetchSource = window.fetch.bind(window);
      window.fetch = async (input, options) => {
        const url = typeof input === 'string' ? input : input?.url ?? '';
        let message;
        try { message = JSON.parse(options?.body ?? 'null'); } catch {}
        const command = url.endsWith('/api/command') && ['message.choose', 'message.answer'].includes(message?.kind);
        const view = active && url.endsWith('/api/view');
        if (command) note('command-sent', message.kind);
        if (view) note('read-start', message?.name);
        const result = await fetchSource(input, options);
        if (command) {
          const receipt = await result.clone().json();
          note('receipt', message.kind);
          if (receipt.error?.message) note('refused', receipt.error.message);
        }
        if (view) note('read-finish', message?.name);
        return result;
      };
      new MutationObserver(() => {
        if (!active) return;
        const cover = document.querySelector('#messages .dossier-cover, [data-window-cover] .dossier-cover');
        const chosen = cover?.querySelector('[data-result="chosen"], .cover-answer.mine') ??
          document.querySelector('.message-card .reaction-choice.mine');
        if (chosen && !events.some(e => e.name === 'chosen')) note('chosen', chosen.textContent.trim());
        if (cover?.querySelector('.cover-wait-met') && !events.some(e => e.name === 'met')) note('met');
        if (cover?.textContent.includes('Saving…') && !events.some(e => e.name === 'saving')) note('saving');
      }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    const page = await context.newPage();
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(9000);
    await page.goto(facts.origin + '/?topic=' + (mode === 'for-you' ? 't1' : topic));
    await page.locator('body[data-ready=true]').waitFor();
    let cover = page.locator('#messages .dossier-cover').filter({ hasText: question }).first();
    if (mode === 'windows' && !goAhead) {
      const pop = cover.getByRole('button', { name: 'Pop out cover' });
      await pop.focus();
      await pop.press('Enter');
      cover = page.locator(`[data-window-cover="${id}"] .dossier-cover`);
      await cover.waitFor();
    }
    let row;
    if (mode === 'for-you') {
      if (phone) await page.locator('#phone-for-you[aria-haspopup=dialog]').tap();
      else await page.locator('.for-you-window .floating-window-title').click();
      row = page.locator(`.for-you-list-row[data-dossier="${id}"]`);
      cover = row;
    }
    const group = cover.getByRole('group', { name: question, exact: true });
    let button = group.getByRole('button', { name: label, exact: true });
    if (mode === 'windows' && goAhead) {
      const card = page.locator(`#messages .message-card[data-id="${id}"]`);
      await card.locator('.message-author').hover();
      await page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' }).click();
      button = page.locator(`[data-window-message="${id}"]`).getByRole('button', { name: label, exact: true });
    }
    try { await button.waitFor(); }
    catch (error) {
      await page.screenshot({ path: join(output, `${width}-${theme}-${form}-no-control.png`) });
      throw error;
    }
    let trigger = button, feed, reader;
    if (mode === 'surfaces') {
      const card = page.locator(`#messages .message-card[data-id="${id}"]`);
      feed = card.locator(goAhead ? '.message-reactions' : '.message-ask-choices');
      if (!await feed.isVisible()) await card.locator('.stack-head .stack-who').click();
      await feed.waitFor();
      const words = card.locator(':scope > .message-preview');
      await words.click();
      await card.locator('.card-reply-composer').waitFor();
      await words.click();
      reader = page.locator('#reader[open]').locator(goAhead ? '#reader-reactions' : '#reader-ask-choices');
      trigger = reader.getByRole('button', { name: label, exact: true });
      await trigger.waitFor();
    }
    const titleState = page.locator('#topic-description .topic-state');
    const waitCount = page.locator('#outline-only-waiting .n');
    const dossierCount = page.locator('#open-dossiers-count');
    const dossierPopup = page.locator('#open-dossiers-popup');
    const dossierRow = dossierPopup.locator(`[data-open-dossier="${id}"]`);
    let originalCount;
    if (mode === 'waits') {
      await titleState.filter({ hasText: 'Waiting on you' }).waitFor();
      await page.waitForFunction(() => Number(document.querySelector('#outline-only-waiting .n')?.textContent) > 0);
      originalCount = Number(await waitCount.textContent());
      await dossierCount.click();
      await dossierRow.filter({ hasText: 'Waiting on you' }).waitFor();
      await page.keyboard.press('Escape');
      await dossierPopup.waitFor({ state: 'hidden' });
    }
    let release, releaseReads, pendingRead = false, commandCount = 0, readFirst = false;
    const operations = [];
    const held = new Promise(resolve => { release = resolve; });
    const heldReads = new Promise(resolve => { releaseReads = resolve; });
    const changed = 'The question changed while you chose. Read it again, then choose.';
    const interrupted = "That didn't save. Try again.";
    const diagnostic = 'Internal fixture diagnostic';
    await page.route('**/api/view', async route => {
      const view = route.request().postDataJSON();
      if (lostGoAhead && commandCount && view?.name === 'reactions' && view.args?.message_id === id) {
        await heldReads;
      } else if (mode === 'candidate' && commandCount && ['message_acts', 'reactions', 'topic_messages'].includes(view?.name)) {
        pendingRead = true;
        await Promise.all([heldReads, new Promise(resolve => setTimeout(resolve, 2000))]);
      }
      return route.continue();
    });
    await page.route('**/api/command', async route => {
      const command = route.request().postDataJSON();
      if (command?.kind !== kind || command.target?.message_id !== id) return route.continue();
      commandCount++;
      operations.push(command.operation_id);
      if ((mode === 'refusal' || mode === 'waits') && commandCount === 1) {
        if (mode === 'waits') await Promise.all([held, new Promise(resolve => setTimeout(resolve, 2000))]);
        else await new Promise(resolve => setTimeout(resolve, 110));
        return route.fulfill({ status: 409, json: { instance_id: command.instance_id, operation_id: command.operation_id,
          kind, status: 'rejected', recorded: phone, result: null, affected: [], error: {
            code: mode === 'refusal' ? 'REVISION_CONFLICT' : 'QUESTION_CHANGED', message: diagnostic, retryable: false,
          } } });
      }
      if (mode === 'edit') {
        const edited = await control({ method: 'agent_edit', sender: facts.agent, operation_id: topic + '-edit',
          message_id: id, legacy_ask_revision: true, body: 'Which of these plans should we send tomorrow?' });
        assert.equal(edited.status, 'committed', JSON.stringify(edited));
      }
      if (['candidate', 'feedback', 'for-you', 'reduced'].includes(mode)) {
        await Promise.all([held, new Promise(resolve => setTimeout(resolve, 2000))]);
      }
      if (mode === 'uncertain' && commandCount === 1) {
        await held;
        return route.abort();
      }
      if (lostGoAhead) {
        await held;
        const receipt = await (await route.fetch()).json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return route.abort();
      }
      if (mode === 'read-first') {
        await held;
        const receipt = await (await route.fetch()).json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.locator('#messages .message-ask-choices span.ask-choice-chip[data-result=chosen]')
          .filter({ hasText: '✓ Ship' }).waitFor({ state: 'attached' });
        readFirst = true;
        return route.abort();
      }
      if (mode === 'fast') {
        const reply_id = 'fixture-answer';
        const result = goAhead
          ? { message_id: id, answer: decline ? 'no' : 'yes', answer_revision: 1, reply_id }
          : { message_id: id, choice: { ordinal: command.args.ordinal, option: label, reply_id } };
        return route.fulfill({ status: 200, json: { instance_id: command.instance_id, operation_id: command.operation_id,
          kind, status: 'committed', recorded: true, affected: [], result } });
      }
      if (mode === 'surfaces' || mode === 'windows') await held;
      return route.continue();
    });
    const press = async target => {
      if (phone) return target.tap();
      if (mode === 'refusal') await target.focus();
      return target.click();
    };
    const chosenWords = goAhead ? decline ? 'Don’t' : 'Go ahead' : label;
    const selected = group.locator('[data-result="chosen"]');
    const mark = selected.locator('.answer-mark');
    try {
      await press(trigger);
      await page.waitForFunction(() => window.choiceTiming.some(event => event.name === 'first-frame'));
      if (!['baseline', 'edit', 'fast', 'for-you'].includes(mode)) {
        const first = await page.evaluate(() => window.choiceTiming.find(event => event.name === 'first-frame'));
        assert.equal(first.detail.chosen, chosenWords);
        if (!lostGoAhead && !['feedback', 'uncertain', 'reduced', 'refusal', 'surfaces', 'read-first'].includes(mode)) {
          assert.equal(first.detail.met, true);
        }
        assert.equal(first.detail.saving, false);
      }
      if (mode === 'waits') {
        assert.equal(await titleState.count(), 0);
        assert.equal(Number(await waitCount.textContent()), originalCount - 1);
        await group.getByText('Saving…', { exact: true }).waitFor();
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-header.png`) });
        if (phone) await page.locator('#rail-open').tap();
        await page.locator('#outline-only-waiting').waitFor();
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-rail.png`) });
        if (phone) await page.keyboard.press('Escape');
        await dossierCount.click();
        await dossierRow.waitFor();
        assert.equal(await dossierRow.getByText('Waiting on you', { exact: false }).count(), 0);
        assert.doesNotMatch(await dossierRow.getAttribute('aria-label'), /waits on you/);
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-dossiers.png`) });
        await page.keyboard.press('Escape');
        await dossierPopup.waitFor({ state: 'hidden' });
      }
      if (mode === 'surfaces') {
        assert.equal(await page.locator('#reader-origin .question-state:visible').count(), 0);
        for (const copy of [feed, reader, group]) {
          const selection = copy.locator('[data-result="chosen"]');
          assert.equal(await selection.textContent(), chosenWords);
          assert.ok(await copy.locator('[data-result="other"]').count());
        }
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-shared.png`) });
      }
      if (mode === 'windows') {
        const window = page.locator(goAhead ? `[data-window-message="${id}"]` : `[data-window-cover="${id}"]`);
        assert.equal(await window.getByText(chosenWords, { exact: true }).isVisible(), true);
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-window.png`) });
      }
      if (mode === 'candidate') {
        await group.getByText('Saving…', { exact: true }).waitFor();
        const ms = await page.evaluate(() => {
          const find = name => window.choiceTiming.find(event => event.name === name).ms;
          return find('saving') - find('press');
        });
        assert.ok(ms >= 995, `Saving appeared early at ${ms} ms`);
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-saving.png`) });
      }
      if (lostGoAhead || ['feedback', 'uncertain', 'for-you', 'reduced', 'read-first'].includes(mode)) {
        assert.equal(await selected.locator('[data-answer-mark=saved]').count(), 0);
        await mark.filter({ visible: true }).waitFor();
        const ring = await mark.evaluate(element => {
          const style = getComputedStyle(element), box = element.getBoundingClientRect();
          return { width: box.width, height: box.height, animation: style.animationName,
            label: element.parentElement.textContent, top: style.borderTopColor, side: style.borderRightColor };
        });
        if (lostGoAhead || mode === 'reduced' || mode === 'read-first') assert.equal(ring.animation, 'answer-mark-show');
        else assert.match(ring.animation, /answer-mark-spin/);
        assert.equal(ring.label, chosenWords);
        assert.notEqual(ring.top, ring.side);
        assert.ok(ring.width >= 12 && ring.height >= 12);
        if (phone) assert.ok((await selected.boundingBox()).height >= 44);
        if (mode === 'feedback' || mode === 'reduced') {
          const saving = group.getByRole('status').filter({ hasText: 'Saving your answer…' });
          await saving.waitFor();
          assert.equal(await saving.locator('.answer-saving-short').isVisible(), mode === 'reduced');
        }
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-ring.png`) });
      }
    } finally { release(); }
    try {
      if (lostGoAhead || mode === 'uncertain') {
        await group.getByText('Answer unconfirmed. Press the same option again to check.', { exact: true }).waitFor();
        assert.equal(await mark.count(), 0);
        assert.equal(await selected.isEnabled(), true);
        assert.ok(await group.locator('[data-result=other]:disabled').count());
        assert.equal(await selected.textContent(), chosenWords);
        if (lostGoAhead) releaseReads();
        else await press(selected);
      }
      if (lostGoAhead || ['feedback', 'fast', 'uncertain', 'for-you', 'reduced', 'read-first'].includes(mode)) {
        const saved = selected.locator('[data-answer-mark=saved]');
        if (mode === 'read-first') {
          const uncertain = cover.getByText('Answer unconfirmed. Press the same option again to check.', { exact: true });
          await Promise.race([saved.waitFor(), uncertain.waitFor()]);
          assert.equal(await uncertain.count(), 0, 'a lost reply cannot override the confirming read');
        }
        await saved.waitFor();
        assert.equal(await saved.getAttribute('aria-hidden'), 'true');
        const tick = saved.locator('svg[data-glyph=answer-saved]');
        assert.equal(await tick.getAttribute('width'), '13');
        assert.equal(await tick.locator('path').getAttribute('stroke-width'), '2');
        if (mode === 'fast') assert.equal(await page.evaluate(() => window.choiceTiming.some(event => event.name === 'ring')), false);
        if (mode === 'reduced') assert.equal(await saved.evaluate(mark => getComputedStyle(mark).animationName), 'none');
        if (!row) await group.getByRole('status').filter({ hasText: 'Answer saved.' }).waitFor();
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-check.png`) });
        if (row) {
          assert.equal(await row.locator('.for-you-result').count(), 0);
          await row.waitFor({ state: 'detached' });
        }
        if (['feedback', 'uncertain', 'reduced'].includes(mode)) {
          const receipt = page.locator('#messages .cover-wait-receipt').filter({ hasText: `✓ ${chosenWords} · You` });
          await receipt.waitFor();
        }
      }
      if (mode === 'read-first') {
        assert.equal(readFirst, true);
        await mark.waitFor({ state: 'detached' });
        assert.equal(await cover.getByText('Answer unconfirmed. Press the same option again to check.', { exact: true }).count(), 0);
      } else if (lostGoAhead) {
        await group.waitFor({ state: 'detached' });
        assert.equal(await cover.locator('.cover-wait-receipt').count(), 0);
        await page.locator('#messages .message-preview').getByText('✅ Go ahead', { exact: true }).waitFor();
        const events = await page.evaluate(() => window.choiceTiming);
        assert.ok(events.some(event => event.name === 'check'));
        assert.ok(events.every(event => event.name !== 'receipt'));
      } else await page.waitForFunction(() => window.choiceTiming.some(event => event.name === 'receipt'));
      assert.equal(commandCount, mode === 'uncertain' ? 2 : 1);
      if (mode === 'uncertain') assert.equal(operations[0], operations[1]);
      if (mode === 'candidate') {
        await group.getByText('Saving…', { exact: true }).waitFor({ state: 'hidden' });
        await selected.locator('[data-answer-mark=saved]').waitFor();
        assert.equal(await cover.locator('.cover-wait-met').isVisible(), true);
        await group.getByRole('status').filter({ hasText: 'Answer saved.' }).waitFor();
        if (!pendingRead) await page.waitForFunction(() => window.choiceTiming.some(event => event.name === 'read-start' &&
          ['message_acts', 'reactions', 'topic_messages'].includes(event.detail)));
        const readGate = await page.evaluate(() => window.choiceTiming.filter(event =>
          event.name === 'read-finish' && ['message_acts', 'reactions', 'topic_messages'].includes(event.detail) &&
          event.ms > window.choiceTiming.find(item => item.name === 'receipt').ms));
        assert.deepEqual(readGate, []);
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-receipt.png`) });
      } else if (mode === 'waits') {
        await group.getByText(changed, { exact: true }).waitFor();
        await titleState.filter({ hasText: 'Waiting on you' }).waitFor();
        assert.equal(Number(await waitCount.textContent()), originalCount);
        await dossierCount.click();
        await dossierRow.filter({ hasText: 'Waiting on you' }).waitFor();
        await page.keyboard.press('Escape');
      } else if (mode === 'edit') {
        const reason = await page.evaluate(() => window.choiceTiming.find(event => event.name === 'refused')?.detail);
        assert.ok(reason);
        await cover.getByText(changed, { exact: true }).waitFor();
        assert.equal(await cover.getByText(reason, { exact: true }).count(), 0);
        assert.equal(await cover.getByRole('button', { name: 'Try again', exact: true }).count(), 0);
        await page.screenshot({ path: join(output, `${width}-${theme}-edit-refused.png`) });
        await page.waitForFunction(() => !document.querySelector('#messages button.ask-choice-chip[title="Ship"]'));
        assert.equal(await page.getByRole('button', { name: 'Try again', exact: true }).count(), 0);
        await cover.getByText(changed, { exact: true }).waitFor();
        assert.equal(await cover.getByText(reason, { exact: true }).count(), 0);
      } else if (mode === 'refusal') {
        await group.getByText(interrupted, { exact: true }).waitFor();
        await button.waitFor();
        assert.equal(await cover.locator('.cover-wait-met').count(), 0);
        if (!phone) assert.equal(await button.evaluate(node => node === document.activeElement), true);
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-refused.png`) });
        await press(group.getByRole('button', { name: 'Try again', exact: true }));
        await page.waitForFunction(() => window.choiceTiming.filter(event => event.name === 'receipt').length === 2);
        assert.equal(commandCount, 2);
      } else if (['baseline', 'immediate'].includes(mode)) {
        const name = goAhead ? 'reactions' : 'message_acts';
        await page.waitForFunction(name => window.choiceTiming.some(event => event.name === 'read-finish' &&
          event.ms > window.choiceTiming.find(item => item.name === 'receipt')?.ms && event.detail === name), name);
      }
    } catch (error) {
      await page.screenshot({ path: join(output, `${width}-${theme}-${form}-failure.png`) });
      console.error(JSON.stringify((await page.evaluate(() => window.choiceTiming)).filter(event =>
        ['command-sent', 'receipt', 'refused', 'first-frame', 'chosen'].includes(event.name))));
      throw error;
    } finally { releaseReads(); }
    if (mode === 'surfaces') await page.locator('#reader[open]').waitFor({ state: 'hidden' });
    if (mode === 'candidate') await page.waitForFunction(() => window.choiceTiming.some(event =>
      event.name === 'read-finish' && ['message_acts', 'reactions', 'topic_messages'].includes(event.detail) &&
      event.ms - window.choiceTiming.find(item => item.name === 'receipt').ms >= 1900));
    await page.screenshot({ path: join(output, `${width}-${theme}-${form}.png`) });
    const events = await page.evaluate(() => window.choiceTiming);
    assert.deepEqual(faults, []);
    const result = { width, theme, form, events };
    results.push(result);
    await writeFile(join(output, 'timing.json'), JSON.stringify(results, null, 2) + '\n');
    console.log(JSON.stringify(result));
    await context.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
