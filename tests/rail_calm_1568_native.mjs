// Run the same real Core fixture at the candidate and base checkouts.
// --before records the superseded marks and checks the original header.
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];
let browser;
let serial = 0;
async function commit(request) {
  const result = await control({ operation_id: '1568-' + ++serial, ...request });
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result.result;
}

const before = process.argv.includes('--before');
const build = pencilBuild(['rail-dense.css', 'rails.css', 'topic-navigation.mjs', 'outline-folders.mjs',
  'outline-rail.mjs', 'soft-monograms.mjs', 'dossier-waits.mjs', 'rail-topic-fold.mjs', 'rail-hotkeys.mjs']);
const report = { engine, before, cases, errors: [] };

function measure() {
  const find = selector => document.querySelector('#outline ' + selector);
  const tree = find('.ol-outcome[data-workspace-id="w1"] > .ol-topics');
  const rail = document.querySelector('#rail'), edge = rail.getBoundingClientRect().left;
  const strip = find('.ol-strip');
  const guide = tree.getBoundingClientRect().left + parseFloat(getComputedStyle(tree, '::before').left);
  const token = name => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--' + name + ')';
    document.getElementById('outline').append(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  };
  const row = (el, title, target) => {
    const pip = el.querySelector('.rail-pip'), count = el.querySelector('.rail-need');
    const box = el.getBoundingClientRect(), p = pip?.getBoundingClientRect(), b = count?.getBoundingClientRect();
    const style = getComputedStyle(el.querySelector(title));
    return {
      color: style.color, weight: style.fontWeight, height: box.height,
      pip: p?.width ? [p.left - target, p.top + p.height / 2 - box.top - box.height / 2, p.width, p.height,
        getComputedStyle(pip).backgroundColor, getComputedStyle(pip).borderRadius, getComputedStyle(pip).visibility] : null,
      count: count && [count.textContent, b.width, b.height, b.right, getComputedStyle(count).backgroundColor,
        getComputedStyle(count).color, getComputedStyle(count).fontVariantNumeric],
      old: Array.from(el.querySelectorAll('.unread-count,.topic-state,.outcome-light,.topic-work'), n => n.className),
    };
  };
  const rows = {};
  for (const el of tree.querySelectorAll('a.nav-item[data-topic-id]')) {
    rows[el.dataset.topicId] = row(el, '.topic-rail-title', strip ? guide : edge);
  }
  rows.folder = row(tree.querySelector('.ol-folder-name'), '.ol-folder-title', strip ? guide : edge);
  const outcomes = {}, tiles = {};
  for (const el of document.querySelectorAll('#outline .ol-outcome:not([hidden]) > .ol-row')) {
    const label = el.querySelector('.ol-conversation-waiting');
    outcomes[el.parentElement.dataset.workspaceId] = { ...row(el, '.ol-title', edge),
      balloon: label.hidden ? '' : label.textContent, chevron: el.querySelector('.ol-disclosure').offsetWidth };
  }
  for (const el of strip?.querySelectorAll('.ol-tile') ?? []) {
    const face = el.firstElementChild, box = el.getBoundingClientRect(), tile = face.getBoundingClientRect();
    const dot = getComputedStyle(el, '::after'), badge = getComputedStyle(face, '::after');
    const letters = document.createRange();
    letters.selectNodeContents(face);
    tiles[el.dataset.workspaceId ?? 'plus'] = {
      pip: dot.content === 'none' ? null : [box.left + parseFloat(dot.left) - strip.getBoundingClientRect().left,
        parseFloat(dot.top) - box.height / 2, dot.width, dot.height, dot.backgroundColor, dot.borderRadius],
      badge: badge.content === 'none' ? null : [face.dataset.needs, badge.height, badge.top, badge.right,
        badge.fontSize, badge.fontWeight, badge.backgroundColor, badge.boxShadow],
      clearance: letters.getBoundingClientRect().top - tile.top - parseFloat(badge.top) - parseFloat(badge.height) - 2,
      text: face.textContent,
    };
  }
  return { rows, outcomes, tiles, guide, edge, ink: token('ink'), muted: token('muted'), gold: token('highlight'),
    askGold: token('ask-gold'), black: token('highlight-ink'), paper: token('paper'), look: document.documentElement.dataset.look,
    header: Array.from(document.querySelectorAll('#outline .ol-sums .n'), el => el.textContent) };
}

