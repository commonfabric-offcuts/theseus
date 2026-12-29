// Run from either checkout with OUTPUT, chromium|webkit, control|src and paper|black.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, side, theme = 'paper'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['for-you-window.mjs', 'dossier-cover.mjs', 'wheelhouse.mjs', 'wheelhouse-question.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit } = fixtureControl(fixture);
const results = [], topic = 'trails';
const code = 'survey --west\n  check "café"';
const command = 'survey --west --check-crossings --include-bridges --show-all-trails --require-permit';
const long = 'The north approach remains closed until the survey team finishes inspecting the upper reaches of the river. '.repeat(4).trim();
const label = 'North trail reopening decision after the survey team finishes inspecting the river crossing — ';
const decision = 'https://example.test/decision';
const examples = [
  ['river', 'Both routes cross `river`.', 'Survey the `west` bank?', 'Survey the **west** bank?', '~~~sh\n' + code + '\n~~~'],
  ['bridge', 'The bridge is open. Use the east trail?', 'Use the east trail?', 'Use the east trail?', 'Check [the map](https://example.test/map).'],
  ['north', long + ' Wait until Friday?', 'Wait until Friday?', 'Wait until Friday?', 'Ask the park ranger.'],
  ['linked', long + ' [' + label + 'Wait until Friday?](' + decision + ')', 'Wait until Friday?', 'Wait until Friday?', 'Ask the park ranger.'],
  ['shore', 'The water is rising. ' + 'Check the river gauge before reopening the walking route along the shore. '.repeat(3) +
    '[Survey map](https://example.test/late).', 'Put signs by the shore?', 'Consider the tide.', 'Meet at the pier.'],
  ['command', '`' + command + '` lists safe routes.', 'Run the survey?', 'Run the survey?', 'Check the report.'],
  ['blue', 'Ready. Use *blue*?', 'Use `blue`?', '', ''],
  ['crossing', 'Use *blue? Yes*', 'Use `blue`?', '', ''],
];
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Ridge survey', participants: [agent] }] });
  const post = (sender, body, extra) => commit({ method: 'agent_message', topic_id: topic, sender, read: true, body, ...extra });
  const subjects = [];
  for (const [name, lead, text, repeat, tail] of examples) {
    const root = (await post(actor, 'Plan the ' + name + ' survey', { divergence_reason: 'A separate trip.' })).message_id;
    const reply = { reply_to: root, reply_without_quote: 'For the full survey.' };
    const first = (await post(agent, 'Both trails are clear.', { ...reply, join: true })).message_id;
    await commit({ method: 'stack_act', kind: 'stack.birth', sender: agent, message_id: root,
      args: { nature: 'Decision', reply_id: first, stands: 'The west trail is open.', done_when: 'The team has a trail plan.' } });
    const revision = (await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } })).cover_revision;
    const body = ['**' + lead + '**', repeat, tail].filter(Boolean).join('\n\n');
    const { message_id: id } = await post(agent, body, { join: true, whole_topic: true, post_args: {
      ...reply, intent: 'ask', addressees: [actor], go_ahead: false, ask_wait: { root_id: root, cover_revision: revision,
        questions: [{ actor_id: actor, text, options: ['Yes', 'No'], default: 'No', reason: null }] },
    } });
    subjects.push({ name, root, id, text: text.replaceAll('`', '') });
  }
  await commit({ method: 'agent_outcome_pulse', sender: agent, revision: 0,
    args: { headline: 'Choose this week’s survey route.', moves: [] } });
  for (const width of [1280, 390]) {
    const phone = width === 390, errors = [], commands = [];
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), theme);
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const press = target => phone ? target.tap() : target.click();
    page.on('pageerror', error => errors.push(error.message));
    context.on('request', request => {
      if (request.url().endsWith('/api/command') && ['message.choose', 'message.post', 'stack.aside'].includes(request.postDataJSON().kind))
        commands.push(request.postDataJSON().kind);
    });
    await page.addInitScript(() => {
      window.writes = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => window.writes.push(text) } });
    });
    const visit = async path => {
      await page.goto(new URL(path, origin).href);
      await page.locator('body[data-ready=true]').waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('html').getAttribute('data-look'), theme);
    };
    try {
      await visit('?topic=' + topic);
      const modules = await verifyPencilBuild(page, build);
      if (side !== 'control') {
        const edited = await page.evaluate(async url => {
          const { ForYouWindow } = await import(url);
          const panel = Object.assign(Object.create(ForYouWindow.prototype), {
            doc: document, reader: 'me', nameOf: () => 'Lee', colorOf: () => null, available: () => true,
            rows: new Map(), readRows: new Map(), listeners: new AbortController(), now: Date.now,
            readSource: async () => null, paintResources() {},
          });
          const draw = (text, body, extra) => {
            const row = panel.drawRow({ root_id: 'root', topic_id: 'trail', title: 'Signs', topic_title: 'Workshop',
              wait: { kind: 'ask', message_id: 'ask', ask_id: 'ask', author_id: 'lee', actor_id: 'me',
                edited_ms: 1, text, ask_context: { revision: 2, body }, ...extra } });
            return { prompt: row.element.querySelector('.ask-prompt')?.textContent,
              opening: row.element.querySelector('.ask-opening')?.textContent,
              links: row.sourcePreview.links.map(node => node.href) };
          };
          const first = 'Read [the map](https://example.test/map).';
          const quote = '> [old](https://example.test/old) Read';
          return [
            draw('Start?', first + '\n\nStart?', { options: ['Yes', 'No'] }),
            draw('Start?', first + '\n\nStart?', { go_ahead: true }),
            draw(quote, first + '\n\nStart?'),
            draw('Reply without a quote: ' + quote, first + '\n\nStart?'),
            ...['- Survey west\n- Survey east', '~~~sh\nsurvey\n~~~', '| Survey | Map |\n|---|---|\n| East | West |']
              .map(body => draw(quote, body)),
          ];
        }, modules['for-you-window.mjs'].url);
        for (const row of edited.slice(0, 2)) assert.equal(row.prompt, 'Start?');
        for (const row of edited.slice(0, 4)) assert.deepEqual(row.links, ['https://example.test/map']);
        for (const row of edited.slice(4)) assert.match(row.opening, /survey/i);
      }
      const clamped = async opening => {
        const size = await opening.evaluate(el => {
          const style = getComputedStyle(el);
          return { wheelhouseExcerpt: el.matches('.wh-question .ask-excerpt'),
            clamp: style.webkitLineClamp, overflow: style.overflow, height: el.clientHeight,
            full: el.scrollHeight, leading: parseFloat(style.lineHeight) };
        });
        assert.equal(size.clamp, '3');
        assert.equal(size.overflow, size.wheelhouseExcerpt ? 'clip' : 'hidden');
        assert.ok(Math.abs(size.height - 3 * size.leading) <= 2, JSON.stringify(size));
        assert.ok(size.full > size.height, JSON.stringify(size));
      };
      // A line clamp retains the text and its range even when it never paints.
      const bounds = async (host, text) => host.evaluate((root, question) => {
        const choices = [...root.querySelectorAll('button[data-option]')].filter(button =>
          /^(Yes|No)$/u.test(button.dataset.option) && button.getClientRects().length);
        // Wide outcome cards put the answer group alongside the question.
        const boxes = choices.map(button => button.getBoundingClientRect());
        const top = Math.min(...boxes.map(box => box.top)), left = Math.min(...boxes.map(box => box.left));
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const visible = [];
        for (let node; (node = walker.nextNode());) {
          const at = node.data.indexOf(question);
          if (at < 0 || node.parentElement.closest('[hidden], .for-you-link-strip')) continue;
          const range = new Range();
          range.setStart(node, at);
          range.setEnd(node, at + question.length);
          const rects = [...range.getClientRects()];
          if (rects.length && rects.every(rect => {
            if (!rect.width || !rect.height || (rect.bottom > top + 1 && rect.right > left + 1)) return false;
            for (let el = node.parentElement; el; el = el.parentElement) {
              const style = getComputedStyle(el), box = el.getBoundingClientRect();
              if (style.visibility === 'hidden' ||
                  (['hidden', 'clip'].includes(style.overflowY) && (rect.top < box.top - 1 || rect.bottom > box.bottom + 1)) ||
                  (['hidden', 'clip'].includes(style.overflowX) && (rect.left < box.left - 1 || rect.right > box.right + 1))) return false;
              if (el === root) break;
            }
            return true;
          })) visible.push(rects.map(rect => [rect.top, rect.bottom, rect.right]));
        }
        return { visible, choices: choices.length, top, left };
      }, text);
      const tabToQuestionLink = async (host, text) => {
        const link = host.locator('.wh-question a[href="' + decision + '"]:visible');
        await host.evaluate(el => { el.tabIndex = -1; el.focus(); el.removeAttribute('tabindex'); });
        await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
        assert.ok(await link.evaluate(el => document.activeElement === el && el.scrollWidth <= el.clientWidth + 1));
        assert.equal((await bounds(host, text)).visible.length, 1);
        await link.blur();
      };
      const check = async (s, surface, host) => {
        await host.waitFor();
        await host.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        // The Copy affordance can put punctuation on a new innerText line.
        const words = (await host.innerText()).replace(/\s+/gu, ' ').replace(/ (?=[?.])/gu, '');
        // For you also exposes the destination in its separate resource strip.
        const resources = await host.locator('.for-you-link-strip').allInnerTexts();
        const count = words.split(s.text).length - 1 - resources.filter(label => label.includes(s.text)).length;
        const lines = await host.locator('.ask-opening').first().evaluateAll(nodes => nodes.map(el => ({
          text: el.innerText, height: (el.querySelector('.ask-excerpt') ?? el).getBoundingClientRect().height,
          leading: parseFloat(getComputedStyle(el).lineHeight),
        })));
        const labels = await host.locator('[role="group"][aria-label]').evaluateAll(nodes =>
          nodes.map(node => node.getAttribute('aria-label')).filter(label => label.includes('blue')));
        const question = ['north', 'bridge', 'linked'].includes(s.name) ? await bounds(host, s.text) : null;
        results.push({ width, surface, name: s.name, words, count, lines, labels, question });
        console.log(width, surface, s.name, count, words.slice(0, 146));
        await page.screenshot({ path: join(out, [width, surface, s.name].join('-') + '.png') });
        if (side === 'control' || side === 'held') {
          if (side === 'control' && surface !== 'outcome' && !['shore', 'blue', 'crossing', 'linked'].includes(s.name)) assert.ok(count >= 2, words);
          if (side === 'held' && question) console.log('Bounds', width, surface, s.name, JSON.stringify(question));
          return;
        }
        assert.equal(count, 1, words);
        if (question) {
          assert.equal(question.visible.length, 1, JSON.stringify({ width, surface, question, words }));
          assert.equal(question.choices, 2);
          if (surface !== 'outcome' || phone)
            assert.ok(question.visible[0].every(([, bottom]) => bottom <= question.top + 1));
        }
        if (s.name === 'linked' && ['waiting', 'outcome'].includes(surface)) {
          await tabToQuestionLink(host, s.text);
          if (surface === 'outcome') assert.equal(await host.locator('.wh-ask:visible').evaluateAll(links =>
            links.filter(el => el.tabIndex === 0).length), 1);
        }
        if (s.name === 'blue' || s.name === 'crossing') {
          if (['cover', 'waiting', 'outcome'].includes(surface)) assert.deepEqual(labels, [s.text]);
          if (s.name === 'crossing') {
            assert.ok(words.includes('Use blue? Yes'), words);
            assert.equal(await host.locator('.ask-opening em code.md-code:visible').count(), 1);
          }
          const token = host.locator('code.md-code:visible').filter({ hasText: /^blue$/u });
          assert.equal(await token.count(), 1);
          for (let i = 0; i < 2; i++) {
            if (!phone) await token.hover();
            const before = await page.evaluate(() => window.writes.length);
            await press(token);
            assert.equal(await page.evaluate(() => window.writes.length), before + 1);
            assert.equal(await page.evaluate(() => window.writes.at(-1)), 'blue');
          }
        }
        if (surface === 'waiting' && s.name === 'north') {
          assert.equal(lines[0].text.replace(/\s+/gu, ' ').trim(), long + ' ' + s.text);
          assert.equal(await host.locator('.wh-explanation').innerText(), 'Ask the park ranger.');
          return;
        }
        if (surface === 'waiting' && s.name === 'command')
          await press(host.locator('.wh-disclosure'));
        if (s.name === 'command') {
          const opening = host.locator('.ask-opening').first();
          await opening.evaluate(node => { node.style.inlineSize = '6em'; });
          await clamped(opening);
          assert.equal(await opening.textContent(), command + ' lists safe routes.');
          await page.screenshot({ path: join(out, width + '-' + surface + '-token.png') });
          const token = opening.locator('code.md-code');
          await opening.locator('.inline-code-copy').focus();
          if (!phone) await token.hover();
          await press(token);
          assert.equal(await page.evaluate(() => window.writes.at(-1)), command);
          await opening.evaluate(node => { node.style.inlineSize = ''; });
        }
        if (s.name === 'shore') assert.ok(words.startsWith('The water') || words.includes('The water is rising.'), words);
        if (s.name === 'north') {
          await clamped(host.locator('.ask-excerpt').first());
          assert.equal(lines[0].text.replace(/\s+/gu, ' ').trim(), long + ' ' + s.text);
        }
        if (s.name === 'river') {
          assert.ok(words.indexOf('Both routes') >= 0 && words.indexOf('Both routes') < words.indexOf(s.text), words);
          const copy = async (locator, expected) => {
            if (!phone) await locator.hover();
            await press(locator);
            assert.equal(await page.evaluate(() => window.writes.at(-1)), expected);
          };
          for (const word of ['river', 'west']) await copy(host.locator('code.md-code').filter({ hasText: word }).first(), word);
          if (surface !== 'outcome') await copy(host.locator('.md-fence .fence-copy').first(), code);
        }
        if (s.name === 'bridge') {
          if (surface !== 'outcome') assert.ok(await host.locator('a[href="https://example.test/map"]').count());
          if (surface === 'waiting') await press(host.locator('.wh-disclosure'));
          const opening = host.locator('.ask-opening').first(), prompt = host.locator('.ask-prompt').first();
          for (let i = 0; i < 2; i++) {
            await opening.evaluate(node => { node.style.inlineSize = '6em'; });
            assert.equal((await bounds(host, s.text)).visible.length, 1);
            assert.equal(await prompt.isVisible(), false);
            await opening.evaluate(node => { node.style.inlineSize = ''; });
            assert.equal(await prompt.isVisible(), false);
            assert.equal(await opening.innerText(), 'The bridge is open. Use the east trail?');
          }
        }
      };
      for (const s of subjects) {
        const cover = page.locator('#messages .reply-stack[data-stack="' + s.root + '"] .dossier-cover .cover-wait[data-question-source="' + s.id + '"]').first();
        await check(s, 'cover', cover);
        const row = page.locator('.wh-wait[data-ask="' + s.id + '"]');
        await press(row.locator('.wh-disclosure'));
        await row.locator('.wh-content:not([aria-busy])').waitFor({ state: 'attached' });
        await check(s, 'waiting', row);
        if (await row.locator('.wh-expanded').count()) await press(row.locator('.wh-disclosure'));
        if (['north', 'linked'].includes(s.name) && side === 'src') {
          const opening = row.locator('.ask-opening');
          for (let i = 0; i < 2; i++) {
            await clamped(opening.locator('.ask-excerpt').first());
            assert.equal((await bounds(row, s.text)).visible.length, 1);
            if (s.name === 'linked') await tabToQuestionLink(row, s.text);
            const file = s.name === 'linked' ? '-linked-less.png' : '-waiting-less.png';
            await page.screenshot({ path: join(out, width + file) });
            await press(row.locator('.wh-disclosure'));
            await row.locator('.wh-content:not([aria-busy])').waitFor({ state: 'attached' });
            assert.equal((await bounds(row, s.text)).visible.length, 1);
            await press(row.locator('.wh-disclosure'));
          }
        }
      }
      await visit('?workspace=w1');
      for (const s of subjects) await check(s, 'outcome', page.locator('#outcome-wheelhouse .wh-wait[data-ask="' + s.id + '"]'));
      if (phone) {
        await press(page.locator('#rail-open'));
        await press(page.locator('#rail .ol-for-you'));
      } else await press(page.locator('.for-you-window .floating-window-title'));
      // The extra Asks put the oldest example on the next page.
      const oldest = page.locator('.for-you-list-row[data-dossier="' + subjects[0].root + '"]');
      const more = page.getByRole('button', { name: 'Show more', exact: true });
      await oldest.or(more).first().waitFor();
      if (!await oldest.isVisible()) await press(more);
      for (const s of subjects) await check(s, 'for-you', page.locator('.for-you-list-row[data-dossier="' + s.root + '"]'));
      if (side === 'src') {
        for (const state of ['trimmed', 'restored', 'late-link']) {
          const subject = subjects.find(s => s.name === (state === 'late-link' ? 'shore' : 'command'));
          const dashboard = await context.newPage();
          dashboard.setDefaultTimeout(6500);
          dashboard.on('pageerror', error => errors.push(error.message));
          await dashboard.goto(new URL('?workspace=w1', origin).href);
          await dashboard.locator('body[data-ready=true]').waitFor();
          await dashboard.evaluate(() => document.fonts.ready);
          const close = dashboard.getByRole('button', { name: 'Close For you', exact: true });
          if (await close.isVisible()) await press(close);
          const row = dashboard.locator('#outcome-wheelhouse .wh-wait[data-ask="' + subject.id + '"]');
          const opening = row.locator('.ask-opening');
          const tab = () => dashboard.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
          if (state === 'late-link') {
            await clamped(opening);
            const late = opening.locator('a[href="https://example.test/late"]');
            await row.evaluate(el => { el.tabIndex = -1; el.focus(); el.scrollIntoView({ block: 'center' }); });
            assert.ok(await late.evaluate(el => el.getBoundingClientRect().top >= el.closest('.ask-opening').getBoundingClientRect().bottom));
            await dashboard.screenshot({ path: join(out, width + '-before-tab.png') });
            await tab();
            assert.ok(await late.evaluate(el => {
              const box = el.closest('.ask-opening').getBoundingClientRect(), rect = el.getBoundingClientRect();
              return document.activeElement === el && rect.top >= box.top && rect.bottom <= box.bottom + 1 &&
                rect.top >= 0 && rect.bottom <= innerHeight;
            }));
            await dashboard.screenshot({ path: join(out, width + '-revealed-link.png') });
          } else {
            await opening.evaluate(node => { node.style.inlineSize = '6em'; });
            await clamped(opening);
            if (state === 'restored') await opening.evaluate(node => { node.style.inlineSize = ''; });
            await opening.locator('.inline-code-copy').focus();
          }
          const stop = row.locator('a.wh-ask:visible:not([tabindex="-1"])');
          assert.equal(await stop.count(), 1, width + ' ' + state + ' dossier tab stops');
          assert.equal(await stop.getAttribute('aria-label'), subject.text);
          await tab();
          assert.ok(await stop.evaluate(node => document.activeElement === node && !node.closest('.ask-opening') &&
            node.getBoundingClientRect().height > 0 && node.getBoundingClientRect().bottom <= innerHeight &&
            node.getBoundingClientRect().top >= 0));
          if (state === 'late-link') await clamped(opening);
          await dashboard.screenshot({ path: join(out, width + '-keyboard-' + state + '.png') });
          await dashboard.keyboard.press('Enter');
          await dashboard.locator('#messages .reply-stack[data-dossier="' + subject.root +
            '"] .message-card[data-id="' + subject.id + '"]:focus.waiting-landing').waitFor();
          assert.equal(await dashboard.locator('#reader[open]').count(), 0);
          console.log(width, state, 'Tab and Enter reached the waiting question', subject.id);
          await dashboard.close();
        }
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(commands, []);
    } catch (error) {
      console.log(errors, commands, await page.locator('.cover-wait,.wh-wait,.for-you-list-row').evaluateAll(nodes =>
        nodes.slice(0, 8).map(el => [el.className, el.dataset, el.innerText.slice(0, 180)])));
      await page.screenshot({ path: join(out, width + '-error.png') });
      throw error;
    } finally { await context.close(); }
  }
} finally {
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, theme, version: browser.version(), build, results }, null, 2));
  await browser.close();
}
