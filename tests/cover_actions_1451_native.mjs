// node tests/cover_actions_1451_native.mjs OUT chromium|webkit [--quick|--before]
// For --before run this file from the base checkout. Serve that checkout's
// Web build against the same isolated fixture and real action commands.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['dossier-cover.mjs', 'stack-look.css', 'pane-keys.mjs', 'times.mjs', ...(before ? [] : ['cover-actions.mjs'])]);
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const fixture = fileURLToPath(new URL('./fixtures/ui_http.py', import.meta.url));
const child = spawn('/usr/bin/python3', ['-B', fixture, '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const workspace_id = 'run-maps', watcher = 'fixture-planning-agent';
const results = [], faults = [];
let browser;

async function commit(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
}

async function setup(topic, actor, agent) {
  let n = 0;
  const operation = () => topic + '-' + (++n);
  await control({ method: 'navigation_topics', topics: [{ id: topic, workspace_id, title: 'Map updates', participants: [agent] }] });
  const post = (sender, body, extra) => commit({ method: 'agent_message', operation_id: operation(),
    topic_id: topic, source: 'topic', sender, body, ...extra });
  const { message_id: root } = await post(actor, 'New trail maps', { divergence_reason: 'An isolated map fixture.' });
  const reply = { reply_to: root, reply_without_quote: 'This concerns the whole map.' };
  const { message_id: answer } = await post(agent, 'I can publish this map.', { ...reply, join: true });
  const act = (kind, args, sender = agent) => commit({ method: 'stack_act', kind, operation_id: operation(),
    message_id: root, sender, args });
  const view = async () => (await control({ method: 'agent_view', actor, name: 'dossier_cover',
    args: { message_id: root } })).cover.actions[0];
  const finish = async (run, outcome) => {
    const body = outcome === 'done' ? '**Both** maps updated.\nDetails are in the log.' :
      'The checks stopped at the bridge.\n**The detour** needs a new sign before we can publish.';
    const { message_id: reply_message_id } = await post(agent, body, { reply_to: run, reply_without_quote: 'Map check result.' });
    await act('action.result', { action_id: 'publish', run_message_id: run, reply_message_id, outcome });
  };
  await act('stack.birth', { nature: 'Tracking', reply_id: answer, stands: 'The trail map follows each bridge inspection.',
    done_when: 'The map is available after each inspection.' });
  const { cover_revision } = await act('stack.cover', { sections: { when: 'After each inspection.' },
    actions: [{ id: 'publish', owner: agent, text: 'Publish the latest trail map', risky: 'This replaces the map at every kiosk.' }] });
  const text = 'Should the new trail map include the detour?';
  await post(agent, text, { whole_topic: true, post_args: { ...reply, intent: 'ask', addressees: [actor],
    ask_wait: { root_id: root, cover_revision, questions: [{ actor_id: actor, text, options: ['Include it', 'Leave it off'],
      default: 'Include it', reason: null }] } } });
  for (let i = 0; i < 10; i++) {
    const { run_message_id } = await act('action.run', { action_id: 'publish' }, actor);
    await finish(run_message_id, i === 8 ? 'failed' : 'done');
  }
  assert.equal((await view()).runs.length, 10);
  return { root, view, finish, act };
}

async function exercise(context, key, topic, phone, origin, reader, data) {
  const { root, view, finish, act } = data;
  const page = await context.newPage(), commands = [];
  const record = { key, shots: [] };
  results.push(record);
  const locator = p => p.locator('#messages .reply-stack[data-stack="' + root + '"] > .dossier-cover');
  const sheet = locator(page), row = sheet.locator('.cover-action'), run = row.locator('.cover-action-run');
  const phase = (name, card = sheet) => card.locator('.cover-action[data-phase="' + name + '"]').waitFor();
  const press = node => phone ? node.tap() : node.click();
  const layout = () => row.evaluate(node => {
    const area = node.getBoundingClientRect();
    const box = selector => node.querySelector(selector)?.getBoundingClientRect();
    const recent = node.querySelector('.cover-action-recent');
    // One inline can yield multiple boxes on the same line. Compare the
    // rendered words on either side of the time element.
    const textTop = text => {
      const range = document.createRange();
      range.selectNodeContents(text);
      return range.getBoundingClientRect().top;
    };
    return { height: area.height, labelTop: box('.cover-action-label').top - area.top,
      timeTop: box('time') && box('time').top - area.top, cancelHeight: box('.cover-action-cancel')?.height,
      whyHeight: box('.cover-action-why')?.height,
      recentOffset: recent && textTop(recent.querySelector('time').firstChild) - textTop(recent.firstChild) };
  });
  const contrast = async selector => {
    // Resolve and measure in one browser turn, even during a live reply update.
    const ratio = await page.evaluate(({ root, selector }) => {
      const target = document.querySelector('#messages .reply-stack[data-stack="' + root + '"] > .dossier-cover .cover-action ' + selector);
      // Composite the translucent row over the actual cover panel in both looks.
      const ctx = document.createElement('canvas').getContext('2d');
      const luminance = () => {
        const rgb = Array.from(ctx.getImageData(0, 0, 1, 1).data, channel => channel / 255);
        const [r, g, b] = rgb.map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
        return .2126 * r + .7152 * g + .0722 * b;
      };
      for (const layer of [target.closest('.dossier-cover'), target.closest('.cover-action'), target]) {
        ctx.fillStyle = getComputedStyle(layer).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
      }
      const back = luminance();
      ctx.fillStyle = getComputedStyle(target).color;
      ctx.fillRect(0, 0, 1, 1);
      const ink = luminance();
      return (Math.max(ink, back) + .05) / (Math.min(ink, back) + .05);
    }, { root, selector });
    assert.ok(ratio >= 4.5, 'Text contrast ' + ratio);
    return ratio;
  };
  const shot = async (name, card = sheet) => {
    await card.page().mouse.move(1, 1);
    await card.evaluate(async node => {
      await document.fonts.ready;
      node.scrollTop = 0;
      node.scrollIntoView({ block: 'center' });
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await card.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
    record.shots.push(name);
  };
  const track = p => {
    p.setDefaultTimeout(8000);
    p.on('pageerror', error => faults.push([key, error.message, error.stack]));
    p.on('request', req => {
      if (req.url().endsWith('/api/command') && req.postDataJSON()?.kind === 'action.run') commands.push(req.postDataJSON());
    });
  };
  track(page);
  const launch = async (p, address) => {
    await p.goto(address + '/?topic=' + topic);
    await p.locator('body[data-ready=true]').waitFor();
    await locator(p).waitFor();
    await verifyPencilBuild(p, build);
    assert.equal(await p.locator('html').getAttribute('data-look'), key.split('-')[2]);
  };
  // Advance only this browser's displayed clock. Core still runs every
  // command at real time, so we never bypass its one-hour write fence.
  await page.addInitScript(() => {
    const now = Date.now;
    window.timeShift = 7200000;
    Date.now = () => now() + window.timeShift;
  });
  try {
    await launch(page, origin);
    if (before) {
      assert.equal(await row.count(), 0);
      await shot('before');
      return;
    }
    await phase('ready');
    assert.equal(await row.locator('[title]').count(), 0);
    assert.deepEqual(await row.locator('.cover-action-mark').allTextContents(), ['✓', '✗', '✓']);
    assert.match(await row.innerText(), /last run 2 h ago/);
    await press(row.locator('.cover-history-toggle'));
    assert.match(await row.locator('.cover-history-line').first().locator('a').getAttribute('href'),
      new RegExp((await view()).runs[0].reply_message_id));
    await press(row.locator('.cover-history-fewer'));
    assert.ok(await sheet.evaluate(node => {
      const actions = node.querySelector('.cover-actions');
      return actions.previousElementSibling.matches('.cover-reader-waits') && actions.nextElementSibling.matches('.cover-ask');
    }));
    record.geometry = await run.evaluate(button => ({ height: button.getBoundingClientRect().height,
      ownRow: button.getBoundingClientRect().top >= button.closest('.cover-action').querySelector('.cover-action-words').getBoundingClientRect().bottom }));
    if (phone) assert.ok(record.geometry.ownRow && record.geometry.height >= 44, JSON.stringify(record.geometry));
    record.ready = await layout();
    if (phone) assert.equal(record.ready.recentOffset, 0, 'keep last run and its time together');
    await shot('ready');
    await press(run);
    await phase('confirm');
    await press(row.locator('.cover-action-cancel'));
    await phase('ready');
    await run.focus();
    await page.keyboard.press('Enter');
    await phase('confirm');
    await page.keyboard.press('Escape');
    await phase('ready');
    assert.equal(commands.length, 0);
    await page.keyboard.press('Enter');
    await phase('confirm');
    assert.ok(await run.evaluate(b => b === document.activeElement && b.matches(':focus-visible') && getComputedStyle(b).outlineStyle !== 'none'));
    await shot('confirm-focus');
    record.confirm = await layout();
    if (phone) assert.ok(record.confirm.cancelHeight >= 44);
    else {
      assert.ok(Math.abs(record.confirm.labelTop - record.ready.labelTop) <= 1, 'confirmation shifted the title');
      assert.ok(Math.abs(record.confirm.height - record.ready.height) <= 1, 'confirmation changed the row height');
    }
    record.confirmContrast = await contrast('.cover-action-run');
    const read = await context.newPage(), readSheet = locator(read);
    track(read);
    await launch(read, reader.origin);
    assert.equal(await readSheet.locator('.cover-action-run').count(), 0);
    const send = async () => {
      const receipt = page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON()?.kind === 'action.run');
      await run.press('Enter');
      const answer = await (await receipt).json();
      assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
      await phase('running');
      return answer.result.run_message_id;
    };
    await page.evaluate(() => { window.timeShift = 0; });
    const first = await send();
    assert.equal(await run.getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('Enter');
    assert.equal(commands.length, 1);
    await phase('running', readSheet);
    assert.match(await readSheet.innerText(), /Running… · .* is on it/);
    assert.equal(await readSheet.locator('.cover-action-run').count(), 0);
    await shot('running');
    await shot('read-only', readSheet);
    await finish(first, 'done');
    await phase('done');
    await phase('done', readSheet);
    await row.locator('.cover-action-reply strong').waitFor();
    assert.match(await row.innerText(), /Both maps updated/);
    assert.doesNotMatch(await row.innerText(), /\*\*|Details are in/);
    assert.match(await row.locator('a').getAttribute('href'), new RegExp(first));
    await shot('done');
    await press(run);
    await phase('confirm');
    const second = await send();
    await finish(second, 'failed');
    await phase('failed');
    await phase('failed', readSheet);
    await shot('failed');
    record.failed = await layout();
    if (phone) assert.ok(record.failed.whyHeight >= 44);
    else {
      assert.ok(Math.abs(record.failed.timeTop - record.ready.timeTop) <= 1, 'Show why shifted the status');
      assert.ok(Math.abs(record.failed.height - record.ready.height) <= 1, 'Show why changed the row height');
    }
    record.failedContrast = await contrast('.cover-action-failed');
    await press(row.locator('.cover-action-why'));
    await row.locator('.cover-action-detail .cover-action-reply strong').waitFor();
    assert.match(await row.innerText(), /needs a new sign/);
    await act('stack.cover', { stands: 'The trail map now includes the bridge inspections.' });
    await sheet.getByText(/map now includes/).first().waitFor();
    assert.equal(await row.locator('.cover-action-why').getAttribute('aria-expanded'), 'true');
    await shot('why');
    await press(readSheet.locator('.cover-action-why'));
    const link = readSheet.locator('.cover-action-detail a');
    assert.match(await link.getAttribute('href'), new RegExp(second));
    await press(link);
    await read.locator('#reader[open] #source-body, .message-card.lit[data-id="' + second + '"]')
      .filter({ hasText: 'ran: Publish the latest trail map' }).first().waitFor();
    await read.close();
    await press(run);
    await phase('confirm');
    const third = await send();
    const { open } = await view();
    assert.equal(open.run_message_id, third);
    await page.evaluate(at => { window.timeShift += at + 3598000 - Date.now(); }, open.at_ms);
    await act('stack.cover', { stands: 'Waiting for the next map check.' });
    await row.getByText(/started 59 min ago/).waitFor();
    await phase('silent');
    assert.match(await row.innerText(), /No result yet · .* didn't reply within an hour/);
    assert.match(await row.locator('a').getAttribute('href'), new RegExp(third));
    assert.equal(await run.getAttribute('aria-disabled'), 'false');
    assert.equal(commands.length, 3);
    await shot('no-result');
    // Core is still within its hour and must refuse this stale second tab.
    await press(run);
    await phase('confirm');
    await run.press('Enter');
    await row.getByText('This action is already running.').waitFor();
    assert.equal((await view()).open.run_message_id, third);
    record.commands = commands.length;
    console.log(key, 'passed', record.geometry);
  } catch (error) {
    console.error(key, await sheet.allInnerTexts(), faults);
    for (const p of context.pages()) console.error(p.url(), await p.locator('#reader[open], .message-card.lit').allInnerTexts());
    await page.screenshot({ path: join(out, key + '-failure.png') });
    throw error;
  }
}

try {
  let { origin, actor, agent } = await control({ method: 'ready' });
  if (before) {
    await control({ method: 'server_stop' });
    ({ origin } = await control({ method: 'server_start', web: resolve('web') }));
  }
  await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title: 'Map checks', team: [watcher, agent] }] });
  const reader = before ? null : await control({ method: 'second_agent_reader', actor_id: watcher });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    if (flags.includes('--quick') && (width !== 390 || look !== 'black')) continue;
    const key = [engine, width, look].join('-'), phone = width === 390, topic = 'trail-' + key;
    const data = await setup(topic, actor, agent);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1000 },
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone, colorScheme: 'light' });
    try {
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      await exercise(context, key, topic, phone, origin, reader, data);
    } finally { await context.close(); }
  }
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  child.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(out, engine + '.json'), JSON.stringify({ build, results, faults }, null, 2) + '\n');
}
