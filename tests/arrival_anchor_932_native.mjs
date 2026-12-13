import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME && process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
let browser;

const addedWords = 'The next train is using the side track. ' + Array.from({ length: 16 }, (_, index) =>
  'Arrival line ' + (index + 1) + ' confirms the supplies are ready.').join('\n\n');

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const commit = async request => {
    const receipt = await control(request);
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });

  for (const [name, width, reducedMotion] of [
    ['cover-rest', 1280, 'reduce'], ['cover-ask', 1280, 'no-preference'],
    ['cover-ask-phone', 390, 'reduce'], ['cover-keyboard', 1280, 'reduce'], ['cover-selection', 1280, 'reduce'], ['inline', 1280, 'reduce'],
    ['inline-refresh', 1280, 'reduce'],
    ['reply', 1280, 'reduce'], ['window', 1280, 'reduce'], ['window-arrival', 1280, 'reduce'],
    ['for-you', 1280, 'reduce'], ['for-you-phone', 390, 'reduce'],
  ]) {
    if (only && only !== name) continue;
    const topic = 'arrival-anchor-932-' + name, phone = width === 390, forYou = name.startsWith('for-you');
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station transfer' }] });
    const post = async (key, body, parent = null) => {
      const result = await commit({
        method: 'agent_message', operation_id: topic + '-' + key, topic_id: topic, source: 'topic',
        join: true, body, sender: agent, addressees: [actor], intent: 'tell',
        ...(parent ? { reply_to: parent, reply_without_quote: 'Answer the fixture request.' }
          : { divergence_reason: 'Separate stations in this fixture.' }),
      });
      return result.message_id;
    };
    const seed = async (key, title) => {
      const id = await post(key, title);
      const reply = await post(key + '-reply', 'The transfer has its own schedule.', id);
      await commit({ method: 'stack_act', kind: 'stack.birth', operation_id: topic + '-' + key + '-birth',
        sender: agent, message_id: id, args: { reply_id: reply, nature: 'Build',
          done_when: 'The transfer is recorded.', stands: 'Keep the platform clear.' } });
      await commit({ method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-' + key + '-cover',
        sender: agent, message_id: id, args: { stands: 'Keep the platform clear.' } });
      return { id, reply };
    };
    const stations = forYou ? [] : [await seed('one', 'Morning transfer'), await seed('two', 'Afternoon transfer'),
      await seed('three', 'Evening transfer')];
    const ask = async (key, body) => {
      const options = ['Use this route', 'Use another route'];
      const result = await commit({ method: 'agent_message', operation_id: topic + '-' + key,
        topic_id: topic, join: true, body, sender: agent, whole_topic: true,
        post_args: { divergence_reason: 'Separate station in this fixture.', intent: 'ask', addressees: [actor],
          ask_wait: { root_id: null, cover_revision: 0,
            questions: [{ actor_id: actor, text: body, options, default: options[0], reason: null }] } } });
      return result.message_id;
    };
    const waits = [];
    if (forYou) {
      for (let index = 0; index < 6; index++)
        waits.push(await ask('wait-' + index, 'Do the supplies reach this station on time?'));
    }
    const floating = name.startsWith('window');
    const laterReply = floating
      ? await post('window-middle', 'Read this later reply before signing.', stations[1].id) : null;
    const lastReply = laterReply
      ? await post('window-end', 'The last note has the dispatch time.', stations[1].id) : null;

    const context = await browser.newContext({ viewport: { width, height: 860 }, hasTouch: phone,
      isMobile: phone, deviceScaleFactor: 1, reducedMotion });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const run = { name, width, reducedMotion, errors: [] };
    report.cases.push(run);
    page.on('pageerror', error => run.errors.push(error.message));
    await page.goto(origin + '/?topic=' + (forYou && !phone ? 't1' : topic));
    await page.locator('body[data-ready=true]').waitFor();
    const area = id => page.locator(`#messages .reply-stack[data-stack="${id}"]`);
    const ids = stations.map(station => station.id);
    for (const id of ids) await area(id).locator('.cover-ask-field:enabled').waitFor();
    const sorted = await page.evaluate(ids => [...document.querySelectorAll('#messages > .reply-stack')]
      .map(node => node.dataset.stack).filter(id => ids.includes(id)), ids);
    const [above, target] = sorted;
    const keyboard = name === 'cover-keyboard', passage = name === 'cover-selection';
    const rest = keyboard || passage || name === 'cover-rest';
    let field = area(target).locator(rest ? ':scope > .dossier-cover' : ':scope > .dossier-cover .cover-ask-field:enabled');
    let parent = above;

    let panel;
    if (forYou) {
      panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
      if (phone) await page.locator('.for-you-chip[aria-haspopup=dialog]').tap();
      else await panel.locator('.floating-window-title').click();
      const row = panel.locator(`[data-dossier="${waits[4]}"]`);
      await row.getByRole('button', { name: 'Reply…', exact: true }).click();
      field = row.getByRole('textbox', { name: 'Reply', exact: true });
      await field.waitFor().catch(async error => {
        throw Error(await row.innerText(), { cause: error });
      });
    } else if (name.startsWith('inline')) {
      field = page.locator('#inline-writing-body');
    } else if (name === 'reply') {
      const reply = stations.find(station => station.id === target).reply;
      const card = area(target).locator(`.message-card[data-id="${reply}"]`);
      await card.locator(':scope > .message-preview').click();
      field = card.getByRole('textbox', { name: 'Reply', exact: true });
    } else if (floating) {
      const root = stations[1].id;
      await area(root).getByRole('button', { name: 'Pop out cover', exact: true }).press('Enter');
      panel = page.locator(`.message-window[data-window-cover="${root}"]`);
      const card = panel.locator(`.message-card[data-id="${lastReply}"]`);
      await card.locator(':scope > .message-preview').click();
      field = card.getByRole('textbox', { name: 'Reply', exact: true });
      parent = laterReply;
    }

    const portSelector = forYou ? '.for-you-sheet-body, .floating-window-body' : floating ? '.message-window-body' : null;
    if (rest) {
      await field.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 480, behavior: 'instant' }));
      if (keyboard) {
        await field.getByRole('button', { name: 'Pop out cover', exact: true }).focus();
        await page.keyboard.press('Shift+Tab');
        assert.ok(await field.evaluate(node => node.contains(document.activeElement) &&
          document.activeElement.matches(':focus-visible')));
      } else {
        const point = await field.boundingBox();
        await page.mouse.move(point.x + 80, point.y + 80);
        await page.waitForTimeout(620);
      }
      if (passage) await field.locator('.cover-stands').evaluate(words => {
        const range = document.createRange();
        range.selectNodeContents(words);
        document.getSelection().removeAllRanges();
        document.getSelection().addRange(range);
        window.arrivalPassageTop = () => range.getBoundingClientRect().top;
      });
    } else {
      const draft = 'I am still writing the question.\nThe next line stays here.';
      await field.fill(draft);
      if (name === 'inline-refresh') {
        await page.locator('#inline-save-state[data-save="saved"]').waitFor();
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
        await page.waitForFunction(words => document.querySelector('#inline-writing-body')?.value === words, draft);
        await field.focus();
      }
      await field.evaluate((node, selector) => {
        const box = node.getBoundingClientRect();
        if (selector) {
          const port = node.closest(selector);
          port.scrollTop += box.top - port.getBoundingClientRect().top - 100;
        } else window.scrollBy({ top: box.top - 480, behavior: 'instant' });
        node.setSelectionRange(44, 49);
      }, portSelector);
    }
    const ime = name === 'for-you' ? await context.newCDPSession(page) : null;
    if (ime) {
      await field.evaluate(node => {
        window.arrivalComposition = [];
        for (const event of ['compositionstart', 'compositionend', 'blur'])
          node.addEventListener(event, () => window.arrivalComposition.push(event));
      });
      await ime.send('Input.imeSetComposition', { text: '出荷', selectionStart: 1, selectionEnd: 2 });
      assert.deepEqual(await page.evaluate(() => window.arrivalComposition), ['compositionstart']);
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    const measure = () => field.evaluate((node, selector) => {
      const bounds = node.getBoundingClientRect(), port = selector && node.closest(selector);
      return { top: window.arrivalPassageTop?.() ?? bounds.top, bottom: bounds.bottom, page: window.scrollY, port: port?.scrollTop ?? null,
        focus: document.activeElement === node, selection: [node.selectionStart, node.selectionEnd],
        fieldScroll: node.scrollTop, text: node.value ?? null, pill: document.querySelector('.new-above:not([hidden])')?.textContent ?? null };
    }, portSelector);
    run.before = await measure();
    assert.ok(run.before.top >= 0 && run.before.top < 860, JSON.stringify(run.before));
    if (!rest) assert.equal(run.before.focus, true);
    let caret;
    if (name === 'inline-refresh') {
      caret = () => field.evaluate(async node => (await import('/notebook-caret.mjs')).caretRect(node)?.top);
      run.beforeCaret = await caret();
      assert.ok(Number.isFinite(run.beforeCaret));
    }
    await field.evaluate(node => {
      const frames = [], read = () => {
        // Sample the painted frame after ResizeObserver has delivered layout.
        window.arrivalAnchorSample = setTimeout(() => {
          frames.push({ top: window.arrivalPassageTop?.() ?? node.getBoundingClientRect().top,
            page: window.scrollY, fieldScroll: node.scrollTop });
        }, 0);
        window.arrivalAnchorFrame = requestAnimationFrame(read);
      };
      window.arrivalAnchorFrames = frames;
      window.arrivalAnchorFrame = requestAnimationFrame(read);
    });

    if (name === 'window') {
      const messages = await control({ method: 'agent_view', actor, name: 'topic_messages',
        args: { topic_id: topic, direction: 'before', limit: 20 } });
      const earlier = messages.items.find(message => message.id === laterReply);
      await commit({ method: 'agent_edit', operation_id: topic + '-growth',
        sender: agent, message_id: laterReply, body: earlier.body + '\n\n' + addedWords });
    }
    const arrival = forYou
      ? await ask('arrival', 'Which route should the next shipment use?')
      : await post('arrival', addedWords, parent);
    const entry = forYou ? panel.locator(`[data-dossier="${arrival}"]`)
      : floating ? panel.locator(`[data-floating-entry][data-id="${arrival}"]`)
        : page.locator(`#messages [data-id="${arrival}"]`);
    await entry.first().waitFor({ state: 'visible' });
    if (passage) await field.locator('.cover-stands').evaluate(words => {
      const space = document.createElement('div');
      space.style.height = '70px';
      words.before(space);
    });
    if (caret) {
      run.arrivalMaxMove = await page.evaluate(before => {
        cancelAnimationFrame(window.arrivalAnchorFrame);
        clearTimeout(window.arrivalAnchorSample);
        return Math.max(...window.arrivalAnchorFrames.map(frame => Math.abs(frame.top - before)));
      }, run.before.top);
      run.arrivalCaret = await caret();
      const words = area(target).locator('.message-preview:visible').first();
      run.fontGrowth = await words.evaluate(async node => {
        const before = node.getBoundingClientRect().height;
        const font = new FontFace('Late fixture', 'url("/fonts/newsreader/newsreader-latin-normal.woff2")',
          { sizeAdjust: '220%' });
        node.ownerDocument.fonts.add(font);
        node.style.lineHeight = 'normal';
        node.style.fontFamily = '"Late fixture", ' + getComputedStyle(node).fontFamily;
        await font.load();
        return node.getBoundingClientRect().height - before;
      });
      assert.ok(Math.abs(run.fontGrowth) > 10, 'the late font changed the preceding card height');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      run.fontCaret = await caret();
      // The image enters flow without a size. Only the delayed bytes supply
      // its height, after Core's arrival has already painted.
      await page.route('**/944-late.png', async route => {
        await new Promise(resolve => setTimeout(resolve, 140));
        await route.fulfill({ path: 'tests/fixtures/media/screen.png' });
      });
      await words.evaluate(node => {
        const image = node.ownerDocument.createElement('img');
        image.style.cssText = 'display:block;width:100px';
        image.src = '/944-late.png';
        node.append(image);
      });
      await words.locator('img[src="/944-late.png"]').evaluate(image => image.decode());
    }
    await page.waitForTimeout(410);
    run.frames = await page.evaluate(() => {
      cancelAnimationFrame(window.arrivalAnchorFrame);
      clearTimeout(window.arrivalAnchorSample);
      return window.arrivalAnchorFrames;
    });
    run.after = await measure();
    if (caret) {
      run.afterCaret = await caret();
      await page.keyboard.type('x');
      assert.ok((await field.inputValue()).includes('x'));
      run.typedCaret = await caret();
    }
    run.arrivalTop = await entry.first().evaluate(node => node.getBoundingClientRect().top);
    if (name === 'window-arrival' || forYou) assert.ok(run.arrivalTop < run.after.top, JSON.stringify(run.after));
    run.maxMove = caret ? Math.max(run.arrivalMaxMove,
      ...[run.arrivalCaret, run.fontCaret, run.afterCaret, run.typedCaret].map(top => Math.abs(top - run.beforeCaret)))
      : Math.max(...run.frames.map(({ top }) => Math.abs(top - run.before.top)));
    assert.ok(run.maxMove < 1, JSON.stringify({ ...run, frames: run.frames.length }));
    if (!rest) assert.ok(run.frames.every(frame =>
      Math.abs(frame.top - frame.fieldScroll - run.before.top + run.before.fieldScroll) < 1));
    assert.deepEqual(run.after.selection, run.before.selection);
    assert.equal(run.after.focus, run.before.focus);
    assert.equal(run.after.text, run.before.text);
    if (caret) for (const top of [run.arrivalCaret, run.fontCaret, run.afterCaret, run.typedCaret])
      assert.ok(Math.abs(top - run.beforeCaret) < 1, JSON.stringify(run));
    if (ime) {
      run.composition = await page.evaluate(() => window.arrivalComposition);
      assert.deepEqual(run.composition, ['compositionstart']);
      await ime.send('Input.insertText', { text: '出荷' });
      assert.deepEqual(await page.evaluate(() => window.arrivalComposition), ['compositionstart', 'compositionend']);
    }
    assert.deepEqual(run.errors, []);
    if (portSelector) {
      if (forYou && !phone) assert.equal(run.after.page, run.before.page);
      assert.ok(run.after.port > run.before.port, JSON.stringify({ ...run, frames: run.frames.length }));
    } else if (!name.startsWith('inline')) {
      assert.equal(run.after.pill, 'New above · 1 ↑');
      if (rest) {
        const offer = page.getByRole('button', { name: 'Read 1 new message above' });
        await offer.click();
        await page.waitForFunction(id => document.activeElement?.closest('.message-card')?.dataset.id === id, arrival);
        await offer.waitFor({ state: 'hidden' });
      }
    }
    if (['cover-rest', 'cover-ask-phone', 'window-arrival', 'for-you-phone'].includes(name))
      await page.screenshot({ path: join(output, name + '.png') });
    console.log(`PASS ${name}: kept position within ${run.maxMove.toFixed(2)} px`);
    await context.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'arrival-anchor.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixture, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
