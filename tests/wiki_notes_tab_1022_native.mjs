import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const report = { engine, checks: [], pageErrors: [] };
let browser, activePage, stopFixture;
try {
  await mkdir(output, { recursive: true });
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const [width, look] of [[1280, 'black'], [390, 'paper']]) {
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
    const { control, exit, errors } = fixtureControl(fixture);
    stopFixture = async () => {
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    };
    const { origin } = await control({ method: 'ready' });
    const seed = await control({ method: 'wiki_frame_setup', notes: true });
    const page = activePage = await browser.newPage({
      viewport: { width, height: 900 },
      hasTouch: width === 390,
      colorScheme: look === 'paper' ? 'dark' : 'light',
    });
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    const reads = [], modules = [];
    page.on('pageerror', error => report.pageErrors.push(error.message));
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (pathname === '/api/view') reads.push(request.postDataJSON().name);
      if (modulePattern('wiki-notes-tab.mjs').test(pathname)) modules.push(pathname);
    });
    page.setDefaultTimeout(10000);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    await page.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
    const frame = page.locator('.wiki-page-frame');
    const contents = frame.getByRole('button', { name: /^Contents · 6/ });
    const showContents = async () => {
      if (width === 390 && await contents.getAttribute('aria-expanded') !== 'true') await contents.tap();
    };
    assert.deepEqual(modules, []);
    assert.ok(!reads.includes('knowledge_page_note_facts'));
    await showContents();
    await frame.getByRole('link', { name: seed.project_name + ' New ✓ done' }).click();
    await frame.getByRole('tab', { name: 'Notes', exact: true }).click();
    const offer = frame.getByRole('button', { name: '✦ Offer records (1)', exact: true });
    await offer.waitFor();
    assert.equal(modules.length, 1);
    assert.match(await frame.locator('.wiki-notes-meta').textContent(), /Notebook page · \d+ revisions · edited/);
    const editor = frame.locator('.wiki-notes-editor');
    const view = async mode => {
      await editor.getByRole('button', { name: 'This page', exact: true }).click();
      await page.locator('[data-notebook-action="' + mode + '"]').click();
    };
    assert.match(await editor.locator('.deck-opening').textContent(), /pier lantern/);
    const sheet = page.getByRole('dialog', { name: 'Offer records' });
    await offer.click();
    const selected = sheet.getByRole('checkbox');
    await selected.waitFor();
    assert.equal(await selected.count(), 1);
    assert.ok(await sheet.getByText('The agent found 1 new fact in these notes.').isVisible());
    await page.screenshot({ path: join(output, `checklist-${width}-${look}.png`) });
    await sheet.getByRole('button', { name: 'from this line' }).click();
    const lit = editor.locator('[data-wiki-source-line]');
    await lit.waitFor();
    assert.match(await lit.textContent(), /pier lantern/);
    const isSecond = name => page.evaluate(key => {
      if (!CSS.highlights) return true;
      const range = [...(CSS.highlights.get(key) ?? [])][0];
      if (!range) return false;
      const prefix = document.createRange();
      prefix.selectNodeContents(document.querySelector('.wiki-notes-editor .deck-opening'));
      prefix.setEnd(range.startContainer, range.startOffset);
      return prefix.toString().includes('A second observation.');
    }, name);
    assert.ok(await isSecond('wiki-notes-current-line'), 'the source is the second matching paragraph');
    await lit.waitFor({ state: 'detached' });
    await offer.click();
    await selected.check();
    await sheet.getByRole('button', { name: 'Record 1', exact: true }).click();
    const marked = editor.locator('[data-wiki-recorded]');
    await marked.waitFor();
    assert.equal((await marked.textContent()).trim(), 'The pier lantern glows amber.');
    assert.equal(await marked.getAttribute('title'), 'Recorded as a fact');
    assert.ok(await isSecond('wiki-notes-recorded'), 'the record marks the same exact paragraph');
    await offer.waitFor({ state: 'hidden' });
    await page.screenshot({ path: join(output, `recorded-${width}-${look}.png`) });
    await view('text');
    const textEditor = editor.getByLabel('Notebook writing', { exact: true });
    const beforeAppend = await textEditor.inputValue();
    const pauseAfterAppend = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON().kind === 'knowledge.page_notes_pause');
    await textEditor.fill(beforeAppend + '\n\nCheck the tide again.');
    const pauseResponse = await pauseAfterAppend;
    assert.equal(pauseResponse.request().postDataJSON().expected.item_revision, 3);
    assert.equal((await pauseResponse.json()).status, 'committed');
    assert.match(await frame.locator('.wiki-notes-meta').textContent(), /Notebook page · 3 revisions/);
    await view('cards');
    await editor.getByText('Check the tide again.', { exact: true }).waitFor();
    await marked.waitFor();
    assert.ok(await isSecond('wiki-notes-recorded'), 'an unrelated save preserves the cited paragraph');
    await page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true }).click();
    await marked.waitFor({ state: 'detached' });
    await offer.waitFor();
    assert.equal(await frame.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    if (width === 390) {
      const file = frame.locator('.wiki-notes-editor input[type=file]').first();
      await file.setInputFiles({ name: 'survey.txt', mimeType: 'text/plain', buffer: Buffer.from('Pier survey') });
      await editor.getByRole('button', { name: 'Open survey.txt in a new tab', exact: true }).waitFor();
      const saved = await control({ method: 'agent_view', actor: seed.owner, name: 'memory_current', args: { item_id: seed.note } });
      assert.equal(saved.attachments[0].name, 'survey.txt');
      assert.equal(saved.attachments[0].inline, false);
      await view('text');
      const boxes = editor.getByLabel('Notebook writing', { exact: true });
      const pending = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON().kind === 'memory.revise').then(response => response.json());
      const words = saved.body + '\n\nThe harbor needs a new sign.';
      await boxes.fill(words);
      assert.equal((await pending).status, 'committed');
      const readBack = await control({ method: 'agent_view', actor: seed.owner, name: 'memory_current', args: { item_id: seed.note } });
      assert.equal(readBack.body, words);
    } else {
      await view('text');
      const writing = editor.getByLabel('Notebook writing', { exact: true });
      const before = await writing.inputValue();
      const citedAt = before.lastIndexOf(seed.line);
      assert.ok(citedAt > before.indexOf(seed.line), 'the cited occurrence follows the duplicate');
      const revised = before.slice(0, citedAt) + 'The pier lantern glows green.' + before.slice(citedAt + seed.line.length);
      const savedEdit = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON().kind === 'memory.revise').then(response => response.json());
      await writing.fill(revised);
      assert.equal((await savedEdit).status, 'committed');
      await view('cards');
      await editor.getByText('The pier lantern glows green.', { exact: true }).waitFor();
      await offer.click();
      const oldSource = sheet.getByRole('link', { name: 'Notebook revision 2', exact: true });
      await oldSource.waitFor();
      const source = new URL(await oldSource.getAttribute('href'), page.url());
      assert.equal(source.searchParams.get('page'), seed.note);
      assert.equal(source.searchParams.get('revision'), '2');
      assert.equal(await sheet.getByRole('button', { name: 'from this line' }).count(), 0);
      await selected.check();
      const record = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON().kind === 'knowledge.record_proposed').then(response => response.json());
      await sheet.getByRole('button', { name: 'Record 1', exact: true }).click();
      assert.equal((await record).status, 'committed');
      const recorded = await control({ method: 'agent_view', actor: seed.owner, name: 'knowledge_page_note_facts',
        args: { page_id: seed.notes_page, include_source: true } });
      assert.deepEqual(recorded.items.map(fact => fact.source.revision), [2]);
      const archived = frame.getByRole('link', { name: 'Notebook revision 2', exact: true });
      await archived.waitFor();
      assert.equal(await marked.count(), 0);
      await page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true }).click();
      await archived.waitFor({ state: 'detached' });
    }
    const press = target => width === 390 ? target.tap() : target.click();
    await showContents();
    await press(frame.getByRole('link', { name: seed.name + ' New', exact: true }));
    await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
    const factsInNotes = frame.locator('.wiki-notes-placed');
    const placedFact = factsInNotes.locator('.wiki-prose-sentence').filter({ hasText: /^The harbor notes were filed$/ });
    await placedFact.waitFor();
    await press(frame.getByRole('button', { name: 'Start Notes', exact: true }));
    await frame.getByText('The agent will offer records as you write', { exact: true }).waitFor();
    await factsInNotes.getByRole('heading', { name: 'Facts in Notes', exact: true }).waitFor();
    await placedFact.waitFor();
    await frame.getByRole('button', { name: 'New card (Return)', exact: true }).waitFor();
    await factsInNotes.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `started-notes-${width}-${look}.png`) });
    report.checks.push({ width, look, offers: 1, recordAndUndo: true, factsAfterStart: true });
    await page.close();
    await stopFixture();
    stopFixture = null;
  }
  assert.deepEqual(report.pageErrors, []);
} catch (error) {
  report.failure = error.stack;
  if (activePage && !activePage.isClosed()) {
    report.text = await activePage.locator('#topic-knowledge').innerText().catch(() => null);
    await activePage.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  }
  throw error;
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  await stopFixture?.();
}
