// Disposable browser checks. Use the same script on the predecessor and candidate.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, mode = 'all'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine) && ['all', 'feed', 'direct', 'normal'].includes(mode));
const build = pencilBuild(['inline-composer.mjs', 'pencil-conversation.mjs', 'person-pages.css']);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE + "/index.mjs");
await mkdir(output, { recursive: true });
const browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const results = [];
const ticks = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function check(width, look, colorScheme, kind, run) {
  const phone = width === 390, key = [width, look, colorScheme, kind].join('-');
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
    isMobile: phone, ignoreHTTPSErrors: true, reducedMotion: 'reduce', colorScheme });
  const record = { key, buttons: [], errors: [] };
  results.push(record);
  page.on('pageerror', error => record.errors.push(error.message));
  page.setDefaultTimeout(6500);
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  const press = el => phone ? el.tap() : el.click();
  const drawer = async () => { if (phone && !await page.locator('#rail.open').count()) await press(page.locator('#rail-open')); };
  const get = name => page.locator('#inline-' + name);
  const send = get('send'), field = get('writing-body');
  const shot = name => page.screenshot({ path: join(output, key + '-' + name + '.png'), animations: 'disabled' });
  async function open(url) {
    await page.goto(url);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme:dark)').matches), colorScheme === 'dark');
  }
  async function button(stage, expected, disabled, capture = false) {
    await send.waitFor();
    await ticks(page);
    const name = kind === 'direct' && expected === 'Send' ? 'Send message' : expected;
    const state = await send.evaluate(node => {
      const style = getComputedStyle(node), box = node.getBoundingClientRect();
      const matches = (attr, variable) => {
        if (!node.closest('#messages[data-direct]')) return false;
        const probe = document.createElement('span');
        probe.style.color = 'var(' + variable + ')';
        node.parentElement.append(probe);
        const same = style[attr] === getComputedStyle(probe).color;
        probe.remove();
        return same;
      };
      return { word: node.querySelector('.send-word').textContent, aria: node.getAttribute('aria-label'),
        disabled: node.disabled, width: box.width, height: box.height, arrow: getComputedStyle(node, '::before').content,
        own: matches('backgroundColor', '--dm-own'), soft: matches('backgroundColor', '--soft'), muted: matches('color', '--muted') };
    });
    state.nativeName = await send.and(page.getByRole('button', { name, exact: true })).count() === 1;
    record.buttons.push({ stage, ...state });
    if (capture) {
      if (kind === 'normal') await send.scrollIntoViewIfNeeded();
      await shot(stage);
    }
    assert.equal(state.word, expected, stage);
    assert.ok(state.nativeName, stage + ' accessible name ' + name);
    if (disabled !== undefined) assert.equal(state.disabled, disabled, stage);
    return state;
  }
  try {
    await run({ page, phone, press, drawer, get, field, send, open, button, shot, record });
    assert.deepEqual(record.errors, []);
    console.log(key, 'passed');
  } catch (error) {
    await shot('failure').catch(() => {});
    throw error;
  } finally { await page.close(); }
}

async function signOut(width, look, scheme, kind) {
  const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/people_passkeys_358.py', '--return-check'],
    { env: { ...process.env, PYTHONPATH: process.cwd() }, stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(child, 'exit'), lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function receive() {
    const { value, done } = await lines.next();
    assert.equal(done, false);
    const data = JSON.parse(value);
    assert.equal(data.error, undefined);
    return data;
  }
  try {
    const { origin, topic } = await receive();
    async function exercise({ page, press, drawer, phone, field, open, button, record }) {
      const direct = record.key.endsWith('-direct');
      async function start(device) {
        child.stdin.write(JSON.stringify({ operation: 'return_session', person: 'alice', device }) + '\n');
        await page.context().addCookies([{ url: origin, name: '__Host-theseus-session', value: (await receive()).value,
          secure: true, httpOnly: true, sameSite: 'Lax' }]);
        await open(origin + '/?topic=' + topic);
        if (direct) {
          await drawer();
          await press(page.locator(':is(.person-row,.person-tile)[data-person-id="owner"]:visible').first());
          await press(page.locator('.person-message:enabled'));
          await page.locator('#messages[data-direct] #inline-writing-body:focus').waitFor();
        }
      }
      await start('first');
      const empty = await button('empty', 'Send', true);
      const saved = page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON()?.kind === 'draft.save');
      await field.fill('Keep the draft when signing out.');
      assert.equal((await (await saved).json()).status, 'committed');
      const filled = await button('filled', 'Send', false, true);
      await drawer();
      await press(page.locator('#settings-open'));
      if (phone) await press(page.locator('#settings-dialog nav [data-section]').first());
      // Keep the old document only for the sign-out frame. The account
      // action, server response and draft parking run normally.
      await page.route(origin + '/', route => route.request().isNavigationRequest()
        ? route.abort('aborted') : route.continue());
      const response = page.waitForResponse(res => res.url() === origin + '/api/auth/sign-out');
      const redirect = page.waitForRequest(req => req.isNavigationRequest() && req.url() === origin + '/');
      await press(page.locator('#person-sign-out'));
      assert.equal((await response).status(), 200);
      await redirect;
      await page.locator('body[data-people-session=signed-out] #people-signed-out').waitFor();
      if (phone && await page.locator('#rail.open').count()) await press(page.locator('#rail-close'));
      assert.equal(await field.inputValue(), 'Keep the draft when signing out.');
      const parked = await button('signed-out', 'Sign in to send', true, true);
      if (direct) {
        assert.ok(empty.own && filled.own && parked.soft && parked.muted);
        assert.match(parked.arrow, /↑/);
        for (const key of ['width', 'height', 'arrow']) assert.equal(parked[key], filled[key]);
      }
      await page.unroute(origin + '/');
      await page.goto(origin + '/');
      await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
      await start('second');
      await button('reopened', 'Send');
    }
    await check(width, look, scheme, kind, exercise);
  } finally {
    child.stdin.end();
    assert.equal((await exit)[0], 0);
  }
}

