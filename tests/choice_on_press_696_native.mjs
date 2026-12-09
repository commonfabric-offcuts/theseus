import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, mode = 'candidate'] = process.argv.slice(2);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
const results = [];
try {
  const facts = await control({ method: 'ready' });
  await mkdir(output, { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const cases = ['baseline', 'immediate', 'surfaces'].includes(mode) ? [[1280, 'light']] : [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']];
  for (const [width, theme] of cases) for (const goAhead of [false, true]) {
    const phone = width === 390, form = goAhead ? 'go-ahead' : 'option';
    const topic = `choice-press-${width}-${theme}-${form}`;
    const question = goAhead ? 'Send the plan?' : 'Which plan should we send?';
    const decline = goAhead && theme === 'dark';
    const label = goAhead ? decline ? "🚫 Don't" : '✅ Go ahead' : 'Ship';
    const kind = goAhead ? 'message.answer' : 'message.choose';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plan' }] });
    const receipt = await control({ method: 'agent_message', operation_id: topic + '-question', topic_id: topic, join: true,
      whole_topic: true, read: true, body: question, post_args: { intent: 'ask', addressees: [facts.actor],
        go_ahead: goAhead, divergence_reason: 'The workshop decision belongs on its own cover.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: question,
          options: goAhead ? [] : ['Ship', 'Wait'], default: goAhead ? null : 'Wait', reason: goAhead ? 'The organizer must approve sending.' : null }] } } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const id = receipt.result.message_id;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, hasTouch: phone,
      reducedMotion: 'reduce' });
    if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    await context.addInitScript(() => {
      const start = performance.now();
      const events = window.choiceTiming = [];
      const note = (name, detail = '') => events.push({ name, detail, ms: performance.now() - start });
      let active = false;
      document.addEventListener('click', event => {
        if (active || !event.target.closest('button.ask-choice-chip, button.cover-answer, button.reaction-choice')) return;
        active = true; note('press');
        requestAnimationFrame(() => {
          const cover = document.querySelector('#messages .dossier-cover');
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
          await result.clone().json();
          note('receipt', message.kind);
        }
        if (view) note('read-finish', message?.name);
        return result;
      };
      new MutationObserver(() => {
        if (!active) return;
        const cover = document.querySelector('#messages .dossier-cover');
        const chosen = cover?.querySelector('[data-result="chosen"], .cover-answer.mine') ??
          document.querySelector('#messages .message-card .reaction-choice.mine');
        if (chosen && !events.some(e => e.name === 'chosen')) note('chosen', chosen.textContent.trim());
        if (cover?.querySelector('.cover-wait-met') && !events.some(e => e.name === 'met')) note('met');
        if (cover?.textContent.includes('Saving…') && !events.some(e => e.name === 'saving')) note('saving');
      }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    const page = await context.newPage();
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(9000);
    await page.goto(facts.origin + '/?topic=' + topic);
    const cover = page.locator('#messages .dossier-cover').filter({ hasText: question }).first();
    const group = cover.getByRole('group', { name: question, exact: true });
    const button = group.getByRole('button', { name: label, exact: true });
    await button.waitFor();
    let trigger = button, feed, reader;
    if (mode === 'surfaces') {
      const card = page.locator(`#messages .message-card[data-id="${id}"]`);
      feed = card.locator(goAhead ? '.message-reactions' : '.message-ask-choices');
      if (!await feed.isVisible()) await card.locator('.stack-head .stack-who').click();
      await feed.waitFor();
      await cover.getByRole('link', { name: 'Waits on you' }).click();
      reader = page.locator('#reader:modal').locator(goAhead ? '#reader-reactions' : '#reader-ask-choices');
      trigger = reader.getByRole('button', { name: label, exact: true });
      await trigger.waitFor();
    }
    let release, releaseReads, pendingRead = false, commandCount = 0;
    const held = new Promise(resolve => { release = resolve; });
    const heldReads = new Promise(resolve => { releaseReads = resolve; });
    const changed = 'The question changed. Review it before answering again.';
    await page.route('**/api/view', async route => {
      if (mode === 'candidate' && commandCount && ['message_acts', 'reactions', 'topic_messages'].includes(route.request().postDataJSON()?.name)) {
        pendingRead = true;
        await Promise.all([heldReads, new Promise(resolve => setTimeout(resolve, 2000))]);
      }
      return route.continue();
    });
    await page.route('**/api/command', async route => {
      const command = route.request().postDataJSON();
      if (command?.kind !== kind || command.target?.message_id !== id) return route.continue();
      commandCount++;
      if (mode === 'refusal' && commandCount === 1) {
        await new Promise(resolve => setTimeout(resolve, 110));
        return route.fulfill({ status: 409, json: { instance_id: command.instance_id, operation_id: command.operation_id,
          kind, status: 'rejected', recorded: phone, result: null, affected: [], error: {
            code: 'QUESTION_CHANGED', message: changed, retryable: false,
          } } });
      }
      if (mode === 'candidate') await Promise.all([held, new Promise(resolve => setTimeout(resolve, 2000))]);
      if (mode === 'surfaces') await held;
      return route.continue();
    });
    const press = async target => {
      if (phone) return target.tap();
      if (mode === 'refusal') await target.focus();
      return target.click();
    };
    const chosenWords = goAhead ? decline ? '✓ Don’t' : '✓ Go ahead' : '✓ ' + label;
    try {
      await press(trigger);
      await page.waitForFunction(() => window.choiceTiming.some(event => event.name === 'first-frame'));
      if (mode !== 'baseline') {
        const first = await page.evaluate(() => window.choiceTiming.find(event => event.name === 'first-frame'));
        assert.equal(first.detail.chosen, chosenWords);
        assert.equal(first.detail.met, true);
        assert.equal(first.detail.saving, false);
      }
      if (mode === 'surfaces') {
        for (const copy of [feed, reader, group]) {
          const selection = copy.locator('[data-result="chosen"]');
          assert.equal(await selection.textContent(), chosenWords);
          assert.ok(await copy.locator('[data-result="other"]').count());
        }
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-shared.png`) });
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
    } finally { release(); }
    try {
      await page.waitForFunction(() => window.choiceTiming.some(event => event.name === 'receipt'));
      assert.equal(commandCount, 1);
      if (mode === 'candidate') {
        await group.getByText('Saving…', { exact: true }).waitFor({ state: 'hidden' });
        assert.equal(await group.getByText(chosenWords, { exact: true }).isVisible(), true);
        assert.equal(await cover.locator('.cover-wait-met').isVisible(), true);
        assert.equal(await group.getByText('Answer saved.', { exact: true }).count(), 0);
        if (!pendingRead) await page.waitForFunction(() => window.choiceTiming.some(event => event.name === 'read-start' &&
          ['message_acts', 'reactions', 'topic_messages'].includes(event.detail)));
        const readGate = await page.evaluate(() => window.choiceTiming.filter(event =>
          event.name === 'read-finish' && ['message_acts', 'reactions', 'topic_messages'].includes(event.detail) &&
          event.ms > window.choiceTiming.find(item => item.name === 'receipt').ms));
        assert.deepEqual(readGate, []);
        await page.screenshot({ path: join(output, `${width}-${theme}-${form}-receipt.png`) });
      } else if (mode === 'refusal') {
        await group.getByText(changed, { exact: true }).waitFor();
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
    } finally { releaseReads(); }
    if (mode === 'surfaces') await page.locator('#reader:modal').waitFor({ state: 'hidden' });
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
