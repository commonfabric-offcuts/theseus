// Functional checks on a disposable loopback board. No timings or speed verdict.
import { beforePreload } from './check-cold.mjs';
import assert from 'node:assert/strict';
import { checkRowWeights } from './check-row-weights.mjs';
import { watchPage } from './check-page-errors.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function exercise(browser, seed, width, post) {
  const { origin, instance, garden, nested, water, retired, east } = seed;
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone });
  await beforePreload(page);
  page.setDefaultTimeout(8000);
  const reads = [], overview = Promise.withResolvers();
  let modules = 0;
  page.on('request', req => {
    if (new URL(req.url()).pathname.endsWith('/thread-overview.mjs')) modules++;
  });
  const find = css => page.locator(css);
  const attached = css => find(css).first().waitFor({ state: 'attached' });
  const ready = id => attached('#clew[data-topic="' + id + '"] #reply[data-journal=ready]');
  const press = css => phone ? find(css).tap() : find(css).click();
  const panel = async (name, open = true) => {
    if (phone) await press(open ? '[aria-controls=' + name + '-panel]' : '#' + name + '-panel .panel-back');
  };
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const picture = async name => {
    if (!process.env.CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    if (phone) await page.waitForTimeout(350);
    await frame();
    await page.screenshot({ path: join(process.env.CLEW_PICTURES, [browser.browserType().name(),width,name].join('-') + '.png') });
  };
  const count = name => reads.filter(req => req.name === name).length;
  const levels = () => reads.filter(req => req.name === 'workspace_topics' && req.args.workspace_id === 'w' && req.args.build !== false)
    .map(req => req.args.folder_id ?? 'root');
  const outline = () => find('#outline > *').evaluateAll(nodes => nodes.map(n => n.dataset.folder || n.dataset.topicId));
  const folder = id => '#outline [data-folder="' + id + '"]';
  const thread = id => '#threads [data-thread-id="' + id + '"]';
  const badge = async (css, expected) => find(css + ' small').filter({ hasText: new RegExp('^' + expected + '$') }).waitFor();
  const box = find('#inline-writing-body'), draft = 'Keep my writing in the orchard ' + width;
  page.on('request', req => { if (req.url() === origin + '/api/view') reads.push(req.postDataJSON()); });
  const changes = [];
  page.on('response', async res => {
    if (res.url() !== origin + '/api/view' || res.request().postDataJSON()?.name !== 'changes') return;
    const data = await res.json().catch(() => null);
    for (const win of data?.windows ?? data?.result?.windows ?? []) {
      changes.push([win.scope,win.covered_versions,win.items.map(item => [item.resource_kind,item.resource_id])]);
    }
  });
  const visits = watchPage(page);
  try {
    await page.addInitScript(() => {
      const send = window.fetch;
      window.listReads = [];
      let seen = false, hold = true;
      function check() {
        seen = [...document.querySelectorAll('.message-card')].some(node => {
          const rect = node.getBoundingClientRect();
          return rect.width && rect.bottom > 0 && rect.top < innerHeight;
        });
        if (!seen) requestAnimationFrame(check);
      }
      requestAnimationFrame(check);
      window.fetch = function(url, init) {
        if (String(url).endsWith('/api/view')) {
          const { name, args } = JSON.parse(init.body);
          if (['workspaces','workspace','workspace_counts','workspace_topics','people','dossier_archive','dossier_trash',
            'topic_dossiers'].includes(name)) window.listReads.push({ name, seen });
          // Preserve the by-day contract on the first visit by serving
          // the legacy opening. Later visits use the full projection.
          if (name === 'topic_opening' && args.topic_id === 'orchard' && !sessionStorage.checkedCalendar) {
            sessionStorage.checkedCalendar = 'yes';
            return send.call(this, url, init).then(async response => {
              const answer = await response.json();
              for (const row of answer.feed.dossiers) delete row.hands;
              return new Response(JSON.stringify(answer), { status: response.status, headers: response.headers });
            });
          }
          const east = hold && name === 'workspace_topics' && args.workspace_id === 'east';
          if (east || window.holdThreads && name === 'topic_dossiers') {
            if (east) hold = false;
            else window.holdThreads = false;
            return send.call(this, url, init).then(async response => {
              // Delay delivery after reading the real response, without
              // pausing or cancelling other WebKit network activity.
              const body = await response.arrayBuffer();
              await new Promise(resolve => { window[east ? 'releaseEast' : 'releaseThreads'] = resolve; });
              return new Response(body, { status: response.status, headers: response.headers });
            });
          }
        }
        return send.call(this, url, init);
      };
    });
    await visits.goto(origin + '/clew/?topic=orchard');
    await ready('orchard');
    await attached('[data-outcome=east]');
    await attached('#outline [aria-current=page]');
    assert.deepEqual(await outline(), [seed.conversation,'harbor',garden,'orchard',seed.next]);
    assert.deepEqual(await find('#outcomes button').evaluateAll(nodes => nodes.map(n => n.dataset.outcome)), ['w','east']);
    assert.deepEqual(levels(), ['root']);
    assert.equal(count('workspace'), 0);
    assert.equal(count('workspace_topics'), 2);
    assert.equal(count('people') + count('dossier_archive') + count('dossier_trash'), 0);
    await panel('topic');
    await press(folder(garden));
    await press(folder(nested));
    await attached('#outline [data-topic-id=notes]');
    await picture('folders');
    const saved = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)),
      'aim-next.folder-open.' + JSON.stringify([instance, 'reader']));
    assert.deepEqual(saved.marks, { [garden]: true, [nested]: true });
    await press('#show-people');
    await attached('#people a[data-person]');
    const personRight = await find('#people .fresh small').first().evaluate(el => el.getBoundingClientRect().right);
    await picture('directory');
    await press('#show-people');
    assert.equal(count('people'), 1);
    await panel('topic', false);
    const opens = count('topic_opening');
    const saving = page.waitForResponse(res => res.url() === origin + '/api/command' &&
      res.request().postDataJSON().kind === 'draft.save');
    await box.fill(draft);
    assert.equal((await (await saving).json()).status, 'committed');
    await frame();
    const viewAll = phone ? '#phone-nav [aria-controls=all-threads]' : '#thread-heading [aria-controls=all-threads]';
    const line = find('.message-card .message-words').first();
    const position = await line.evaluate(el => el.getBoundingClientRect().top);
    assert.equal(modules, 0, 'Opening a topic must not fetch the full thread list');
    // Only intercept the first request. Leave subsequent navigation and
    // the document reload on the browser’s ordinary network path.
    await page.route('**/thread-overview.mjs', async route => {
      await overview.promise;
      await route.continue();
    }, { times: 1 });
    const request = page.waitForRequest('**/thread-overview.mjs');
    await Promise.all([request, press(viewAll)]);
    await find('#all-threads[aria-busy=true]').waitFor();
    assert.equal(await find('#day-list a').count(), 0);
    assert.equal(await find('#messages').evaluate(el => el.inert), true);
    await press('#back-to-thread');
    await find('#all-threads').waitFor({ state: 'hidden' });
    assert.equal(await box.inputValue(), draft);
    assert.equal(await find('#messages').evaluate(el => el.inert), false);
    await visits.goForward();
    await find('#all-threads[aria-busy=true]').waitFor();
    overview.resolve();
    await find('#day-list a').first().waitFor();
    assert.equal(modules, 1, 'A close and reopen must share the pending module');
    assert.equal(count('topic_dossiers'), 0);
    assert.equal(count('dossier_archive') + count('dossier_trash'), 0);
    assert(await find('#overview-heading').evaluate(el => {
      const [title, button] = Array.from(el.children, child => child.getBoundingClientRect());
      return title.right < button.left && Math.abs((title.top + title.bottom) - (button.top + button.bottom)) < 2;
    }));
    await press('#day-list [data-more=Open]');
    await page.waitForFunction(() => document.querySelectorAll('#day-list a').length === 10);
    const headings = await find('#day-list h4').allTextContents();
    assert.deepEqual(headings.slice(0, 2), ['Today','Yesterday']);
    assert.equal(headings.at(-1), 'Last week');
    assert.equal(count('topic_dossiers'), 1);
    assert.equal(await find('#thread-total').textContent(), '10 threads');
    await find('#all-threads').evaluate(el => { el.scrollTop = 0; });
    const style = css => find(css).evaluate(el => {
      const { color, fontWeight } = getComputedStyle(el);
      return [color, fontWeight];
    });
    const selected = '#day-list a[aria-current=page]';
    assert.deepEqual(await style(selected + ' span'), ['rgb(243, 244, 241)', '400']);
    assert.equal(await find(selected + ' strong').textContent(), '');
    const back = await style('#back-to-thread');
    if (phone) assert.equal(back[1], '650');
    else {
      assert.deepEqual(back, ['rgb(163, 174, 172)', '400']);
      await find('#back-to-thread').hover();
      assert.deepEqual(await style('#back-to-thread'), ['rgb(243, 244, 241)', '400']);
      await page.mouse.move(1, 1);
    }
    await picture('by-day');
    const waterLink = '#day-list a[data-thread-id="' + water + '"]';
    assert.equal(await find(waterLink + ' p').textContent(), 'The soil is drying out.');
    assert.equal(await find('#day-list a:not(.fresh) p').count(), 0);
    assert.equal(await find('#day-list a.fresh p').count(), 1);
    if (!phone) {
      await page.keyboard.press('Escape');
      await find('#all-threads').waitFor({ state: 'hidden' });
    }
    const info = await find(phone ? waterLink : thread(water)).evaluate(node => {
      const line = node.querySelector('strong'), label = node.querySelector('span').getBoundingClientRect();
      const css = getComputedStyle(line), rect = line.getBoundingClientRect();
      return [line.textContent, css.fontSize, css.fontWeight, rect.left === label.left, rect.top >= label.bottom];
    });
    assert.deepEqual(info.slice(0, 3), ['2 new','13px','650']);
    if (!phone) assert.deepEqual(info.slice(3), [true,true]);
    for (const [group, id] of Object.entries(retired)) {
      const header = (phone ? '#past-list' : '#threads') + ' [data-group="' + group + '"]';
      await badge(header, 1);
      await press(header);
      const item = find((phone ? '#past-list' : '#threads') + ' a[data-thread-id="' + id + '"]');
      await item.waitFor();
      assert.match(await item.locator('small').textContent(), /[AP]M/);
    }
    if (phone) await find('#past-list').evaluate(el => el.scrollIntoView({ block: 'end' }));
    await picture('shelves');
    assert.deepEqual([count('dossier_archive'),count('dossier_trash')], [2,1]);
    if (phone) await press('#back-to-thread');
    else {
      await press('#thread-heading [aria-controls=all-threads]');
      await find('#all-threads').waitFor();
      await visits.goBack();
    }
    await find('#all-threads').waitFor({ state: 'hidden' });
    assert.equal(await line.evaluate(el => el.getBoundingClientRect().top), position);
    assert.equal(count('topic_opening'), opens);
    assert.equal(await box.inputValue(), draft);
    if (phone) {
      // Synthetic gesture input supplements the real taps in this test.
      await line.evaluate(node => {
        const event = (type, x) => {
          const point = { clientX: x, clientY: 210 };
          node.dispatchEvent(Object.assign(new Event(type, { bubbles: true }),
            { touches: type === 'touchend' ? [] : [point], changedTouches: [point] }));
        };
        event('touchstart', 300);
        event('touchend', 120);
      });
      await find('#all-threads').waitFor();
      await visits.goBack();
      await find('#all-threads').waitFor({ state: 'hidden' });
      assert.equal(await box.inputValue(), draft);
    } else {
      const day = '#threads [data-group="Last week"]';
      await badge(day, 2);
      await press(day);
      assert.equal(await find(day).getAttribute('aria-expanded'), 'true');
      assert.equal(await find('#threads a').filter({ hasText: 'West lawn' }).count(), 1);
      await press(day);
    }
    await panel('topic');
    const asks = await post('ask');
    await badge('[data-outcome=east]', asks);
    const news = await post('arrive');
    await badge('#outline [data-topic-id=trail]', news);
    const topicRight = await find('#outline [data-topic-id=trail] small').evaluate(el => el.getBoundingClientRect().right);
    assert.equal(personRight, topicRight);
    assert.equal(await box.inputValue(), draft);
    await press('#outline [data-topic-id=trail]');
    await ready('trail');
    await find('#topic-path').filter({ hasText: / \/ Garden$/ }).waitFor({ state: 'attached' });
    assert.equal(await box.inputValue(), '');
    await press(viewAll);
    await find('#all-threads').waitFor();
    assert.equal(await find('#threads .first-past, #threads [data-group=Done], #threads [data-group=Archived], #threads [data-group=Trash]').count(), 0);
    assert.equal(await find('#past-list > *').count(), 0);
    assert.equal(await find('#past-list').isVisible(), false);
    await press('#back-to-thread');
    await find('#all-threads').waitFor({ state: 'hidden' });
    await panel('topic');
    await press('#outline [data-topic-id=orchard]');
    await ready('orchard');
    assert.equal(await box.inputValue(), draft);
    assert.deepEqual(levels(), ['root',garden,nested]);
    assert.equal(count('workspaces'), 1);
    await panel('topic');
    await press('[data-outcome=east]');
    await page.waitForFunction(() => !!window.releaseEast);
    await press('[data-outcome=w]');
    await page.evaluate(() => window.releaseEast());
    await attached('#outline [data-topic-id=notes]');
    await frame();
    assert.equal(await find('[data-outcome=w]').getAttribute('aria-pressed'), 'true');
    assert.equal(await box.inputValue(), draft);
    await press('[data-outcome=east]');
    await attached('#outcome-name[data-workspace-id=east]');
    await attached('#outline a[data-conversation][data-topic-id="' + east + '"]');
    await picture('east');
    assert.equal(await find('#clew').getAttribute('data-topic'), 'orchard');
    await press('#outline a[data-conversation]');
    await ready(east);
    assert.equal(await box.inputValue(), '');
    const reported = page.waitForResponse(res => {
      if (res.url() !== origin + '/api/command') return false;
      const body = res.request().postDataJSON();
      return body.kind === 'performance.record' && body.args.records.some(row =>
        row.kind === 'topic_open' && row.topic_id === 'orchard');
    });
    await visits.goBack();
    await ready('orchard');
    await (await reported).finished();
    await attached('#outline [data-topic-id=notes]');
    assert.equal(await box.inputValue(), draft);
    assert.deepEqual(levels(), ['root',garden,nested]);
    const trace = await page.evaluate(() => window.listReads);
    assert(trace.length >= 6 && trace.every(read => read.seen), JSON.stringify(trace));
    assert.equal(count('workspaces'), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    await frame();
    assert.equal(modules, 1, 'All visits in this document share the list module');
    // Don't tear down an outstanding read receipt at the document boundary.
    await page.waitForLoadState('networkidle');
    await visits.reload();
    await ready('orchard');
    assert.equal(modules, 1, 'Reloading the topic should leave the full list cold');
    await attached('#outline [data-topic-id=notes]');
    assert.equal(await find(folder(seed.next)).getAttribute('aria-expanded'), 'false');
    // Delay the second page on a real live refresh. A surviving link
    // should never leave the document, even for one intermediate paint.
    await press(viewAll);
    await find('#all-threads').waitFor();
    await find('#day-list a').first().waitFor();
    const first = await find('#day-list a').evaluateAll(links => links.map(el => el.dataset.threadId));
    await press('#day-list [data-more=Open]');
    await page.waitForFunction(() => document.querySelectorAll('#day-list a').length === 10);
    const focus = await page.evaluate(ids => {
      const link = [...document.querySelectorAll('#day-list a')].find(el => !ids.includes(el.dataset.threadId));
      link.focus();
      window.holdThreads = true;
      return link.dataset.threadId;
    }, first);
    const checkFocus = async () => {
      assert.equal(await find('#day-list a').count(), 10);
      assert.equal(await page.evaluate(() => document.activeElement.dataset.threadId), focus);
    };
    await post('thread');
    await page.waitForFunction(() => !!window.releaseThreads);
    await checkFocus();
    await page.evaluate(() => window.releaseThreads());
    await find('#day-list [data-more=Open]').waitFor({ state: 'detached' });
    await checkFocus();
    assert.deepEqual(visits.failures(), []);
    assert.equal(modules, 2, 'Download the module once per document, on demand');
    return { width, lazyLoads: modules, focusHeld: true, tap: phone, asks, news, afterCard: trace.length, directory: 1, personRight, topicRight, back, emptyGroups: 0,
      headings, levels: 3, draft: true, lateResponse: true, reload: true, info };
  } catch (error) {
    console.error('checkpoints', JSON.stringify(changes));
    console.error({ errors: visits.failures(), views: reads.map(req => req.name), levels: levels(),
      outline: await outline(), panels: await find('#topic-panel, #thread-panel').allTextContents() });
    await picture('failure');
    throw error;
  } finally {
    overview.resolve();
    await page.close();
  }
}

