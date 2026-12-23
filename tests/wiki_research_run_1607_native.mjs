// Run on either the approved Core base (--before) or the Web branch.
// Only the run clock/receipt and read-only role are supplied by the driver.
// Questions, counts, links, section contents and Ask again use the real fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['wiki-research-home.mjs', 'wiki-research-home.css', 'wiki-research-sections.mjs']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-research-home-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const { wiki, keeper, home, contested } = await control({ method: 'wiki_research_home_setup' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  async function command(kind, target, args, revisions = {}) {
    const receipt = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
      expected: { authority: { authority_id, authority_epoch }, ...revisions } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result;
  }
  const { facts } = await command('knowledge.wiki_questions', { wiki_id: wiki },
    { questions: ['How clear was the water?', 'Where did the seeds come from?'] });
  async function record(field, words, question) {
    const { fact_id } = await command('knowledge.add', { topic_id: 't1' },
      { subject: field, words, sources: [{ kind: 'url', ref: 'https://example.org/survey' }] });
    await command('knowledge.place', { fact_id }, { page_id: home, field, section: 'MORNING UPDATE' },
      { fact_revision: 1 });
    if (question) await command('knowledge.link', { fact_id }, { rel: 'answers', target_kind: 'fact',
      target_id: question }, { fact_revision: 2 });
    return fact_id;
  }
  await record('Inlet', 'The inlet is wider now.\nThe west bank moved inland.', contested);
  await record('Initial reading', 'The first reading was inconclusive.', facts[0].fact_id);
  const clear = await record('Depth', 'We could see the bottom at six feet.\nThe tide was low.', facts[0].fact_id);
  await record('Birdlife', 'Herons returned to the upper marsh.');
  const overview = await api.view('knowledge_research', { wiki_id: wiki });
  assert.deepEqual(overview.header.question_counts, { answered: 3, total: 4 });
  const receipt = await command('wiki.tell_keeper', { wiki_id: wiki }, { keeper_id: keeper, ask_again: true });
  assert.equal(receipt.keeper_tell.keeper_id, keeper);
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  const now = Date.now();
  const told = now - 3_600_000, completed = now - 60_000;
  const current = { ...receipt.keeper_tell, told_ms: told, scheduled: true, read: false };
  const states = {
    open: { last_run_ms: null, keeper_tell: { ...current, deadline_ms: now + 3_600_000 } },
    complete: { last_run_ms: completed, keeper_tell: { ...current, read: true, deadline_ms: now - 1 } },
    missed: { last_run_ms: null, keeper_tell: { ...current, deadline_ms: now - 1 },
      next_due_ms: now + 23 * 3_600_000, ready_by_ms: now + 24 * 3_600_000 },
    legacy: { last_run_ms: null, keeper_tell: { ...current, told_ms: told - 2 * 3_600_000, scheduled: false } },
  };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const theme of ['black', 'paper']) {
    const name = engine + '-' + width + '-' + theme;
    const path = suffix => join(output, name + '-' + suffix);
    const log = { name, before, version: browser.version(), errors: [], states: {}, commands: [] };
    const touch = width === 390;
    const page = await browser.newPage({ viewport: { width, height: touch ? 844 : 1000 }, hasTouch: touch,
      isMobile: touch, colorScheme: theme === 'black' ? 'dark' : 'light', reducedMotion: 'reduce',
      locale: 'en-US', timezoneId: 'UTC' });
    const press = node => touch ? node.tap() : node.click();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => log.errors.push(error.message));
    page.on('request', request => {
      if (request.url().endsWith('/api/command') && request.postDataJSON().kind === 'wiki.tell_keeper') {
        log.commands.push(request.postDataJSON().args);
      }
    });
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), theme);
    let state, readOnly = false;
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (!(name === 'knowledge_research' && !args.section || readOnly && name === 'knowledge_wiki_contents')) {
        return route.continue();
      }
      const response = await route.fetch();
      const body = await response.json();
      if (name === 'knowledge_research') Object.assign(body.header, states[state]);
      else body.can_manage = false;
      await route.fulfill({ response, json: body });
    });
    const panel = page.locator('#topic-knowledge'), root = panel.locator('.research-home');
    const meta = root.locator('.research-home-meta');
    const findings = root.locator('.research-home-sections');
    const action = meta.getByRole('button', { name: 'Ask again', exact: true });
    const open = async key => {
      state = key;
      if (page.url() === 'about:blank') {
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await press(page.getByRole('tab', { name: /^Knowledge/ }));
      } else {
        const close = panel.locator('.wiki-fact-card-host').getByRole('button', { name: 'Close', exact: true });
        if (await close.isVisible()) await press(close);
        await press(panel.getByRole('button', { name: '‹ Wikis', exact: true }));
      }
      await press(panel.getByRole('button', { name: 'Tidal ecology Learns', exact: true }));
      await findings.getByText('Herons returned to the upper marsh.', { exact: true }).waitFor();
      await page.evaluate(() => document.fonts.ready);
    };
    try {
      for (const key of Object.keys(states)) {
        await open(key);
        if (!log.served) log.served = await verifyPencilBuild(page, build);
        const status = (await meta.innerText()).replace(/\s+/gu, ' ');
        log.states[key] = { status, text: await root.innerText() };
        if (key !== 'legacy') await page.screenshot({ path: path(key + '.png') });
        if (before) {
          assert.match(log.states[key].text, /MORNING UPDATE/);
          assert.equal(await action.count(), 0);
          continue;
        }
        assert.equal(await root.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
        assert.equal(await root.locator('.research-home-lead-question').innerText(), 'Why did the eelgrass return?');
        const questions = root.locator('.research-home-lead-question, .research-home-open-card .research-home-question');
        assert.equal(await questions.count(), overview.header.question_counts.total);
        assert.equal(await root.locator('.research-home-headline-button').count(), overview.header.question_counts.answered);
        const flow = await meta.evaluate(el => {
          const name = el.querySelector('.wiki-keeper strong').getBoundingClientRect();
          const state = el.querySelector('.research-home-keeper-state');
          const range = document.createRange();
          range.selectNodeContents(state);
          const first = range.getClientRects()[0];
          return { overlap: Math.min(name.bottom, first.bottom) - Math.max(name.top, first.top),
            digest: el.querySelector('a').parentElement.textContent };
        });
        assert.ok(flow.overlap > 0, JSON.stringify(flow));
        assert.equal(flow.digest, 'Digest ›');
        assert.deepEqual(await findings.getByRole('heading', { level: 3 }).allTextContents(), ['Also found']);
        assert.equal(await findings.evaluate(el => Boolean(el.compareDocumentPosition(
          document.querySelector('.research-home-rows')) & Node.DOCUMENT_POSITION_PRECEDING)), true);
        assert.doesNotMatch(await findings.innerText(), /MORNING UPDATE|inconclusive|inlet is wider|bottom at six/);
        assert.doesNotMatch(log.states[key].text, /The tide was low|west bank moved/);
        const answer = root.getByRole('button', { name: 'We could see the bottom at six feet.', exact: true });
        await answer.waitFor();
        if (touch) assert.ok((await answer.boundingBox()).height >= 44);
        if (key === 'open') {
          assert.ok(status.includes('is looking into this · started ' + time.format(told)), status);
          assert.equal(await action.count(), 0);
        } else if (key === 'complete') {
          assert.ok(status.includes('Updated ' + time.format(completed) + ' · 3 of 4 questions answered'), status);
          await root.getByText('Not answered in the ' + time.format(completed) + ' run', { exact: true }).waitFor();
          await root.locator('.research-home-lead-question').evaluate(el => el.scrollIntoView({ block: 'start' }));
          await page.screenshot({ path: path('questions.png') });
          await findings.locator('h3').evaluate(el => el.scrollIntoView({ block: 'center' }));
          await page.screenshot({ path: path('findings.png') });
          const read = page.waitForRequest(request => request.url().endsWith('/api/view') &&
            request.postDataJSON().name === 'knowledge_fact' && request.postDataJSON().args.fact_id === clear);
          if (touch) await answer.tap();
          else await answer.press('Enter');
          await read;
          await panel.locator('.wiki-fact-card-host .knowledge-card').waitFor();
        } else {
          assert.match(status, /Kiran\s*▾?\s+didn't finish · Ask again/);
          if (key === 'missed') {
            for (let attempt = 1; attempt <= 2; attempt++) {
              const write = page.waitForResponse(response => response.url().endsWith('/api/command') &&
                response.request().postDataJSON().kind === 'wiki.tell_keeper');
              await press(action);
              const result = await (await write).json();
              assert.equal(result.status, 'committed');
              assert.equal(result.result.changed, false, 'The unread Tell stays the same');
              await action.waitFor();
              await meta.getByText('The previous request is still unread.', { exact: true }).waitFor();
              assert.equal(log.commands.length, attempt);
              assert.deepEqual(log.commands.at(-1), { keeper_id: keeper, ask_again: true });
            }
          }
        }
      }
      if (!before) {
        readOnly = true;
        await open('missed');
        await meta.locator('.research-home-recording-policy').waitFor();
        assert.equal(await action.count(), 0);
        assert.match(await meta.innerText(), /didn't finish/);
      }
      assert.deepEqual(log.errors, []);
      console.log(name, before ? 'base behavior recorded' : 'open, completed, missed, legacy and read-only passed');
    } catch (error) {
      console.error(name, state, await root.innerText({ timeout: 1000 }).catch(() => 'No Home'));
      await page.screenshot({ path: path('error.png') });
      throw error;
    } finally {
      await writeFile(path('result.json'), JSON.stringify(log, null, 2) + '\n');
      await page.close();
    }
  }
} catch (error) {
  error.message += '\n' + errors();
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
