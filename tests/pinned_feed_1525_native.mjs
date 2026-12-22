// Run this file from each checkout to exercise its own HTTP fixture and verify its served assets.
// node tests/pinned_feed_1525_native.mjs OUT chromium|webkit control|candidate [one-label]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode, only] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine) && ['control', 'candidate'].includes(mode));
const candidate = mode === 'candidate';
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css', 'designed-card.mjs', 'designed-card.css', 'card-images.mjs']);
const rows = [];
const url = 'https://example.org/harbor';
await mkdir(out, { recursive: true });
const browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });

async function sample(control) {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const topic_id = 't1';
  const ids = {};
  const post = async (key, body, options) => {
    const result = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      sender: agent, topic_id, read: true, join: true, body, ...options });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    const message_id = ids[key] = result.result.message_id;
    const pin = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'topic_pin.set', target: { topic_id, message_id }, args: { kind: 'message', pinned: true },
      expected: { authority: { authority_id, authority_epoch } } });
    assert.equal(pin.status, 'committed', JSON.stringify(pin));
  };
  const tell = { addressees: [actor], intent: 'tell', divergence_reason: 'Keep the harbor notices separate.' };
  await post('image', 'The view from the north pier.', { sender: 'person', source: 'topic',
    attachments: [{ name: 'North pier.png', png: [400, 150] }, { name: 'Tides.txt', text: 'High tide at noon.' }] });
  await post('design', 'The harbor opens at noon.\n\nBring your map and a rain jacket.', {
    sender: 'person', whole_topic: true, post_args: { addressees: [agent], intent: 'tell',
      design: { family: 'swiss', face: 'archivo-black', palette: { ground: '#eee2c5', ink: '#281f16', accent: '#823426' },
        crop: 'whole', loudness: 1, seed: 4 } } });
  await post('table', 'Check the [harbor schedule](' + url + ').\n\n| Tide | Time |\n| --- | --- |\n| High | Noon |\n| Low | 6 PM |\n\n[`pier`](' + url + ')\n\n```\ncheck tide\n```',
    { whole_topic: true, post_args: tell });
  const text = 'Which pier should we meet at?';
  await post('ask', text, { whole_topic: true, post_args: { ...tell, intent: 'ask',
    ask_wait: { root_id: null, cover_revision: 0, questions: [
      { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null },
    ] } } });
  const summary = await control({ method: 'agent_view', actor, name: 'topic_pins', args: { topic_id } });
  return { origin, ids, control, order: summary.pins.map(pin => pin.id) };
}

