// Run from the checkout being served. Pass OUT chromium|webkit [--before] [case pattern].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, pattern = '.'] = process.argv.slice(2).filter(arg => arg !== '--before');
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-cover.mjs', 'ask-choice-controls.mjs', 'ask-snooze.mjs',
  'wheelhouse-question.mjs', 'wheelhouse.css', 'stack-look.css']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const result = { engine, version: browser.version(), before, build, cases: [] };

async function seed(control, actor, agent) {
  const topic_id = 'trails';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Ridge survey', participants: [agent] }] });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (sender, body, extra) => commit({ method: 'agent_message', topic_id, source: 'topic', sender, body, read: true, ...extra });
  const asks = [];
  for (const [kind, text] of [['open', 'When can we meet?'], ['go', 'May I share the map?'], ['choice', 'Which trail should we mark first?']]) {
    const { message_id: root } = await post(actor, 'Plan the ' + kind + ' survey', { divergence_reason: 'A separate trip.' });
    const reply = { reply_to: root, reply_without_quote: 'For the full survey.' };
    const { message_id: first } = await post(agent, 'Both routes are clear.', { ...reply, join: true });
    await commit({ method: 'stack_act', kind: 'stack.birth', sender: agent, message_id: root,
      args: { nature: 'Decision', reply_id: first, stands: 'The footbridge is open.',
        done_when: 'The team has a trail plan.' } });
    const { cover_revision } = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
    const options = kind === 'choice' ? ['North', 'South'] : [];
    const { message_id: ask } = await post(agent, text, { join: true, whole_topic: true, post_args: {
      ...reply, intent: 'ask', go_ahead: kind === 'go', addressees: [actor], ask_wait: { root_id: root, cover_revision,
        questions: [{ actor_id: actor, text, options, default: options[0] ?? null, reason: options.length ? null : 'Please confirm.' }] },
    } });
    asks.unshift({ root, ask, kind });
  }
  await commit({ method: 'agent_pulse', sender: agent, topic_id, args: {
    headline: 'The ridge is open.', moves: [{ root_id: asks[0].root, words: 'Choose a route for Saturday.' }] } });
  return { asks, topic_id };
}

// These cards suppress review and stale controls in normal use. Exercise the
// shared component with those optional controls in the actual card widths too.
async function optionalControls(host, viewer, moduleUrl) {
  const samples = await host.evaluate(async (card, { viewer, moduleUrl }) => {
    const { AskChoices, askReview, choiceControls } = await import(moduleUrl);
    const original = card.querySelector('.ask-choice-group');
    const ask = { id: 'layout', sent_ms: Date.now() - 48 * 3600000, revision: 1 };
    const row = { text: 'Which trail?', options: ['North', 'South'], default: 'North', can_choose: true,
      can_close_stale: true, actor_id: viewer, ask_id: ask.id, revision: ask.revision };
    const context = { viewer, choices: new AskChoices({}), otherLabel: 'Reply…', snooze: true };
    const box = button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return { title: button.textContent.trim(), x, y, width, height };
    };
    return [false, true].map(withReview => {
      const check = { reader_id: viewer, author_id: 'guide', can_check: withReview };
      const review = askReview(document, { ask, check, now: Date.now() }, context);
      const group = choiceControls(document, row, { ...context, review });
      const more = card.querySelector('.wh-disclosure')?.cloneNode(true);
      if (more) group.querySelector('.ask-snooze').after(more);
      original.replaceWith(group);
      try {
        return { withReview, buttons: [...group.querySelectorAll('button')].map(box) };
      } finally {
        group.replaceWith(original);
      }
    });
  }, { viewer, moduleUrl });
  for (const { buttons, withReview } of samples) {
    const snooze = buttons.find(b => b.title === 'Snooze'), more = buttons.find(b => b.title === 'More');
    assert.equal(buttons.some(b => b.title === 'Still needed?'), withReview);
    if (more) assert.ok(Math.abs(snooze.y - more.y) < 2, JSON.stringify(buttons));
    for (const [i, a] of buttons.entries()) for (const b of buttons.slice(i + 1)) {
      assert.ok(a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 ||
        a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1, JSON.stringify(buttons));
    }
  }
  return samples;
}