// Use a separate visit so stressing the two badges cannot change the live
// counts or request assertions in the navigation checks.
async function checkOutline(browser, { origin, garden, nested, conversation, deep }, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const visits = watchPage(page);
  const topic = id => page.locator('#outline [data-topic-id="' + id + '"]');
  const folder = id => page.locator('#outline [data-folder="' + id + '"]');
  const press = row => phone ? row.tap() : row.click();
  const show = async () => {
    if (phone) await press(page.locator('#phone-nav [aria-controls=topic-panel]'));
  };
  try {
    const labels = {
      trail: 'Which boats can stay at the east pier through the winter?',
      notes: 'Field notes for the new moorings and the lighthouse',
    };
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      const opening = name === 'topic_opening' && labels[args.topic_id];
      if (!opening && !(name === 'workspace_topics' && args.folder_id)) return route.continue();
      const response = await route.fetch(), json = await response.json();
      if (opening) json.header.topic.title = opening;
      else for (const item of json.items) {
        if (labels[item.id]) item.title = labels[item.id];
        if (item.id === 'trail') item.wait_counts = { questions: 1, to_accept: 0 };
        if (item.id === 'notes') item.unread = 27;
      }
      await route.fulfill({ response, json });
    });
    await visits.goto(origin + '/clew/?topic=orchard');
    await topic('orchard').waitFor({ state: 'attached' });
    await show();
    const chevron = row => row.evaluate(el => {
      const css = getComputedStyle(el, '::before');
      return parseFloat(css.borderRightWidth) && parseFloat(css.borderBottomWidth) &&
        Math.sign(new DOMMatrixReadOnly(css.transform).b);
    });
    assert.equal(await chevron(folder(garden)), -1);
    await press(folder(garden));
    await press(folder(nested));
    await topic('notes').waitFor();
    assert.equal(await chevron(folder(garden)), 1);
    await page.evaluate(() => document.fonts.ready);
    const left = row => row.locator('span').first().evaluate(el => el.getBoundingClientRect().left);
    const base = await left(topic('harbor')), outer = await left(folder(garden)), inner = await left(folder(nested));
    assert.equal(inner - outer, 14);
    assert.equal(await left(topic('trail')) - outer, 14);
    assert.equal(await left(topic('notes')) - inner, 14);
    const style = row => row.evaluate(el => {
      const css = getComputedStyle(el);
      return [css.fontSize, css.fontWeight, css.textTransform, css.marginTop, el.offsetHeight];
    });
    assert.deepEqual(await style(folder(nested)), ['15px', '500', 'none', '0px', phone ? 44 : 32]);
    assert.equal(await page.locator('#show-people').evaluate(el => getComputedStyle(el).textTransform), 'uppercase');
    for (const [id, label] of [['trail', 'Ask'], ['notes', '27']]) {
      const badge = topic(id).locator('small');
      assert.equal(await badge.textContent(), label);
      assert(await badge.evaluate(el => {
        const title = el.parentElement.firstElementChild, range = document.createRange();
        range.selectNodeContents(el);
        return title.scrollWidth > title.clientWidth && el.scrollWidth <= el.clientWidth &&
          range.getClientRects().length === 1 && getComputedStyle(el).flexShrink === '0' &&
          title.getBoundingClientRect().right < el.getBoundingClientRect().left &&
          el.getBoundingClientRect().right <= document.getElementById('topic-scroll').getBoundingClientRect().right;
      }), label + ' should fit in one line beside a truncated name');
    }
    for (const [id, expected, label] of [['orchard', base, 'middle'], [conversation, base, 'first'],
      ['notes', inner + 14, 'nested'], ['trail', outer + 14, 'long'], ['seedlings', outer + 56, 'deep']]) {
      if (id === 'seedlings') {
        // Core allows eight levels. Deeper rows share the fourth inset.
        await press(folder(garden));
        for (const [depth, key] of deep.entries()) {
          const row = folder(key);
          await row.waitFor();
          assert.equal(await left(row), outer + Math.min(depth, 4) * 14);
          await press(row);
        }
      }
      if (id !== 'orchard') {
        await press(topic(id));
        await page.locator('#outline [aria-current][data-topic-id="' + id + '"]').waitFor({ state: 'attached' });
        // The empty workspace Conversation opens on the topic page.
        if (id === conversation) {
          const view = page.locator('#clew[data-topic="' + id + '"]');
          await view.locator('#topic-list #topic-new').waitFor();
          assert.equal(await view.locator('#messages').getAttribute('data-thread-id'), '');
          assert.equal(await view.locator('#messages .message-card, #reply textarea').count(), 0);
        } else {
          await page.locator('#clew[data-topic="' + id + '"] #reply[data-journal=ready]').waitFor({ state: 'attached' });
        }
        await show();
      }
      await page.mouse.move(1, 1);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      assert.equal(await left(topic(id)), expected);
      const unread = Number(await topic(id).getAttribute('data-unread'));
      assert.deepEqual((await style(topic(id))).slice(0, 2), ['17px', unread > 0 ? '650' : '400']);
      if (!phone) {
        const path = await page.locator('#topic-line').getAttribute('d');
        assert(path?.includes(' Q62 ') && path.includes(' H' + (expected - 9) + ' M'), path);
      }
      if (process.env.CLEW_PICTURES) await page.screenshot({
        path: join(process.env.CLEW_PICTURES, [browser.browserType().name(), width, label].join('-') + '.png'),
      });
    }
    assert.deepEqual(visits.failures(), []);
  } finally { await page.close(); }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'outcomes-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-outcomes.py', import.meta.url)), fixture, checkout, directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const seed = JSON.parse((await lines.next()).value); const { origin, instance } = seed;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    const post = async action => {
      host.stdin.write(action + '\n');
      return JSON.parse((await lines.next()).value);
    };
    for (const width of [1440,1280,390]) {
      await checkOutline(browser, seed, width);
      const result = await exercise(browser, seed, width, post);
      console.log(JSON.stringify({ engine:engine.name(), version:browser.version(), ...result }));
    }
    // These cases add replies to water. Keep the original two-message
    // fixture intact for every navigation check above.
    for (const width of [1280, 390]) await checkRowWeights(browser, seed, width, post);
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
