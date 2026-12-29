// Run from either checkout with OUTPUT and chromium or webkit.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--control');
const wrapped = process.argv.includes('--wrapped');
const heading = process.argv.includes('--heading');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(out, { recursive: true });
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse-question.mjs', 'wheelhouse.css', 'topic-navigation.mjs', 'topic-opening.mjs',
  'ask-choice-controls.mjs', 'message-format.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], failures = [];
let browser;
try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const commit = async args => {
    const response = await control({ ...args, operation_id: crypto.randomUUID() });
    assert.equal(response.status, 'committed', JSON.stringify(response));
    return response.result;
  };
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  const topic = 'harbor', name = 'Harbor access', map = 'https://example.test/map';
  const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: name, participants: [agent] }] });
  assert.equal(seed.status, 'committed');
  const root = seed.result.message_id;
  const question = async (text, options, parent, body = text) => {
    const { message_id } = await commit({ method: 'agent_message', topic_id: topic, sender: agent,
      body, whole_topic: true, read: true, post_args: { intent: 'ask', addressees: [actor], go_ahead: !options.length,
        ...(parent ? { reply_to: parent, reply_without_quote: 'This concerns the whole plan.' }
          : { divergence_reason: 'A separate decision about the schedule.' }),
        ask_wait: { root_id: parent, cover_revision: 0, questions: [
          { actor_id: actor, text, options, default: options[0] ?? null, reason: options.length ? null : 'Confirm the new hours.' },
        ] } } });
    return message_id;
  };
  // Put the Ask outside the opening and member pages. Its cover row is
  // still visible, as is a different question in a second dossier.
  const raw = 'Use [the map](' + map + ') for the visitor guide?';
  const prompt = heading ? '## ' + raw : wrapped ? raw : '**' + raw + '**';
  const details = 'Keep the route details.';
  const body = wrapped ? '@reader,\n\n' + raw.replace(' for', '\nfor') + '\n\n' + details :
    heading ? prompt + '\n\n' + details : prompt;
  const ask = await question(prompt, ['Use it', 'Not yet'], root, body);
  for (let i = 0; i < 32; i++) await commit({ method: 'agent_message', topic_id: topic, sender: agent,
    body: 'Visitor guide inspection ' + (i + 1) + '.', whole_topic: true, read: true,
    post_args: { reply_to: root, reply_without_quote: 'An inspection update.', intent: 'tell', addressees: [actor] } });
  const second = await question('When should the gate open?', ['Today', 'Tomorrow'], null);
  // Editing a permission removes the answer fence, leaving the Open action.
  const edited = await question('May I update the hours?', [], null);
  await commit({ method: 'agent_edit', sender: agent, message_id: edited, body: 'What are the new hours?' });
  await commit({ method: 'agent_outcome_pulse', sender: agent, revision: 0,
    args: { headline: 'The harbor is ready for visitors.', moves: [] } });
  // A temporary reveal must leave both saved levels untouched.
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    const phone = width === 390;
    const saved = phone ? 'folded' : 'open';
    const level = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'stack.level', target: { message_id: root }, args: { level: saved },
      expected: { level_revision: phone ? 1 : 0, authority: { authority_id, authority_epoch } } });
    assert.equal(level.status, 'committed', JSON.stringify(level));
    await commit({ method: 'agent_message', topic_id: topic, sender: agent,
      body: phone ? 'The east gate is clear.' : 'The west gate is clear.',
      read: false, whole_topic: true, post_args: { reply_to: root, reply_without_quote: 'A new inspection.',
        intent: 'tell', addressees: [actor] } });
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    await context.route(map, route => route.fulfill({ contentType: 'text/plain', body: 'Map' }));
    let page;
    context.setDefaultTimeout(6500);
    context.on('weberror', error => failures.push(error.error().message));
    const writes = [], reads = [];
    context.on('request', request => {
      if (request.url() === origin + '/api/view') {
        const { name, args } = request.postDataJSON();
        if (name === 'topic_messages' || name === 'dossier_cover_revisions' || name === 'topic_opening')
          reads.push({ name, args });
      }
      if (request.url() === origin + '/api/command' && request.postDataJSON()?.kind === 'stack.level')
        writes.push(request.postDataJSON());
    });
    const shot = (label, p = page) => p.screenshot({ path: join(out, width + '-' + label + '.png') });
    const press = el => phone ? el.tap() : el.click();
    const workspace = origin + '/?workspace=w1';
    const row = id => page.locator('#outcome-wheelhouse .wh-wait[data-ask="' + id + '"]');
    // Wrapped text can be inside a clamped opening. Use its dedicated
    // dossier tab stop for keyboard and modified-click navigation.
    const title = () => row(ask).locator('a.wh-ask:not([tabindex="-1"])');
    const visit = async () => {
      // A hard navigation would interrupt reads still settling in WebKit.
      await page?.close();
      page = await context.newPage();
      await page.goto(workspace);
      await row(ask).locator('button[data-option="Use it"]').waitFor();
      const close = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await close.isVisible()) await press(close);
      await row(ask).evaluate(node => node.scrollIntoView({ block: 'center' }));
    };
    const landed = async (p, gesture, id = ask, dossier = root, legacy = false) => {
      const section = '#messages .reply-stack[data-dossier="' + dossier + '"]';
      const stack = p.locator(section);
      const target = section + (legacy ? ' [data-question-source="' : ' .message-card[data-id="') + id + '"]:focus.waiting-landing';
      // Focus can precede the feed's scroll correction. Observe the same
      // focused row across paints without scrolling it into view ourselves.
      // Older Playwright waitForFunction evaluates strings, which the page
      // forbids. Observe animation frames directly under the page's CSP.
      await p.locator(target).waitFor();
      const bounds = await p.evaluate(async selector => {
        const deadline = performance.now() + 6500;
        let previous, bounds, frames = 0;
        while (performance.now() < deadline) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const row = document.querySelector(selector);
          const box = row?.getBoundingClientRect();
          if (!box || box.width <= 0 || box.height <= 0 || box.top < -1 || box.bottom > innerHeight + 1 ||
              box.left < -1 || box.right > innerWidth + 1 ||
              !row.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) {
            frames = 0;
            continue;
          }
          const same = row === previous && box.x === bounds.x && box.y === bounds.y &&
            box.width === bounds.width && box.height === bounds.height;
          previous = row;
          bounds = box;
          frames = same ? frames + 1 : 1;
          if (frames >= 3) return { top: box.top, bottom: box.bottom, viewportHeight: innerHeight };
        }
        throw Error('No stable, focused landing for ' + selector);
      }, target);
      assert.equal(await p.locator('#reader[open]').count(), 0);
      assert.equal(new URL(p.url()).searchParams.get('topic'), topic);
      assert.equal(await stack.locator('.message-card[data-id="' + id + '"]:visible').count(), legacy ? 0 : 1);
      const fold = await stack.getAttribute('data-fold');
      if (legacy) {
        assert.equal(fold, 'folded');
        assert.equal(await stack.locator('.stack-record-toggle[aria-expanded=true]').count(), 0);
      }
      const trace = reads.splice(0);
      results.push({ width, gesture, id, dossier, saved, fold, bounds, trace });
      if (!legacy && id === ask) {
        assert.deepEqual(trace.filter(({ name, args }) => name === 'dossier_cover_revisions' ||
          (name === 'topic_messages' && args.dossier_id === root && args.cursor != null)), []);
        // The landing can be right even when the card repeats its question
        // under the linked paragraph. Check each independent route.
        const card = stack.locator('.message-card[data-id="' + ask + '"]:visible');
        const question = 'Use the map for the visitor guide?';
        const preview = card.locator(':scope > .message-preview');
        assert.ok((await preview.innerText()).includes('This concerns the whole plan.'));
        const visible = (await preview.innerText()).replace(/\s+/gu, ' ');
        assert.equal(visible.split(question).length, 2);
        if (wrapped || heading) assert.ok(visible.includes(details));
        if (wrapped) assert.ok(visible.includes('@reader,'));
        if (wrapped) {
          const weights = await preview.locator(':scope > .md-p').evaluateAll(nodes =>
            nodes.map(n => getComputedStyle(n.querySelector('strong') ?? n).fontWeight));
          assert.deepEqual(weights, ['400', before ? '400' : '600', '400']);
        }
        assert.equal(await preview.getByRole('link', { name: 'the map', exact: true }).getAttribute('href'), map);
        const choices = card.locator(':scope > .message-ask-choices');
        const prefix = heading ? '## ' : '';
        assert.deepEqual(await choices.locator('.ask-choice-question').allTextContents(), before ? [prefix + raw] : []);
        assert.equal(await choices.locator('.ask-choice-group').getAttribute('aria-label'), before ? prefix + raw : question);
        assert.deepEqual(await choices.locator('button[data-option]:visible:enabled').evaluateAll(
          buttons => buttons.map(button => button.dataset.option)), ['Use it', 'Not yet']);
        if (gesture === 'click' || gesture === 'row') {
          await p.evaluate(async () => {
            await document.fonts.ready;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          });
          await card.screenshot({ path: join(out, width + '-' + gesture + '-ask.png'), animations: 'disabled' });
        }
      }
      await shot(gesture, p);
    };
    try {
      await visit();
      await verifyPencilBuild(page, build);
      assert.equal(await row(ask).locator(':is(button, a) :is(button, a)').count(), 0);
      assert.equal(await title().count(), 1, 'missing dossier link beside choices');
      const href = new URL(await title().getAttribute('href'), origin);
      assert.deepEqual(Object.fromEntries(href.searchParams), { topic, message: ask, land: 'ask' });
      assert.equal(await row(ask).locator('a.wh-ask:not([tabindex="-1"])').count(), 1);
      assert.equal(await title().evaluate(el => getComputedStyle(el).textDecorationLine), 'none');
      await shot('waiting');
      if (!phone) {
        await title().hover();
        assert.equal(await title().evaluate(el => getComputedStyle(el).textDecorationLine), 'underline');
        await shot('hover');
        reads.length = 0;
        const [tab] = await Promise.all([context.waitForEvent('page'), title().click({ modifiers: ['Meta'] })]);
        await landed(tab, 'command');
        await tab.close();
        assert.equal(page.url(), workspace);
      }
      const [resource] = await Promise.all([context.waitForEvent('page'), press(row(ask).locator('a.for-you-link:visible'))]);
      await resource.waitForURL(map);
      await resource.close();
      assert.equal(page.url(), workspace);
      reads.length = 0;
      await press(row(ask).locator('a.wh-ask:visible').filter({ hasText: 'visitor guide' }));
      await landed(page, 'click');
      await visit();
      reads.length = 0;
      await press(row(ask).locator('.wh-face'));
      await landed(page, 'row');
      await visit();
      reads.length = 0;
      await title().press('Enter');
      await landed(page, 'return');
      const old = new URL(href);
      old.searchParams.set('land', 'cover');
      // Check the old bookmark independently. Keep the Enter destination
      // alive so its pending reads can finish and any page error is observed.
      const bookmark = await context.newPage();
      await bookmark.goto(old.href);
      await landed(bookmark, 'legacy-cover', ask, root, true);
      await bookmark.close();
      await page.bringToFront();
      const card = page.locator('#messages .reply-stack[data-dossier="' + root + '"] .message-card[data-id="' + ask + '"]:visible');
      assert.equal(await card.locator('a[href="' + map + '"]:visible').count(), 1);
      assert.deepEqual(await card.locator('button[data-option]:visible:enabled').evaluateAll(
        buttons => buttons.map(button => button.dataset.option)), ['Use it', 'Not yet']);
      await visit();
      await press(row(second).locator('a.wh-ask'));
      await landed(page, 'opening', second, second);
      await visit();
      const jump = row(edited).locator('a.wh-open');
      assert.equal(await jump.innerText(), 'Open');
      assert.equal(await jump.getAttribute('href'), await row(edited).locator('a.wh-ask').getAttribute('href'));
      if (!phone) {
        const [tab] = await Promise.all([context.waitForEvent('page'), jump.click({ modifiers: ['Meta'] })]);
        await landed(tab, 'open-command', edited, edited);
        await tab.close();
        assert.equal(page.url(), workspace);
      }
      await press(jump);
      await landed(page, 'open', edited, edited);
      await visit();
      const subtitle = row(ask).locator('.wh-detail a');
      assert.equal(await subtitle.innerText(), name);
      assert.equal(await subtitle.getAttribute('href'), '?topic=' + topic);
      await press(subtitle);
      await page.waitForURL(origin + '/?topic=' + topic);
      await page.locator('#messages [data-dossier="' + root + '"][data-fold="' + saved + '"]').waitFor();
      assert.equal(await page.locator('#reader[open]').count(), 0);
      if (phone) {
        await visit();
        await press(row(ask).locator('button[data-option="Use it"]'));
        await row(ask).waitFor({ state: 'detached' });
        assert.equal(page.url(), workspace);
        await row(second).waitFor();
        // A link copied before answering can outlive its cover row.
        const savedLink = await row(second).locator('a.wh-ask').getAttribute('href');
        await press(row(second).locator('button[data-option="Today"]'));
        await row(second).waitFor({ state: 'detached' });
        await page.close();
        page = await context.newPage();
        const legacy = new URL(savedLink, origin);
        legacy.searchParams.set('land', 'cover');
        await page.goto(legacy.href);
        const answered = page.locator('#messages [data-dossier="' + second + '"][data-fold="folded"]');
        const header = answered.locator('.stack-head:focus.waiting-landing');
        await header.waitFor();
        assert.equal(await page.locator('#reader[open]').count(), 0);
        const gap = await header.evaluate(async node => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const tabs = document.querySelector('.topic-header-bar');
          return node.getBoundingClientRect().top - tabs.getBoundingClientRect().bottom;
        });
        await shot('answered');
        results.push({ width, gesture: 'answered', id: second, target: 'header', gap });
        assert.ok(gap >= -1 && gap <= 24, 'answered header should be just below the pinned tabs, gap ' + gap);
      }
      assert.deepEqual(writes, []);
      results.push({ width, inline: map, subtitle: name, answered: phone, writes });
    } catch (error) {
      if (page && !page.isClosed()) await shot('error');
      throw error;
    } finally { await context.close(); }
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify({ head, engine, before, wrapped, heading, results, failures }, null, 2));
  assert.equal((await exit).code, 0, errors());
}