async function exercise(page, row, { origin, ids, control, order }, width, look, type) {
  const phone = width === 390;
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => row.errors.push(error.message));
  await page.context().route(url, route => route.fulfill({ contentType: 'text/plain', body: 'Harbor schedule' }));
  await page.addInitScript(([look, type]) => {
    window.pinCopies = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => window.pinCopies.push(text) } });
    localStorage.setItem('theseus-look', look);
    localStorage.setItem('theseus-type', type === 'regular' ? '' : type);
  }, [look, type]);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const strip = page.locator('#topic-pins');
  const buttons = strip.locator('.topic-pin-open');
  await buttons.nth(3).waitFor();
  row.assets = await verifyPencilBuild(page, build);
  assert.deepEqual(await page.evaluate(() => [innerWidth, document.documentElement.dataset.look,
    document.documentElement.dataset.type || 'regular']), [width, look, type]);
  const press = async node => {
    await node.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    if (phone) await node.tap();
    else await node.click();
  };
  for (const [key, id] of Object.entries(ids)) {
    const index = order.indexOf(id);
    assert.ok(index >= 0, JSON.stringify(order));
    const button = buttons.nth(index);
    await press(button);
    const panel = strip.locator('.topic-pin-panel:visible');
    const card = panel.locator('[data-pin-message="' + id + '"]');
    await card.waitFor();
    for (const action of ['launch', 'menu', 'fold']) await panel.locator('.topic-pin-' + action).waitFor();
    assert.equal(await card.locator('.message-reactions, .message-card-tools, .message-card-reply').count(), 0);
    if (candidate && key === 'image') {
      await card.locator('.card-image img').waitFor();
      await card.locator('.card-image img[src]').evaluate(img => img.decode());
      await card.locator('.card-document').getByText('Tides.txt', { exact: false }).first().waitFor();
    }
    if (candidate && key === 'design') await card.locator('.designed-swiss').waitFor();
    const option = card.locator('button.ask-choice-chip[data-option="South"]');
    if (candidate && key === 'ask') await option.waitFor();
    await panel.evaluate(async el => {
      await document.fonts.ready;
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const state = row[key] = await card.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const image = el.querySelector('.card-image img');
      const design = el.querySelector('.designed-swiss');
      return { classes: el.className, tint: getComputedStyle(el).backgroundColor,
        bounds: [rect.left, rect.right], image: image?.naturalWidth || 0,
        document: el.querySelector('.card-document')?.textContent || '',
        design: design && getComputedStyle(design).backgroundColor,
        options: [...el.querySelectorAll('button[data-option]')].map(button => button.dataset.option),
        table: el.querySelectorAll('table td').length };
    });
    await page.screenshot({ path: out + '/' + row.label + '-' + key + '.png' });
    assert.ok(state.bounds[0] >= 0 && state.bounds[1] <= width + 1, JSON.stringify(state));
    if (candidate && key === 'image') {
      assert.equal(state.image, 400);
      const [file] = await Promise.all([page.context().waitForEvent('page'), press(card.locator('.card-document button'))]);
      const download = file.locator('.attachment-file-page a[download]');
      await download.waitFor({ timeout: 9000 });
      state.file = await download.getAttribute('download');
      assert.equal(state.file, 'Tides.txt');
      await file.close();
      await page.bringToFront();
    }
    if (candidate && key === 'design') {
      assert.equal(state.design, 'rgb(238, 226, 197)');
      const toggle = card.locator('.designed-card-toggle');
      const wordsId = await toggle.getAttribute('aria-controls');
      assert.equal(await page.locator('[id="' + wordsId + '"]').count(), 1);
      assert.equal(await card.locator('.message-preview').getAttribute('id'), wordsId);
      await press(toggle);
      await card.locator('.message-preview').waitFor();
      await press(toggle);
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      const answer = card.locator('.message-answered-in a');
      assert.equal(await answer.count(), 0);
      const result = await control({ method: 'health_answer_link', operation_id: crypto.randomUUID(),
        post_id: id, answer_id: ids.table });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      await answer.waitFor();
      state.answeredIn = new URL(await answer.getAttribute('href'), origin).searchParams.get('message');
      assert.equal(state.answeredIn, ids.table);
      state.answerFits = await answer.evaluate(link => {
        const card = link.closest('.message-card').getBoundingClientRect();
        const bounds = link.getBoundingClientRect();
        const time = link.querySelector('time').getBoundingClientRect();
        return bounds.left >= card.left && bounds.right <= card.right &&
          time.right <= bounds.right + 1 && link.scrollWidth <= link.clientWidth + 1;
      });
      assert.ok(state.answerFits, 'the answer link and time stay inside the pinned card');
    }
    if (key === 'table') {
      if (candidate) {
        assert.match(state.classes, /\bagent-card\b/);
        const fence = card.locator('.md-fence .fence-copy');
        const inline = card.locator('.linked-code-controls .inline-code-copy');
        assert.deepEqual([await fence.count(), await inline.count()], [1, 1]);
        for (let i = 0; i < 2; i++) {
          await press(fence);
          // The feed and pin both reserve the linked label for navigation on touch.
          if (phone) assert.equal(await inline.isVisible(), false);
          else {
            await card.locator('a .inline-code-linked').hover();
            await inline.click();
          }
        }
        state.copied = await page.evaluate(() => window.pinCopies);
        assert.deepEqual(state.copied, phone ? ['check tide', 'check tide'] : ['check tide', 'pier', 'check tide', 'pier']);
      }
      assert.equal(state.table, 4);
      const link = card.getByRole('link', { name: 'harbor schedule' });
      assert.equal(await link.getAttribute('href'), url);
      const [opened] = await Promise.all([page.context().waitForEvent('page'), press(link)]);
      await opened.getByText('Harbor schedule').waitFor({ timeout: 9000 });
      state.followed = opened.url();
      assert.equal(state.followed, url);
      await opened.close();
      await page.bringToFront();
    }
    if (candidate && key === 'ask') {
      assert.deepEqual(state.options, ['North', 'South']);
      const [response] = await Promise.all([page.waitForResponse(response =>
        response.request().method() === 'POST' && response.request().postDataJSON()?.kind === 'message.choose'), press(option)]);
      const request = response.request().postDataJSON();
      assert.equal(request.target.message_id, id);
      assert.equal(request.args.ordinal, 1);
      const receipt = await response.json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      state.chosen = receipt.result.choice.option;
      assert.equal(state.chosen, 'South');
      await card.locator('[data-option="South"][data-result="chosen"]').waitFor();
    }
    await press(panel.locator('.topic-pin-fold'));
    await card.waitFor({ state: 'detached' });
    if (key === 'image') {
      await press(button);
      await card.waitFor();
      if (candidate) await card.locator('.card-image img[src]').evaluate(img => img.decode());
      await press(panel.locator('.topic-pin-fold'));
      await card.waitFor({ state: 'detached' });
      state.reopened = true;
    }
  }
  assert.deepEqual(row.errors, []);
}

try {
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) for (const type of ['regular', 'editorial', 'terminal']) {
    const label = [engine, width, look, type].join('-');
    if (only && only !== label) continue;
    const row = { label, version: browser.version(), errors: [] };
    rows.push(row);
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    let page;
    try {
      const data = await sample(control);
      page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 940 }, isMobile: width === 390,
        hasTouch: width === 390, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
      await exercise(page, row, data, width, look, type);
      console.log(label, 'passed');
    } catch (error) {
      console.error(label, row.errors, await page?.locator('#topic-pins').innerText({ timeout: 1000 }).catch(() => ''));
      await page?.screenshot({ path: out + '/' + label + '-error.png' }).catch(() => {});
      throw error;
    } finally {
      await page?.close();
      fixture.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null });
      assert.equal(errors(), '');
      await writeFile(out + '/' + engine + '.json', JSON.stringify(rows, null, 2));
    }
  }
  assert.equal(rows.length, only ? 1 : 12);
} finally {
  await browser.close();
}
