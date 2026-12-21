// Real keys and writes against a disposable Notebook. Run the same opening
// on the release with --control for paired frames and a missing-editor probe.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { applyAct, cardText, deckBody, parseDeck } from '../web/deck.mjs';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_BROWSER ?? 'chromium';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const dir = process.argv[2], release = process.argv.includes('--control');
await mkdir(dir, {recursive: true});
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--images', '--media']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], pageErrors = [];
let browser, page, key;
try {
  const facts = await control({method: 'ready'});
  browser = await browserType.launch(engine === 'chromium' ? {executablePath: process.env.AIM_CHROME} : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const kind of ['page', 'note']) {
    key = [engine, width, look, kind].join('-');
    if (!new RegExp(process.env.AIM_FILTER ?? '').test(key)) continue;
    console.log(key);
    const item = 'harbor-' + key, title = kind === 'page' ? 'Harbor walk' : 'Tide notes';
    const body = '## Morning walk\n\nBring **water** and comfortable shoes.\n\n## Meeting point\n\nWait by the *east* gate.';
    const created = await control({...(kind === 'page' ? {method: 'outcome_reference'} : {method: 'agent_page', topic_id: 't1'}),
      item_id: item, operation_id: item, title, body});
    assert.equal(created.status, 'committed', JSON.stringify(created));
    const current = () => control({method: 'agent_view', actor: facts.actor, name: 'memory_current', args: {item_id: item}});
    const saved = async expected => {
      for (let n = 0; n < 80; n++) {
        const source = await current();
        if (source.body === expected) return source.source_ref.revision;
        await delay(100);
      }
      assert.equal((await current()).body, expected);
    };
    const context = await browser.newContext({viewport: {width, height: width === 390 ? 844 : 900},
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce', isMobile: width === 390, hasTouch: width === 390});
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => pageErrors.push(e.message));
    // WebKit reports aborting a view mid-navigation as an access-control
    // error. Finish the fixture's reads before reload or closing the tab.
    const pending = new Set();
    let requests = 0;
    page.on('request', request => {
      if (['/api/view', '/api/command', '/api/bootstrap'].includes(new URL(request.url()).pathname)) {
        pending.add(request);
        requests++;
      }
    });
    for (const event of ['requestfinished', 'requestfailed']) page.on(event, request => pending.delete(request));
    const drain = async () => {
      await page.locator('body[data-ready=true]').waitFor();
      for (let i = 0; i < 120; i++) {
        const count = requests;
        await delay(80);
        if (!pending.size && requests === count) return;
      }
      throw Error('Notebook requests did not settle');
    };
    const shot = async name => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({path: dir + '/' + key + '-' + name + '.png', animations: 'disabled'});
    };
    const press = target => width === 390 ? target.tap() : target.click();
    await page.goto(facts.origin + '/?cards=' + item + '&view=text');
    const host = page.locator('#deck-page'), text = host.locator('.notebook-text');
    const value = field => field.evaluate(el => el.value);
    const checkTable = async field => {
      const counts = await field.evaluate(el => {
        const original = el.value;
        try {
          el.value = '| Station | Time |\n| --- | --- |\n| Harbor | Nine |';
          return [el.querySelectorAll('.md-table').length, el.querySelectorAll('.edit-grid').length];
        } finally {
          el.value = original;
        }
      });
      assert.deepEqual(counts, [1, 1]);
    };
    const select = (field, word) => field.evaluate((el, word) => {
      const start = el.value.indexOf(word);
      if (start < 0) throw Error(el.value + ' lacks ' + word);
      el.setSelectionRange(start, start + word.length);
    }, word);
    const view = name => host.locator('.notebook-views').getByRole('button', {name, exact: true}).click();
    const openCard = async () => {
      await host.locator('.deck-card .deck-title').first().click();
      const field = host.locator('.deck-editor');
      await field.waitFor();
      return field;
    };
    await page.waitForFunction(body => document.querySelector('#deck-page .notebook-text')?.value === body, body);
    const bar = host.locator('.notebook-editor-bar:visible');
    const checkBar = async () => {
      assert.equal(await host.getByRole('button', {name: 'Done', exact: true}).count(), 1);
      assert.deepEqual(await bar.evaluate(el => [...el.querySelectorAll('button')].filter(button => {
        const r = button.getBoundingClientRect();
        return r.width && (r.left < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1);
      }).map(button => button.getAttribute('aria-label') || button.textContent)), []);
    };
    await press(text);
    if (!release) await checkBar();
    await shot('text');
    const rendered = await text.evaluate(el => el.isContentEditable);
    if (release) {
      await view('Cards');
      const card = await openCard();
      await shot('card');
      results.push({key, rendered, card: await card.evaluate(el => el.isContentEditable)});
      await drain();
      await context.close();
      continue;
    }
    assert.ok(rendered, 'Notebook Text needs a rendered editor');
    await checkTable(text);
    assert.equal(await text.locator('strong').first().innerText(), 'water');
    await select(text, 'Bring');
    await press(bar.getByRole('button', {name: 'Checklist', exact: true}));
    assert.equal(await value(text), body.replace('Bring', '- [ ] Bring'));
    await press(text.getByRole('checkbox'));
    assert.equal(await value(text), body.replace('Bring', '- [x] Bring'));
    await page.keyboard.press('Escape');
    assert.equal(await value(text), body);
    await press(text);
    await select(text, 'shoes');
    await press(bar.getByRole('button', {name: 'Link', exact: true}));
    const address = bar.getByRole('textbox', {name: 'Link address'});
    await address.fill('https://example.org/walk');
    await address.press('Enter');
    assert.equal(await value(text), body.replace('shoes', '[shoes](https://example.org/walk)'));
    await page.keyboard.press('Escape');
    assert.equal(await value(text), body);
    await press(text);
    await select(text, 'comfortable');
    await page.keyboard.type('walking');
    assert.equal(await value(text), body.replace('comfortable', 'walking'));
    const paste = (plain, image = false) => text.evaluate((el, {plain, image}) => {
      const event = new Event('paste', {bubbles: true, cancelable: true});
      Object.defineProperty(event, 'clipboardData', {value: {
        getData: type => type === 'text/plain' ? plain : '',
        files: image ? [new File([], plain, {type: 'image/png'})] : []
      }});
      return !el.dispatchEvent(event);
    }, {plain, image});
    await select(text, 'shoes');
    assert.ok(await paste('boots\r\nand socks\rtoo'));
    assert.equal(await value(text), body.replace('comfortable shoes', 'walking boots\nand socks\ntoo'));
    await page.keyboard.press('Meta+z');
    assert.equal(await value(text), body.replace('comfortable', 'walking'));
    await page.keyboard.press('Meta+z');
    assert.equal(await value(text), body);
    await page.keyboard.press('Meta+Shift+z');
    assert.equal(await value(text), body.replace('comfortable', 'walking'));
    await page.keyboard.press('Escape');
    assert.equal(await value(text), body);
    assert.equal((await current()).body, body);
    await text.click();
    await select(text, 'Bring');
    await page.keyboard.insertText('Leave');
    await saved(body.replace('Bring', 'Leave'));
    await host.locator('.notebook-editor-actions:visible [data-act=cancel]').click();
    await saved(body);
    await text.click();
    await select(text, 'comfortable');
    await press(bar.getByRole('button', {name: 'Bold', exact: true}));
    const bold = body.replace('comfortable', '**comfortable**');
    assert.equal(await value(text), bold);
    await page.keyboard.press('Meta+Enter');
    await saved(bold);
    await view('Cards');
    const card = await openCard();
    assert.ok(await card.evaluate(el => el.isContentEditable));
    await checkTable(card);
    assert.deepEqual(await card.locator('strong').allInnerTexts(), ['water', 'comfortable']);
    await checkBar();
    await shot('card');
    await select(card, 'Bring');
    await page.keyboard.insertText('Pack');
    await bar.getByRole('button', {name: 'Undo', exact: true}).click();
    assert.match(await value(card), /Bring/);
    await bar.getByRole('button', {name: 'Redo', exact: true}).click();
    assert.match(await value(card), /Pack/);
    await saved(bold.replace('Bring', 'Pack'));
    await page.keyboard.press('Escape');
    await card.waitFor({state: 'hidden'});
    await saved(bold);
    await openCard();
    await select(card, 'Bring');
    await page.keyboard.insertText('Pack');
    await bar.getByRole('button', {name: 'Done', exact: true}).click();
    const edited = bold.replace('Bring', 'Pack');
    const revision = await saved(edited);
    await view('Text');
    assert.equal(await value(text), edited);
    // A refused file still owns the paste. Its filename must never become writing.
    await press(text);
    await select(text, 'Pack');
    assert.ok(await paste('empty.png', true));
    await host.getByText(/empty\.png was not added/).waitFor();
    assert.equal(await value(text), edited);
    await drain();
    await page.reload();
    await page.waitForFunction(body => document.querySelector('#deck-page .notebook-text')?.value === body, edited);
    await text.click();
    await select(text, 'Pack');
    // Hold just the first local save while a second writer commits.
    let resume;
    const held = new Promise(resolve => { resume = resolve; });
    let ready;
    const started = new Promise(resolve => { ready = resolve; });
    await page.route('**/api/command', async route => {
      if (route.request().postData()?.includes('memory.revise')) { ready(); await held; }
      await route.continue();
    });
    await page.keyboard.insertText('Carry');
    await Promise.race([started, delay(6000).then(() => {throw Error('No local revision reached the transport');})]);
    const remote = edited.replace('Pack', 'Take');
    const other = await control({method: 'memory_revise', operation_id: item + '-remote',
      item_id: item, title, body: remote, expected_revision: revision});
    resume();
    assert.equal(other.status, 'committed', JSON.stringify(other));
    const panel = host.locator('.notebook-conflict');
    await panel.waitFor();
    assert.equal(await value(text), edited.replace('Pack', 'Carry'));
    assert.equal((await current()).body, remote);
    await shot('conflict');
    const useSaved = kind === 'page';
    const expected = useSaved ? remote : edited.replace('Pack', 'Carry');
    await press(panel.getByRole('button', {name: useSaved ? 'Use saved version' : 'Save my version'}));
    await panel.waitFor({state: 'hidden'});
    assert.equal(await value(text), expected);
    const recovered = await saved(expected);
    assert.equal(recovered, revision + (useSaved ? 1 : 2));
    await drain();
    await page.reload();
    await page.waitForFunction(body => document.querySelector('#deck-page .notebook-text')?.value === body, expected);
    assert.equal((await current()).body, expected);
    await drain();
    // Another writer assigns a first link and tint after autosave. The
    // field stays open until the browser has read the newer body from Core.
    const updateDetails = async (raw, at, color) => {
      const deck = parseDeck(raw);
      const act = {kind: 'details', near: 0, text: cardText(deck.cards[0]), id: 'c-' + '1'.repeat(32), color};
      const changed = deckBody(applyAct(deck, act).deck);
      const refreshed = page.waitForResponse(async response => {
        if (!response.request().postData()?.includes('memory_current')) return false;
        const data = await response.text();
        return data.includes(act.id) && data.includes(color);
      });
      const receipt = await control({method: 'memory_revise', operation_id: item + '-' + color,
        item_id: item, title, body: changed, expected_revision: at});
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await refreshed;
      await drain();
      return changed;
    };
    await press(text);
    await select(text, 'water');
    await page.keyboard.type('tea');
    const withTea = expected.replace('water', 'tea');
    const editedAt = await saved(withTea);
    const first = await updateDetails(withTea, editedAt, 'blue');
    await page.keyboard.press('Meta+z');
    const undone = first.replace('tea', 'water');
    const undoneAt = await saved(undone);
    assert.equal(undoneAt, editedAt + 2);
    const second = await updateDetails(undone, undoneAt, 'rose');
    await page.keyboard.press('Meta+Shift+z');
    assert.equal(await saved(second.replace('water', 'tea')), undoneAt + 2);
    await page.keyboard.press('Escape');
    const cancelledAt = await saved(second);
    assert.equal(cancelledAt, undoneAt + 3);
    assert.equal(await value(text), expected);
    await drain();
    results.push({key, revision, recovered, useSaved, editedAt, undoneAt, cancelledAt});
    await context.close();
  }
  assert.deepEqual(pageErrors, []);
  assert.ok(results.length);
  if (release) assert.ok(results.every(row => row.rendered && row.card), 'Notebook Text and Cards need rendered editors');
} catch (error) {
  console.error(key, pageErrors);
  await page?.screenshot({path: dir + '/' + key + '-failed.png'}).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(dir + '/' + engine + '.json', JSON.stringify({results, pageErrors, errors: errors()}, null, 2));
}
