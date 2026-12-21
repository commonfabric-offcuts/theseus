// Run from each checkout with an output directory, engine, and --before for the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { detailsLine } from '../web/card-details.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, flag] = process.argv.slice(2);
const before = flag === '--before';
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['rendered-input.mjs', 'notebook-windows.mjs', 'notebook-page.mjs', 'notebook-passages.mjs', 'aim.css', 'wiki-proposed.mjs', 'topic-knowledge.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-proposed-fixture', '--wiki-checklist-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, build, cases: [], errors: [] };
const notebook = 'travel-notes', deck = 'harbor-cards', card = 'c-' + 'b'.repeat(32);
const intro = 'The path from the river station winds past the old lighthouse and the ferry dock. '.repeat(48);
const end = '\n\n' + 'The return ferry leaves at noon. Keep the ticket for the crossing.\n\n'.repeat(18);
const quote = 'At first light, meet **at the west pier**.';
// A raw substring on a longer line must never beat a complete rendered line.
const lookalike = quote + ' This entry is from another day.';
// The real editor replaces task markers with checkbox buttons and adds caret
// positions for blank lines. Exercise those DOM differences in both engines.
async function editorMatches(page, served) {
  const result = await page.evaluate(async paths => {
    const { renderedInput } = await import(paths['rendered-input.mjs'].url);
    const { citationRange, notebookCitation } = await import(paths['notebook-passages.mjs'].url);
    const match = async (old, current, count = 1, first = 1) => {
      const ref = 'pier', revision = 1;
      const passage = await notebookCitation({ ref, revision, line_start: first, line_end: first + count - 1 },
        { source_ref: { kind: 'memory', id: ref, revision }, body: old });
      const field = renderedInput(document.createElement('div'), { body: 'New plans\n\n' + current });
      try {
        const range = citationRange(field, passage, 2);
        return { text: range?.toString() ?? null, checked: field.querySelector('[role=checkbox]')?.ariaChecked ?? null };
      } finally { field.dispose(); }
    };
    const task = '- [ ] Check the west pier.', done = '- [x] Check the west pier.';
    const lines = 'First line\n   \nFinal line';
    const table = 'Departures\n\n| Gate | Seats |\n| --- | --- |\n| Gate 3 | 10 |';
    return {
      moved: await match(task, task),
      bold: await match(done, '- [x] Check the **west** pier.'),
      changed: await match(task, done),
      spaced: await match(lines, lines, 3),
      movedRow: await match(table, table.replace('Gate 3', 'Gate **3**'), 1, 5),
      changedRow: await match(table, table.replace('Gate 3 | 10', 'Gate 31 | 0'), 1, 5),
      plain: await match(table, 'Gate 310', 1, 5),
    };
  }, served);
  assert.deepEqual(result.moved, { text: 'Check the west pier.', checked: 'false' });
  assert.deepEqual(result.bold, { text: 'Check the west pier.', checked: 'true' });
  assert.deepEqual(result.changed, { text: null, checked: 'true' });
  assert.match(result.spaced.text, /^First line\s+Final line$/);
  assert.equal(result.movedRow.text, 'Gate 310');
  assert.equal(result.changedRow.text, null);
  assert.equal(result.plain.text, null);
  return result;
}

let browser, page;
try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin), { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const commit = async (kind, operation_id, target, args, expected = {}) => {
    const answer = await api.command({ v: 1, instance_id, operation_id, kind, target, args,
      expected: { authority: { authority_id, authority_epoch }, ...expected } });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result;
  };
  const create = async (item_id, title, body) => {
    const answer = await control({ method: 'agent_page', operation_id: item_id, item_id, topic_id: 't1', title, body });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
  };
  await create(notebook, 'Travel notes', intro + '\n' + quote + end);
  await create(deck, 'Harbor cards', '## First stop\n\nBoard here.\n\n## West pier\n\nKeep dry.\n\n' +
    detailsLine({ id: card, aliases: [], color: null }) + '\n');
  const { wiki, facts, keeper } = await control({ method: 'wiki_proposed_setup', notebook });
  const checklist = await control({ method: 'wiki_checklist_setup' });
  const record = (wiki_id, fact_id) => commit('knowledge.record_proposed', 'record-' + fact_id, { wiki_id },
    { facts: [{ fact_id, fact_revision: 1 }] });
  const revise = (item_id, item_revision, title, body) => commit('memory.revise', 'edit-' + item_id + '-' + item_revision,
    { item_id }, { title, body, attachments: [], references: [] }, { item_revision });
  await record(checklist.wiki, checklist.offer);
  const { fact: lantern } = await api.view('knowledge_fact', { fact_id: checklist.other });
  await commit('knowledge.place', 'notes-lantern', { fact_id: checklist.other },
    { page_id: checklist.page, section: 'Notes', field: 'Lantern' }, { fact_revision: lantern.fact_revision });
  await revise(checklist.note, 2, 'Harbor project', intro + '\n\nCheck the west pier.\n\nThe lantern is amber.' + end);
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const step of ['proposal', 'moved', 'research', 'missing', 'checklist', 'deck', 'inline', 'folded', 'removed']) {
    if (step === 'moved') {
      await record(wiki, facts.earlier);
      await revise(notebook, 1, 'Travel notes', 'Plans changed.\nNew second line.\n\n' + intro + '\n\n' + quote + end);
    }
    if (step === 'research') {
      await revise(notebook, 2, 'Travel notes', lookalike + '\n\n' + intro +
        '\n\nDepartures\nAt **first light**, meet at the west pier.\nBring a ticket.' + end);
      const { wiki_id } = await commit('wiki.create', 'harbor-wiki', { topic_id: 't1' },
        { name: 'Harbor research', purpose: 'learns', keeper_id: keeper });
      const questions = await commit('knowledge.wiki_questions', 'harbor-question', { wiki_id },
        { questions: ['How did the travelers arrive?'] });
      const { fact } = await api.view('knowledge_fact', { fact_id: facts.earlier });
      await commit('knowledge.link', 'harbor-answer', { fact_id: facts.earlier },
        { rel: 'answers', target_kind: 'fact', target_id: questions.facts[0].fact_id }, { fact_revision: fact.fact_revision });
    }
    if (step === 'missing') await revise(notebook, 3, 'Travel notes', 'Revised itinerary\nVisit the east pier instead.\n\n' + intro + '\n\n' + lookalike + end);
    if (step === 'removed') await revise(checklist.note, 3, 'Harbor project', intro + end);
    for (const width of step === 'folded' ? [1440] : [1440, 390]) for (const look of ['black', 'paper']) {
      const phone = width === 390, key = [engine, width, look, step].join('-');
      const reduced = step === 'moved';
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 },
        isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light',
        reducedMotion: reduced ? 'reduce' : 'no-preference' });
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => report.errors.push([key, error.message]));
      const press = target => phone ? target.tap() : target.click();
      const shot = label => page.screenshot({ path: join(out, key + label + '.png') });
      await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
      await page.goto(origin + (step === 'deck' ? '/?cards=' + deck + '&card=' + card : '/?topic=t1'));
      await page.locator('body[data-ready=true]').waitFor();
      if (!report.served) report.served = await verifyPencilBuild(page, build);
      assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), reduced);
      const row = { key, step, reduced };
      report.cases.push(row);
      if (step === 'deck') {
        const picked = page.locator('#deck-page .deck-card[aria-current=true]');
        await picked.filter({ hasText: 'West pier' }).waitFor();
        row.picked = await picked.getAttribute('data-index');
        assert.equal(row.picked, '1');
        assert.equal(await page.evaluate(() => CSS.highlights.has('notebook-citation')), false);
        await shot('');
      } else {
        await press(page.getByRole('tab', { name: /^Knowledge/ }));
        const mounted = ['inline', 'folded', 'removed'].includes(step);
        const task = mounted || step === 'checklist', research = step === 'research';
        await press(page.locator('.topic-wiki-choice').filter({ hasText: task ? 'Project log' : research ? 'Harbor research' : 'Rivera household' }));
        const frame = page.locator('.wiki-page-frame');
        const toggle = frame.locator('.wiki-contents-toggle');
        await frame.locator('button.wiki-search:enabled').waitFor();
        if (!research && phone && await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
        let citation, sheet = page.locator('#notebook-sheet-dialog[open]');
        if (mounted) {
          await press(frame.getByRole('link', { name: /^Harbor project/ }));
          await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
          sheet = frame.locator('.wiki-notes-editor');
          await sheet.locator('.notebook-text').waitFor();
          if (step === 'folded') {
            await press(sheet.getByRole('button', { name: 'Pop out into a window' }));
            sheet = page.locator('.notebook-window[data-notebook-page]');
            await sheet.locator('.notebook-text').waitFor();
            await press(sheet.locator('.notebook-window-saved'));
            await page.locator('.notebook-window[data-folded="true"]').waitFor();
          }
          const placed = frame.locator('.wiki-notes-placed-list');
          await press(placed.getByRole('button', { name: 'The lantern is amber.', exact: true }));
          citation = frame.getByRole('dialog', { name: 'Fact card' }).locator('button.knowledge-source');
        } else if (step === 'proposal') {
          await press(frame.locator('button.wiki-proposed'));
          const queue = frame.locator('.wiki-proposal-queue');
          await press(queue.getByRole('button', { name: 'All', exact: true }));
          citation = queue.getByRole('link', { name: 'from this page ↗' });
        } else if (research) {
          citation = frame.locator('.research-home-opening button.research-home-source-button');
        } else if (task) {
          await press(frame.getByRole('link', { name: /^Harbor project/ }));
          await press(frame.getByRole('tab', { name: 'Tasks', exact: true }));
          citation = frame.locator('.wiki-task-source').filter({ hasText: 'from Notes' });
        } else {
          await press(frame.getByRole('link', { name: /^Sam Rivera/ }));
          await press(frame.getByRole('button', { name: 'The earlier trip took a train.', exact: true }));
          citation = frame.getByRole('dialog', { name: 'Fact card' }).locator('button.knowledge-source');
        }
        const editor = sheet.locator(mounted ? '.notebook-text' : '.notebook-text:focus');
        const missing = step === 'missing' || step === 'removed';
        const url = page.url();
        for (let attempt = 0; attempt < (['proposal', 'missing'].includes(step) ? 2 : 1); attempt++) {
          const history = !before && step !== 'proposal' && page.waitForResponse(r => r.url().endsWith('/api/view') &&
            r.request().postDataJSON().name === 'source' && r.request().postDataJSON().args.id === (task ? checklist.note : notebook));
          await press(citation);
          await editor.waitFor({ state: before && step === 'folded' ? 'hidden' : 'visible' });
          if (history) assert.equal((await history).status(), 200);
          if (!before && !missing) await page.waitForFunction(() => CSS.highlights.has('notebook-citation'));
          if (!before && step === 'removed') await page.waitForFunction(() =>
            document.querySelector('.wiki-notes-editor .notebook-text').getBoundingClientRect().top >= 0);
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const evidence = await editor.evaluate(field => {
            const range = CSS.highlights.get('notebook-citation')?.values().next().value;
            const area = field.getBoundingClientRect(), rect = range?.getBoundingClientRect();
            const host = field.closest('.notebook-sheet-page').getBoundingClientRect();
            return { top: field.scrollTop, host: field.closest('.notebook-sheet-page').scrollTop,
              correctLine: range?.startContainer.parentElement.textContent.includes('Departures\nAt first light, meet at the west pier.\nBring a ticket.'),
              text: range?.toString() ?? null, selected: getSelection().toString(),
              folded: field.closest('.notebook-window')?.dataset.folded, fieldTop: area.top,
              pageScroll: scrollY, expanded: field.scrollHeight === field.clientHeight,
              inView: Boolean(rect && field.contains(range.startContainer) && rect.top >= Math.max(0, area.top, host.top) &&
                rect.bottom <= Math.min(innerHeight, area.bottom, host.bottom)), editable: field.isContentEditable,
              revised: field.value.startsWith('Revised itinerary') };
          });
          (row.attempts ??= []).push(evidence);
          assert.equal(page.url(), url);
          if (mounted && step !== 'folded') {
            row.cardOpen = await frame.locator('dialog.wiki-fact-card-host[open]').count() > 0;
            row.focused = await editor.evaluate(field => field === document.activeElement);
            if (!before) assert.ok(row.focused && !row.cardOpen);
          }
          // The original phone card is modal. A folded control window is hidden.
          if (!before || !mounted || !phone && step !== 'folded') assert.ok(evidence.editable);
          assert.equal(evidence.selected, '');
          if (step === 'folded') assert.equal(evidence.folded, String(before));
          if (before || missing) {
            assert.equal(evidence.text, null);
            // Control WebKit may reveal its own caret. Only a citation landing controls scroll.
            if (!before) assert.equal(evidence.top, 0);
            if (step === 'missing') assert.ok(evidence.revised);
            if (!before && step === 'removed') assert.ok(evidence.fieldTop >= 0 && evidence.fieldTop < 420);
          } else {
            assert.equal(evidence.text, mounted ? 'The lantern is amber.' : task ? 'Check the west pier.' : quote.replaceAll('**', ''));
            if (research) assert.ok(evidence.correctLine, JSON.stringify(evidence));
            assert.ok(evidence.inView, JSON.stringify(evidence));
            if (step === 'inline') assert.ok(evidence.expanded && evidence.pageScroll > 0);
            else assert.ok(evidence.top > 0);
          }
          await shot(attempt ? '-repeat' : '');
          if (!attempt && step === 'missing') {
            row.kept = await editor.evaluate(field => { field.scrollTop = 420; return field.scrollTop; });
            assert.ok(row.kept > 0);
            await press(sheet.locator('.notebook-sheet-close'));
            await sheet.waitFor({ state: 'hidden' });
          }
          if (!attempt && step === 'proposal') {
            if (!before) await page.waitForFunction(() => !CSS.highlights.has('notebook-citation'), null, { timeout: 3200 });
            row.afterFlash = await editor.evaluate(field => field.scrollTop);
            if (!before) assert.equal(row.afterFlash, evidence.top);
            await shot('-settled');
            await press(sheet.locator('.notebook-sheet-close'));
            await sheet.waitFor({ state: 'hidden' });
          }
        }
      }
      if (!before && step === 'checklist') row.editor = await editorMatches(page, report.served);
      console.log(key, JSON.stringify(row));
      await page.close();
      page = null;
    }
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  if (page) {
    await page.screenshot({ path: join(out, engine + '-failure.png') });
    console.error(page.url(), report.cases.at(-1), report.errors);
  }
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
