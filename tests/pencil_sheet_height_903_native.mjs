import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const build = pencilBuild(['inline-composer.mjs', 'aim.css', 'sheet-dense.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const runs = [];
let browser;

async function bounds(locator, sheet) {
  await sheet.evaluate(async node => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
  });
  const { y, height } = await locator.boundingBox();
  return { top: y, height, bottom: y + height };
}

function same(first, second, label) {
  for (const edge of ['top', 'bottom', 'height']) {
    assert.ok(Math.abs(first[edge] - second[edge]) <= 1,
      `${label} ${edge}: ${first[edge]} → ${second[edge]}`);
  }
}

try {
  const facts = await control({ method: 'ready' });
  const { origin } = facts;
  await control({ method: 'navigation_topics', topics: Array.from({ length: 4 }, (_, index) =>
    ({ id: `t-height-${index}`, title: `Aperture workshop ${index}` })) });
  for (let index = 0; index < 4; index++) {
    await control({ method: 'agent_message', operation_id: `903-search-${index}`, whole_topic: true,
      sender: 'person', body: `Aperture record ${index} from the field station.\nAn optical reading for the height test.` });
  }
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, version, args) => api.command({ v: 1, instance_id: facts.instance_id,
    operation_id: `903-${kind}`, kind, target,
    expected: { authority: { authority_id, authority_epoch }, workspace_revision: version }, args });
  const agent = 'fixture-notebook-agent';
  const member = await command('workspace.member_set', workspace.version, { actor_id: agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', member.result.version, { actor_id: agent });
  assert.equal(coordinator.status, 'committed');
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME_FOR_TESTING });
  for (const width of [1280, 390]) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      hasTouch: width === 390, colorScheme: theme, reducedMotion: theme === 'dark' ? 'reduce' : 'no-preference' });
    // Each case needs its own server-side draft.
    const topic = `t-height-${runs.length}`;
    const run = { width, theme, errors: [], cycles: [] };
    runs.push(run);
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => run.errors.push(error.message));
      await page.addInitScript(preference => {
        // Start with Design off so the shorter Dossier has room to grow.
        localStorage.setItem(preference, 'false');
        window.sheetGrowth = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (frames, options) {
          if (this.id === 'new-message-sheet' && frames?.height) window.sheetGrowth.push(options);
          return animate.call(this, frames, options);
        };
      }, 'theseus-design-topic-preference:' + JSON.stringify([facts.instance_id, 'fixture-person', topic]));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      run.served = await verifyPencilBuild(page, build);
      const open = page.locator('#new-message');
      const sheet = page.locator('#new-message-sheet');
      const editor = sheet.locator('#inline-writing-body');
      const tab = name => sheet.getByRole('tab', { name, exact: true });
      const press = locator => width === 390 ? locator.tap() : locator.click();
      const draft = 'Keep this draft through the mode switches.';

      await press(open);
      await editor.fill(draft);
      const first = await bounds(sheet, sheet);
      const fieldFirst = await bounds(editor, sheet);
      for (let cycle = 0; cycle < 2; cycle++) {
        await press(tab('Search'));
        await sheet.getByRole('combobox').fill('aperture');
        await sheet.getByRole('option').nth(7).waitFor();
        const search = await bounds(sheet, sheet);
        assert.ok(search.height > first.height + 20, 'the search can grow the sheet');
        assert.ok(Math.abs(search.bottom - first.bottom) <= 1, 'growth holds the bottom edge');
        if (cycle === 0) await page.screenshot({ path: `${out}/search-${width}-${theme}.png` });
        await press(tab('Dossier'));
        const returned = await bounds(sheet, sheet);
        run.cycles.push({ first, search, returned });
        same(search, returned, 'Search → Dossier');
        assert.equal(await editor.inputValue(), draft);
        assert.ok((await bounds(editor, sheet)).height > fieldFirst.height + 20, 'the field takes the held room');
        if (cycle === 0) await page.screenshot({ path: `${out}/dossier-${width}-${theme}.png` });
      }
      await press(sheet.locator('#new-message-close'));
      await press(open);
      same(first, await bounds(sheet, sheet), 'fresh Dossier opening');
      assert.equal(await editor.inputValue(), draft);

      await press(tab('Note'));
      const note = await bounds(sheet, sheet);
      await press(tab('Conversation'));
      await editor.fill('A question from the isolated height test.');
      await press(sheet.getByRole('button', { name: 'Send', exact: true }));
      await sheet.locator('#inline-sheet-dossier [data-dossier-cards] article').first().waitFor();
      const conversation = await bounds(sheet, sheet);
      assert.ok(conversation.height > note.height, 'the Conversation thread can grow the sheet');
      assert.ok(Math.abs(conversation.bottom - note.bottom) <= 1, 'the thread keeps the same bottom edge');
      await press(tab('Note'));
      same(conversation, await bounds(sheet, sheet), 'Conversation → Note');
      await page.screenshot({ path: `${out}/note-${width}-${theme}.png` });
      run.motion = await page.evaluate(() => window.sheetGrowth);
      if (theme === 'dark') assert.deepEqual(run.motion, [], 'reduced motion skips the growth animation');
      else {
        assert.ok(run.motion.length >= 2, 'growth eases at more than one mode change');
        assert.ok(run.motion.every(({ duration, easing }) => duration === 120 && easing === 'ease'));
      }

      const longerDraft = Array.from({ length: 9 }, (_, index) => `A line of writing ${index + 1}.`).join('\n');
      await press(tab('Dossier'));
      await editor.fill(longerDraft);
      const taller = sheet.locator('#inline-taller-field');
      await taller.waitFor();
      if (await taller.getAttribute('aria-pressed') === 'true') await press(taller);
      await press(taller);
      assert.equal(await taller.getAttribute('aria-pressed'), 'true');
      for (const inactive of ['Search', 'Conversation']) {
        await press(tab(inactive));
        await taller.waitFor({ state: 'hidden' });
      }
      await press(tab('Note'));
      await taller.waitFor();
      assert.equal(await taller.getAttribute('aria-pressed'), 'true', 'Taller stays with the draft in writing modes');
      assert.equal(await editor.inputValue(), longerDraft);
      assert.deepEqual(run.errors, []);
    } finally {
      await context.close();
    }
  }
} finally {
  try {
    await browser?.close();
  } finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/result.json', JSON.stringify({ build, runs, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(`${runs.length} Chrome runs passed`);
