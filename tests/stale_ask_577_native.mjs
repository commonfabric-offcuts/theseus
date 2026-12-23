import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [repo, out, chrome, driver, only = '.*'] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(join(driver, 'index.mjs')));
const { fixtureControl } = await import(pathToFileURL(join(repo, 'tests/fixture_control.mjs')));
const { Api } = await import(pathToFileURL(join(repo, 'web/api.mjs')));
const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const report = { head, cases: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live'], { cwd: repo });
const { control, exit, errors } = fixtureControl(fixture);
const question = 'Which route should the team use?';
const options = ['East entrance', 'West entrance'];
let browser;

async function exercise(facts, width, theme, surface, api) {
  const name = `${width}-${theme}-${surface}`;
  const record = { name, commands: [] };
  report.cases.push(record);
  const mobile = width === 390;
  const formal = surface === 'decision';
  const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 930 }, reducedMotion: 'reduce',
    colorScheme: theme === 'paper' ? 'light' : 'dark', hasTouch: mobile, timezoneId: 'UTC' });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  if (theme === 'paper') await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
  const press = button => mobile ? button.tap() : button.click();
  try {
    const topic = `stale-577-${name}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Route decision' }] });
    const ask = await control({ method: 'agent_message', operation_id: topic, topic_id: topic, join: true,
      whole_topic: true, read: true, body: question, post_args: {
        addressees: [facts.actor], intent: 'ask', go_ahead: formal,
        divergence_reason: 'Keep the route decision in its own dossier.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{
          actor_id: facts.actor, text: question, options: formal ? [] : options,
          default: formal ? 'Go ahead' : options[0], reason: formal ? 'Uses the go-ahead buttons.' : null,
        }] },
      } });
    assert.equal(ask.status, 'committed', JSON.stringify(ask));
    const id = ask.result.message_id;
    page.on('request', request => {
      if (request.method() !== 'POST' || !request.url().endsWith('/api/command')) return;
      const command = request.postDataJSON();
      if (['message.close_stale', 'message.reopen_stale'].includes(command.kind)) record.commands.push(command.kind);
    });
    await page.goto(facts.origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const cover = page.locator('#messages .dossier-cover').filter({ hasText: question }).first();
    const card = page.locator(`#messages .message-card[data-id="${id}"]`);
    const cardChoices = card.locator('.message-ask-choices');
    const reader = page.locator('#reader-ask-choices');
    if (surface === 'reader') {
      await press(cover.locator('.cover-wait-source'));
      await page.locator('#reader[open]').waitFor();
    }
    if (surface === 'card' && !await cardChoices.getByRole('button', { name: 'Close as stale' }).isVisible()) {
      await press(card.locator('.stack-head .stack-who'));
    }
    const host = { cover, card: cardChoices, reader, decision: cover }[surface];
    const group = host.locator(`.ask-choice-group[aria-label="${question}"]`);
    const close = group.getByRole('button', { name: 'Close as stale' });
    await close.waitFor();
    const buttonBox = await close.boundingBox(), groupBox = await group.boundingBox();
    const minimum = mobile ? 44 : 24;
    assert.ok(buttonBox.width >= minimum && buttonBox.height >= minimum, JSON.stringify(buttonBox));
    if (surface === 'cover' || formal) {
      assert.equal(await close.textContent(), 'Close as stale');
      assert.equal(await close.evaluate(b => b.previousElementSibling.textContent), 'Snooze');
    } else {
      assert.equal(await close.textContent(), '×');
      assert.ok(Math.abs(buttonBox.x + buttonBox.width - groupBox.x - groupBox.width) <= 2);
    }
    if (formal) assert.equal(await group.locator('button.cover-answer').count(), 2);
    await group.screenshot({ path: join(out, name + '-waiting.png') });
    await press(close);
    const reopen = group.getByRole('button', { name: 'Reopen' });
    if (surface === 'card') {
      // Wait for the response to fold the original ask before reopening its card.
      const stack = page.locator(`#messages .reply-stack[data-stack="${id}"]`);
      await press(stack.locator(':scope > .stack-record-toggle[aria-expanded="false"]'));
      await press(card.locator('.stack-record-row'));
    }
    await reopen.waitFor();
    assert.equal(await group.locator('.ask-choice-chip[aria-disabled=true]').count(), formal ? 0 : 2);
    assert.equal(await group.locator('[data-result=chosen]').count(), 0);
    assert.match(await group.locator('.ask-choice-status').first().innerText(), /^Closed as stale · .+ · Reopen$/s);
    await group.screenshot({ path: join(out, name + '-closed.png') });
    const ended = await api.view('source', { kind: 'message', id });
    assert.equal(ended.question.state, 'answered');
    const selected = ended.question.choice_rows[0].answer;
    assert.equal(selected.kind, 'stale');
    const reply = await api.view('source', { kind: 'message', id: selected.reply_id });
    assert.equal(reply.reply_to, id);
    assert.match(reply.body, /thinks these choices are stale\. Reopen if that’s wrong\./);
    if (mobile) {
      await reopen.scrollIntoViewIfNeeded();
      const bounds = await reopen.boundingBox();
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2 - 18;
      assert.equal(await reopen.evaluate(button => getComputedStyle(button, '::before').height), '44px');
      assert.equal(await reopen.evaluate((button, point) =>
        button.contains(document.elementFromPoint(point.x, point.y)), { x, y }), true);
      await page.touchscreen.tap(x, y);
    } else await reopen.press('Enter');
    const first = formal ? group.locator('button.cover-answer').first() : group.getByRole('button', { name: /East entrance/ });
    await first.waitFor();
    await page.waitForFunction(el => el === document.activeElement, await first.elementHandle());
    const returned = await api.view('source', { kind: 'message', id });
    assert.equal(returned.question.state, 'waiting');
    assert.deepEqual(returned.question.waiting_on, [facts.actor]);
    assert.ok(returned.question.choice_rows[0].can_close_stale);
    assert.deepEqual(record.commands, ['message.close_stale', 'message.reopen_stale']);
    assert.deepEqual(pageErrors, []);
  } catch (error) {
    record.error = error.stack;
    await page.screenshot({ path: join(out, name + '-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (url, opts) => fetch(new URL(url, facts.origin),
    { ...opts, headers: { ...opts?.headers, Origin: facts.origin } }));
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  for (const [width, theme, surface] of [
    [390, 'paper', 'reader'], [390, 'bookends', 'cover'], [1280, 'paper', 'card'], [1280, 'bookends', 'cover'],
    [1280, 'paper', 'decision'],
  ]) {
    if (new RegExp(only).test(`${width}-${theme}-${surface}`)) await exercise(facts, width, theme, surface, api);
  }
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.errors = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.fixture.code, 0);
assert.equal(report.errors, '');
console.log(JSON.stringify(report));
