// Run from the checkout under test with AIM_PLAYWRIGHT_CORE and AIM_CHROME.
// The control uses this same driver with --before.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2], before = process.argv.includes('--before');
await mkdir(output, {recursive: true});
const hint = 'Paste an image, a link or text to add it here.';

async function keyboardPaste(page, text, target) {
  await page.evaluate(() => {
    const source = document.createElement('textarea');
    source.id = 'paste-source-1466';
    source.style.position = 'fixed';
    document.body.append(source);
    window.pasteTrusted = false;
    document.addEventListener('paste', event => { window.pasteTrusted = event.isTrusted; }, {capture: true, once: true});
  });
  const source = page.locator('#paste-source-1466');
  if (text === null) {
    await source.evaluate(el => {
      el.style.inset = '10px auto auto 10px';
      el.style.zIndex = '100000';
      el.onclick = () => {
        const canvas = document.createElement('canvas');
        canvas.getContext('2d').fillRect(0, 0, 40, 40);
        const image = new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        window.copiedImage = navigator.clipboard.write([new ClipboardItem({'image/png': image})]);
      };
    });
    await source.click();
    await page.evaluate(() => window.copiedImage);
  } else {
    await source.fill(text);
    await source.press('ControlOrMeta+a');
    await source.press('ControlOrMeta+c');
  }
  await source.blur();
  await source.evaluate(el => el.remove());
  // Choose the destination after copying. Removing the source can otherwise
  // leave the browser selection inside the docked editor.
  if (target) await target.click();
  await page.keyboard.press('ControlOrMeta+v');
  assert.equal(await page.evaluate(() => window.pasteTrusted), true, 'the browser delivered a trusted paste');
}

async function paste(target, text, count = 0) {
  return target.evaluate(async (el, {text, count}) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    data.setData('text/html', '<b>HTML fallback</b>');
    for (let i = 0; i < count; ++i) {
      const canvas = document.createElement('canvas');
      canvas.width = 100; canvas.height = 80;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = i ? '#436c70' : '#ad6b3a';
      ctx.fillRect(0, 0, 100, 80);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      data.items.add(new File([blob], i ? 'Harbor.png' : 'Sunset.png', {type: 'image/png'}));
    }
    // WebKit does not expose the supplied DataTransfer on a constructed ClipboardEvent.
    const event = new Event('paste', {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'clipboardData', {value: data});
    return !el.dispatchEvent(event);
  }, {text, count});
}

