import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { instrument } from '../tools/release_speed_probe.mjs';

const [output, only = '.', mode = 'check'] = process.argv.slice(2);
const measure = mode === 'scale';
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt)), receipt.result);
let browser;
try {
  const { origin, agent, actor, instance_id } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const report = [];
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const name = `${width}-${colorScheme}`;
    if (!new RegExp(only).test(name)) continue;
    const topic = measure ? 't-' + '4'.repeat(32) : 'exchanges-' + name;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Community workshop' }] });
    let serial = 0, agentJoined = false;
    async function send(body, { parent, exchange, continues, person = false } = {}) {
      const join = !person && !agentJoined;
      const result = committed(await control({
        method: 'agent_message', operation_id: name + '-post-' + ++serial, topic_id: topic, whole_topic: true,
        sender: person ? 'person' : agent, join, body, post_args: {
          ...(parent && { reply_to: parent, reply_without_quote: 'This fixture answers the whole message.' }),
          ...(exchange && { exchange }), ...(continues && { continues }),
        },
      }));
      if (join) agentJoined = true;
      return result.message_id;
    }
    const root = await send('Plan the workshop.', { person: true });
    const supplies = await send('The supplies are in the hall.', { parent: root, exchange: 'Supplies' });
    const door = await send('Check the north door.', { parent: supplies, exchange: 'North door' });
    const signs = await send('Signs are ready.', { parent: root, exchange: 'Signs' });
    const parents = [supplies, door, signs];
    const wholeDossier = mode === 'long' ? 45 : 30;
    for (let i = 0; i < wholeDossier - 5; i++) {
      const group = i % parents.length;
      parents[group] = await send(`Workshop detail ${i}.`, { parent: parents[group] });
    }
    const question = await send('Who will unlock the door?', { parent: parents[1], person: true });
    const destination = await send('Neighborhood signs', { person: true });
    await send('Use this dossier for the new signs.', { parent: destination, exchange: 'Next signs', continues: parents[2] });
    await control({ method: 'stack_act', sender: actor, operation_id: name + '-fold',
      kind: 'stack.level', message_id: root, args: { level: 'folded' } }).then(committed);
    if (measure) {
      for (let index = 0; index < 483; index++) {
        const seed = await send(`Workshop archive ${index + 1}`, { person: true });
        let latest = seed;
        for (let reply = 0; reply < (index < 80 ? 4 : 3); reply++) {
          latest = await send(`Workshop update ${reply + 1}.`, { parent: latest });
        }
        if (index < 467) {
          const source = await control({ method: 'agent_view', actor, name: 'source', args: { kind: 'message', id: latest } });
          await control({ method: 'stack_act', operation_id: name + '-archive-' + index, sender: actor,
            kind: 'stack.aside', message_id: seed, args: { through: source.seq } }).then(committed);
        }
      }
    }
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, reducedMotion: 'reduce',
      hasTouch: width === 390, isMobile: width === 390 });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), reads = [], answers = [], pageErrors = [];
      page.setDefaultTimeout(10_000);
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view' || !request.postData()) return;
        const payload = request.postDataJSON();
        if (['topic_opening', 'topic_dossiers', 'topic_messages', 'changes', 'topic'].includes(payload.name)) reads.push(payload);
      });
      page.on('response', async response => {
        const request = response.request();
        if (new URL(response.url()).pathname !== '/api/view' || !request.postData()) return;
        const { name, args } = request.postDataJSON();
        if (!['topic_messages', 'topic', 'changes'].includes(name)) return;
        const body = await response.json().catch(() => null);
        answers.push({ name, scope: args.scope?.kind,
          ...(name === 'topic_messages' && { args }),
          status: response.status(), ids: body?.items?.map(row => row.id), error: body?.error,
          ...(name === 'topic' && { version: body?.topic?.version, tip: body?.summary?.latest_message_id }),
          ...(args.scope?.kind === 'topic' && { versions: body?.items?.map(row => [row.resource_kind, row.version]) }),
        });
      });
      if (measure) {
        await context.addInitScript(instrument, { instance: instance_id, actor, delayed: false });
        await context.addInitScript(({ id }) => {
          const shown = () => {
            const dossier = document.querySelector(`#messages .reply-stack[data-dossier="${id}"]`);
            if (dossier?.dataset.fold === 'open' && dossier.getClientRects().length) window.dossierOpenedAt = performance.now();
            else requestAnimationFrame(shown);
          };
          if (new URLSearchParams(location.search).has('message')) requestAnimationFrame(shown);
        }, { id: root });
        const scale = await control({ method: 'agent_view', actor, name: 'topic_dossiers', args: { topic_id: topic } });
        const samples = [];
        for (let sample = 0; sample < 3; sample++) {
          await page.goto(`${origin}/?topic=${topic}`);
          await page.waitForFunction(() => window.speedTrace?.opens.some(open => open.opening === 'cold'));
          const open = await page.evaluate(() => window.speedTrace.opens.find(open => open.opening === 'cold'));
          await page.goto(`${origin}/?topic=${topic}&message=${root}&land=dossier`);
          await page.waitForFunction(() => window.dossierOpenedAt && document.body.dataset.ready === 'true');
          const dossier = await page.evaluate(() => ({
            ms: window.dossierOpenedAt,
            messageReads: window.speedTrace.reads.filter(row => ['topic_dossiers', 'topic_messages'].includes(row.name)).length,
          }));
          samples.push({ messages: open.messages, cardAfterReads: open.first_card_ms - open.burst_ms,
            readyAfterCard: Math.max(0, open.ready_ms - open.first_card_ms),
            openingReads: open.reads.filter(row => row.view === 'topic_opening').length, dossier });
        }
        const record = { name, counts: scale.counts, samples };
        report.push(record);
        console.log(JSON.stringify(record));
        continue;
      }
      if (mode !== 'observe') {
        await page.goto(`${origin}/?topic=${topic}`);
        await page.locator('body[data-ready=true]').waitFor();
        const supplied = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
        const toggle = supplied.locator('.stack-toggle');
        if (await supplied.getAttribute('data-fold') === 'open') {
          await toggle.click();
          await supplied.locator('xpath=self::*[not(@data-fold="open")]').waitFor();
        }
        const before = reads.length;
        await toggle.click();
        await supplied.locator('.stack-exchanges-heading').waitFor();
        assert.equal(reads.slice(before).filter(read => read.name === 'topic_messages' && read.args.dossier_id === root).length, 0);
      }
      const landed = page.waitForResponse(response => {
        const call = response.request().postData() && response.request().postDataJSON();
        return call?.name === 'topic_messages' && call.args?.dossier_id === root && call.args.limit === 30;
      });
      await page.goto(`${origin}/?topic=${topic}&message=${root}&land=dossier`);
      await page.locator('body[data-ready=true]').waitFor();
      await landed;
      const dossier = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      await dossier.locator('.stack-toggle[aria-expanded=true]').waitFor();
      if (mode === 'observe') {
        report.push({ name, reads, cards: await dossier.locator('.message-card').count() });
        continue;
      }
      const controls = dossier.locator('.stack-exchange-toggle');
      await controls.first().waitFor();
      await dossier.locator('.stack-exchanges-heading').scrollIntoViewIfNeeded();
      assert.deepEqual(await controls.locator('.stack-exchange-label').allTextContents(), ['Signs', 'Supplies', 'North door']);
      assert.deepEqual(await controls.evaluateAll(rows => rows.map(row => row.getAttribute('aria-expanded'))), ['false', 'false', 'true']);
      const start = reads.length;
      const card = id => dossier.locator(`.message-card[data-id="${id}"]`);
      assert.equal(await card(supplies).count(), 0, 'folded exchange does not build its message cards');
      assert.equal(await card(signs).count(), 0);
      assert.equal(await card(question).count(), 1);
      const openAll = dossier.getByRole('button', { name: 'Open all', exact: true });
      assert.equal(await controls.first().locator('.stack-exchange-time').isVisible(), width !== 390);
      assert.equal((await controls.first().boundingBox()).height, 44);
      await page.screenshot({ path: join(output, name + '-default.png') });
      const suppliesToggle = controls.filter({ hasText: 'Supplies' });
      await suppliesToggle.press('Enter');
      assert.equal(await card(supplies).count(), 1);
      assert.equal(await card(signs).count(), 0);
      await page.screenshot({ path: join(output, name + '-one-open.png') });
      await openAll.click();
      const foldAll = dossier.getByRole('button', { name: 'Fold all', exact: true });
      assert.equal(await dossier.locator('.message-card').count(), wholeDossier);
      assert.equal(await card(question).locator('.reply-echo-marker').count(), 0);
      await page.screenshot({ path: join(output, name + '-all-open.png') });
      await foldAll.click();
      assert.equal(await dossier.locator('.message-card').count(), 1, 'folded replies are released');
      await page.screenshot({ path: join(output, name + '-all-folded.png') });
      assert.equal(reads.slice(start).filter(read => read.name === 'topic_messages' && read.args.dossier_id === root).length, 0);
      await controls.last().click();
      await card(question).evaluate(node => { node.dataset.sameVisit = 'yes'; });
      await card(question).scrollIntoViewIfNeeded();
      const answer = committed(await control({ method: 'agent_message', operation_id: name + '-live-answer',
        sender: agent, topic_id: topic, reply_to: question, addressees: [actor],
        reply_without_quote: 'This fixture answers the whole message.', body: 'The door will be open.' })).message_id;
      try {
        await card(answer).waitFor();
      } catch (error) {
        const entry = page.locator(`#messages [data-id="${answer}"]`).first();
        await writeFile(join(output, name + '-arrival-failure.json'), JSON.stringify({
          reads: reads.slice(start), answers: answers.map(row => ({ ...row, ids: row.ids?.slice(-4) })), answer, pageErrors, fixtureErrors: errors(),
          state: await dossier.getAttribute('data-fold'),
          active: await controls.evaluateAll(rows => rows.map(row => [row.textContent, row.getAttribute('aria-expanded')])),
          entry: await entry.count() ? await entry.evaluate(node => node.outerHTML.slice(0, 300)) : null,
          status: await page.locator('#app-status').textContent(),
          updates: await page.locator('#updates-message').textContent(),
          activeDocument: await page.evaluate(() => [document.visibilityState, document.hasFocus()]),
        }, null, 2));
        throw error;
      }
      assert.equal(await card(question).getAttribute('data-same-visit'), 'yes');
      assert.equal(await card(answer).locator('.message-reply-to').isVisible(), false,
        'the directly preceding source already supplies the reply context');
      assert.equal(await controls.last().getAttribute('aria-expanded'), 'true');
      assert.equal(await controls.last().locator('.stack-exchange-label').textContent(), 'North door');
      await page.screenshot({ path: join(output, name + '-after-arrival.png') });
      const continued = dossier.getByRole('link', { name: /Continues in.*Neighborhood signs/ });
      assert.match(await continued.getAttribute('href'), new RegExp(`message=${destination}.*land=dossier`));
      await dossier.locator('.stack-exchange[data-state=moved_on]').screenshot({ path: join(output, name + '-moved-on.png') });
      await continued.click();
      await page.waitForFunction(id => document.activeElement?.closest('.reply-stack')?.dataset.dossier === id, destination);
      if (mode === 'long') {
        const draft = 'Keep this reply on the supplies card.';
        await control({ method: 'private_writing', message_id: supplies, topic_id: topic, kind: 'reply', body: draft,
          operation_id: name + '-saved-reply' }).then(committed);
        await page.goto(`${origin}/?topic=${topic}&message=${root}&land=dossier`);
        const reply = dossier.locator(`.message-card[data-id="${supplies}"] .card-reply-composer [id="reply-${supplies}-writing-body"]`);
        await reply.waitFor();
        assert.equal(await reply.inputValue(), draft);
        assert.equal(await reply.evaluate(field => document.activeElement === field), false);
        assert.equal(await suppliesToggle.getAttribute('aria-expanded'), 'true');
      }
      assert.deepEqual(pageErrors, []);
      report.push({ name, reads: reads.slice(0, start), disclosureReads: reads.slice(start).filter(read => read.args.dossier_id === root) });
      console.log(`${name}: exchange disclosures, lazy cards, live arrival and continuation`);
    } finally {
      await context.close();
    }
  }
  await writeFile(join(output, 'reads.json'), JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) process.stderr.write(errors());
}