async function scene(width, look) {
  const key = width + '-' + look, phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
  const { control, exit, errors } = fixtureControl(fixture);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, isMobile: phone,
    hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(10000);
  const sample = { key, pairs: [], errors: [] };
  result.cases.push(sample);
  page.on('pageerror', error => sample.errors.push(error.message));
  const press = el => phone ? el.tap() : el.click();
  const center = el => el.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  // Restoring the landing card above the cover moves the desktop scroll anchor.
  // A popover dismisses if its anchor moves, so wait for the layout before pressing.
  const openMenu = async more => {
    if (!phone) {
      await center(more);
      await more.evaluate(async button => {
        const deadline = performance.now() + 5000;
        let top, settled = 0;
        while (button.isConnected && settled < 5) {
          if (performance.now() > deadline) throw new Error('Question menu anchor kept moving');
          await new Promise(resolve => requestAnimationFrame(resolve));
          const next = button.getBoundingClientRect().top;
          settled = top === next ? settled + 1 : 0;
          top = next;
        }
      });
    }
    await press(more);
  };
  const snap = async (name, el) => {
    if (el) await center(el);
    await page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  };
  const positions = el => el.evaluate(node => Array.from(node.querySelectorAll('button, a'), b => {
    const { x, y, width, height } = b.getBoundingClientRect();
    return { label: b.textContent.trim() || b.getAttribute('aria-label'), x, y, width, height };
  }).filter(b => b.width && b.height));
  try {
    const { origin, actor, agent } = await control({ method: 'ready' });
    const { asks, topic_id } = await seed(control, actor, agent);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const ready = page.waitForResponse(r => r.url().endsWith('/api/view') && r.request().postDataJSON().name === 'topic_pins');
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    await ready;
    sample.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const choice = asks[0];
    const landing = page.locator('.wh-wait[data-ask="' + choice.ask + '"]');
    await landing.locator('.ask-snooze').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await snap('landing', landing);
    sample.landing = await positions(landing);
    const snooze = sample.landing.find(b => b.label === 'Snooze'), more = sample.landing.find(b => b.label === 'More');
    if (phone && !before) assert.ok(Math.abs(snooze.y - more.y) < 2, JSON.stringify(sample.landing));
    if (phone && !before) {
      sample.optionalLanding = await optionalControls(landing, actor, sample.served['ask-choice-controls.mjs'].url);
      for (let i = 0; i < 2; ++i) {
        await press(landing.locator('.wh-disclosure'));
        await landing.locator('.wh-expanded').waitFor();
        await press(landing.locator('.wh-disclosure'));
        await landing.locator('.wh-expanded').waitFor({ state: 'detached' });
      }
    }
    const menu = page.getByRole('menu', { name: 'This question' });
    const picker = page.locator('dialog.ask-snooze-menu[open]');
    const view = (name, args) => control({ method: 'agent_view', actor, name, args });
    const count = async () => (await view('workspace_counts', { workspace_ids: ['w1'] })).items[0].cover_waiting;
    const state = async root => (await view('dossier_cover', { message_id: root })).cover.waiting;
    const command = async (button, kind, ask) => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === kind),
        press(button),
      ]);
      const request = response.request().postDataJSON(), receipt = await response.json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      assert.equal(request.target.message_id, ask);
      assert.equal(receipt.result.message_id, ask);
      return request;
    };
    for (const { root, ask, kind } of asks) {
      const stack = page.locator('#messages > .reply-stack[data-stack="' + root + '"]');
      const row = stack.locator('.dossier-cover .cover-wait[data-question-source="' + ask + '"]');
      const chip = row.locator('.ask-snooze'), more = row.locator('.cover-wait-menu');
      const landingAsk = page.locator('.wh-wait[data-ask="' + ask + '"]');
      const line = row.locator('.ask-snooze-line');
      await row.waitFor();
      await snap(kind, row);
      sample[kind] = await positions(row);
      assert.equal(await chip.count(), before ? 0 : 1);
      assert.equal(await stack.locator('.row-pills .ask-snooze').count(), 0);
      assert.ok(await row.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      if (kind === 'choice') assert.equal(await row.locator('button[data-option]').count(), 2);
      if (phone && !before && kind === 'choice')
        sample.optionalCover = await optionalControls(row, actor, sample.served['ask-choice-controls.mjs'].url);
      if (kind === 'go') assert.equal(await row.locator('button.cover-answer').count(), 2);
      if (kind === 'open') assert.equal(await row.locator('.cover-wait-reply').count(), 1);
      await openMenu(more);
      await menu.waitFor();
      await snap(kind + '-menu');
      if (before) {
        assert.equal(await menu.getByText('Snooze…', { exact: true }).count(), 0);
        await page.keyboard.press('Escape');
        continue;
      }
      assert.match(await menu.innerText(), /Snooze…[\s\S]*Pin/);
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      const initial = await count();
      assert.ok(initial >= 1);
      for (const direct of [true, false]) {
        await center(row);
        if (direct) await press(chip);
        else {
          await openMenu(more);
          await press(menu.getByText('Snooze…', { exact: true }));
        }
        await picker.waitFor();
        const set = await command(picker.getByRole('button', { name: /^In 1 hour/ }), 'ask.snooze', ask);
        await line.waitFor();
        await landingAsk.waitFor({ state: 'detached' });
        assert.match(await line.innerText(), /You snoozed this until/);
        assert.ok(await row.evaluate(el => el.classList.contains('cover-wait-snoozed')));
        assert.equal(await count(), initial - 1);
        const linked = (await state(root)).find(wait => wait.ask_id === ask);
        assert.deepEqual(linked.snoozed, [{ actor_id: actor, until_ms: set.args.until_ms }]);
        if (direct) await snap(kind + '-snoozed', row);
        await openMenu(more);
        await menu.waitFor();
        assert.match(await menu.innerText(), /Wake now[\s\S]*Pin/);
        const wake = await command(menu.getByText('Wake now', { exact: true }), 'ask.unsnooze', ask);
        assert.equal(wake.args.if_until_ms, set.args.until_ms);
        await line.waitFor({ state: 'detached' });
        await chip.waitFor();
        await landingAsk.waitFor();
        assert.equal(await count(), initial);
        assert.ok(!(await state(root)).find(wait => wait.ask_id === ask).snoozed);
        sample.pairs.push({ kind, direct, set, wake, initial });
      }
      console.log(engine, key, kind, 'restored twice');
    }
    assert.deepEqual(sample.errors, []);
  } catch (error) {
    await snap('failure');
    sample.visible = (await page.locator('body').innerText()).slice(0, 1800);
    throw error;
  } finally {
    await page.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper'])
    if (new RegExp(pattern).test(width + '-' + look)) await scene(width, look);
} finally {
  await writeFile(join(out, 'report.json'), JSON.stringify(result, null, 2) + '\n');
  await browser.close();
}
