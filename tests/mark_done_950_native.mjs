import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { Api } from '../web/api.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: driver } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(output, { recursive: true });
const report = { revision, engine, cells: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person',
  '--teardown-observations', output + '/teardown.jsonl'], { stdio: ['pipe', 'pipe', 'pipe'] });
const channel = fixtureControl(fixture);
const { control } = channel;
let browser;
try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (url, options) => fetch(new URL(url, facts.origin),
    { ...options, headers: { ...options?.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browser = browser.version();
  for (const width of [1280, 390]) {
    const phone = width === 390;
    const topic = 'mark-done-' + width, question = 'Does this change look ready?';
    const other = 'fixture-other-person', agent = 'fixture-notebook-agent';
    const label = 'Looks right · Mark done', options = [label, "Something's off", 'Looks right'];
    const title = 'Review the finished workshop schedule and the preparations for the Thursday morning group '.repeat(4).trim();
    const done = { width, commands: [], errors: [] };
    report.cells.push(done);
    const must = result => { assert.equal(result.status, 'committed', JSON.stringify(result)); return result.result; };
    const view = (name, args, actor = facts.actor) => control({ method: 'agent_view', name, args, actor });
    const post = (key, body, props) => control({ method: 'agent_message', topic_id: topic,
      operation_id: topic + '-' + key, body, ...props }).then(must);
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Review decisions' }] });
    await control({ method: 'topic_participation', topic_id: topic, operation_id: topic + '-other',
      member: other, present: true }).then(must);
    const ask = variant => post(variant, question + '\n\nHere is the finished work.', { join: true, whole_topic: true,
      post_args: { addressees: [facts.actor], intent: 'ask', go_ahead: false,
        divergence_reason: 'Separate review decision for ' + variant,
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: question,
          options, default: label, reason: null, closes: 0 }] } } }).then(result => result.message_id);
    const makeAct = (id, kind, args, fence) => api.command({ v: 1, instance_id: facts.instance_id,
      operation_id: topic + '-' + kind + '-' + id, kind, target: { message_id: id }, args,
      expected: { authority, [fence]: 0 } }).then(must);
    const root = await ask('root');
    await makeAct(root, 'stack.name', { name: title.slice(0, 190) }, 'name_revision');
    await makeAct(root, 'message.star', { starred: true }, 'star_revision');
    const position = async id => {
      const page = await view('stack_positions', { topic_id: topic, message_ids: [id] });
      return page.items[0].stack_position;
    };
    const before = await position(root);
    const snapshot = async () => ({
      feed: (await view('topic_dossiers', { topic_id: topic }, other)).dossiers.map(row => row.root_id),
      counts: (await view('topic_dossiers', { topic_id: topic }, other)).counts,
      shelf: (await view('dossier_archive', { topic_id: topic }, other)).items,
    });
    const otherBefore = await snapshot();
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 930 },
      deviceScaleFactor: 1, hasTouch: phone, isMobile: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => done.errors.push(error.stack));
    page.on('request', request => {
      if (request.url().endsWith('/api/command')) {
        const { kind, target, args, expected } = request.postDataJSON();
        if (kind === 'message.choose' || kind === 'stack.aside') done.commands.push({ kind, target, args, expected });
      }
    });
    await page.addInitScript(() => {
      window.archiveFlights = 0;
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        if (this.classList.contains('shelf-ghost')) window.archiveFlights++;
        return animate.apply(this, args);
      };
    });
    const press = locator => phone ? locator.tap() : locator.click();
    const shot = name => page.screenshot({ path: output + '/' + width + '-' + name + '.png' });
    const stack = id => page.locator(`#messages .reply-stack[data-dossier="${id}"]`);
    const shelfRow = id => page.locator(`#archive-shelf .shelf-dossier[data-id="${id}"]`);
    const choice = (id, ordinal) => stack(id).locator('button.ask-choice-chip:not(.ask-choice-other)').nth(ordinal);
    const revisionOf = async id => (await position(id)).aside_revision;
    const visit = async () => {
      await page.goto(facts.origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
    };
    const notice = page.locator('.kept-dossier-toast').filter({ hasText: 'Marked done' });
    const undo = notice.getByRole('button', { name: /Undo/ });
    const observer = page.locator('#things-open');
    const openShelf = async () => { if (phone && await observer.getAttribute('aria-expanded') !== 'true') await press(observer); };
    // The saved-name editor caps names at 200 characters. Exercise the
    // same projection at 300+ by lengthening the read fixture's name only.
    await page.route('**/api/view', async route => {
      const request = route.request().postDataJSON();
      if (request?.args?.topic_id !== topic) return route.fallback();
      try {
        const response = await route.fetch();
        if (!response.ok()) return await route.fulfill({ response });
        const body = await response.text(), original = title.slice(0, 190);
        await route.fulfill({ response, body: body.replaceAll(original, title) });
      } catch {
        // Navigating a fixture page can cancel the read mid-interception.
        await route.abort().catch(() => {});
      }
    });
    await visit();
    const mark = choice(root, 0);
    await mark.waitFor();
    assert.match(await mark.textContent(), /Looks right · Mark done/);
    assert.equal(await mark.locator('.ask-choice-done').textContent({ timeout: 2000 }), '· Mark done');
    const inks = await mark.locator('.ask-choice-done').evaluate(node =>
      [getComputedStyle(node).color, getComputedStyle(node.parentElement).color]);
    assert.notEqual(...inks);
    await shot('option');
    const savedAnswer = stack(root).locator('[data-done-choice-saved]')
      .filter({ hasText: 'You · ' + label, visible: true }).first();
    const showsAnswer = savedAnswer.waitFor();
    showsAnswer.catch(() => {});
    if (phone) await press(mark);
    else {
      const choices = stack(root).locator('button.ask-choice-chip:enabled');
      await page.keyboard.press('Tab');
      for (let tries = 0; !(await mark.evaluate(node => node === document.activeElement)); tries++) {
        assert.ok(tries < 90, 'Tab never reached Mark done');
        await page.keyboard.press('Tab');
      }
      assert.ok(await choices.count());
      await page.keyboard.press('Enter');
    }
    await showsAnswer;
    await undo.waitFor();
    assert.match(await notice.locator('.dossier-notice-title').textContent(), /…$/u);
    assert.match(await notice.getByRole('status').getAttribute('aria-label'), /Marked done “Review the finished workshop schedule/u);
    assert.ok((await undo.boundingBox()).x + (await undo.boundingBox()).width <= width);
    await shot('undo-notice');
    await stack(root).waitFor({ state: 'hidden' });
    const archived = await position(root);
    assert.equal(archived.below, true);
    assert.equal(archived.aside_done.ask_id, root);
    assert.deepEqual(await snapshot(), otherBefore);
    assert.equal(done.commands.filter(command => command.kind === 'stack.aside').length, 0);
    if (!phone) assert.ok(await page.evaluate(() => window.archiveFlights) > 0);
    if (process.env.AIM_MARK_DONE_ACK === '1') {
      await page.route('**/api/command', async route => {
        const request = route.request().postDataJSON();
        if (request.kind === 'stack.aside' && request.target.message_id === root &&
            request.expected.aside_revision === archived.aside_revision) {
          try {
            await post('ack', 'Thank you for checking.', { sender: agent, reply_to: archived.aside_done.reply_id,
              addressees: [facts.actor], intent: 'tell', reply_without_quote: 'A short acknowledgement.' });
            const afterAck = await position(root);
            assert.deepEqual(afterAck.aside_done, archived.aside_done);
            assert.equal(afterAck.below, true);
            assert.equal(afterAck.aside_revision, archived.aside_revision + 1);
          } catch (error) {
            done.errors.push(error.message);
          }
        }
        await route.fallback();
      });
    }
    await press(undo);
    await stack(root).waitFor();
    const restored = await position(root);
    assert.equal(restored.through, null);
    assert.equal(restored.order_key, before.order_key);
    await page.waitForFunction(id => document.activeElement.closest('.reply-stack')?.dataset.dossier === id, root);
    const saved = await view('topic_messages', { topic_id: topic, message_ids: [archived.aside_done.reply_id] });
    assert.equal(saved.items[0].body, label);
    if (process.env.AIM_MARK_DONE_ACK === '1') {
      assert.deepEqual(done.commands.filter(command => command.kind === 'stack.aside')
        .map(command => command.expected.aside_revision), [archived.aside_revision, archived.aside_revision + 1]);
    }
    await shot('restored');

    const second = await ask('bring-back');
    await visit();
    await press(choice(second, 0));
    await undo.waitFor();
    await openShelf();
    const badge = shelfRow(second).locator('.shelf-done');
    await badge.waitFor();
    assert.equal(await badge.textContent(), '✓ Done');
    if (phone) await notice.waitFor({ state: 'hidden' });
    await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
    await shelfRow(second).screenshot({ path: output + '/' + width + '-shelf-row.png', animations: 'disabled' });
    await shot('shelf');
    const broughtBack = page.waitForResponse(response => {
      if (!response.url().endsWith('/api/command')) return false;
      const command = response.request().postDataJSON();
      return command.kind === 'stack.aside' && command.target.message_id === second;
    });
    await press(shelfRow(second));
    assert.equal((await (await broughtBack).json()).status, 'committed');
    await stack(second).waitFor();
    assert.equal(await revisionOf(second), 2);

    const third = await ask('later-reply');
    await visit();
    await press(choice(third, 0));
    await undo.waitFor();
    const returned = await position(third);
    await post('follow-up', 'One detail has changed since the decision.', {
      sender: 'fixture-outside-agent', join: true, reply_to: returned.aside_done.reply_id,
      addressees: [facts.actor], intent: 'tell', reply_without_quote: 'A later follow-up on the decision.' });
    await stack(third).waitFor();
    assert.equal((await position(third)).below, false);
    const lost = await ask('lost-response');
    const lostBefore = await position(lost);
    const repairs = [];
    await page.route('**/api/view', async route => {
      const request = route.request().postDataJSON();
      if (request.name === 'operation') repairs.push(request.args.operation_id);
      return route.fallback();
    });
    let expectedOperation, answerSeen;
    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      if (request.kind !== 'message.choose' || request.target.message_id !== lost) return route.fallback();
      expectedOperation = request.operation_id;
      try {
        const response = await route.fetch();
        const result = must(await response.json());
        // The live Read paints the answer while the original response remains held.
        answerSeen = await page.waitForFunction(id => Boolean(document.querySelector(
          `#messages [data-id="${CSS.escape(id)}"]`)), result.choice.reply_id, { timeout: 8000 }).then(() => true);
      } catch (error) {
        done.errors.push(error.message);
      } finally {
        await route.abort('failed');
      }
    });
    await visit();
    await press(choice(lost, 0));
    await undo.waitFor({ timeout: 16000 });
    assert.equal(answerSeen, true);
    assert.deepEqual(repairs, [expectedOperation]);
    assert.equal(done.commands.filter(command => command.kind === 'message.choose' && command.target.message_id === lost).length, 1);
    const lostPosition = await position(lost);
    await press(undo);
    await stack(lost).waitFor();
    assert.equal((await position(lost)).order_key, lostBefore.order_key);
    const kept = await view('topic_messages', { topic_id: topic, message_ids: [lostPosition.aside_done.reply_id] });
    assert.equal(kept.items[0].body, label);
    done.reconciledLostResponse = true;

    for (const ordinal of [1, 2]) {
      const plain = await ask('ordinary-' + ordinal);
      await visit();
      await press(choice(plain, ordinal));
      await stack(plain).locator('.ask-choice-chip[data-result=chosen]').first().waitFor();
      assert.equal(await revisionOf(plain), 0);
    }
    assert.deepEqual(done.errors, []);
    await context.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await channel.exit).code, 0, channel.errors());
  await writeFile(output + '/report.json', JSON.stringify(report, null, 2));
}
