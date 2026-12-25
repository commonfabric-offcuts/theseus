// Run from either checkout. Load its actual modules, styles and Settings
// markup on a disposable loopback origin. Only request timing is simulated.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const [out, engine = 'chromium', filter = ''] = process.argv.slice(2);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const html = (await readFile('web/index.html', 'utf8'))
  .replace(/<script[^>]*><\/script>/gu, '').replace('data-starting-page', 'data-ready="true"')
  .replace('<html lang="en"', '<html lang="en" data-look="paper"')
  .replace('</head>', '<link rel="stylesheet" href="/wiki-page-frame.css"><link rel="stylesheet" href="/wiki-new-page.css"><link rel="stylesheet" href="/wiki-new-wiki.css"></head>');
const browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function fixture(page, name) {
  await page.route('**/*', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!/^\/[\w.-]+\.(?:css|mjs)$/u.test(pathname)) return route.abort();
    await route.fulfill({ path: join('web', pathname), contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
  });
  await page.goto('http://127.0.0.1:1754/');
  await page.evaluate(async name => {
    const knowledge = document.createElement('section');
    knowledge.className = 'topic-knowledge';
    const host = ['page', 'upload'].includes(name)
      ? knowledge.appendChild(document.createElement('div')) : knowledge;
    if (host !== knowledge) host.className = 'wiki-page-frame';
    const opener = document.createElement('button');
    opener.textContent = 'Open';
    document.body.append(knowledge, opener);
    const topic = { id: 'topic', workspace_id: 'outcome' };
    const { bindPendingChanges } = await import('/pending-change.mjs');
    const bootstrap = { instance_id: 'instance', actor: 'owner',
      authority: { authority_id: 'here', authority_epoch: 'one' },
      limits: { image_bytes: 10000, attachment_count: 3, media_name_utf8_bytes: 256, attachment_bytes: 30000 } };
    const envelope = request => ({ ...request, instance_id: bootstrap.instance_id,
      expected: { ...request.expected, authority: bootstrap.authority } });
    // Each return gets a fresh page run with a newly read bootstrap.
    const state = window.trial = { sends: [], opened: [], checks: [] };
    const visit = () => {
      const reader = structuredClone(bootstrap);
      return { reader, changes: bindPendingChanges(reader) };
    };
    const gate = new Promise(resolve => { state.release = resolve; });
    const opened = () => state.opened.push('opened');
    const send = async request => {
      state.sends.push(request);
      const { kind, operation_id, instance_id } = request;
      const held = name === 'upload' ? kind === 'media.publish' : name === 'tell' ? kind === 'wiki.tell_keeper' : true;
      const result = { wiki_id: 'wiki', page_id: 'page', notes_page_id: 'notes', fact_id: 'fact',
        person_id: 'new', person: { id: 'new', name: 'Harbor', enabled: true },
        setup_url: 'https://example.invalid/secret', expires_ms: Date.now() + 60000, keeper_tell: null };
      if (kind === 'media.begin') Object.assign(result, { media_id: request.target.media_id, media_revision: 1, state: 'pending' });
      if (kind === 'media.publish') Object.assign(result, { media_id: request.target.media_id, media_revision: 2,
        state: 'ready', ...state.sends[0].args });
      const answer = held && (state.sends.length === 1 || ['tell', 'upload'].includes(name)) ? await gate : 'ok';
      if (answer === 'lost') throw Error('Lost reply');
      const receipt = { kind, operation_id, instance_id, recorded: true, status: answer === 'ok' ? 'committed' : 'rejected',
        ...(answer === 'ok' ? { result } : { error: { code: 'INVALID_ARGUMENT', message: 'Refused this change' } }) };
      state.last = receipt;
      return receipt;
    };
    const read = async view => {
      if (view === 'knowledge_wiki_setup') return { topic_id: topic.id, can_create: true,
        researchers: name === 'tell' ? [{ id: 'keeper', name: 'Kai' }] : [] };
      if (view === 'knowledge_page_duplicates') return { pages: [], facts: [] };
      return { items: [] };
    };
    if (name === 'people') {
      const { railPrefs } = await import('/rail-prefs.mjs');
      const { PeopleAdminPage } = await import('/people-admin-page.mjs');
      const panel = document.getElementById('settings-dialog');
      const directory = document.getElementById('settings-directory');
      const add = document.getElementById('settings-add-person');
      const prefs = railPrefs(document);
      let shown;
      prefs.connect({ people: '?people', permission: () => 'default', views: {
        show: () => {
          const page = shown = new PeopleAdminPage({ host: directory, add, pending: visit().changes.people,
            instanceId: 'instance', read: async (view, args) => ({ person_id: args.person_id, next_cursor: null,
              items: view === 'people_admin' && state.last?.result ? [state.last.result.person] : [] }),
            current: () => shown === page && panel.open,
            send: (kind, target, args, operation_id) => send(envelope({ kind, target, args, operation_id })),
            readReceipt: async id => {
              state.checks.push(id);
              if (!state.last) return { status: 'unknown', recorded: false };
              return { ...state.last, result: { ...state.last.result, setup_url: null } };
            } });
          return page.load();
        },
        keepOpen: dismiss => shown?.keepOpen(dismiss),
        close: () => { shown?.leave(); shown = null; directory.replaceChildren(); },
      } });
      state.open = () => prefs.openPage('People');
    } else if (['link', 'add', 'correct'].includes(name)) {
      const { TopicKnowledge } = await import('/topic-knowledge.mjs');
      const fact = { fact_id: 'fact', fact_revision: 4, outcome: { id: 'outcome' }, subject: 'Port', words: 'Old text' };
      state.open = () => {
        const card = state.active = new TopicKnowledge({ host, topic, current: () => state.active === card,
          pendingActions: new Map(), editorActions: visit().changes.facts, detail: {},
          send, envelope, destinations: async () => [{ id: 'second', title: 'Second outcome' }] });
        card.load = card.showCard = opened;
        card.closeCard = () => {};
        return name === 'link' ? card.link(fact) : card.edit(name === 'add' ? null : fact);
      };
    } else {
      const { WikiNewPage } = await import('/wiki-new-page.mjs');
      const { NewWikiSheet } = await import('/wiki-new-wiki.mjs');
      const sheet = ['wiki', 'tell'].includes(name) ? NewWikiSheet : WikiNewPage;
      state.open = async () => {
        const active = state.active = new sheet({ host, opener, topic, bootstrap: visit().reader, envelope, read, send,
          current: () => state.active === active, closed: () => { if (state.active === active) state.active = null; },
          openWiki: opened, made: opened, wiki: { id: 'wiki', topic_id: topic.id }, workspaceId: 'outcome',
          api: { command: send, upload: send } });
        await active.show();
      };
    }
    await state.open();
  }, name);
}

