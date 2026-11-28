import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const [repo, out, chrome, driver, only = '.*'] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(driver + '/index.mjs'));
const { fixtureControl } = await import(pathToFileURL(repo + '/tests/fixture_control.mjs'));
const { Api } = await import(pathToFileURL(repo + '/web/api.mjs'));
await mkdir(out, { recursive: true });
const report = { source: execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
const question = 'Which schedule should we send to the workshop group before they book travel for next week?';
const options = ['Keep the morning session', 'Move it to Friday afternoon'];
let fixture, channel, browser, failure;
try {
  fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--teardown-observations', out + '/teardown.jsonl'], { cwd: repo });
  channel = fixtureControl(fixture);
  const { control } = channel, facts = await control({ method: 'ready' }), { origin } = facts;
  const api = new Api(facts.token, (url, opts) => fetch(new URL(url, origin), { ...opts, headers: { ...opts?.headers, Origin: origin } }));
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  report.chrome = browser.version();
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const key = width + '-' + colorScheme;
    if (!new RegExp(only).test(key)) continue;
    const mobile = width === 390, topic = 'choices-' + key, title = 'Workshop decisions ' + key;
    const result = { key, images: [], commands: [], errors: [] }; report.cases.push(result);
    await control({ method: 'navigation_topics', topics: [{ id: topic, title }] });
    const ask = await control({ method: 'agent_message', operation_id: 'waiting-ask-' + key, topic_id: topic,
      join: true, whole_topic: true, read: true, body: 'Please choose the schedule to send to the group.',
      post_args: { addressees: [facts.actor], intent: 'ask', go_ahead: false,
        divergence_reason: 'Keep the decision on the workshop schedule together.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: question,
          options, default: options[0], reason: null }] } } });
    assert.equal(ask.status ?? ask.receipt?.status ?? 'committed', 'committed');
    const id = ask.message_id ?? ask.result?.message_id;
    assert.ok(id, JSON.stringify(ask));
    const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 930 }, colorScheme, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
    const page = await context.newPage(); page.setDefaultTimeout(8500);
    page.on('pageerror', error => result.errors.push(error.message));
    const press = target => mobile ? target.tap() : target.click();
    const picture = async (target, name) => {
      const file = key + '-' + name + '.png';
      await target.screenshot({ path: out + '/' + file, animations: 'disabled' });
      result.images.push(file);
    };
    const reader = page.locator('#reader');
    const waitUntil = async (predicate, failureText) => {
      for (let attempt = 0; attempt < 50; attempt++) {
        if (await predicate()) return;
        await page.waitForTimeout(100);
      }
      throw Error(failureText);
    };
    const visit = async query => {
      await page.goto(origin + '/?' + query);
      await page.locator('body[data-ready=true]').waitFor();
    };
    const closedReader = async () => {
      await press(page.locator('#reader-close'));
      await page.locator('#reader[open]').waitFor({ state: 'hidden' });
    };
    const checkNavigation = async () => {
      const workspace = 'waiting-paths-' + key;
      const ordinary = workspace + '-topic', build = workspace + '-build';
      await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace, title: 'Workshop follow-up', team: ['fixture-notebook-agent'] }] });
      await control({ method: 'navigation_topics', topics: [{ id: ordinary, title: 'Planning questions', workspace_id: workspace }] });
      await control({ method: 'light_outcome', outcome: workspace, exists: true, topic: { id: build, title: 'Workshop build' } });
      const pipe = (kind, target, args) => control({ method: 'pipeline', kind: 'pipeline.' + kind, operation_id: workspace + '-' + kind,
        target, workspace_id: workspace, args });
      await pipe('configure', { workspace_id: workspace }, { enabled: true });
      await pipe('stages_set', { workspace_id: workspace }, { stages: [{ stage_id: 'build', name: 'Build' }] });
      const item = await pipe('item_add', { workspace_id: workspace }, { title: 'Workshop build', section: 'now',
        size: 'small', sources: [{ note: 'The workshop build' }] });
      await pipe('piece_start', { workspace_id: workspace }, { numbers: [item.result.number], topic_id: build, stage_id: 'build' });
      const { conversation } = await api.view('conversation', { workspace_id: workspace });
      const seeded = {};
      for (const [name, topicId] of Object.entries({ ordinary, build, conversation: conversation.topic_id })) {
        const body = 'Please choose the workshop schedule for the ' + name + ' check.';
        const sent = await control({ method: 'agent_message', operation_id: workspace + '-' + name, topic_id: topicId,
          whole_topic: true, read: true, body, post_args: { addressees: [facts.actor], intent: 'ask', go_ahead: false,
            divergence_reason: 'Keep the workshop decision together.',
            ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: question,
              options, default: options[0], reason: null }] } } });
        assert.equal(sent.status, 'committed', JSON.stringify(sent));
        seeded[name] = { id: sent.result.message_id, body };
      }
      result.navigation = [];
      const follows = async (label, link, name) => {
        await link.waitFor();
        assert.match(await link.getAttribute('href'), /land=waiting/);
        await press(link);
        await page.locator('#messages .message-card.waiting-landing[data-id="' + seeded[name].id + '"]').waitFor();
        assert.equal(await reader.evaluate(dialog => dialog.open), false);
        result.navigation.push(label);
      };
      const opens = async (label, pill, name) => {
        await pill.waitFor();
        await press(pill);
        await page.locator('#reader[open]').waitFor();
        const info = page.locator('#reader-ask-choices');
        await info.getByText(question, { exact: true }).waitFor();
        assert.equal(await info.getByRole('button', { name: /Keep the morning session.*default/ }).count(), 1);
        await waitUntil(async () => (await page.locator('#source-body').innerText()) === seeded[name].body, 'Wrong Reader source for ' + label);
        const messageParam = new URL(page.url()).searchParams.get('message');
        if (messageParam) assert.equal(messageParam, seeded[name].id);
        result.navigation.push(label);
        await closedReader();
      };
      await visit('workspace=' + workspace);
      if (mobile) await press(page.locator('#rail-open'));
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id="' + workspace + '"] .ol-disclosure');
      await disclosure.waitFor();
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
      if (mobile) await page.locator('#rail-backdrop').tap({ position: { x: 380, y: 500 } });
      await follows('Outcome topic card lands in feed', page.locator('.outcome-topic-card[data-topic-id="' + ordinary + '"]'), 'ordinary');
      await visit('conversation=' + workspace);
      if (mobile) await press(page.locator('#things-open'));
      await follows('Build row lands in feed', page.locator('#things .pipe-builds a[href*="topic=' + build + '"]'), 'build');
      await visit('conversation=' + workspace);
      await opens('Conversation header Waiting opens Reader', page.locator('#topic-description a.topic-state'), 'conversation');
      // The current overview hides the standing panel whenever its media
      // enhancement is available. Exercise the real pill in its fallback.
      await page.addInitScript(() => {
        const media = window.matchMedia.bind(window);
        window.matchMedia = query => query === 'all' ? undefined : media(query);
      });
      await visit('workspace=' + workspace);
      await opens('Outcome Waiting opens Reader in standing layout', page.locator('#outcome-standing .state-line button.state-question'), 'ordinary');
      if (mobile) {
        await visit('topic=' + facts.topic_id);
        await press(page.locator('#rail-open'));
        await opens('Phone drawer Waiting opens Reader', page.locator('#outline .ol-outcome[data-workspace-id="' + workspace + '"] .ol-waiting'), 'build');
      }
    };
    try {
      await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      await visit('topic=' + facts.topic_id);
      if (mobile) await press(page.locator('#rail-open'));
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
      await disclosure.waitFor();
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
      const railLink = page.locator('#outline a[data-topic-id="' + topic + '"]:visible');
      await railLink.waitFor();
      assert.match(await railLink.getAttribute('href'), /land=waiting/);
      await press(railLink);
      const lit = page.locator('#messages .message-card.waiting-landing');
      await lit.waitFor();
      assert.equal(await reader.evaluate(dialog => dialog.open), false);
      await picture(page, 'topic-click');
      await lit.waitFor({ state: 'hidden' });
      const cover = page.locator('#messages .dossier-cover').filter({ hasText: question }).first();
      const row = cover.getByRole('group', { name: question });
      const morning = row.getByRole('button', { name: /Keep the morning session.*default/ });
      const friday = row.getByRole('button', { name: options[1], exact: true });
      const other = row.getByRole('button', { name: 'Other…' });
      await morning.waitFor();
      assert.equal(await row.locator('button').count(), 3);
      result.targets = [];
      for (const button of [morning, friday, other]) {
        const size = await button.boundingBox();
        result.targets.push([size.width, size.height]);
        if (mobile) assert.ok(size.width >= 44 && size.height >= 44, JSON.stringify(size));
      }
      assert.equal(await cover.getByText('Options:', { exact: false }).count(), 0);
      await picture(cover, 'cover');
      await press(cover.getByRole('link', { name: 'Waits on you' }));
      await page.locator('#reader[open]').waitFor();
      const info = page.locator('#reader-ask-choices');
      await info.getByText(question, { exact: true }).waitFor();
      assert.equal(await info.getByRole('button', { name: /Keep the morning session.*default/ }).count(), 1);
      assert.equal(await info.getByRole('button', { name: options[1], exact: true }).count(), 1);
      assert.equal(await page.locator('#source-body').innerText(), 'Please choose the schedule to send to the group.');
      await picture(reader, 'waiting-pill-reader');
      const chooseInReader = key === '390-light';
      if (!chooseInReader) await closedReader();
      const choiceHost = chooseInReader ? info : cover;
      const actionRow = choiceHost.getByRole('group', { name: question });
      const actionFriday = actionRow.getByRole('button', { name: options[1], exact: true });
      if (key === '390-dark') {
        await press(other);
        await page.locator('#reader[open]').waitFor();
        const field = page.locator('#writing-body');
        await waitUntil(async () => (await field.inputValue()).includes('> ' + question), 'Other did not quote the full question');
        assert.equal(await field.evaluate(el => el === document.activeElement), true);
        await picture(reader, 'other-reply');
        await press(page.locator('#reader-close'));
        await page.locator('#reader[open]').waitFor({ state: 'hidden' });
      }
      let release, started, refused = false;
      const held = new Promise(resolve => { release = resolve; });
      const startedPromise = new Promise(resolve => { started = resolve; });
      await page.route('**/api/command', async route => {
        if (route.request().method() !== 'POST') return route.continue();
        const command = route.request().postDataJSON();
        if (command?.kind !== 'message.choose') return route.continue();
        result.commands.push(command);
        if (key === '1280-dark' && !refused) {
          refused = true;
          return route.fulfill({ json: { instance_id: facts.instance_id, status: 'rejected', recorded: true,
            error: { code: 'FIXTURE_REFUSAL', message: 'This answer was refused in the test.' } } });
        }
        started();
        await held;
        await route.continue();
      });
      if (key === '1280-dark') {
        await press(friday);
        await row.getByRole('status').getByText('This answer was refused in the test').waitFor();
        assert.equal(await friday.isEnabled(), true);
        await picture(cover, 'refusal');
      }
      if (mobile) await press(actionFriday);
      else {
        await morning.focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await friday.evaluate(el => el === document.activeElement), true);
        assert.equal(await friday.evaluate(el => getComputedStyle(el).outlineWidth), '2px');
        await picture(cover, 'keyboard');
        await page.keyboard.press(key === '1280-light' ? 'Enter' : 'Space');
      }
      let commandTimeout;
      try {
        await Promise.race([startedPromise, new Promise((_, reject) => {
          commandTimeout = setTimeout(() => reject(Error('No choice command was sent')), 8500);
        })]);
      } finally { clearTimeout(commandTimeout); }
      try {
        await actionRow.getByRole('button', { name: /sending/ }).waitFor();
        assert.equal(await actionRow.locator('button:disabled').count(), 3);
        assert.equal(await row.locator('button:disabled').count(), 3);
        await picture(choiceHost, 'sending');
      } finally { release(); }
      const answered = page.locator('#messages .ask-choice-group').filter({ hasText: 'answered by' }).first();
      await answered.waitFor();
      assert.equal(await answered.locator('button').count(), 0);
      assert.match(await answered.locator('[data-result=chosen]').innerText(), /✓ Move it to Friday afternoon/);
      if (chooseInReader) {
        const readerAnswer = info.locator('.ask-choice-group').filter({ hasText: 'answered by' });
        await readerAnswer.waitFor();
        assert.equal(await readerAnswer.locator('button').count(), 0);
        assert.match(await readerAnswer.locator('[data-result=chosen]').innerText(), /✓ Move it to Friday afternoon/);
        await picture(readerAnswer, 'reader-answered');
        await closedReader();
      }
      await picture(answered, 'answered');
      const actual = (await api.view('topic_messages', { topic_id: topic })).items.filter(item => item.reply_to === id);
      assert.equal(actual.length, 1, JSON.stringify(actual));
      assert.equal(actual[0].body, options[1]);
      assert.equal(actual[0].ask_choice.ordinal, 1);
      assert.equal(actual[0].author_id, facts.actor);
      assert.equal(result.commands.length, key === '1280-dark' ? 2 : 1);
      for (const command of result.commands) {
        assert.deepEqual(command.target, { message_id: id });
        assert.equal(command.expected.message_revision, 1);
        assert.deepEqual(command.args, { ordinal: 1 });
        delete command.expected.authority;
      }
      if (key === '1280-light' || key === '390-dark') await checkNavigation();
      assert.deepEqual(result.errors, []);
    } catch (error) {
      result.failure = error.stack;
      await page.screenshot({ path: out + '/' + key + '-failure.png' }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} catch (error) { failure = error; report.failure = error.stack; }
finally {
  if (browser) { await browser.close(); report.browserClosed = !browser.isConnected(); }
  if (fixture) { fixture.stdin.end(); report.fixture = await channel.exit; }
  await writeFile(out + '/native.json', JSON.stringify(report, null, 2) + '\n');
}
if (failure) throw failure;
assert.equal(report.browserClosed, true);
assert.equal(report.fixture.code, 0);
assert.equal(report.fixture.signal, null);
assert.equal(channel.errors(), '');
console.log(JSON.stringify({ cases: report.cases.length, browserClosed: report.browserClosed, fixture: report.fixture }));
