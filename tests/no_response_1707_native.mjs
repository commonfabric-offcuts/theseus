// Run in the served checkout. Pass output directory, chromium|webkit and optional case filter.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, filter = '.'] = process.argv.slice(2);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME_FOR_TESTING } : {});
const results = [];
await mkdir(out, { recursive: true });

async function exercise(surface, width) {
  const name = [engine, surface, width].join('-');
  if (!new RegExp(filter).test(name)) return;
  const phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
  const { control, errors, exit } = fixtureControl(fixture);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 940 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
  context.setDefaultTimeout(7500);
  await context.addInitScript(look => {
    if (location.protocol === 'http:') localStorage.setItem('theseus-look', look);
  }, phone ? 'black' : 'paper');
  const page = await context.newPage();
  const faults = [], commands = [];
  page.on('pageerror', error => faults.push(error.message));
  const press = target => phone ? target.tap() : target.click();
  const shot = async (label, tab = page) => {
    await tab.screenshot({ path: join(out, name + '-' + label + '.png') });
    assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label + ' pans');
  };
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  try {
    const { origin, actor, agent } = await control({ method: 'ready' });
    const sender = 'fixture-other-person', topic = 'gallery';
    const second = await control({ method: 'second_reader', actor_id: sender, workspace_id: 'w1' });
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Gallery opening', participants: [sender, agent] }] });
    async function commit(command) {
      const receipt = await control({ operation_id: crypto.randomUUID(), ...command });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    }
    const question = 'Can you check the gallery labels?';
    const { message_id: id } = await commit({ method: 'agent_message', topic_id: topic, sender,
      body: question, whole_topic: true, post_args: { addressees: [actor], intent: 'ask', divergence_reason: 'A separate decision.' } });
    if (surface === 'cover') {
      await commit({ method: 'agent_message', topic_id: topic, sender: agent, body: 'The link to the exhibition is ready.',
        whole_topic: true, post_args: { reply_to: id, reply_without_quote: 'This concerns the whole gallery.' } });
      await commit({ method: 'stack_act', kind: 'stack.cover', message_id: id, sender: agent,
        args: { nature: 'Question', stands: 'The gallery opens tomorrow.',
          waiting: [{ text: question, message_id: id, default: 'Check tomorrow.' }] } });
    }
    const source = async reader => (await control({ method: 'agent_view', actor: reader, name: 'source',
      args: { source_ref: { kind: 'message', id } } })).question;
    assert.equal((await source(actor)).can_close_no_response, true);
    const thread = '/?topic=' + topic + '&message=' + id + '&land=dossier';
    const card = tab => tab.locator('#messages .message-card[data-id="' + id + '"]').first();
    const button = host => host.locator('.ask-no-response');
    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      if (request.kind !== 'message.no_response') return route.continue();
      commands.push(request);
      if (commands.length === 1) {
        return route.fulfill({ json: { instance_id: request.instance_id, operation_id: request.operation_id,
          kind: request.kind, recorded: true, status: 'rejected', error: { code: 'REVISION_CONFLICT' } } });
      }
      if (commands.length === 2) {
        await hold;
        return route.fulfill({ json: { instance_id: request.instance_id, operation_id: request.operation_id,
          kind: request.kind, recorded: false, status: 'unknown' } });
      }
      return route.continue();
    });
    const url = surface === 'person' ? '/?person=' + sender : surface === 'for-you' ? '/?workspace=w1' : thread;
    await page.goto(origin + url);
    await page.locator('body[data-ready=true]').waitFor();
    let host = card(page);
    if (surface === 'cover') host = page.locator('#messages .cover-reader-wait').filter({ hasText: question }).first();
    const questions = surface === 'questions' || surface === 'rich';
    if (surface === 'rich') {
      await press(page.locator('.wh-depth[aria-expanded="false"]').first());
      await page.locator('.wh-depth[aria-expanded="true"]').first().waitFor();
    }
    if (questions) host = page.locator('.wh-wait[data-ask="' + id + '"]').first();
    if (surface === 'person') {
      await press(page.locator('#person-waiting'));
      host = page.locator('.person-waiting [data-ask="' + id + '"]');
    }
    if (surface === 'for-you') {
      if (phone) {
        await press(page.locator('#rail-open'));
        await press(page.locator('#rail .ol-for-you'));
      } else await press(page.locator('.for-you-window .floating-window-title'));
      host = page.locator('.for-you-list-row[data-dossier="' + id + '"]');
    }
    const chip = button(host);
    await chip.waitFor();
    assert.equal(await chip.textContent(), 'No reply needed');
    assert.ok(await chip.evaluate(el => el.previousElementSibling?.classList.contains('ask-snooze')));
    await chip.scrollIntoViewIfNeeded();
    await shot('waiting');
    const notice = text => page.locator('.kept-dossier-toast:visible').filter({ hasText: text });
    await press(chip);
    await notice('This question changed. Read it again before closing.').waitFor();
    await chip.waitFor();
    assert.equal(await chip.textContent(), 'No reply needed');
    await shot('refused');
    const heading = page.locator('article.wheelhouse .wh-label').filter({ hasText: 'Waiting on you' });
    const light = page.locator('article.wheelhouse .wh-status').first();
    const sent = page.waitForRequest(req => req.url().endsWith('/api/command') && req.postDataJSON().kind === 'message.no_response');
    await press(chip);
    await sent;
    await chip.waitFor({ state: 'hidden', timeout: 1000 });
    if (surface !== 'feed') await host.waitFor({ state: 'hidden', timeout: 1000 });
    assert.deepEqual((await source(actor)).waiting_on, [actor]);
    if (surface === 'questions') assert.match(await light.textContent(), /All clear/);
    if (surface === 'rich') await heading.waitFor({ state: 'hidden', timeout: 1000 });
    await shot('pending');
    release();
    await host.getByRole('button', { name: 'Retry', exact: true }).waitFor();
    await notice('Could not confirm the request was closed.').waitFor();
    if (surface === 'questions') assert.match(await light.textContent(), /1 question for you/);
    if (surface === 'rich') assert.match(await heading.textContent(), /Waiting on you · 1/);
    await shot('retry');
    const closed = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === 'message.no_response');
    await press(chip);
    const saved = await (await closed).json();
    assert.equal(saved.status, 'committed', JSON.stringify(saved));
    assert.equal(commands.length, 3);
    assert.notEqual(commands[0].operation_id, commands[1].operation_id);
    assert.deepEqual(commands[1], commands[2]);
    assert.equal((await source(sender)).no_response.reply_id, saved.result.reply_id);
    // Keep Waiting and For you mounted. A retraction in another tab must reach the original list.
    const onList = surface === 'person' || surface === 'for-you';
    const reader = onList ? await context.newPage() : page;
    if (onList) {
      reader.on('pageerror', error => faults.push(error.message));
      await reader.goto(origin + thread);
    }
    const receiptHost = tab => surface === 'cover' ? tab.locator('#messages .dossier-cover').first() : card(tab);
    const line = receiptHost(reader).locator('.ask-no-response-line');
    await line.filter({ hasText: 'You marked this as needing no reply' }).waitFor();
    await shot('closed', reader);
    const asker = await context.newPage();
    asker.on('pageerror', error => faults.push(error.message));
    await asker.goto(second.origin + thread);
    await receiptHost(asker).locator('.ask-no-response-line').filter({ hasText: "Reopen if that's wrong." }).waitFor();
    assert.equal(await button(card(asker)).count(), 0);
    await shot('asker', asker);
    const reopen = surface === 'feed' || surface === 'person' ? reader : asker;
    await press(receiptHost(reopen).getByRole('button', { name: 'Reopen', exact: true }));
    await button(surface === 'cover' ? host : card(reader)).waitFor();
    if (onList) {
      await page.bringToFront();
      if (surface === 'for-you') {
        // When the last wait goes away the window can fold or the sheet can close.
        if (phone && !await page.locator('dialog[open]').count()) {
          if (!await page.locator('#rail .ol-for-you').isVisible()) await press(page.locator('#rail-open'));
          await press(page.locator('#rail .ol-for-you'));
        }
        const folded = page.locator('.for-you-window .floating-window-title[aria-expanded="false"]');
        if (!phone && await folded.isVisible()) await press(folded);
      }
      await chip.waitFor();
      await chip.scrollIntoViewIfNeeded();
    }
    assert.deepEqual((await source(actor)).waiting_on, [actor]);
    await shot('reopened');
    assert.deepEqual(faults, []);
    results.push({ name, close: saved.result.reply_id, reopen: reopen === reader ? 'closer' : 'asker', retry: commands[1].operation_id });
    console.log(name, 'passed');
  } catch (error) {
    await shot('error').catch(() => {});
    console.error(name, faults, errors().slice(-500), await page.locator('body').innerText().then(t => t.slice(-650)).catch(() => ''));
    throw error;
  } finally {
    release();
    await context.close();
    fixture.stdin.end();
    await exit;
  }
}

try {
  for (const width of [1280, 390]) for (const surface of ['questions', 'rich', 'feed', 'cover', 'person', 'for-you'])
    await exercise(surface, width);
} finally {
  await writeFile(join(out, engine + '.json'), JSON.stringify({ engine, version: browser.version(), results }, null, 2));
  await browser.close();
}
