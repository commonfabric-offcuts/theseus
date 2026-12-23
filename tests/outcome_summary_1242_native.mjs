import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, mode] = process.argv.slice(2);
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
await mkdir(output, { recursive: true });
let browser;

try {
  const { origin, token, instance_id, agent, actor } = await control({ method: 'ready' });
  const auth = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const bootstrap = await (await fetch(origin + '/api/bootstrap', { headers: auth })).json();
  const authority = { authority_id: bootstrap.authority.authority_id, authority_epoch: bootstrap.authority.authority_epoch };
  const command = async (kind, target, args, expected = {}) => {
    const response = await fetch(origin + '/api/command', { method: 'POST', headers: auth, body: JSON.stringify({
      v: 1, instance_id, operation_id: randomUUID(), kind, target, args, expected: { ...expected, authority },
    }) });
    const result = await response.json();
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  const post = async (topic_id, body, post_args = {}, sender = agent) => {
    const result = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id, sender, body,
      whole_topic: true, post_args });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cells = mode === 'phone' ? [[390, 'black', 'dark']] : mode === 'quick' ? [[1440, 'paper', 'light'], [390, 'black', 'dark']]
    : [1440, 390].flatMap(width => ['black', 'paper'].flatMap(look =>
      ['light', 'dark'].map(color => [width, look, color])));
  for (const [width, look, colorScheme] of cells) {
    const key = `outcome-1242-${width}-${look}-${colorScheme}`;
    const context = await browser.newContext({ viewport: { width, height: 890 }, colorScheme, hasTouch: width === 390,
      isMobile: width === 390, reducedMotion: 'reduce' });
    let page;
    const steady = look === 'black';
    const auditCases = width === 1440 && look === 'paper' && colorScheme === 'light';
    const paired = auditCases || (width === 390 && look === 'black' && colorScheme === 'dark');
    const planner = 'fixture-planning-agent';
    const team = paired ? [agent, planner] : [agent];
    const result = { key, steady, errors: [], resizeNotices: 0 };
    results.push(result);
    const open = async path => {
      const previous = page;
      const opening = page = await context.newPage();
      opening.setDefaultTimeout(12000);
      opening.on('pageerror', error => {
        if (page !== opening) return;
        // WebKit can defer observation delivery by one frame. Record the
        // notice separately and still require the ensuing UI to settle.
        if (engine === 'webkit' && error.message === 'ResizeObserver loop completed with undelivered notifications.')
          result.resizeNotices++;
        else result.errors.push(error.message);
      });
      await previous?.close();
      await opening.goto(origin + path);
      await opening.locator('body[data-ready="true"], #start-reload').first().waitFor();
      assert.equal(await opening.locator('#start-reload').count(), 0);
    };
    const press = locator => width === 390 ? locator.tap() : locator.click();
    try {
      await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const { steady_dossier_order: order } = await control({ method: 'agent_view', actor, name: 'capabilities', args: {} });
      if (order.enabled !== steady) await command('dossier_order.set', {}, { enabled: steady }, { order_revision: order.revision });
      const { conversation_id: feed } = await command('workspace.create', {}, {
        id: key, title: 'River access', purpose: 'Keep the river path open', team, coordinator: agent,
      });
      await open('/?conversation=' + key);
      await page.locator('#outcome-details').waitFor();
      assert.equal(await page.locator('#topic-title').textContent(), 'River access');
      assert.equal(await page.locator('#outcome-summary').isVisible(), false);
      assert.equal(await page.locator('#outcome-page').isVisible(), false);

      const topic = key + '-topic';
      await command('opening.save', { opening_id: key + '-opening' }, {
        workspace_id: key, topic_id: topic, title: 'Path closures',
        participants: team, body: 'Path closures', attachments: [],
      }, { opening_revision: 0 });
      await command('opening.publish', { opening_id: key + '-opening' }, {}, { opening_revision: 1 });
      await post(feed, 'This post belongs in the Feed only', { intent: 'tell', addressees: [actor] });
      const askRoute = (words, root = null, revision = 0) => post(topic, words, {
        ...(root ? { reply_to: root, reply_without_quote: 'Another choice about this route.' }
          : { divergence_reason: 'A separate choice for the fixture.' }),
        intent: 'ask', go_ahead: false, addressees: [actor], ask_wait: { root_id: root, cover_revision: revision, questions: [
          { actor_id: actor, text: words, options: ['River', 'Hill'],
            default: 'River', reason: null },
        ] },
      }, root ? planner : agent);
      // Two distinct authors keep both asks open in a single dossier.
      const older = paired ? await askRoute('**Which route** should open `first`?') : null;
      const revision = older ? (await control({ method: 'agent_view', actor: agent, name: 'dossier_cover',
        args: { message_id: older } })).cover_revision : 0;
      const ask = await askRoute(paired ? '**Which route** should stay `open`?' : 'Which route should stay open?', older, revision);
      const unread = paired ? 2 : 1;
      const buildTopic = key + '-build';
      await control({ method: 'light_outcome', exists: true, outcome: key, topic: { id: buildTopic, title: 'Build the crossing' } });
      await command('pipeline.configure', { workspace_id: key }, { enabled: true, sized: false }, { pipeline_revision: 0 });
      const { pipeline: { version } } = await control({ method: 'agent_view', actor, name: 'pipeline', args: { workspace_id: key } });
      await command('pipeline.stages_set', { workspace_id: key }, { stages: [{ stage_id: 'build', name: 'Build' }] }, { pipeline_revision: version });
      const { number } = await command('pipeline.item_add', { workspace_id: key }, {
        title: 'Build the crossing', section: 'now', sources: [{ note: 'Fixture source' }],
      });
      await command('pipeline.piece_start', { workspace_id: key }, { topic_id: buildTopic, numbers: [number], stage_id: 'build' });

      await open('/?conversation=' + key);
      const summary = page.locator('#outcome-summary');
      const sheet = page.locator('#outcome-summary-sheet');
      await summary.getByRole('button', { name: '1 waits on you' }).waitFor();
      await summary.getByRole('button', { name: `${unread} new in its topics` }).waitFor();
      await summary.getByRole('button', { name: '1 being built' }).waitFor();
      const titleBox = await page.locator('#topic-title').boundingBox();
      const colorBox = await page.getByRole('button', { name: 'Color for this outcome' }).boundingBox();
      assert.ok(colorBox.x > titleBox.x && colorBox.y + colorBox.height / 2 < titleBox.y + titleBox.height,
        'The color circle stays beside the title.');
      await page.screenshot({ path: join(output, key + '-feed.png') });
      await press(summary.getByRole('button', { name: `${unread} new in its topics` }));
      await sheet.getByRole('button', { name: `Path closures · ${unread} new` }).waitFor();
      await press(sheet.getByRole('button', { name: 'Close', exact: true }));
      await press(summary.getByRole('button', { name: '1 waits on you' }));
      await sheet.getByText('Which route should stay open?', { exact: false }).waitFor();
      const preview = () => sheet.locator('li > p').first().textContent();
      if (paired) assert.match(await preview(), /^[^>*`]* · Which route should stay open\?$/);
      await page.screenshot({ path: join(output, key + '-waiting.png') });
      const answerHere = async (id, words, title = 'Path closures') => {
        await press(sheet.getByRole('button', { name: 'Answer', exact: true }));
        await sheet.locator(`[id="reply-${id}-writing-body"]`).fill(words);
        await press(sheet.locator(`[id="reply-${id}-send"]`));
        const confirm = page.getByRole('dialog', { name: 'Send to a different topic?' });
        await confirm.getByText(`This reply goes to “${title}”.`, { exact: false }).waitFor();
        const send = page.waitForResponse(response => {
          try { return response.request().postDataJSON()?.kind === 'message.send'; }
          catch { return false; }
        });
        send.catch(() => {});
        await press(confirm.getByRole('button', { name: 'Send reply' }));
        const receipt = await (await send).json();
        assert.equal(receipt.status, 'committed');
        return receipt.result;
      };
      if (paired) {
        // Hold the first refresh after the editor closes. An in-flight
        // response must not add a status row or collapse the answered slot.
        const release = Promise.withResolvers();
        const isRefresh = request => request.name === 'outcome_summary' && request.args.section === 'waiting';
        let resumed;
        const delay = route => {
          if (!isRefresh(route.request().postDataJSON())) return route.continue();
          resumed = release.promise.then(() => route.continue());
          return resumed;
        };
        const positions = () => sheet.locator('li').evaluateAll(rows => rows.map(row =>
          [row.getBoundingClientRect().y, row.querySelector('button:nth-of-type(2)').getBoundingClientRect().y]));
        const before = await positions();
        await page.route('**/api/view', delay);
        try {
          const refreshing = page.waitForRequest(request => request.url().endsWith('/api/view') &&
            isRefresh(request.postDataJSON()));
          refreshing.catch(() => {});
          await answerHere(ask, 'Keep the river path open.');
          await refreshing;
          await page.waitForTimeout(1000);
          result.refresh = { before, during: await positions() };
          await page.screenshot({ path: join(output, key + '-refresh.png') });
          assert.deepEqual(result.refresh.during, before);
          const sent = sheet.locator('li [data-answer]').first();
          assert.equal(await sent.textContent(), 'Sent');
          assert.ok(await sent.isDisabled());
          assert.equal(await sheet.locator(':scope > [role="status"]').textContent(), '');
        } finally {
          release.resolve();
          await resumed;
          await page.unroute('**/api/view', delay);
        }
        const waiting = async () => (await control({ method: 'agent_view', actor, name: 'outcome_summary',
          args: { workspace_id: key, section: 'waiting' } })).items.map(row => row.message_id);
        assert.deepEqual(await waiting(), [older]);
        await sheet.getByText('Which route should open first?', { exact: false }).waitFor();
        assert.equal(await sheet.getByText('Nothing to show.').count(), 0);
        assert.match(await preview(), /^[^>*`]* · Which route should open first\?$/);
        result.refresh.after = await positions();
        await page.screenshot({ path: join(output, key + '-older.png') });
        await answerHere(older, 'The hill route goes first.');
        assert.deepEqual(await waiting(), []);
        result.answeredBoth = true;
      } else await answerHere(ask, 'Keep the river path open.');
      await sheet.getByText('Nothing to show.', { exact: true }).waitFor();
      assert.equal(await sheet.getByRole('button', { name: 'Answer', exact: true }).count(), 0);
      await press(sheet.getByRole('button', { name: 'Close', exact: true }));
      await summary.getByRole('button', { name: /waits on you/ }).waitFor({ state: 'hidden' });
      if (paired) {
        // The move keeps the message ID. The first Answer discovers the
        // stale destination. The next must open the new one in this sheet.
        const target = key + '-detour', title = 'Detour decisions';
        const opening = { opening_id: target + '-opening' };
        await command('opening.save', opening, {
          workspace_id: key, topic_id: target, title, participants: team, body: title, attachments: [],
        }, { opening_revision: 0 });
        await command('opening.publish', opening, {}, { opening_revision: 1 });
        const moved = await askRoute('Which detour should open?');
        await press(summary.getByRole('button', { name: '1 waits on you' }));
        await sheet.getByRole('button', { name: 'Path closures', exact: true }).waitFor();
        await command('stack.move', { message_id: moved }, { topic_id: target },
          { source_topic_id: topic, move_revision: 0 });
        await press(sheet.getByRole('button', { name: 'Answer', exact: true }));
        await sheet.getByRole('button', { name: title, exact: true }).waitFor();
        assert.equal(await sheet.getByRole('button', { name: 'Path closures', exact: true }).count(), 0);
        await page.screenshot({ path: join(output, key + '-moved.png') });
        const posted = await answerHere(moved, 'The south path goes first.', title);
        assert.equal(posted.topic.id, target);
        const reply = await control({ method: 'agent_view', actor, name: 'source',
          args: { source_ref: { kind: 'message', id: posted.message_id } } });
        assert.equal(reply.reply_to, moved);
        assert.equal(reply.intent, 'tell');
        await sheet.getByText('Nothing to show.', { exact: true }).waitFor();
        await press(sheet.getByRole('button', { name: 'Close', exact: true }));
        result.answeredMoved = true;
      }
      if (auditCases) {
        const firstWords = 'Which route should open on Monday?';
        const secondWords = 'Which route should open on Friday?';
        const first = await askRoute(firstWords);
        const second = await askRoute(secondWords);
        const release = Promise.withResolvers();
        const isFirstEditor = request => request?.name === 'editor_state' && request?.args?.source_ref?.id === first;
        const delayFirstEditor = async route => {
          if (isFirstEditor(route.request().postDataJSON())) await release.promise;
          await route.continue();
        };
        await page.route('**/api/view', delayFirstEditor);
        try {
          await press(summary.getByRole('button', { name: '2 wait on you' }));
          const answer = words => sheet.locator('li').filter({ hasText: words }).getByRole('button', { name: 'Answer', exact: true });
          const firstRequested = page.waitForRequest(request => request.url().endsWith('/api/view') &&
            isFirstEditor(request.postDataJSON()));
          firstRequested.catch(() => {});
          await press(answer(firstWords));
          await firstRequested;
          await press(answer(secondWords));
          const secondReply = sheet.locator(`[id="reply-${second}-writing-body"]`);
          await secondReply.fill('The Friday reply is still being written.');
          const firstReturned = page.waitForResponse(response => response.url().endsWith('/api/view') &&
            isFirstEditor(response.request().postDataJSON()));
          release.resolve();
          await firstReturned;
          await answer(firstWords).and(page.locator(':enabled')).waitFor();
          assert.equal(await sheet.locator(`[id="reply-${first}-writing-body"]:visible`).count(), 0);
          assert.equal(await secondReply.evaluate(field => field === document.activeElement), true);
          assert.equal(await secondReply.inputValue(), 'The Friday reply is still being written.');
          await press(sheet.getByRole('button', { name: 'Close', exact: true }));
          await sheet.waitFor({ state: 'hidden' });
        } finally {
          release.resolve();
          await page.unroute('**/api/view', delayFirstEditor);
        }

        const returnWords = 'Which route should open on Tuesday?';
        const returnId = await askRoute(returnWords);
        const releaseReturn = Promise.withResolvers();
        const isReturnEditor = request => request?.name === 'editor_state' && request?.args?.source_ref?.id === returnId;
        const delayReturn = async route => {
          if (isReturnEditor(route.request().postDataJSON())) await releaseReturn.promise;
          await route.continue();
        };
        await page.route('**/api/view', delayReturn);
        try {
          await press(summary.getByRole('button', { name: '3 wait on you' }));
          const answer = words => sheet.locator('li').filter({ hasText: words }).getByRole('button', { name: 'Answer', exact: true });
          const started = page.waitForRequest(request => request.url().endsWith('/api/view') &&
            isReturnEditor(request.postDataJSON()));
          started.catch(() => {});
          await press(answer(returnWords));
          await started;
          await press(answer(secondWords));
          const secondReply = sheet.locator(`[id="reply-${second}-writing-body"]`);
          await secondReply.waitFor();
          assert.equal(await secondReply.inputValue(), 'The Friday reply is still being written.');
          await press(answer(returnWords));
          releaseReturn.resolve();
          const returned = sheet.locator(`[id="reply-${returnId}-writing-body"]`);
          await returned.waitFor();
          assert.equal(await returned.evaluate(field => field === document.activeElement), true);
          await secondReply.waitFor({ state: 'hidden' });
          await press(sheet.getByRole('button', { name: 'Close', exact: true }));
          await sheet.waitFor({ state: 'hidden' });
        } finally {
          releaseReturn.resolve();
          await page.unroute('**/api/view', delayReturn);
        }
      }

      await press(summary.getByRole('button', { name: '1 being built' }));
      await sheet.getByRole('button', { name: `${number} · Build the crossing` }).waitFor();
      if (width === 390) {
        const { height } = await sheet.boundingBox();
        assert.ok(height < 250, `A one-row phone sheet is ${height}px tall.`);
      }
      await page.screenshot({ path: join(output, key + '-sheet.png') });
      await press(sheet.getByRole('button', { name: 'Close', exact: true }));

      await press(page.locator('#outcome-details'));
      const details = page.locator('#outcome-details-sheet');
      await details.getByText('Keep the river path open', { exact: true }).waitFor();
      await details.getByRole('heading', { name: 'Target', exact: true }).waitFor();
      await details.getByRole('heading', { name: 'Where it stands', exact: true }).waitFor();
      assert.equal(await details.locator('#loop-panel, #problems-panel').count(), 2);
      await press(details.locator('[data-key="write-open"]'));
      const target = details.getByRole('textbox', { name: 'The target, in a few sentences' });
      await target.fill('Every crossing has an accessible route.');
      await target.press('Enter');
      await details.locator('.tg-text').filter({ hasText: 'Every crossing has an accessible route.' }).waitFor();
      await page.screenshot({ path: join(output, key + '-details.png') });
      await press(details.getByRole('button', { name: 'Edit purpose' }));
      const purpose = details.getByRole('textbox', { name: 'Purpose of this outcome' });
      await purpose.fill('Keep the riverside path open');
      await purpose.press('Enter');
      await details.getByText('Keep the riverside path open', { exact: true }).waitFor();
      await press(details.getByRole('button', { name: 'Close' }));
      await press(page.getByRole('button', { name: 'More for this outcome' }));
      await press(page.getByRole('menuitem', { name: 'Rename…' }));
      const title = page.getByRole('textbox', { name: 'Outcome title' });
      await title.fill('River access plan');
      await title.press('Enter');
      await page.getByRole('heading', { name: 'River access plan', exact: true }).waitFor();
      await press(page.getByRole('button', { name: 'Color for this outcome' }));
      const colors = page.getByRole('dialog', { name: 'Outcome color' });
      await colors.waitFor();
      await press(colors.getByRole('button', { name: 'Blue', exact: true }));
      await colors.waitFor({ state: 'hidden' });
      await press(page.getByRole('button', { name: 'More for this outcome' }));
      await press(page.getByRole('menuitem', { name: 'Archive…' }));
      const bringBack = page.locator('#outcome-kept').getByRole('button', { name: /Bring back/ });
      await bringBack.waitFor();
      await page.screenshot({ path: join(output, key + '-archived.png') });
      if (auditCases) {
        await press(page.locator('#outcome-details'));
        const standing = details.locator('#outcome-standing');
        const restore = standing.locator('button[data-key="bring-back"]');
        let failWorkspace = true, failedWorkspace = 0;
        const failWorkspaceRead = async route => {
          const { name, args } = route.request().postDataJSON() ?? {};
          if (args?.workspace_id !== key) return route.continue();
          if (failWorkspace && name === 'workspace') {
            failedWorkspace++;
            return route.fulfill({ status: 503, json: { error: { code: 'TEST_REFUSAL', message: 'Fixture read refused.' } } });
          }
          if (failWorkspace && name === 'outcome_light') {
            const response = await route.fetch();
            const light = await response.json();
            if (light.lead?.kind !== 'archived' && light.light) failWorkspace = false;
            return route.fulfill({ response });
          }
          return route.continue();
        };
        await page.route('**/api/view', failWorkspaceRead);
        try {
          await press(restore);
          await restore.waitFor({ state: 'hidden' });
          assert.equal(await standing.getByText(/Bringing back/).count(), 0);
          assert.ok(failedWorkspace, 'The workspace header read failed while the standing recovered.');
        } finally {
          await page.unroute('**/api/view', failWorkspaceRead);
        }
        await press(details.getByRole('button', { name: 'Close', exact: true }));
      } else await press(bringBack);
      await bringBack.waitFor({ state: 'hidden' });
      await press(page.getByRole('button', { name: 'More for this outcome' }));
      await press(page.getByRole('menuitem', { name: 'Complete…' }));
      await bringBack.waitFor();
      await press(bringBack);
      await bringBack.waitFor({ state: 'hidden' });

      await press(page.getByRole('button', { name: 'More for this outcome' }));
      await press(page.getByRole('menuitem', { name: 'New topic', exact: true }));
      const topicName = page.getByPlaceholder('New topic title', { exact: true }).filter({ visible: true });
      await topicName.waitFor();
      await topicName.press('Escape');
      if (width === 390) await page.keyboard.press('Escape');

      await press(page.locator('#topic-team-link'));
      await page.locator('#team-page #outcome-tools').getByRole('heading', { name: 'Skills and tools' }).waitFor();
      await page.locator('#team-page').getByRole('link', { name: /Team page/ }).waitFor();
      const standing = page.locator('#team-page').getByRole('button', { name: 'What this is made of' });
      await press(standing);
      await details.locator('.standing-more:not([hidden])').waitFor();
      await press(details.getByRole('button', { name: 'Close' }));
      assert.equal(await standing.evaluate(button => button === document.activeElement), true);
      await page.screenshot({ path: join(output, key + '-agents.png') });

      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      await page.locator('#topic-knowledge').getByRole('searchbox', { name: 'Search facts and pages' }).waitFor();
      assert.equal(await summary.isVisible(), false);
      await open('/?workspace=' + key + '&legacy=1');
      await page.locator('#outcome-page').waitFor();
      assert.equal(await page.locator('#topic-title').textContent(), 'River access plan');
      assert.deepEqual(result.errors, []);
      result.passed = true;
    } catch (error) {
      console.error(result.errors);
      await page?.screenshot({ path: join(output, key + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }

  const nonOwner = 'reader-outcome-1242';
  await command('workspace.create', {}, { id: nonOwner, title: 'Shared river access', team: [agent] });
  await command('workspace.owner_set', { workspace_id: nonOwner }, { owner_id: agent }, { workspace_revision: 1 });
  const page = await browser.newPage();
  await page.goto(origin + '/?conversation=' + nonOwner);
  await page.locator('body[data-ready="true"]').waitFor();
  await page.getByRole('heading', { name: 'Shared river access', exact: true }).waitFor();
  await page.locator('#outcome-details').click();
  await page.locator('#outcome-details-sheet').getByRole('heading', { name: 'Where it stands' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Add a purpose' }).isVisible(), false);
  await page.locator('#outcome-details-sheet').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'More for this outcome' }).click();
  assert.equal(await page.getByRole('menuitem', { name: 'Archive…' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Rename outcome' }).isVisible(), false);
  results.push({ nonOwner: true, passed: true });
  await page.close();

  await control({ method: 'older_outcome', workspace_id: 'before-feed', title: 'Older outcome',
    topic_id: 'older-topic', topic_title: 'Older topic' });
  const older = await browser.newPage();
  await older.goto(origin + '/?conversation=before-feed');
  await older.locator('#outcome-page').waitFor({ timeout: 12000 });
  await older.locator('.outcome-topic-cards a.outcome-topic-card').filter({ hasText: 'Older topic' }).waitFor();
  assert.equal(await older.locator('#outcome-summary').isVisible(), false);
  results.push({ legacy: true, passed: true });
  await older.close();
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, 'outcome-summary-results.json'), JSON.stringify({ engine, results, errors: errors() }, null, 2) + '\n');
}
