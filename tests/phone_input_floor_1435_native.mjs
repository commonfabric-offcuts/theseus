// From the checkout under test: node tests/phone_input_floor_1435_native.mjs OUTPUT webkit|chromium
// Set AIM_PLAYWRIGHT_CORE and AIM_CHROME as in phone_topic_width_1434_native.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'webkit'] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const rows = [], failures = [];
let browser;

async function measure() {
  const html = document.documentElement;
  html.removeAttribute('data-pan-guard');
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const info = el => {
    const { left, right, width, height } = el.getBoundingClientRect();
    return { name: el.id.replace(/m-[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f-]{27}/g, 'id') || el.getAttribute('aria-label') || el.className || el.localName,
      size: parseFloat(getComputedStyle(el).fontSize), left, right, width, height };
  };
  const fields = [...document.querySelectorAll('input,textarea,select,[contenteditable]')].filter(visible)
    .filter(el => !el.matches('input:is([type=checkbox],[type=radio],[type=range],[type=color],[type=hidden],[type=button],[type=submit],[type=reset]),[contenteditable=false]'));
  return { width: innerWidth, scroll: html.scrollWidth, guard: html.hasAttribute('data-pan-guard'),
    look: html.dataset.look || 'black', coarse: matchMedia('(pointer:coarse)').matches,
    viewport: document.querySelector('meta[name=viewport]').content, fields: fields.map(info),
    titles: [...document.querySelectorAll('.notebook-sheet-title,.deck-opening,.deck-words')].filter(visible).map(info) };
}

