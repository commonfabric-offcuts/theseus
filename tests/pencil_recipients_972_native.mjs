// Run from the checkout under test with AIM_PLAYWRIGHT_CORE and WebKit installed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const { webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const people = [
  ['fixture-planning-agent', 'CoordinationNotes'.repeat(18).slice(0, 300)],
  ['fixture-reviewing-agent', 'Archive and exhibition planning '.repeat(10).slice(0, 299) + 's'],
  ['fixture-notebook-agent', 'Rowan'],
];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], failures = [];
let browser;
try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  async function setup(kind, actor_id) {
    const { workspace } = await api.view('workspace', target);
    const receipt = await api.command({ v: 1, instance_id, kind, target,
      operation_id: '972-' + kind + '-' + actor_id, args: { actor_id, ...(kind === 'workspace.member_set' ? { present: true } : {}) },
      expected: { authority: { authority_id, authority_epoch }, workspace_revision: workspace.version } });
    assert.equal(receipt.status, 'committed');
  }
  for (const [id, name] of people) {
    await setup('workspace.member_set', id);
    await control({ method: 'actor_name', actor_id: id, name });
  }
  await setup('workspace.coordinator_set', 'fixture-notebook-agent');
  browser = await webkit.launch();
  for (const look of ['black', 'paper']) for (const layout of ['narrow', 'phone', 'inline', 'sheet', 'docked']) {
    const key = look + '-' + layout, topic = 'pencil-' + key;
    if (process.argv[3] && key !== process.argv[3]) continue;
    const width = layout === 'narrow' ? 320 : layout === 'phone' ? 390 : 1280;
    const phone = width < 761, docked = layout === 'docked';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Exhibition planning',
      participants: people.map(([id]) => id) }] });
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 940 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(5000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const press = button => phone ? button.tap() : button.click();
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const params = new URLSearchParams({ topic });
      if (docked) {
        // With a 264 px rail the 1280 px viewport leaves a 476 px sheet beside Notebook.
        await page.addInitScript(() => localStorage.setItem('theseus-rail-width', '264'));
        const { item_ids } = await control({ method: 'seed', topic_id: topic, memory_items: 1 });
        params.set('page', item_ids[0]);
      }
      await page.goto(origin + '/?' + params);
      await page.locator('body[data-ready=true]').waitFor();
      if (docked) {
        await page.locator('body.notebook-docked #notebook-sheet-dialog[open]').waitFor();
        await page.getByRole('tab', { name: 'Feed', exact: true }).click();
        await page.locator('#open-dossiers-count').click();
        await page.locator('#open-dossiers-popup').getByRole('button', { name: 'New dossier', exact: true }).click();
      } else if (phone) await press(page.locator('#phone-note'));
      else if (layout === 'sheet') await press(page.locator('#new-message'));
      await press(page.locator('#inline-kind-message'));
      await press(page.locator('#inline-who-chip'));
      if (phone) await press(page.locator('#inline-recipient-open'));
      const chips = page.locator('#inline-recipient-chips');
      const choice = id => chips.locator('button[data-name="' + id + '"]');
      await choice(people[0][0]).waitFor();
      const sheet = await page.locator('#new-message-sheet').boundingBox();
      if (docked) assert.ok(Math.abs(sheet.width - 476) <= 1, JSON.stringify(sheet));
      await page.screenshot({ path: join(output, key + '.png') });
      for (const [id, name] of people) {
        const chip = choice(id);
        const metrics = await chip.evaluate(button => {
          const list = button.closest('.naming-sheet[open]') ? button.parentElement : button.closest('.audience');
          const row = list.getBoundingClientRect(), box = button.getBoundingClientRect();
          const label = button.querySelector('.recipient-name') ?? button;
          const style = getComputedStyle(label);
          return { top: box.top, width: box.width, row: row.width, over: box.right - row.right,
            fits: box.left >= row.left - 1 && box.right <= row.right + 1 && list.scrollWidth <= list.clientWidth + 1,
            clipped: label.scrollWidth > label.clientWidth, ellipsis: style.textOverflow === 'ellipsis',
            oneLine: style.whiteSpace === 'nowrap' && label.scrollHeight <= label.clientHeight + 1 };
        });
        const titled = await chip.getAttribute('title') === name;
        const accessible = await chips.getByRole('button', { name, exact: true }).count() === 1;
        results.push({ key, id, length: name.length, sheet: sheet.width, ...metrics, titled, accessible });
        const before = await chip.getAttribute('aria-pressed');
        await press(chip);
        assert.equal(await chip.getAttribute('aria-pressed'), String(before !== 'true'));
        await press(chip);
        assert.equal(await chip.getAttribute('aria-pressed'), before);
      }
      if (phone) {
        const [id, name] = people[0];
        const chip = choice(id);
        if (await chip.getAttribute('aria-pressed') !== 'true') await press(chip);
        await press(page.locator('#inline-recipient-done'));
        const summary = page.locator('#inline-recipient-named .chip[data-name="' + id + '"]');
        await summary.waitFor();
        await summary.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(output, key + '-summary.png') });
        assert.ok(await summary.evaluate(chip => chip.offsetWidth <= chip.parentElement.clientWidth + 1),
          'the selected recipient fits beside the phone controls');
        assert.equal(await summary.getAttribute('title'), name);
        assert.equal(await summary.getAttribute('aria-label'), name);
        assert.ok(await summary.locator('.recipient-name').evaluate(label =>
          label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow === 'ellipsis'));
        assert.ok(await page.locator('#inline-recipient-everyone').evaluate(button =>
          button.scrollWidth <= button.clientWidth + 1), 'Everyone stays readable beside a long name');
        const remove = summary.getByRole('button', { name: 'Remove ' + name, exact: true });
        assert.ok(await remove.evaluate(button => {
          const box = button.getBoundingClientRect(), row = button.closest('.named-chips').getBoundingClientRect();
          return box.left >= row.left - 1 && box.right <= row.right + 1 && box.width >= 44;
        }), 'the full remove target stays on screen');
        await press(remove);
        await summary.waitFor({ state: 'detached' });
      }
      assert.deepEqual(pageErrors, []);
    } catch (error) {
      failures.push(key + ' ' + error.message);
      await page.screenshot({ path: join(output, key + '-failed.png') });
    } finally {
      await page.close();
    }
  }
  if (!failures.length && (!process.argv[3] || process.argv[3] === 'outside')) {
    await checkOutsideSummary(browser);
    console.log('Outside recipient name, warning and remove target passed at 390 and 320 px');
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures, ended }, null, 2));
  assert.equal(ended.code, 0, errors());
}
assert.deepEqual(failures, []);
assert.equal(results.length, process.argv[3] === 'outside' ? 0 : process.argv[3] ? 3 : 30);
for (const row of results) {
  assert.ok(row.fits && row.titled && row.accessible && row.oneLine, JSON.stringify(row));
  if (row.id === 'fixture-notebook-agent') assert.ok(!row.clipped);
  else assert.ok(row.length === 300 && row.clipped && row.ellipsis, JSON.stringify(row));
}
for (let i = 0; i < results.length; i += 3) assert.notEqual(results[i].top, results[i + 1].top);
if (results.length) console.log('Pencil To row passed', results.length, 'recipient checks');

