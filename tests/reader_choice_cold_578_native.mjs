import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, check] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { cases: [] };
const choices = ['Keep the early appointment', 'Use the later appointment'];
let browser;

try {
  const { origin, actor, token } = await control({ method: 'ready' });
  const api = new Api(token, (url, options) => fetch(new URL(url, origin), {
    ...options, headers: { ...options?.headers, Origin: origin },
  }));
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const cases = [[390, 'land'], [1280, 'land'], [1280, 'interrupt'], [1280, 'refuse']];
  for (const [width, mode] of cases) {
    if (check && check !== mode) continue;
    const topic = `choice-cold-${width}-${mode}`;
    const result = { width, mode, anchored: [], commands: [], errors: [] };
    report.cases.push(result);
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Appointment notes' }] });
    const post = async (key, body, postArgs = {}) => {
      const receipt = await control({ method: 'agent_message', operation_id: topic + '-' + key, topic_id: topic,
        join: true, whole_topic: true, read: true, body,
        post_args: { divergence_reason: 'A separate fixture note.', ...postArgs } });
      assert.equal(receipt.status, 'committed');
      return receipt.result.message_id;
    };
    const question = 'Which appointment should we keep?';
    const ask = await post('ask', question, { intent: 'ask', go_ahead: false, addressees: [actor],
      ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: question,
        options: choices, default: choices[0], reason: null }] } });
    const source = await api.view('source', { kind: 'message', id: ask });
    for (let index = 0; index < 45; index++) await post('update-' + index, `Appointment update ${index}.`);
    const href = origin + '/?' + new URLSearchParams({ topic, message: ask });
    await post('opener', `[Read the older Ask](${href})`);

    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 850 }, hasTouch: phone,
      isMobile: phone, reducedMotion: 'reduce' });
    let releasePage;
    const heldPage = new Promise(resolve => { releasePage = resolve; });
    const page = await context.newPage();
    page.on('pageerror', error => result.errors.push(error.message));
    page.setDefaultTimeout(8000);
    const press = target => phone ? target.tap() : target.click();
    const anchored = request => {
      const { name, args } = request.postDataJSON();
      return name === 'topic_messages' && args.topic_id === topic && args.cursor === source.seq + 1 &&
        args.direction === 'before';
    };
    try {
      await page.route('**/api/view', async route => {
        if (anchored(route.request())) {
          result.anchored.push(route.request().postDataJSON().args);
          if (mode === 'interrupt') await heldPage;
          if (mode === 'refuse') {
            return route.fulfill({ status: 422, json: { error: { message: 'The answered card could not be loaded.' } } });
          }
        }
        return route.continue();
      });
      page.on('request', request => {
        if (request.url().endsWith('/api/command') && request.postDataJSON()?.kind === 'message.choose') {
          result.commands.push(request.postDataJSON());
        }
      });
      const card = page.locator(`#messages .message-card[data-id="${ask}"]`);
      const reader = page.locator('#reader');
      await page.goto(origin + '/?' + new URLSearchParams({ topic }));
      await page.locator('body[data-ready=true]').waitFor();
      const opener = page.getByRole('link', { name: 'Read the older Ask', exact: true });
      await opener.waitFor();
      assert.equal(await card.count(), 0, 'the old Ask is outside the initial feed');
      await press(opener);
      const pick = reader.getByRole('button', { name: choices[1], exact: true });
      await pick.waitFor();
      assert.equal(await card.count(), 0, 'opening a normal same-topic link leaves the feed window in place');
      assert.equal(result.anchored.length, 0);
      const pageStarted = mode === 'interrupt'
        ? page.waitForRequest(request => request.url().endsWith('/api/view') && anchored(request))
        : null;
      const refusedPage = mode === 'refuse'
        ? page.waitForResponse(response => response.url().endsWith('/api/view') && anchored(response.request()))
        : null;
      pageStarted?.catch(() => {});
      refusedPage?.catch(() => {});
      await press(pick);
      await reader.waitFor({ state: 'hidden' });
      if (mode === 'interrupt') {
        await pageStarted;
        await page.keyboard.press('Tab');
        const focus = await page.evaluateHandle(() => document.activeElement);
        const pageResponse = page.waitForResponse(response => response.url().endsWith('/api/view') && anchored(response.request()));
        releasePage();
        await (await pageResponse).finished();
        await page.waitForTimeout(200);
        assert.equal(await focus.evaluate(node => node === document.activeElement), true, 'a newer gesture keeps its focus');
        assert.equal(await card.count(), 0, 'the obsolete page read leaves the feed window alone');
        result.keptNewFocus = true;
      } else if (refusedPage) {
        const response = await refusedPage;
        assert.equal(response.status(), 422);
        await response.finished();
        await page.waitForTimeout(200);
        assert.equal(await page.locator('#app-status').isVisible(), false, 'a refused focus read stays quiet');
        assert.equal(await opener.evaluate(node => node === document.activeElement), true, 'focus stays on the opener');
        result.refusalStayedQuiet = true;
      } else {
        await card.waitFor({ state: 'visible' });
        assert.equal(await card.evaluate(node => node === document.activeElement), true, 'the anchored Ask card takes focus');
        assert.equal(await card.locator('[data-result=chosen]').innerText(), '✓ ' + choices[1]);
        result.focusedAnswer = true;
      }
      assert.equal(result.anchored.length, 1);
      assert.equal(result.anchored[0].audience, 'all');
      assert.equal(result.anchored[0].limit, 30);
      assert.equal(result.commands.length, 1);
      assert.equal(result.commands[0].target.message_id, ask);
      assert.equal((await api.view('source', { kind: 'message', id: ask })).question.choice_rows[0].answer.option, choices[1]);
      assert.deepEqual(result.errors, []);
    } catch (error) {
      result.failure = error.stack;
      await page.screenshot({ path: join(out, `failure-${width}-${mode}.png`) }).catch(() => {});
      throw error;
    } finally {
      releasePage();
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.browserClosed = !browser?.isConnected();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.fixture.code, 0);
assert.equal(report.fixtureErrors, '');