async function exercise(page, name, gesture, answer) {
  await fixture(page, name);
  const dialog = page.locator('dialog[open]');
  const primary = dialog.locator('.people-add .primary, .knowledge-primary, .wiki-new-create, .new-wiki-primary');
  const add = dialog.locator('#settings-add-person');
  const number = () => page.evaluate(() => trial.sends.length);
  const expected = ['tell', 'upload'].includes(name) ? 2 : 1;
  if (name === 'people') {
    await add.click();
    await dialog.locator('.people-add input').fill('Harbor');
  } else if (name === 'link') {
    await dialog.locator('select').selectOption('second');
  } else if (name === 'add' || name === 'correct') {
    await dialog.getByLabel('Subject', { exact: true }).fill('Tides');
    await dialog.getByLabel('Fact', { exact: true }).fill('High tide at noon.');
    await dialog.getByLabel('Source type').selectOption('url');
    await dialog.getByLabel('Source URL').fill('https://example.invalid/tide');
  } else {
    await dialog.getByLabel('Name', { exact: true }).fill('Harbor');
    if (name === 'tell') await dialog.getByRole('radio', { name: /Learns/ }).check();
    if (name === 'upload') await dialog.locator('input[type=file]').first().setInputFiles({
      name: 'tide.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQLi74DwADyQIG7GFyVwAAAABJRU5ErkJggg==', 'base64'),
    });
  }
  await primary.click();
  await page.waitForFunction(n => trial.sends.length === n, expected);
  assert.ok(await primary.isDisabled());
  const exit = dialog.locator('.people-add .quiet, .knowledge-editor-actions .knowledge-outline, .wiki-new-actions button:first-child, .new-wiki-actions button:first-child');
  if (gesture === 'Cancel') {
    assert.ok(await exit.isEnabled(), 'Close control disabled during request');
    if (answer === 'ok') await dialog.screenshot({ path: join(out, name + '-waiting.png') });
    await exit.click();
  } else await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden', timeout: 600 });
  assert.equal(await page.locator(':modal').count(), 0);
  assert.equal(await number(), expected);
  await page.evaluate(() => trial.open());
  if (name === 'people') await add.click();
  await dialog.waitFor();
  if (answer === 'ok' && gesture === 'Cancel') await dialog.screenshot({ path: join(out, name + '-reopened.png') });
  const label = { people: 'Check person', link: 'Check link', add: 'Check fact', correct: 'Check fact',
    page: 'Check page', upload: 'Check page', wiki: 'Check wiki', tell: 'Check wiki' }[name];
  assert.ok((await primary.innerText()).startsWith(label));
  const notice = name === 'people' ? 'Checking the earlier change…' : "Not sure it went through. Checking won't do it twice.";
  await dialog.getByText(notice, { exact: true }).waitFor();
  if (name === 'people') {
    assert.equal(await dialog.locator('.people-pending, .people-error:not(:empty)').count(), 0);
    assert.equal(await dialog.locator('.people-add input').inputValue(), 'Harbor');
    assert.ok(await primary.isDisabled());
  } else if (name === 'link') assert.equal(await dialog.locator('select').inputValue(), 'second');
  else if (name === 'add' || name === 'correct') {
    assert.equal(await dialog.getByLabel('Fact', { exact: true }).inputValue(), 'High tide at noon.');
    assert.match(await dialog.locator('.knowledge-picker-kept').innerText(), /tide/u);
  } else assert.equal(await dialog.getByLabel('Name', { exact: true }).inputValue(), 'Harbor');
  const form = await dialog.elementHandle();
  if (gesture === 'Escape' && name !== 'people') {
    // Join while held. Closing that check must leave the journal intact.
    await primary.click();
    await page.waitForTimeout(50);
    assert.equal(await number(), expected);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 600 });
    await page.evaluate(() => trial.open());
    await dialog.waitFor();
  }
  await page.evaluate(value => trial.release(value), answer);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await number(), expected);
  assert.deepEqual(await page.evaluate(() => trial.opened), []);
  if (name === 'people') {
    await page.waitForFunction(() => trial.checks.length === 1);
    assert.ok(await page.evaluate(() => trial.checks[0] === trial.sends[0].operation_id));
    assert.equal(await dialog.locator('.people-link-address').count(), 0);
    if (answer === 'ok') await dialog.getByText(/the link is unavailable/u).waitFor();
  } else {
    if (gesture === 'Cancel') assert.ok(await form.evaluate(node => node.open && node.isConnected));
    await primary.click();
  }
  if (answer === 'lost') {
    await dialog.getByText(/Lost reply|Not sure it went through/iu).first().waitFor();
    await primary.click();
    await page.waitForFunction(() => trial.sends.length === 2);
    const sent = await page.evaluate(() => trial.sends);
    assert.deepEqual(sent[1], sent[0], 'same command and operation after an unknown result');
  }
  if (answer === 'refused') await dialog.getByText(/Refused this change/u).first().waitFor();
  else if (name !== 'people') await page.waitForFunction(() => trial.opened.length === 1);
  assert.equal(await number(), expected + Number(answer === 'lost') + Number(name === 'upload' && answer === 'ok'));
}

let failed = 0;
try {
  for (const name of ['people', 'link', 'add', 'correct', 'page', 'wiki', 'upload', 'tell']) {
    if (filter && !filter.split(',').includes(name)) continue;
    for (const gesture of ['Cancel', 'Escape']) for (const answer of ['ok', 'refused', 'lost']) {
      if (['upload', 'tell'].includes(name) && answer !== 'ok') continue;
      const page = await browser.newPage({ viewport: { width: 1040, height: 840 }, reducedMotion: 'reduce' });
      page.setDefaultTimeout(3500);
      const errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      try {
        await exercise(page, name, gesture, answer);
        assert.deepEqual(errors, []);
        console.log('PASS', engine, name, gesture, answer);
      } catch (error) {
        console.error('FAIL', engine, name, gesture, answer, error, errors);
        await page.screenshot({ path: join(out, [name, gesture, answer, 'failure.png'].join('-')) }).catch(() => {});
        failed++;
      } finally { await page.close(); }
    }
  }
} finally { await browser.close(); }
assert.equal(failed, 0);