// An outside agent also has an OUTSIDE mark and owner. Neither can displace
// the displayed name or the separate remove target in the phone's To row.
async function checkOutsideSummary(browser) {
  const server = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outside_agent_1226.py']);
  const { control, exit, errors } = fixtureControl(server);
  try {
    const { origin } = await control({ method: 'ready' });
    const { id } = await control({ method: 'outside_invite', serial: 1 });
    await control({ method: 'outside_connect', agent_id: id });
    for (const width of [390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 844 },
        hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
      page.setDefaultTimeout(5000);
      try {
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        for (const selector of ['#phone-note', '#inline-kind-message', '#inline-who-chip', '#inline-recipient-open'])
          await page.locator(selector).tap();
        const name = 'Gideon agent 1 · OUTSIDE · Gideon’s agent';
        await page.locator('#inline-recipient-chips').getByRole('button', { name, exact: true }).tap();
        await page.locator('#inline-recipient-done').tap();
        const chip = page.locator('#inline-recipient-named').getByRole('group', { name, exact: true });
        await chip.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(output, 'outside-' + width + '.png') });
        assert.ok(await chip.evaluate(chip => {
          const bounds = selector => chip.querySelector(selector).getBoundingClientRect();
          const label = bounds('.recipient-name'), mark = bounds('.outside-provenance'), remove = bounds('button');
          return label.width > 0 && mark.width > 0 && mark.right <= remove.left + 1 &&
            label.right <= remove.left + 1 && remove.right <= chip.parentElement.getBoundingClientRect().right + 1;
        }), 'the name, outside mark and remove target all fit at ' + width);
        await chip.getByRole('button', { name: 'Remove Gideon agent 1', exact: true }).tap();
        await chip.waitFor({ state: 'detached' });
      } finally {
        await page.close();
      }
    }
  } finally {
    server.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
