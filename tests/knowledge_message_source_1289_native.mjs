import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = process.env.AIM_ENGINE ?? 'chromium'] = process.argv.slice(2);
const { [engine]: browserType } = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const wordy = 'The ferry crew will open the west gate at dawn and leave a spare key at the ticket office for the team that checks the lamps.';
const lengthy = 'Breakwater reconstruction documentation encompasses photographic observations, hydrographic measurements, '
  + 'environmental assessments, preliminary geotechnical investigations, interdisciplinary consultations, '
  + 'construction specifications, transportation arrangements and recommendations.';
const words = text => text.match(/[\p{L}\p{N}\p{M}\p{Co}]+/gu).length;
assert.ok(words(wordy) > 24 && wordy.length <= 256);
assert.ok(words(lengthy) <= 24 && lengthy.length > 256);
await mkdir(output, { recursive: true });
const report = { engine, cases: [] };
const browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const [width, look] of [[390, 'black'], [1440, 'paper'], [390, 'paper'], [1440, 'black']]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      hasTouch: phone, isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light' });
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/wiki_fields_1114.py']);
    const { control, exit, errors } = fixtureControl(fixture);
    const record = { width, look, reads: [], writes: [], stored: [], errors: [] };
    report.cases.push(record);
    const shot = name => page.screenshot({ animations: 'disabled', path: join(output, width + '-' + look + '-' + name + '.png') });
    try {
      const { origin, seed } = await control({ method: 'ready' });
      const ferry = await control({ method: 'source', body: wordy });
      const survey = await control({ method: 'source', body: lengthy });
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => record.errors.push(error.message));
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/view') {
          const { name, args } = request.postDataJSON();
          if (name === 'search' || name === 'source') record.reads.push({ name, args });
        } else if (path === '/api/command' && request.postDataJSON().kind.startsWith('knowledge.')) {
          record.writes.push(request.postDataJSON());
        }
      });
      const press = locator => phone ? locator.tap() : locator.click();
      const button = (where, name) => where.getByRole('button', { name, exact: true });
      const picker = dialog => dialog.getByLabel('Find a message or paste its link');
      const status = dialog => dialog.locator('.knowledge-status').allTextContents().then(rows => rows.join(''));
      const paste = async (dialog, text, id) => {
        const input = picker(dialog), before = record.reads.length;
        await input.fill('');
        await input.focus();
        await page.keyboard.insertText(text);
        assert.equal(await status(dialog), '');
        const match = dialog.locator('.knowledge-pick-result');
        await match.waitFor();
        assert.equal(await input.inputValue(), text);
        assert.equal(record.reads.length, before + 1);
        const read = record.reads.at(-1);
        if (id) assert.deepEqual(read, { name: 'source', args: { kind: 'message', id } });
        else {
          assert.equal(read.name, 'search');
          assert.deepEqual(read.args.kinds, ['dossier']);
          assert.ok([...read.args.query].length <= 256 && words(read.args.query) <= 24);
          assert.match(await match.innerText(), new RegExp(text.split(' ')[0], 'i'));
        }
        return match;
      };
      const save = async (dialog, label, kind, choice, id, draft) => {
        const before = record.writes.length, submit = button(dialog, label);
        await press(submit);
        assert.match(await status(dialog), /Select the matching message/);
        assert.equal(record.writes.length, before);
        for (const [key, value] of Object.entries(draft)) {
          assert.equal(await dialog.getByLabel(key, { exact: true }).inputValue(), value);
        }
        assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1));
        assert.equal(await dialog.locator('.knowledge-picker-hint').isVisible(), false);
        if (kind === 'knowledge.add') await shot('choose');
        await press(choice);
        assert.equal(await status(dialog), '');
        assert.equal(await picker(dialog).inputValue(), '');
        assert.match(await dialog.locator('.knowledge-picker-kept button').innerText(), /×/);
        assert.match(await dialog.locator('.knowledge-picker-hint').innerText(), /× to remove/);
        await shot(kind);
        const subject = dialog.getByLabel('Subject', { exact: true });
        await subject.fill('  ');
        await press(submit);
        assert.match(await status(dialog), /Enter .*subject/);
        await subject.fill(draft.Subject);
        assert.equal(await status(dialog), '');
        assert.equal(record.writes.length, before);
        const [response] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON().kind === kind),
          press(submit),
        ]);
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(record.writes.length, before + 1);
        const stored = await control({ method: 'fact', fact_id: receipt.result.fact_id });
        record.stored.push({ id: stored.fact_id, sources: stored.sources, subject: stored.subject, words: stored.words });
        assert.equal(stored.subject, draft.Subject);
        assert.equal(stored.words, draft.Fact ?? draft.Value);
        for (const sources of [record.writes.at(-1).args.sources, stored.sources]) {
          assert.deepEqual(sources.map(s => [s.kind, s.ref]), [['message', id]]);
        }
      };

      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      await press(page.getByRole('button', { name: /^All facts/ }));
      await press(button(page, '＋ Add a fact'));
      const add = page.getByRole('dialog', { name: 'Add a fact' });
      const draft = { Subject: 'West gate', Fact: 'The ferry crew opens the west gate at dawn.' };
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.match(await add.locator('.knowledge-picker-hint').innerText(), /existing messages.*Copy link.*Select/);
      await add.getByLabel('Subject').fill(draft.Subject);
      await add.getByLabel('Fact', { exact: true }).fill(draft.Fact);
      await shot('start');
      await press(button(add, 'Add fact'));
      assert.match(await status(add), /select a message/i);
      await picker(add).fill('nonexistentquay');
      await add.getByText(/No matching messages/).waitFor();
      await press(await paste(add, wordy));
      await press(add.getByRole('button', { name: /^Remove source / }));
      assert.equal(await add.locator('.knowledge-picker-kept button').count(), 0);
      assert.match(await add.locator('.knowledge-picker-hint').innerText(), /Copy link/);
      const choice = await paste(add, wordy);
      await save(add, 'Add fact', 'knowledge.add', choice, ferry.message_id, draft);

      await press(button(page, draft.Fact));
      await press(button(page.getByRole('complementary', { name: 'Fact card' }), 'Correct…'));
      const correct = page.getByRole('dialog', { name: 'Correct fact' });
      draft.Fact = 'The inspection includes a photographic survey.';
      await correct.getByLabel('Fact', { exact: true }).fill(draft.Fact);
      const surveyChoice = await paste(correct, lengthy);
      await save(correct, 'Save correction', 'knowledge.supersede', surveyChoice, survey.message_id, draft);

      await button(page, draft.Fact).waitFor();
      await press(button(page, '‹ Knowledge'));
      await press(button(page, 'Harbor inspection'));
      const frame = page.locator('.wiki-page-frame');
      await press(frame.locator('[data-page-key="' + seed.page + '"]'));
      await press(frame.getByRole('tab', { name: 'Repairs and access', exact: true }));
      await press(button(frame, 'Fields'));
      await press(button(frame.locator('.wiki-fields'), '＋ Field'));
      const wiki = page.getByRole('dialog', { name: 'Add a field' });
      const field = { Subject: 'Harbor', Field: 'Inspection notes', Value: 'The harbor work log has the field notes.' };
      await wiki.getByLabel('Field', { exact: true }).fill(field.Field);
      await wiki.getByLabel('Value', { exact: true }).fill(field.Value);
      const exact = await paste(wiki, origin + '/?topic=t1&message=' + seed.source, seed.source);
      await save(wiki, 'Add', 'knowledge.field_add', exact, seed.source, field);
      assert.equal(record.writes.length, 3);
      assert.deepEqual(record.errors, []);
      console.log(engine, width, look, 'passed');
    } catch (error) {
      await shot('failure');
      await writeFile(join(output, 'failure.txt'), await page.locator('body').innerText());
      throw error;
    } finally {
      await page.close();
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
