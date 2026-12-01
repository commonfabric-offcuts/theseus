// Native keyboard and click input on the compiled page and a scratch Core.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'panes.mjs', 'stack-feed.mjs', 'pane-keys.mjs', 'interaction-guide.mjs',
  'outline-rail.mjs', 'topic-navigation.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [
  { width: 1280, theme: 'light', group: 'done' }, { width: 1280, theme: 'dark', group: 'archived' },
  { width: 1280, theme: 'light' }, { width: 1280, theme: 'dark' },
  { width: 390, theme: 'light' }, { width: 390, theme: 'dark' },
].map(sample => ({ ...sample, topic: `first-left-${sample.width}-${sample.theme}${sample.group ? '-' + sample.group : ''}` }));
const report = { engine, build, cases: [], groupCrossings: [] };
let browser, page;

try {
  const facts = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: cases.map(({ topic }) => ({ id: topic, title: 'River survey' })) });
  for (const sample of cases) {
    const post = async (name, fields) => {
      const answer = await control({ method: 'agent_message', topic_id: sample.topic, sender: facts.agent,
        operation_id: `217-${sample.topic}-${name}`, ...fields });
      assert.equal(answer.status, 'committed');
      return answer.result.message_id;
    };
    sample.root = await post('dossier', { join: true, whole_topic: true, body: 'River survey notes',
      post_args: { divergence_reason: 'Separate survey dossier for keyboard reading' } });
    sample.reply = await post('reply', { reply_to: sample.root, reply_without_quote: 'The full survey is relevant',
      addressees: [facts.actor], body: 'The riverbank is marked for a second visit.', read: true });
    if (sample.group) {
      const result = await control({ method: 'topic_state', operation_id: `217-${sample.topic}-state`,
        topic_id: sample.topic, args: sample.group === 'done' ? { state: 'done' } : { archived: true } });
      assert.equal(result.status, 'committed');
    }
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const { width, theme, topic, root, reply, group } of cases) {
    const name = `${engine}-${width}-${theme}${group ? '-' + group : ''}`;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme,
      reducedMotion: 'reduce', hasTouch: width === 390 });
    page = await context.newPage();
    const pageErrors = [], requests = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const readList = request => {
      if (new URL(request.url()).pathname !== '/api/view') return null;
      const data = request.postDataJSON();
      return data?.name === 'workspace_topics' ? data.args : null;
    };
    page.on('request', request => {
      if (!/\/api\/(view|command)$/.test(new URL(request.url()).pathname)) return;
      const data = request.postDataJSON();
      if (data?.name === 'workspace_topics' || data?.kind === 'stack.level') requests.push(data.name ?? data.kind);
    });
    page.setDefaultTimeout(5000);
    await page.goto(facts.origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    const stack = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
    const toggle = stack.locator(':scope > .stack-toggle');
    const card = stack.locator(`.message-card[data-id="${reply}"]`);
    const current = page.locator(`#outline a[data-topic-id="${topic}"][aria-current=page]`);
    if (width === 1280) {
      const disclosure = page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]');
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
      await current.waitFor({ state: group ? 'attached' : 'visible' });
    }
    const details = group ? current.locator('xpath=ancestor::details[1]') : null;
    const waitListIdle = () => page.waitForFunction(() => !document.querySelector('#outline details.topic-group button[aria-disabled=true]'));
    const level = () => toggle.getAttribute('data-state');
    await toggle.waitFor();
    if (await level() !== 'open') await toggle.click();
    await page.waitForFunction(id => document.querySelector(`.reply-stack[data-stack="${id}"] > .stack-toggle`)?.dataset.state === 'open', root);
    await card.focus();

    if (width === 390) {
      assert.equal(await current.isVisible(), false);
      await page.keyboard.press('ArrowLeft');
      assert.equal(await level(), 'folded', 'the folded state is still reachable by Left while the outline is hidden');
      assert.equal(await page.locator('#rail').evaluate(node => node.classList.contains('open')), false);
      await page.screenshot({ path: `${output}/${name}.png` });
    } else {
      for (const from of [card, toggle]) {
        await from.focus();
        assert.equal(await from.evaluate(node => node === document.activeElement), true);
        if (details && from === card) {
          await waitListIdle();
          await details.evaluate(node => {
            node.addEventListener('toggle', () => { if (node.open) node.dataset.openToggleSeen = 'true'; }, { once: true });
            // The rail's animation frame can reveal the current row before the
            // next action. Supply a closed group at the real key's capture phase.
            addEventListener('keydown', event => {
              if (event.key !== 'ArrowLeft') return;
              node.open = false;
              node.dataset.closedBeforeLeft = String(!node.open && !!node.querySelector('a[aria-current=page]'));
            }, { capture: true, once: true });
          });
        }
        const before = requests.length;
        await page.keyboard.press('ArrowLeft');
        assert.equal(await level(), 'open', 'the first Left keeps the fully open dossier');
        const focus = await current.evaluate(node => {
          const style = getComputedStyle(node);
          const box = node.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return { current: node === document.activeElement, inView: !!hit && node.contains(hit),
            ring: node.matches(':focus-visible') && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 };
        });
        assert.deepEqual(focus, { current: true, inView: true, ring: true });
        if (details && from === card) {
          assert.equal(await details.getAttribute('data-closed-before-left'), 'true');
          await details.and(page.locator('[data-open-toggle-seen=true]')).waitFor();
          // The group reacts to a queued toggle event. Give requests it made
          // in that task or its microtasks time to reach the browser listener.
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await waitListIdle();
          report.groupCrossings.push({ name, before: requests.slice(0, before), crossing: requests.slice(before) });
        }
        assert.deepEqual(requests.slice(before), [], 'the pane crossing neither reads the topic list nor changes a fold');
      }
      await page.screenshot({ path: `${output}/${name}.png` });
      await page.keyboard.press('ArrowRight');
      assert.equal(await stack.evaluate(node => node.contains(document.activeElement)), true, 'Right returns to the same dossier');
      assert.equal(await level(), 'open');
      await toggle.click();
      assert.equal(await level(), 'folded', 'the chevron still folds on demand');
      if (group) {
        const other = group === 'done' ? 'archived' : 'done';
        const summary = page.locator('#outline details.topic-group > summary').filter({ hasText: other === 'done' ? /^Done/ : /^Archived/ });
        assert.equal(await summary.evaluate(node => node.parentElement.open), false);
        await Promise.all([
          page.waitForRequest(request => readList(request)?.[other] === true),
          summary.click(),
        ]);
      }
    }
    assert.deepEqual(pageErrors, []);
    report.cases.push(name);
    console.log('PASS', name);
    await context.close();
  }
} catch (error) {
  report.failure = error.stack;
  await page?.screenshot({ path: `${output}/${engine}-failure.png` }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: !browser?.isConnected(), fixture: await exit, errors: errors() };
  await writeFile(`${output}/${engine}.json`, JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.cleanup, { browserClosed: true, fixture: { code: 0, signal: null }, errors: '' });
}
