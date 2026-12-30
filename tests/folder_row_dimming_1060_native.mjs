import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2], controlOnly = process.argv.includes('--control');
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const git = arg => execFileSync('git', ['rev-parse', arg], { encoding: 'utf8' }).trim();
const report = { head: git('HEAD'), tree: git('HEAD^{tree}'), engine, controlOnly, cases: [], canceledReloadReads: [] };
let browser;
try {
  const facts = await control({ method: 'ready' });
  const { actor, origin, instance_id: instance } = facts;
  const [opened] = await control({ method: 'navigation_topics', topics: [{ id: 't1060', title: 'Folder notes' }] });
  assert.equal(opened.status, 'committed');
  const makeFolder = async (name, args) => {
    const receipt = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
      args: { name, ...args }, operation_id: `1060-${name}` });
    assert.equal(receipt.status, 'committed');
    return receipt.result.folder.id;
  };
  const folder = await makeFolder('Fieldwork', { topic_ids: ['t1060'] });
  const child = await makeFolder('References', { parent_id: folder });
  const unread = await control({ method: 'agent_message', topic_id: 't1060', join: true, whole_topic: true,
    post_args: { divergence_reason: 'A separate note for the unread folder fixture.' },
    body: 'Another field note.', operation_id: '1060-unread' });
  assert.equal(unread.status, 'committed');

  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const a = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  const b = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const faults = [];
  let reloading = null;
  const reloadRead = `${origin}/api/view due to access control checks.`;
  async function open(context) {
    await context.addInitScript(({ instance, actor }) => {
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
    }, { instance, actor });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => {
      // WebKit reports canceled view fetches when the old document unloads.
      const canceled = error.message === 'Fetch API cannot load ' + reloadRead ||
        error.message === reloadRead.replace(/^https?:\//, '');
      if (engine === 'webkit' && reloading === page && canceled) report.canceledReloadReads.push(error.message);
      else faults.push(error.message);
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await button(page).waitFor();
    return page;
  }
  const row = (page, id = folder) => page.locator(`#outline .ol-folder[data-folder-id="${id}"]`);
  const button = (page, id) => row(page, id).locator(':scope > .ol-folder-name');
  const topic = page => row(page).locator('a[data-topic-id=t1060]');
  const view = async (args = {}) => {
    const state = await control({ method: 'agent_view', actor, name: 'rail_dimming', args });
    assert.equal(state.error, undefined);
    return state;
  };
  const saved = page => page.waitForFunction(() => document.querySelector('.rail-dim')?.getAttribute('aria-description')?.includes('kept in Core'));
  const dimmed = (page, on, id = folder) => page.locator(`#outline .ol-folder[data-folder-id="${id}"] > .ol-folder-name[data-dimmed=${on}]`).waitFor({ state: 'attached' });
  const change = async (page, gesture) => {
    const receipt = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'rail.dimming_set');
    await gesture();
    const answer = await (await receipt).json();
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    assert.equal(answer.result.value.version, 2);
    await saved(page);
    return answer.result.value;
  };
  const alt = (page, modifiers = ['Alt']) => button(page).locator('.ol-folder-title').click({ modifiers });
  const select = async (page, preset) => {
    await page.locator('#settings-open').click();
    await page.locator('#settings-dialog [data-section="Side rail"]').click();
    await change(page, () => page.locator(`.rail-dim [data-dim-set="${preset}"]`).click());
    await page.locator('#settings-dialog .settings-close:visible').click();
  };
  const page = await open(a);
  const parent = button(page);
  const marks = parent.locator('.ol-folder-marks');
  await parent.locator(controlOnly ? '.unread-count' : '.rail-pip[data-lands]').waitFor();
  assert.equal(await parent.getAttribute('aria-expanded'), 'false');
  const snapshot = await view();
  if (controlOnly) {
    await alt(page);
    assert.equal(await parent.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await view(), snapshot);
    report.cases.push({ gesture: 'Option on Release 814', foldsInstead: true, noDimWrite: true });
  } else {
    const state = await change(page, () => alt(page));
    assert.equal(await parent.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(state.sets[0].folders, [['w1', folder, true]]);
    assert.deepEqual(state.sets[0].topics, []);
    assert.equal(state.sets[0].focus, null);
    const ink = () => parent.locator('.ol-folder-title').evaluate(node => getComputedStyle(node).color);
    const visibility = () => marks.evaluate(node => getComputedStyle(node).visibility);
    await parent.hover();
    assert.equal(await visibility(), 'visible');
    const normalInk = await ink();
    await page.mouse.move(800, 100);
    assert.equal(await visibility(), 'hidden');
    assert.notEqual(await ink(), normalInk);
    await page.screenshot({ path: `${output}/folded-folder-dimmed.png`, animations: 'disabled' });
    report.cases.push({ gesture: 'Option on folded folder', folder: 'folded', unreadPipHiddenWhenDimmed: true, brightOnHover: true });

    const other = await open(b);
    await saved(other);
    await dimmed(other, true);
    assert.equal(await button(other).getAttribute('aria-expanded'), 'false');
    await parent.click();
    await topic(page).waitFor();
    await dimmed(page, false, child);
    assert.equal(await topic(page).getAttribute('data-dimmed'), 'false');
    const unDimmed = await change(page, () => alt(page, ['Alt', 'Shift']));
    assert.equal(await parent.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(unDimmed.sets[0].folders, [['w1', folder, false]]);
    assert.equal(unDimmed.sets[0].focus, null);
    await dimmed(other, false);
    await select(page, 2);
    const second = await change(page, () => alt(page));
    assert.equal(await parent.getAttribute('aria-expanded'), 'true');
    assert.equal(await topic(page).getAttribute('data-dimmed'), 'false');
    assert.equal(await button(page, child).getAttribute('data-dimmed'), 'false');
    assert.deepEqual(second.sets.map(set => set.folders), [[['w1', folder, false]], [['w1', folder, true]]]);
    await dimmed(other, true);
    reloading = page;
    await page.reload();
    reloading = null;
    await parent.waitFor();
    await saved(page);
    await dimmed(page, true);
    report.cases.push({ gesture: 'Option and Shift-Option on open folder', folder: 'open', childrenIndependent: true,
      keptInBothPresets: true, reloadAndSecondDevice: true });

    const old = await view();
    assert.equal(old.value.version, 1);
    old.value.sets[0].topics.push(['w1', 't1060', true]);
    const headers = { Authorization: `Bearer ${facts.token}`, Origin: origin };
    const { authority } = await (await a.request.get(origin + '/api/bootstrap', { headers })).json();
    const response = await a.request.post(origin + '/api/command', { headers, data: {
      v: 1, instance_id: instance, operation_id: randomUUID(), kind: 'rail.dimming_set', target: {},
      expected: { dim_revision: old.dim_revision, authority: {
        authority_id: authority.authority_id, authority_epoch: authority.authority_epoch } },
      args: { value: old.value },
    } });
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    assert.deepEqual(receipt.result.value, old.value);
    const current = (await view({ version: 2 })).value;
    assert.deepEqual(current.sets.map(set => set.folders), second.sets.map(set => set.folders));
    assert.deepEqual(current.sets[0].topics, [['w1', 't1060', true]]);
    report.cases.push({ gesture: 'version 1 write', foldersPreserved: true, originalReceiptShape: true });
  }
  assert.deepEqual(faults, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(output + '/report.json', JSON.stringify(report, null, 2));
}
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
console.log(JSON.stringify({ head: report.head, engine, cases: report.cases.length, controlOnly }));