async function feed() {
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  try {
    const { origin, instance_id, token, agent } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin), { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const workspace = { workspace_id: 'w1' };
    let version = (await api.view('workspace', workspace)).workspace.version;
    for (const kind of ['workspace.member_set', 'workspace.coordinator_set']) {
      const answer = await api.command({ v: 1, instance_id, kind, operation_id: 'label-' + kind, target: workspace,
        expected: { authority: { authority_id, authority_epoch }, workspace_revision: version },
        args: { actor_id: agent, ...(kind === 'workspace.member_set' && { present: true }) } });
      assert.equal(answer.status, 'committed');
      version = answer.result.version;
    }
    const topics = [{ id: 'harbor', title: 'Harbor reports' }, { id: 'away', title: 'Other work' },
      ...[390, 1280].map(width => ({ id: 'station-' + width, title: 'Station ' + width, participants: [agent] }))];
    for (const response of await control({ method: 'navigation_topics', topics })) assert.equal(response.status, 'committed');
    for (const width of [390, 1280]) {
      const id = 'station-' + width;
      assert.equal((await control({ method: 'agent_page', topic_id: id, operation_id: 'note-' + width,
        item_id: 'inspection-' + width, title: 'Inspection notes', body: 'Check the quay.' })).status, 'committed');
      await check(width, 'paper', 'light', 'feed', async ({ page, press, drawer, get, send, field, open, button, record }) => {
        const saved = page.locator('#inline-save-state[data-save=saved]'), sheet = page.locator('#new-message-sheet[open]');
        const switchTo = async (topic, title) => {
          await drawer();
          const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
          if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
          await page.evaluate(title => {
            const frames = [];
            let frame;
            function read() {
              const node = document.querySelector('#inline-send'), word = node?.querySelector('.send-word')?.textContent;
              if (document.getElementById('topic-title')?.textContent.includes(title) && node?.getClientRects().length &&
                  getComputedStyle(node).visibility === 'visible') frames.push([word, node.getAttribute('aria-label') ?? word]);
              frame = requestAnimationFrame(read);
            }
            window.finishSwitch = () => { cancelAnimationFrame(frame); return frames; };
            read();
          }, title);
          await press(page.locator('#outline a[data-topic-id="' + topic + '"]').first());
          await page.locator('body[data-ready=true] #topic-title').filter({ hasText: title }).waitFor();
          await field.waitFor();
          // The restored draft can still be checking after the topic appears.
          // Sample every frame through that check before testing readiness.
          if (topic === id) await page.locator('#inline-send:enabled').waitFor();
          await ticks(page);
          const frames = await page.evaluate(() => window.finishSwitch());
          record[topic] = frames;
          const expected = topic === id ? 'Ask' : 'Send';
          assert.ok(frames.length && frames.every(([word, name]) => word === expected && name === expected), JSON.stringify(frames));
        };
        const choice = async name => {
          await press(get('who-chip'));
          await press(get('intent-row').locator('[data-intent="' + name + '"]'));
          if (await get('who-done').isVisible()) await press(get('who-done'));
        };
        const type = async (text, stage) => {
          await saved.waitFor({ state: 'attached' });
          await ticks(page);
          await send.evaluate(node => {
            const word = node.querySelector('.send-word'), who = document.getElementById('inline-who-chip');
            const frames = [], writes = [];
            const observer = new MutationObserver(changes => writes.push(...changes.map(c => c.type)));
            observer.observe(word, { childList: true, subtree: true, characterData: true });
            observer.observe(node, { attributes: true, attributeFilter: ['aria-label'] });
            const bounds = el => {
              const { x, y, width, height } = el.getBoundingClientRect();
              return [x, y, width, height];
            };
            let timer;
            function sample() {
              frames.push([word.textContent, node.getAttribute('aria-label') ?? word.textContent,
                ...bounds(node), ...bounds(who), ...bounds(document.getElementById('inline-writing-body'))]);
              timer = requestAnimationFrame(sample);
            }
            sample();
            window.finishSamples = () => { observer.disconnect(); cancelAnimationFrame(timer); return { frames, writes }; };
          });
          const held = Promise.withResolvers();
          const match = req => req.url().endsWith('/api/command') && req.postDataJSON()?.kind === 'draft.save';
          const handler = async route => { if (match(route.request())) await held.promise; await route.continue(); };
          await page.route('**/api/command', handler);
          const committed = page.waitForResponse(res => match(res.request()));
          try {
            const saving = page.waitForRequest(match);
            await field.fill(text);
            await saving;
            await button(stage + '-saving', 'Ask');
          } finally { held.resolve(); }
          assert.equal((await (await committed).json()).status, 'committed');
          await page.unroute('**/api/command', handler);
          await saved.waitFor({ state: 'attached' });
          await button(stage + '-saved', 'Ask', false, true);
          const trace = await page.evaluate(() => window.finishSamples());
          record[stage] = trace;
          assert.deepEqual(trace.writes, []);
          assert.ok(trace.frames.length > 2);
          assert.ok([4, 5, 8, 9, 12, 13].every(i => trace.frames[0][i] > 0), 'the sampled controls are visible');
          assert.equal(new Set(trace.frames.map(frame => JSON.stringify(frame))).size, 1, stage + ' row moved');
        };
        await open(origin + '/?topic=' + id);
        await button('empty', 'Send', true);
        await field.fill('Check the quay.');
        const nameAgent = async () => {
          await press(get('who-chip'));
          const narrow = await get('recipient-open').isVisible();
          if (narrow) await press(get('recipient-open'));
          await press(get('recipient-chips').locator('[data-name="' + agent + '"]'));
          if (narrow) await press(get('recipient-done'));
          if (await get('who-done').isVisible()) await press(get('who-done'));
        };
        await nameAgent();
        await choice('ask');
        await button('named', 'Ask', false);
        await type('Check the quay today.', 'ordinary');
        await switchTo('away', 'Other work');
        await button('away', 'Send', true);
        await switchTo(id, 'Station ' + width);
        await button('restored', 'Ask', false, true);
        await choice('tell');
        await button('tell', 'Tell', false);
        await press(get('who-chip'));
        await press(get('recipient-everyone'));
        if (await get('who-done').isVisible()) await press(get('who-done'));
        await button('everyone', 'Send', false);
        await nameAgent();
        await choice('whisper');
        await button('whisper', 'Whisper', false);
        await choice('ask');
        await page.keyboard.press('Alt+KeyD');
        await sheet.waitFor();
        await field.fill('Check the quay today. #Harbor');
        await press(page.getByRole('listbox', { name: 'Topics and outcomes' }).getByRole('option').first());
        await get('post-destination').waitFor();
        await button('destination', 'Ask');
        await type('Check the quay now.', 'routed');
        const posts = [], hold = Promise.withResolvers();
        const isPost = req => req.url().endsWith('/api/command') && req.postDataJSON()?.kind === 'message.post';
        await page.route('**/api/command', async route => {
          if (!isPost(route.request())) return route.continue();
          posts.push(route.request().postDataJSON().operation_id);
          if (posts.length > 1) return route.continue();
          await hold.promise;
          await route.fulfill({ json: { recorded: false, status: 'refused', error: { message: 'No confirmation.' } } });
        });
        try {
          const posted = page.waitForRequest(isPost);
          await press(send);
          await posted;
          await button('sending', 'Ask', true);
        } finally { hold.resolve(); }
        await send.filter({ hasText: 'Retry send' }).waitFor();
        await button('retry', 'Retry send', false, true);
        record.retryNotice = await get('notice').innerText();
        assert.match(record.retryNotice, /Choose Retry send to try the same post again\./);
        await press(send);
        await get('post-destination-open').waitFor();
        assert.equal(posts.length, 2);
        assert.equal(posts[0], posts[1]);
        record.sameOperation = true;
        await button('sent', 'Send', true);
        await press(get('kind-note-card'));
        await get('note-page').waitFor();
        await button('new-page', 'Start page');
        await get('note-page').selectOption('inspection-' + width);
        await button('note', 'Add card', undefined, true);
      });
    }
  } finally {
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

try {
  if (mode !== 'feed') for (const width of mode === 'all' ? [390, 1280] : [390]) {
    if (mode !== 'direct') await signOut(width, 'paper', 'light', 'normal');
    if (mode !== 'normal') for (const look of mode === 'all' ? ['black', 'paper'] : ['black'])
      for (const scheme of mode === 'all' ? ['dark', 'light'] : ['dark']) await signOut(width, look, scheme, 'direct');
  }
  if (mode === 'feed' || mode === 'all') await feed();
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify({ build, results }, null, 2));
}