for (const engine of ['chromium', 'webkit']) {
  if (process.env.AIM_ENGINE && engine !== process.env.AIM_ENGINE) continue;
  const browser = await engines[engine].launch(engine === 'chromium' ? {executablePath: process.env.AIM_CHROME} : {});
  try {
    for (const width of [1280, 390]) for (const look of ['paper', 'black']) {
      const key = [engine, width, look].join('-'), phone = width === 390;
      if (!new RegExp(process.env.CASES || '.').test(key)) continue;
      // Restored links belong to the workspace. Give each case its own
      // workspace so earlier runs cannot fill the phone's eight tile slots.
      const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live', '--other-person']);
      const {control, exit, errors} = fixtureControl(child);
      try {
        const {origin} = await control({method: 'ready'});
        const topic = 'paste-' + key, url = 'https://example.org/' + key;
        const [made] = await control({method: 'navigation_topics', topics: [{id: topic, title: 'Trip planning'}]});
        assert.equal(made.status, 'committed');
        const context = await browser.newContext({viewport: {width, height: phone ? 844 : 920}, reducedMotion: 'reduce',
          isMobile: phone, hasTouch: phone, colorScheme: look === 'paper' ? 'light' : 'dark'});
        const page = await context.newPage(), problems = [], requests = [];
        page.setDefaultTimeout(8000);
        const shot = stage => page.screenshot({path: join(output, key + '-' + stage + '.png')});
        const press = loc => phone ? loc.tap() : loc.click();
        const body = page.locator('body');
        const home = page.locator('.topic-knowledge-home');
        const files = home.locator('.knowledge-resources [data-rail-image]');
        const linkFor = value => home.locator('a[data-outcome-link="' + value + '"]');
        const links = linkFor(url), second = linkFor(url + '/second');
        const title = page.getByRole('textbox', {name: 'Page title', exact: true});
        const notice = words => page.locator('.release-toast').filter({has: page.getByText(words, {exact: true})});
        const undo = async words => {
          const toast = notice(words);
          await press(toast.getByRole('button', {name: 'Undo', exact: true}));
          await toast.waitFor({state: 'hidden'});
        };
        const calls = kind => requests.filter(r => r.kind === kind);
        let refuse = '';
        try {
          await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
          page.on('pageerror', e => problems.push(e.message));
          await page.route('**/*', async route => {
            const req = route.request(), location = new URL(req.url());
            if (location.origin !== origin) return route.abort();
            if (location.pathname === '/api/command') {
              const r = req.postDataJSON();
              requests.push(r);
              if (r.kind === refuse) {
                refuse = '';
                return route.fulfill({json: {instance_id: r.instance_id, operation_id: r.operation_id, kind: r.kind,
                  status: 'rejected', recorded: true, error: {code: 'INVALID_ARGUMENT', message: 'Refused ' + r.kind}}});
              }
            }
            return route.continue();
          });
          // Seed the same existing preview on both builds before opening the shelf.
          const preview = 'https://example.invalid/preview/' + key;
          const posted = await control({method: 'agent_message', topic_id: topic, operation_id: topic + '-preview',
            sender: 'person', source: 'topic', body: '[Existing preview](' + preview + ')'});
          assert.equal(posted.status, 'committed');
          await page.goto(origin + '/?topic=' + topic);
          await page.locator('body[data-ready=true]').waitFor();
          assert.equal(await paste(body, 'outside Knowledge'), false);
          await press(page.getByRole('tab', {name: /^Knowledge/}));
          await home.getByRole('button', {name: 'Add to notes, files and links'}).waitFor();
          await home.getByRole('link', {name: 'Existing preview'}).waitFor();
          if (!before) await home.getByText(hint, {exact: true}).waitFor();
          if (before) {
            assert.equal(await paste(body, url), false);
            assert.equal(await paste(body, url + '/second'), false);
            assert.equal(await links.count() + await second.count(), 0);
            assert.equal(calls('workspace.link_set').length, 0);
            assert.equal(await home.getByText(hint, {exact: true}).count(), 0);
            await shot('before');
            console.log(key, 'control paste left alone');
            continue;
          }
          assert.equal(await paste(body, url, 2), true, 'image paste handled');
          await home.getByText(hint, {exact: true}).waitFor();
          await notice('Added to Files').waitFor();
          await files.nth(1).waitFor();
          assert.equal(calls('workspace.link_set').length, 0);
          assert.equal(calls('message.post').length, 1);
          assert.equal(calls('message.post')[0].args.attachments.length, 2);
          await shot('files');
          await undo('Added to Files');
          await files.first().waitFor({state: 'detached'});
          assert.equal(calls('message.unsend').length, 1);
          await keyboardPaste(page, null);
          await notice('Added to Files').waitFor();
          await files.first().waitFor();
          assert.equal(await files.count(), 1);
          await undo('Added to Files');
          await files.first().waitFor({state: 'detached'});
          assert.deepEqual(calls('message.post').map(r => r.args.attachments.length), [2, 1]);
          assert.equal(calls('message.unsend').length, 2);
          await keyboardPaste(page, '  ' + url + '\n');
          await notice('Added to Links').waitFor();
          await links.waitFor();
          assert.equal(await links.getAttribute('aria-label'), 'example.org');
          await shot('links');
          // Each notice must undo its own paste, even when two are visible.
          assert.equal(await paste(body, url + '/second'), true);
          await second.waitFor();
          const later = notice('Added to Links').nth(1);
          await later.waitFor();
          await shot('successive');
          await press(later.getByRole('button', {name: 'Undo', exact: true}));
          await second.waitFor({state: 'detached'});
          await links.waitFor();
          await shot('undo-second');
          await undo('Added to Links');
          await links.waitFor({state: 'detached'});
          const [saved, addedSecond, removedSecond, removed] = calls('workspace.link_set');
          assert.equal(addedSecond.args.url, url + '/second');
          assert.equal(removedSecond.args.url, addedSecond.args.url);
          assert.equal(removedSecond.args.removed, true);
          assert.equal(removedSecond.expected.link_revision, addedSecond.expected.link_revision + 1);
          assert.equal(removed.args.url, url);
          assert.equal(saved.args.url, url);
          assert.equal(removed.args.removed, true);
          assert.equal(removed.expected.link_revision, saved.expected.link_revision + 1);
          assert.equal(await paste(body, url), true);
          await links.waitFor();
          assert.equal(await paste(body, url), true);
          const duplicate = notice('Already in Links');
          await duplicate.waitFor();
          const earlierNotice = await duplicate.elementHandle();
          assert.equal(await duplicate.getByRole('button').count(), 0);
          assert.equal(calls('workspace.link_set').length, 5);
          await undo('Added to Links');
          await links.waitFor({state: 'detached'});
          assert.deepEqual(calls('workspace.link_set').map(r => r.expected.link_revision), [0, 0, 1, 1, 2, 3]);
          const search = home.getByRole('textbox', {name: 'Search facts and pages'}).or(home.getByRole('searchbox'));
          await keyboardPaste(page, url, search);
          assert.equal(await search.inputValue(), url);
          await search.fill('');
          assert.equal(await paste(search, url), false);
          assert.equal(await paste(body, url), false);
          await search.blur();
          for (const selector of ['textarea', 'select', 'div[contenteditable]', 'dialog']) {
            await page.evaluate(selector => {
              const el = document.createElement(selector.split('[')[0]);
              el.id = 'paste-guard';
              if (selector.includes('contenteditable')) el.contentEditable = 'true';
              document.body.append(el);
              if (selector === 'dialog') el.showModal();
            }, selector);
            const protectedField = page.locator('#paste-guard');
            assert.equal(await paste(protectedField, url), false);
            if (selector === 'dialog') assert.equal(await paste(body, url), false);
            await protectedField.evaluate(el => el.remove());
          }
          for (const text of ['Check https://example.com today', '\n  ' + 'A quick guide to the neighborhood gardens and the places we want to visit' + '\n\nBring a map.']) {
            await keyboardPaste(page, text);
            await notice('New page').waitFor();
            await title.waitFor();
            assert.ok(await title.evaluate(el => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length));
            assert.equal(await title.inputValue(), text.trim().split('\n')[0].slice(0, 60));
            const made = calls('memory.create').at(-1);
            assert.equal(made.args.body, text);
            assert.deepEqual(made.target.owner_scope, {kind: 'topic', id: topic});
            assert.equal(await paste(title, url), false);
            const row = home.locator('[data-page-id="' + made.target.item_id + '"]');
            await row.waitFor({state: 'attached'});
            await shot(text.startsWith('Check') ? 'page' : 'long-title');
            const fit = await title.evaluate(el => {
              const head = el.closest('.notebook-sheet-head');
              return {length: el.value.length, field: el.clientWidth, text: el.scrollWidth,
                head: head.clientWidth, overflow: head.scrollWidth - head.clientWidth};
            });
            console.log(key, 'rename', fit);
            assert.equal(fit.overflow, 0);
            if (!phone) {
              assert.ok(fit.field >= fit.head - 32, 'the docked title editor has a full row');
              assert.ok(fit.text <= fit.field + (fit.length === 60 ? 28 : 0), 'the pasted title fits or nearly fits');
              if (fit.length === 60) {
                await page.locator('dialog.notebook-docked .notebook-sheet-close').click();
                await page.locator('#notebook-sheet-dialog').waitFor({state: 'hidden'});
              } else {
                await title.press('Enter');
                await page.locator('dialog.notebook-docked[open]').waitFor();
                await keyboardPaste(page, url, home.getByText(hint, {exact: true}));
                await links.waitFor();
                await undo('Added to Links');
                await links.waitFor({state: 'detached'});
                await page.locator('dialog.notebook-docked[open]').waitFor();
              }
            }
            await undo('New page');
            await title.waitFor({state: 'hidden'});
            await row.waitFor({state: 'detached'});
            assert.equal(calls('memory.delete').at(-1).target.item_id, made.target.item_id);
          }
          assert.equal(calls('memory.create').length, 2);
          const writes = phone ? 6 : 8;
          assert.equal(calls('workspace.link_set').length, writes);
          await home.getByRole('link', {name: 'Existing preview'}).waitFor();
          await keyboardPaste(page, preview, home.getByText(hint, {exact: true}));
          // Hover can keep the earlier duplicate notice on screen.
          // Require a fresh notice with no Undo for this preview.
          await page.waitForFunction(earlier => [...document.querySelectorAll('.release-toast')].some(el =>
            el !== earlier && el.innerText === 'Already in Links' && !el.querySelector('button')), earlierNotice);
          assert.equal(calls('workspace.link_set').length, writes);
          // Remove uses the live menu's batch command and its own inverse.
          const menuURL = url + '/menu', menuLink = linkFor(menuURL);
          assert.equal(await paste(body, menuURL), true);
          await menuLink.waitFor();
          await menuLink.click({button: 'right'});
          await press(page.getByRole('menuitem', {name: 'Remove', exact: true}));
          await menuLink.waitFor({state: 'detached'});
          const [removal] = calls('workspace.link_batch_remove');
          assert.deepEqual(removal.args.targets, [{url: menuURL, revision: 1}]);
          await undo('Removed 1 link.');
          await menuLink.waitFor();
          assert.equal(calls('workspace.link_batch_undo').at(-1).target.operation_id, removal.operation_id);
          await shot('restored');
          console.log(key, 'successive URLs, both targeted Undos, pasted link Remove and menu Undo passed');
          for (const [kind, text, images] of [['media.begin', '', 1], ['workspace.link_set', url, 0], ['memory.create', 'Try a new page', 0]]) {
            refuse = kind;
            assert.equal(await paste(body, text, images), true);
            await page.locator('.release-toast[data-tone=trouble]').filter({hasText: 'Refused ' + kind}).waitFor();
            if (images) {
              await keyboardPaste(page, null);
              await files.first().waitFor();
              await undo('Added to Files');
              await files.first().waitFor({state: 'detached'});
            }
          }
          assert.equal(await files.count(), 0);
          assert.equal(await links.count(), 0);
          assert.equal(await title.count(), 0);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          const archived = await control({method: 'topic_state', topic_id: topic, operation_id: topic + '-archive', args: {archived: true}});
          assert.equal(archived.status, 'committed');
          await home.getByText(hint, {exact: true}).waitFor({state: 'hidden'});
          await home.waitFor();
          assert.equal(await paste(body, url), false);
          assert.equal(calls('workspace.link_set').length, writes + 2);
          assert.deepEqual(problems, []);
          console.log(key, 'image and upload recovery, URL and preview, search, Page title, Undo, field and archive guards, three refusals passed');
        } catch (error) {
          console.error(key, problems, requests.map(r => r.kind), await page.locator('.release-toast').allTextContents());
          await shot('failure');
          throw error;
        } finally { await context.close(); }
      } finally {
        child.stdin.end();
        assert.deepEqual(await exit, {code: 0, signal: null}, errors());
      }
    }
  } finally { await browser.close(); }
}