try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const { wiki, project_name: project } = await control({ method: 'wiki_frame_setup' });
  const contents = await control({ method: 'agent_view', actor, name: 'knowledge_wiki_contents', args: { wiki_id: wiki } });
  const projectId = contents.items.find(item => item.name === project).id;
  const source = await control({ method: 'agent_message', operation_id: 'phone-font-message',
    sender: agent, body: 'Can we use the east trail?', whole_topic: true,
    post_args: { addressees: [actor], intent: 'tell', divergence_reason: 'Trail planning' } });
  const own = await control({ method: 'agent_message', operation_id: 'phone-font-own', sender: 'person',
    source: 'topic', body: 'Meet by the eastern trail tomorrow.', divergence_reason: 'Trail report.' });
  assert.equal(own.status, 'committed');
  const note = await control({ method: 'agent_page', operation_id: 'phone-font-note', item_id: 'font-page',
    topic_id: 't1', title: 'Field notes', body: 'The east trail is open.\n\n## Lookout\n\nTake the blue trail.\n\n## Return\n\nWalk along the river.' });
  assert.equal(note.status, 'committed');
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    let page;
    const visit = async (route = 'topic=t1') => {
      await page?.close();
      page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on('pageerror', error => failures.push(error.message));
      await page.goto(origin + '/?' + route);
      await page.locator('body[data-ready=true]').waitFor();
    };
    const press = async target => {
      const field = typeof target === 'string' ? page.locator(target).first() : target;
      if (phone) await field.tap();
      else await field.click();
    };
    const capture = async (step, selector) => {
      const key = [width, look, step].join('-');
      const field = page.locator(selector).first();
      await field.waitFor();
      await field.scrollIntoViewIfNeeded();
      const m = await page.evaluate(measure);
      await page.screenshot({ path: join(output, key + '.png') });
      rows.push({ key, ...m });
      console.log(key, m.scroll, m.fields.map(el => [el.name, el.size, el.height].join(':')).join(' '));
      if (m.guard || m.width !== width || m.scroll > width || phone !== m.coarse || look !== m.look ||
        !m.fields.length || /maximum-scale|user-scalable\s*=\s*no/i.test(m.viewport)) failures.push(key + ' page');
      if (look === 'paper' && step === 'notebook' &&
        ![20, 17.92, 16.64].every(n => m.titles.some(t => Math.abs(t.size - n) < 0.01))) failures.push(key + ' book sizes');
      if (look === 'paper' && phone && step === 'note' &&
        !m.fields.some(f => f.name === 'inline-writing-body' && Math.abs(f.size - 16.64) < 0.01)) failures.push(key + ' note size');
      if (phone) for (const f of m.fields) {
        if (f.size < 16 || f.height < 44 || f.width < 44 || f.left < 0 || f.right > width) failures.push(key + ' ' + f.name);
      }
    };
    try {
      await visit();
      const card = page.locator('#messages .message-card[data-id="' + source.result.message_id + '"]:visible');
      const reply = card.locator(':scope > .message-reactions [data-reply-pill]');
      for (let turn = 0; turn < 2; turn++) {
        if (phone && !await reply.isVisible()) await card.locator(':scope > .message-reactions').tap();
        if (!phone) await card.locator(':scope > .message-preview').hover();
        await press(reply);
        await capture('reply-' + turn, '.card-reply-composer textarea:visible');
        await press(card.getByRole('button', { name: 'Close reply, keeping the writing' }));
      }
      const question = page.locator('.cover-ask-field:visible').first();
      const metrics = await question.evaluate(el => [el, el.parentElement.querySelector('.cover-ask-size')].map(node => getComputedStyle(node).fontSize));
      if (metrics[0] !== metrics[1]) failures.push('Cover question and sizing copy differ');
      await press('#inline-kind-message');
      await capture('composer', '#inline-writing-body');
      await press('#inline-who-chip');
      if (phone) await press('#inline-recipient-open');
      await capture('to', '#inline-recipient-input');
      if (phone) await press('#inline-recipient-done');
      await press('#inline-kind-search');
      await capture('search', '#inline-search-query');
      await press('#inline-kind-note-card');
      await capture('note', '#inline-note-page');
      await visit('topic=t1&message=' + source.result.message_id);
      await press('#reader[open] #writing-body');
      await capture('reader', '#writing-body');
      await press('#who-chip');
      if (phone) await press('#recipient-open');
      await capture('who', '#recipient-input');
      await visit('topic=t1&message=' + own.result.message_id);
      const words = page.locator('#reader[open] #source-body.edit-own-source');
      await words.waitFor();
      const originalSize = await words.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      await press('#reader-menu');
      await press('#reader [data-menu-key="Edit"]');
      await capture('reader-edit', '#message-edit-field');
      const editedSize = await page.locator('#message-edit-field').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      console.log('Reader before and during edit', originalSize, editedSize);
      if (editedSize < originalSize) failures.push('Reader shrank from ' + originalSize + ' to ' + editedSize);
      await visit('topic=t1&page=font-page');
      const sheet = page.locator('#notebook-sheet-dialog[open]');
      await sheet.locator('.deck-opening').waitFor();
      await press(sheet.locator('.deck-card[data-index="0"] .deck-title'));
      await capture('notebook', '#notebook-sheet-dialog .deck-editor');
      await page.keyboard.press('Escape');
      await press(sheet.locator('.notebook-sheet-title'));
      await capture('rename', '#notebook-sheet-dialog [aria-label="Page title"]');
      await visit();
      if (phone) await press('#rail-open');
      for (const kind of ['topic', 'folder']) {
        await press('#outline .ol-new-' + kind + ':visible');
        await capture(kind, '#outline .rail-line input:visible');
        await page.keyboard.press('Escape');
      }
      await visit();
      await press('#topic-menu');
      await press(page.getByRole('menuitem', { name: 'Topic settings…', exact: true }));
      await capture('settings', '#topic-settings[open] #topic-state-note');
      await visit('workspace=w1');
      if (phone) await press('#outcome-tab-agents');
      await press('#team-people .add-chip');
      await capture('people', '#team-people .people-add input');
      await visit('team=w1');
      await press('.team-add-agent');
      await capture('agent', '[data-agent-draft] input:visible');
      await visit(new URLSearchParams({ topic: 't1', wiki, page: projectId }));
      const rail = page.getByRole('complementary', { name: 'Wiki Contents' });
      await press(rail.getByRole('button', { name: 'Search this wiki', exact: true }));
      await capture('wiki-search', '.wiki-search-input:visible');
      await press(rail.getByRole('button', { name: 'Search this wiki', exact: true }));
      await press(page.getByRole('button', { name: 'Page actions', exact: true }));
      await press(page.getByRole('menuitem', { name: 'Rename…', exact: true }));
      await capture('wiki-edit', '.wiki-header-field input');
    } catch (error) {
      await page.screenshot({ path: join(output, 'error.png') });
      throw error;
    } finally {
      await context.close();
    }
  }
  // Exercise each side of the media query independently, including Terminal's
  // important font rule and fields the current composer does not yet mount.
  for (const [width, coarse] of [[760, false], [761, false], [1024, true]]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: coarse });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const samples = await page.evaluate(() => {
      const host = document.createElement('section');
      host.style.fontSize = '12px';
      document.body.append(host);
      function add(tag, attrs = {}) {
        const el = document.createElement(tag);
        for (const [attr, value] of Object.entries(attrs)) el.setAttribute(attr, value);
        host.append(el);
        return el;
      }
      const edit = [add('input'), ...['text', 'url', 'search', 'email', 'tel', 'number', 'password', 'date', 'time', 'file']
        .map(type => add('input', { type })), add('select'), add('textarea'),
        ...['', 'true', 'plaintext-only'].map(contenteditable => add('div', { contenteditable }))];
      const skip = [add('div', { contenteditable: 'false' }), add('div', { contenteditable: 'FALSE' }), ...['radio', 'checkbox', 'range', 'color', 'hidden', 'button', 'submit', 'reset']
        .map(type => add('input', { type }))];
      const sizes = fields => fields.map(field => parseFloat(getComputedStyle(field).fontSize));
      const normal = sizes(edit), excluded = sizes(skip);
      host.style.fontSize = '20px';
      const large = sizes(edit);
      document.documentElement.dataset.type = 'terminal';
      return { coarse: matchMedia('(pointer:coarse)').matches, normal, excluded, large, terminal: sizes(edit), skipped: sizes(skip) };
    });
    const applies = width <= 760 || coarse;
    if (samples.coarse !== coarse || samples.normal.some(n => n !== (applies ? 16 : 12)) ||
      samples.terminal.some(n => n !== (applies ? 16 : 13)) || samples.large.some(n => n !== 20) ||
      samples.excluded.some(n => n !== 12) || samples.skipped.some(n => n !== 13)) failures.push('field types at ' + width);
    await writeFile(join(output, 'types-' + width + '.json'), JSON.stringify(samples, null, 2));
    await page.close();
  }
  console.log(engine, rows.length, 'frames', failures.length, 'failures');
  assert.deepEqual(failures, []);
} finally {
  await writeFile(join(output, 'measurements.json'), JSON.stringify({ engine, rows, failures }, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
