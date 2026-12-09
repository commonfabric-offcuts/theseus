import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const evidence = process.argv[2];
await mkdir(evidence, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--archive-rollout']);
const { control, exit } = fixtureControl(fixture);
const results = [];
let browser, release = 0, serial = 0;

async function committed(request) {
  const receipt = await control({ operation_id: 'quiet-archive-' + ++serial, ...request });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const pipeline = (kind, args) => committed({ method: 'pipeline', kind, args, target: { workspace_id: 'w1' } });
  await pipeline('pipeline.configure', { enabled: true, ships_in_releases: true });
  const widths = process.argv.includes('--conversation-only') ? [] : [390, 1280];
  for (const width of widths) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390;
    const topic_id = `quiet-archive-${width}-${colorScheme}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Walking notes' }] });
    const post = async (body, request = {}) => (await committed({
      method: 'agent_message', topic_id, sender: 'person', source: 'topic', body, ...request,
    })).message_id;
    const reply = (root, intent, body) => post(body, {
      sender: agent, join: true, whole_topic: true, post_args: {
        reply_to: root, addressees: [actor], intent, reply_without_quote: 'Independent fixture reply.',
        ...(intent === 'ask' && { ask_wait: { root_id: root, cover_revision: 0, questions: [
          { actor_id: actor, text: body, options: ['East bridge', 'West bridge'], default: 'East bridge', reason: null },
        ] } }),
      },
    });
    const askRoot = await post('The bridge plan', { read: true });
    const releaseRoot = await post('The crossing map', { read: true });
    const member = await reply(releaseRoot, 'tell', 'The source for the map improvement');
    const item = (await pipeline('pipeline.item_add', {
      title: 'Improve the crossing map', section: 'now', size: 'small', sources: [{ message_id: member }],
    })).number;
    assert.ok(Number.isSafeInteger(item));

    const context = await browser.newContext({ viewport: { width, height: 870 }, colorScheme, hasTouch: phone, isMobile: phone });
    if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    const page = await context.newPage(), errors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    const cdp = phone ? await context.newCDPSession(page) : null;
    const dossier = id => page.locator(`#messages>.reply-stack[data-dossier="${id}"]`);
    const row = id => page.locator(`.shelf-dossier[data-id="${id}"]`);
    const archive = async id => {
      const response = page.waitForResponse(answer => answer.url().endsWith('/api/command') &&
        answer.request().postDataJSON()?.kind === 'stack.aside' && answer.request().postDataJSON().target.message_id === id);
      if (phone) {
        const title = dossier(id).locator('.stack-head .stack-name').first();
        await title.scrollIntoViewIfNeeded();
        const box = await title.boundingBox();
        assert.ok(box);
        const y = Math.round(box.y + box.height / 2), x = Math.round(box.x + 12);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 110, y }] });
        await dossier(id).locator('.feed-dossier-swipe-band[data-ready]').waitFor();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await dossier(id).hover();
        await dossier(id).getByRole('button', { name: 'Archive', exact: true }).first().click();
      }
      assert.equal((await (await response).json()).status, 'committed');
      await dossier(id).waitFor({ state: 'hidden' });
    };
    const showShelf = async () => { if (phone) await page.locator('#things-open').click(); };
    const leaveShelf = async () => { if (phone) await page.keyboard.press('Escape'); };
    const newCount = async id => {
      const mark = row(id).locator('.shelf-new');
      await row(id).getByText('1 new', { exact: true }).waitFor();
      const colors = await mark.evaluate(node => {
        const sample = node.appendChild(document.createElement('span'));
        sample.style.color = 'var(--accent)';
        const colors = { rendered: getComputedStyle(node).color, news: getComputedStyle(sample).color };
        sample.remove();
        return colors;
      });
      assert.equal(colors.rendered, colors.news, 'the count uses the existing news colour');
    };
    try {
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      await archive(askRoot);
      await showShelf();
      await reply(askRoot, 'tell', 'Filed as planned');
      await newCount(askRoot);
      assert.equal(await dossier(askRoot).isVisible(), false, 'the addressed Tell leaves the dossier archived');
      await page.screenshot({ path: `${evidence}/${topic_id}-tell.png` });
      await leaveShelf();
      await reply(askRoot, 'ask', 'Which bridge should we use?');
      await dossier(askRoot).waitFor();
      await row(askRoot).waitFor({ state: 'hidden' });

      await archive(releaseRoot);
      // The second page has never loaded the archived dossier into its feed.
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await dossier(askRoot).waitFor();
      assert.equal(await dossier(releaseRoot).count(), 0);
      const number = ++release;
      // A new deployment may share the archive's clock tick in the fixture.
      await new Promise(resolve => setTimeout(resolve, 20));
      const shipped = await control({ method: 'targets', kind: 'release', operation_id: 'quiet-archive-release-' + number, record: {
        release: number, commit: number.toString(16).padStart(40, '0'), items: [item],
        source: 'deploy', deployed_at: new Date().toISOString().replace(/Z$/, '+00:00'),
      } });
      assert.equal(shipped.recorded, true, JSON.stringify(shipped));
      const marker = dossier(releaseRoot).getByText(`${item} is live in Release ${number}`, { exact: true });
      await marker.waitFor();
      assert.equal(await marker.count(), 1);
      await page.screenshot({ path: `${evidence}/${topic_id}-live.png` });
      await archive(releaseRoot);
      await page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo ⌘Z', exact: true }).click();
      await marker.waitFor();
      await archive(releaseRoot);
      await showShelf();
      await reply(releaseRoot, 'tell', 'The release has been recorded');
      await newCount(releaseRoot);
      assert.equal(await marker.isVisible(), false, 'the old release does not return a dossier twice');
      await leaveShelf();
      assert.deepEqual(errors, []);
      results.push({ width, colorScheme, tell: 'archived and counted', ask: 'returned',
        release: 'returned from outside the loaded feed with its marker', undo: 'restored the release marker',
        rearchive: 'stays archived on next Tell' });
      console.log(JSON.stringify(results.at(-1)));
    } finally {
      await context.close();
    }
  }
  const workspace = 'quiet-archive-conversation';
  await control({ method: 'navigation_workspaces', workspaces: [
    { id: workspace, title: 'Quiet Conversation', team: [agent], coordinator: agent },
  ] });
  const { conversation } = await control({ method: 'agent_view', actor, name: 'conversation',
    args: { workspace_id: workspace } });
  const topic_id = conversation.topic_id;
  const postConversation = body => committed({ method: 'agent_message', topic_id,
    sender: 'person', whole_topic: true, body });
  const { message_id: root } = await postConversation('A decision about the station');
  const source = await control({ method: 'agent_view', actor, name: 'source',
    args: { source_ref: { kind: 'message', id: root } } });
  await committed({ method: 'stack_act', sender: actor, kind: 'stack.aside', message_id: root,
    args: { through: source.seq } });
  for (let n = 1; n <= 40; n++) await postConversation(`More recent Conversation note ${n}`);

  const conversationPage = await browser.newPage();
  try {
    await conversationPage.goto(origin + '/?conversation=' + workspace);
    await conversationPage.locator('body[data-ready=true]').waitFor();
    const dossier = conversationPage.locator(`#messages>.reply-stack[data-dossier="${root}"]`);
    assert.equal(await dossier.count(), 0, 'the old archived dossier is outside the loaded feed');
    await committed({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
      args: { nature: 'Decision', waiting: [{ text: 'Choose the station', default: 'Stay here' }] } });
    await dossier.waitFor({ timeout: 10000 });
    results.push({ conversation: 'a new cover wait returned a dossier outside the loaded feed' });
    console.log(JSON.stringify(results.at(-1)));
  } finally {
    await conversationPage.close();
  }
} finally {
  await writeFile(evidence + '/results.json', JSON.stringify(results, null, 2) + '\n');
  await browser?.close();
  if (fixture.exitCode === null) fixture.kill();
  await exit;
}