function check(data, single, look) {
  const { rows, outcomes, tiles, ink, muted, gold, black, paper, header } = data;
  assert.deepEqual(header, ['25', before ? '3' : '23']);
  assert.equal(data.look, look);
  if (before) {
    assert.ok(rows.mixed.old.includes('topic-state mine'));
    assert.ok(rows.mixed.old.includes('unread-count addressed'));
    assert.equal(outcomes.w1.balloon, '3');
    return;
  }
  function pip(actual, name) {
    // An odd number of 1/64px layout units leaves a half-unit remainder
    // when centering a pip in a wrapping row. The left edge must be exact.
    assert.ok(actual && Math.abs(actual[1]) <= 1 / 128, name + ' pip');
    assert.deepEqual(actual, [0, actual[1], 4, 8, ink, '0px 4px 4px 0px', 'visible'], name + ' pip');
  }
  const right = rows.ask.count?.[3];
  for (const [id, n] of Object.entries({ ask: 1, read: 1, mixed: 1, nine: 9, ten: 10, folder: 0, bulletin: 0 })) {
    const value = rows[id];
    pip(value.pip, id);
    assert.deepEqual(value.old, [], id);
    assert.deepEqual([value.color, value.weight], [ink, '600'], id + ' title');
    if (!n) assert.equal(value.count, null);
    else {
      const width = value.count?.[1];
      assert.deepEqual(value.count, [n === 1 ? 'Ask' : n + ' Asks', width, 22, right, 'rgba(0, 0, 0, 0)',
        data.askGold, 'tabular-nums'], id);
      assert.ok(width > 22, id);
    }
  }
  assert.deepEqual([rows.yesterday.color, rows.yesterday.pip, rows.yesterday.count], [muted, null, null]);
  assert.equal(outcomes.w1.balloon, '', 'all 22 Asks are on visible topic rows');
  assert.deepEqual(outcomes.w1.old, []);
  if (single) assert.equal(outcomes.w1.pip, null);
  else pip(outcomes.w1.pip, 'open outcome');
  if (!single) {
    pip(outcomes.garden.pip, 'garden');
    assert.equal(outcomes.garden.balloon, '');
    assert.equal(outcomes.garden.count[0], 'Ask');
    pip(outcomes.park.pip, 'park');
    assert.equal(outcomes.park.balloon, '');
    return;
  }
  assert.equal(outcomes.w1.chevron, 0);
  for (const id of ['garden', 'park']) {
    assert.deepEqual(tiles[id].pip, [0, 0, '4px', '8px', ink, '0px 4px 4px 0px']);
  }
  const tile = tiles.garden;
  assert.equal(tile.text.length, 3);
  assert.deepEqual(tile.badge.slice(0, 7), ['1', '14px', '-4px', '-4px', '9px', '700', paper]);
  assert.ok(tile.badge[7].includes(paper) && tile.badge[7].includes('0px 0px 0px 2px'));
  assert.ok(tile.clearance >= 0, 'tile badge and ring clear all three letters');
  assert.equal(tiles.park.badge, null);
  for (const id of ['w1', 'plus']) assert.deepEqual([tiles[id].pip, tiles[id].badge], [null, null]);
}


