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
  const cells = mode === 'quick' ? [[1440, 'paper', 'light'], [390, 'black', 'dark']]
    : [1440, 390].flatMap(width => ['black', 'paper'].flatMap(look =>
      ['light', 'dark'].map(color => [width, look, color])));
  for (const [width, look, colorScheme] of cells) {
    const key = `outcome-1242-${width}-${look}-${colorScheme}`;
    const context = await browser.newContext({ viewport: { width, height: 890 }, colorScheme, hasTouch: width === 390,
      isMobile: width === 390, reducedMotion: 'reduce' });
    let page;
    const steady = look === 'black';
    const auditCases = width === 1440 && look === 'paper' && colorScheme === 'light';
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
      await opening.locator('body[data-ready="true"]').waitFor();
    };
    const press = locator => width === 390 ? locator.tap() : locator.click();
    try {
      await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const { steady_dossier_order: order } = await control({ method: 'agent_view', actor, name: 'capabilities', args: {} });
      if (order.enabled !== steady) await command('dossier_order.set', {}, { enabled: steady }, { order_revision: order.revision });
      const { conversation_id: feed } = await command('workspace.create', {}, {
        id: key, title: 'River access', purpose: 'Keep the river path open', team: [agent], coordinator: agent,
      });
      await open('/?workspace=' + key);
      await page.locator('#outcome-details').waitFor();
      assert.equal(await page.locator('#topic-title').textContent(), 'River access');
      assert.equal(await page.locator('#outcome-summary').isVisible(), false);
      assert.equal(await page.locator('#outcome-page').isVisible(), false);

      const topic = key + '-topic';
      await command('opening.save', { opening_id: key + '-opening' }, {
        workspace_id: key, topic_id: topic, title: 'Path closures',
        participants: [agent], body: 'Path closures', attachments: [],
      }, { opening_revision: 0 });
      await command('opening.publish', { opening_id: key + '-opening' }, {}, { opening_revision: 1 });
      await post(feed, 'This post belongs in the Feed only', {}, 'person');
      const askRoute = words => post(topic, words, {
        intent: 'ask', go_ahead: false, addressees: [actor], divergence_reason: 'A separate choice for the fixture.', ask_wait: { root_id: null, cover_revision: 0, questions: [
          { actor_id: actor, text: words, options: ['River', 'Hill'],
            default: 'River', reason: null },
        ] },
      });
      const ask = await askRoute('Which route should stay open?');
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
      await summary.getByRole('button', { name: '1 new in its topics' }).waitFor();
      await summary.getByRole('button', { name: '1 being built' }).waitFor();
      const titleBox = await page.locator('#topic-title').boundingBox();
      const colorBox = await page.getByRole('button', { name: 'Color for this outcome' }).boundingBox();
      assert.ok(colorBox.x > titleBox.x && colorBox.y + colorBox.height / 2 < titleBox.y + titleBox.height,
        'The color circle stays beside the title.');
      await page.screenshot({ path: join(output, key + '-feed.png') });
      await press(summary.getByRole('button', { name: '1 new in its topics' }));
      await sheet.getByRole('button', { name: 'Path closures · 1 new' }).waitFor();
      await press(sheet.getByRole('button', { name: 'Close', exact: true }));
      await press(summary.getByRole('button', { name: '1 waits on you' }));
      await sheet.getByText('Which route should stay open?', { exact: false }).waitFor();
      await press(sheet.getByRole('button', { name: 'Answer', exact: true }));
      await sheet.locator(`[id="reply-${ask}-writing-body"]`).fill('Keep the river path open.');
      await press(sheet.locator(`[id="reply-${ask}-send"]`));
      const confirm = page.getByRole('dialog', { name: 'Send to a different topic?' });
      await confirm.getByText('This reply goes to “Path closures”.', { exact: false }).waitFor();
      const send = page.waitForResponse(response => {
        try { return response.request().postDataJSON()?.kind === 'message.send'; }
        catch { return false; }
      });
      send.catch(() => {});
      await press(confirm.getByRole('button', { name: 'Send reply' }));
      assert.equal((await (await send).json()).status, 'committed');
      await sheet.getByText('Nothing to show.', { exact: true }).waitFor();
      assert.equal(await sheet.getByRole('button', { name: 'Answer', exact: true }).count(), 0);
      await press(sheet.getByRole('button', { name: 'Close', exact: true }));
      await summary.getByRole('button', { name: /waits on you/ }).waitFor({ state: 'hidden' });
      if (auditCases) {
        const firstWords = 'Which route should open on Monday?';
        const secondWords = 'Which route should open on Friday?';
        const first = await askRoute(firstWords);
        const second = await askRoute(secondWords);
        async function tag(id, applied) {
          const result = await control({ method: 'stack_act', kind: 'stack.tag', topic_id: topic,
            message_id: id, sender: actor, args: { name: 'Seed', applied }, operation_id: randomUUID() });
          assert.equal(result.status, 'committed', JSON.stringify(result));
        }
        await tag(first, true);
        await tag(second, true);
        const tags = page.locator('#outcome-tags');
        await tags.getByRole('button', { name: 'Seed, 2 items' }).waitFor();
        await tag(first, false);
        await tags.getByRole('button', { name: 'Seed, 1 item' }).waitFor();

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
      if (auditCases) {
        let failNextCheck = true;
        const failCheck = async route => {
          if (failNextCheck && route.request().postDataJSON()?.name === 'outcome_checks') {
            failNextCheck = false;
            return route.fulfill({ status: 503, json: { error: { code: 'TEST_REFUSAL', message: 'Fixture read refused.' } } });
          }
          await route.continue();
        };
        await page.route('**/api/view', failCheck);
        await press(page.getByRole('button', { name: 'More for this outcome' }));
        await press(page.getByRole('menuitem', { name: 'Archive…' }));
        await page.locator('#app-status').filter({ hasText: 'The outcome could not be read. Try again.' }).waitFor();
        await page.unroute('**/api/view', failCheck);
      }
      await press(page.getByRole('button', { name: 'More for this outcome' }));
      await press(page.getByRole('menuitem', { name: 'Archive…' }));
      const bringBack = page.locator('#outcome-kept').getByRole('button', { name: /Bring back/ });
      await bringBack.waitFor();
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

      const note = key + '-note';
      const noteTarget = { item_id: note, owner_scope: { kind: 'workspace', id: key } };
      await command('memory.create', noteTarget, {
        title: 'River notebook', body: 'Original river note', attachments: [], references: [],
      }, { item_revision: 0 });
      await command('memory.revise', { item_id: note }, {
        title: 'River notebook', body: 'Current river note', attachments: [], references: [],
      }, { item_revision: 1 });
      await open('/?workspace=' + key + '&page=' + note);
      const notebook = page.locator('#notebook-sheet-dialog');
      await notebook.getByText('Current river note', { exact: true }).waitFor();
      await open('/?workspace=' + key + '&page=' + note + '&revision=1');
      await page.locator('#reader').getByText('Original river note', { exact: true }).waitFor();
      assert.equal(await page.locator('#topic-title').textContent(), 'River access plan');
      assert.deepEqual(result.errors, []);
      result.passed = true;
    } catch (error) {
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
  await page.goto(origin + '/?workspace=' + nonOwner);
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
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, 'outcome-summary-results.json'), JSON.stringify({ engine, results, errors: errors() }, null, 2) + '\n');
}