try {
  const { instance_id: instance, actor, agent, origin } = await control({ method: 'ready' });
  await control({ method: 'navigation_workspaces', workspaces: [
    { id: 'garden', title: 'Community garden', team: [agent] },
    { id: 'grounds', title: 'Community grounds', team: [agent] },
    { id: 'park', title: 'Park hours', team: [agent] },
  ] });
  const names = { yesterday: 'Trip notes', bulletin: 'Latest news', ask: 'Launch date',
    read: 'Which campsite?', mixed: 'Travel arrangements', nine: 'Group tickets', ten: 'Packing list',
    filed: 'Field notes', map: 'Trail map', garden: 'Harvest', park: 'Gate hours' };
  for (const receipt of await control({ method: 'navigation_topics', topics: Object.entries(names)
    .map(([id, title]) => ({ id, title, workspace_id: ['garden', 'park'].includes(id) ? id : 'w1' })) })) {
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  const { folder } = await commit({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
    args: { name: 'Field trips', topic_ids: ['filed', 'map'] } });
  async function post(id, intent, read = false) {
    const ask_wait = { root_id: null, cover_revision: 0, questions: [
      { actor_id: actor, text: 'Which day?', options: ['Monday', 'Tuesday'], default: 'Monday', reason: null },
    ] };
    return commit({ method: 'agent_message', topic_id: id, whole_topic: true, join: true,
      sender: agent, read, body: intent === 'ask' ? 'Which day?' : 'Trip update ' + serial,
      post_args: { divergence_reason: 'New fixture message.', ...(intent && { addressees: [actor], intent }),
        ...(intent === 'ask' && { ask_wait }) } });
  }
  await post('bulletin');
  await post('ask', 'ask');
  await post('read', 'ask', true);
  await post('mixed', 'ask', true);
  await post('mixed', 'tell');
  await post('filed', 'tell');
  await post('garden', before ? 'tell' : 'ask');
  await post('park');
  for (let i = 0; i < 10; ++i) {
    await post('ten', before ? 'tell' : 'ask');
    if (i < 9) await post('nine', before ? 'tell' : 'ask');
  }
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) for (const single of [false, true]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const label = [width, single ? 'single' : 'multi', look].join('-');
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
      hasTouch: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    page.on('pageerror', error => report.errors.push(error.message));
    page.setDefaultTimeout(7000);
    try {
      await page.addInitScript(({ instance, actor, look, single }) => {
        localStorage.setItem('theseus-look', look);
        localStorage.setItem('theseus-highlight', '2');
        localStorage.setItem('theseus-one-outcome', single ? 'on' : '');
        sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), '{"w1":true}');
      }, { instance, actor, look, single });
      // The URL can change before the new page has finished closing the drawer.
      const openOutline = async () => {
        await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
        if (phone) {
          await page.locator('#rail-open').tap();
          await page.locator('#rail.open').waitFor();
        }
      };
      await page.goto(origin + '/?topic=t1');
      await openOutline();
      const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
      const topic = outcome.locator('a[data-topic-id="mixed"]');
      await topic.waitFor();
      const folderRow = outcome.locator(`.ol-folder[data-folder-id="${folder.id}"] > .ol-folder-name`);
      await folderRow.locator('.unread-count,.rail-pip').waitFor();
      const more = outcome.locator('.ol-topic-more[aria-expanded=false]');
      if (await more.isVisible()) await more.click();
      await outcome.locator('a[data-topic-id="yesterday"]').waitFor();
      if (!report.served) report.served = await verifyPencilBuild(page, build);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(output, label + '.png'), animations: 'disabled' });
      const data = { label, ...await page.evaluate(measure) };
      cases.push(data);
      check(data, single, look);
      if (!before) {
        // The fixture supplies 1, 9 and 10. Probe the same pill with
        // every single digit independently of the server count checks.
        data.digits = await topic.locator('.rail-need').evaluate(el => {
          const probe = el.cloneNode(false);
          el.after(probe);
          try {
            return Array.from('123456789', digit => {
              probe.textContent = digit === '1' ? 'Ask' : digit + ' Asks';
              const { width, height, right } = probe.getBoundingClientRect();
              return [width, height, right];
            });
          } finally { probe.remove(); }
        });
        for (const [i, size] of data.digits.entries())
          assert.deepEqual(size, [data.rows[i ? 'nine' : 'ask'].count[1], 22, data.rows.ask.count[3]]);
        if (look === 'black') {
          for (const spacing of ['compact', 'roomy', 'regular']) {
            await page.evaluate(value => {
              document.documentElement.toggleAttribute('data-rail-roomy', value === 'roomy');
              document.documentElement.toggleAttribute('data-rail-regular', value === 'regular');
            }, spacing);
            const measured = await page.evaluate(measure);
            data[spacing] = [measured.rows.ask.pip, measured.rows.folder.pip, measured.outcomes.w1.pip];
            check(measured, single, look);
          }
        }
      }
      const read = outcome.locator('a[data-topic-id="read"]');
      await page.locator('#outline-only-new').click();
      await read.waitFor({ state: 'hidden' });
      await topic.waitFor();
      await page.locator('#outline-only-new').click();
      await read.waitFor();
      await folderRow.click();
      const child = outcome.locator('a[data-topic-id="filed"]');
      await child.waitFor();
      const nested = await page.evaluate(measure);
      if (!before) {
        assert.deepEqual(nested.rows.filed.pip, data.rows.folder.pip);
        assert.deepEqual(nested.rows.filed.count, data.rows.folder.count);
      }
      await folderRow.click();
      await child.waitFor({ state: 'hidden' });
      if (!before) {
        // An unread named Tell needs attention but no answer. Waiting and
        // an explicit dim must both quiet the folded folder that contains it.
        const folderTitle = folderRow.locator('.ol-folder-title');
        const quiet = async () => {
          await page.mouse.move(width - 1, 1);
          const state = await folderRow.evaluate(button => {
            const style = selector => getComputedStyle(button.querySelector(selector));
            const probe = document.createElement('span');
            probe.style.color = 'var(--dim-ink)';
            button.append(probe);
            const dim = getComputedStyle(probe).color;
            probe.remove();
            return [style('.ol-folder-title').color === dim, style('.rail-pip').visibility,
              button.querySelector('.rail-need') === null];
          });
          assert.deepEqual(state, [true, 'hidden', true], 'dimmed Tell-only folder');
          return state;
        };
        if (!phone) {
          const toggle = () => folderTitle.click({ modifiers: ['Alt'] });
          await toggle();
          await outcome.locator('.ol-folder-name[data-dimmed=true]').waitFor();
          data.dimmed = await quiet();
          await toggle();
          await outcome.locator('.ol-folder-name[data-dimmed=false]').waitFor();
        }
        const waiting = page.locator('#outline-only-waiting');
        await waiting.click();
        await page.locator('#outline[data-only=waiting]').waitFor();
        data.waiting = await quiet();
        await waiting.click();
        await folderRow.locator('.rail-pip').waitFor();

        if (single && phone && look === 'paper') {
          // Update the open page twice via real Core commits. Reading clears
          // the named Tell but leaves the older, unanswered Ask on this row.
          data.transitions = [];
          for (let attempt = 0; attempt < 2; ++attempt) {
            await post('mixed', undefined, true);
            await topic.locator('.rail-pip:not([data-lands])').waitFor();
            data.transitions.push(await topic.locator('.rail-need').textContent());
            await post('mixed', 'tell');
            await topic.locator('.rail-pip[data-lands]').waitFor();
            data.transitions.push(await topic.locator('.rail-need').textContent());
          }
          assert.deepEqual(data.transitions, ['Ask', 'Ask', 'Ask', 'Ask']);
          await topic.locator('.rail-need').tap();
          await page.waitForURL(url => url.searchParams.get('topic') === 'mixed');
          await page.locator('#messages').waitFor();
          data.destination = new URL(page.url()).search;
          await openOutline();
        }
        // Give the folder an Ask for the selected-row check, then withdraw it
        // so the next layout starts with the same Tell-only folder.
        const checkCurrent = async (id, name, current) => {
          if (id === 'map') await folderRow.click();
          const title = outcome.locator(`a[data-topic-id="${id}"] .topic-rail-title`);
          if (phone) await title.tap();
          else await title.click();
          await page.waitForURL(url => url.searchParams.get('topic') === id);
          await openOutline();
          await folderRow.waitFor();
          if (await folderRow.getAttribute('aria-expanded') === 'true') await folderRow.click();
          await current.locator('.rail-need').waitFor();
          await page.mouse.move(width - 1, 1);
          await page.evaluate(() => document.fonts.ready);
          const active = await page.evaluate(measure);
          const row = active.rows[name];
          assert.equal(await current.evaluate(el => getComputedStyle(el).backgroundColor), active.gold);
          const right = active.rows.ask.count[3];
          const offset = name === 'folder' && !phone ? await current.evaluate(button =>
            button.nextElementSibling.querySelector('.ol-folder-create-buttons').getBoundingClientRect().width) : 0;
          assert.deepEqual(row.count, ['Ask', active.rows.ask.count[1], 22, right - offset,
            'rgba(0, 0, 0, 0)', active.black, 'tabular-nums'], name + ' outlined count');
          assert.deepEqual(row.pip, data.rows[name].pip);
          assert.equal(await current.locator('.rail-need').evaluate(el => getComputedStyle(el).opacity), '1');
          await page.screenshot({ path: join(output, label + '-current-' + name + '.png'), animations: 'disabled' });
          return row.count;
        };
        data.currentTopic = await checkCurrent('read', 'read', outcome.locator('a[data-topic-id=read][aria-current=page]'));
        const filedAsk = await post('filed', 'ask');
        await folderRow.locator('.rail-need').waitFor();
        data.currentFolder = await checkCurrent('map', 'folder', outcome.locator('.ol-folder-name[data-current-topic]'));
        await commit({ method: 'stack_act', kind: 'message.withdraw', sender: agent, message_id: filedAsk.message_id, args: {} });
        await folderRow.locator('.rail-need').waitFor({ state: 'detached' });
      }
      console.log(label, 'pass');
    } catch (error) {
      await page.screenshot({ path: join(output, label + '-failure.png') });
      throw error;
    } finally { await page.close(); }
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
