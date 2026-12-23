// Run from each checkout with OUTPUT and chromium or webkit. Pass the control
// report as a third argument to compare the styles of everything around the text.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, controlPath] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['look.css', 'stack-look.css', 'wheelhouse.css', 'team-agent-cards.css', 'team-agent-messages.js', 'message-format.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(fixture);
const report = {}, failures = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const commit = async args => {
    const result = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  const topic = { id: 'harbor', title: 'Harbor access', participants: [agent] };
  const other = { ...topic, id: 'boats', title: 'Boat access' };
  for (const result of await control({ method: 'navigation_topics', topics: [topic, other] })) {
    assert.equal(result.status, 'committed');
  }
  const earlier = 'Should we move the boats?';
  const { message_id: old } = await commit({ method: 'agent_message', topic_id: other.id, sender: agent,
    body: earlier, at_ms: Date.now() - 3 * 86400000, read: true, whole_topic: true,
    post_args: { intent: 'ask', addressees: [actor], divergence_reason: 'A separate boat decision.',
      ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: earlier,
        options: ['Move them', 'Stay'], default: 'Stay', reason: null }] } } });
  const text = 'Can we reopen `Pier 7` today?';
  const body = text + '\n\nThe **morning crew** checked the `east gate`.\n\n- The ramp is clear.\n- The tide is falling.';
  const { message_id: id } = await commit({ method: 'agent_message', topic_id: topic.id, sender: agent,
    body, read: true, whole_topic: true, post_args: { intent: 'ask', addressees: [actor],
      divergence_reason: 'A separate harbor decision.',
      ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text,
        options: ['Open today', 'Wait'], default: 'Keep the pier closed until tomorrow', reason: null }] } } });
  await commit({ method: 'agent_outcome_pulse', sender: agent, revision: 0,
    args: { headline: 'The morning inspection is complete.', moves: [] } });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const prior = controlPath && JSON.parse(await readFile(controlPath, 'utf8'));
  for (const width of [390, 1440, 1280]) for (const look of ['paper', 'black']) {
    const key = [engine, width, look].join('-');
    if (process.env.AIM_FILTER && !key.includes(process.env.AIM_FILTER)) continue;
    console.log(key);
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const press = node => phone ? node.tap() : node.click();
    let page;
    const open = async path => {
      // Isolate each visit so a navigation cannot cancel the previous read.
      await page?.close();
      page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => failures.push(key + ' ' + path + ' ' + error.message));
      await page.goto(origin + '/?' + path);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const close = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await close.isVisible()) await press(close);
    };
    const capture = async (name, row, title, body) => {
      await row.locator(title).first().waitFor();
      if (body) await row.locator(body).waitFor();
      for (const type of ['system', 'terminal']) {
        const label = [key, type, name].join('-');
        await row.evaluate(async (el, type) => {
          document.documentElement.dataset.type = type;
          await document.fonts.ready;
          el.scrollIntoView({ block: 'center', behavior: 'instant' });
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, type);
        if (!phone) await page.mouse.move(1, 1);
        const sample = await row.evaluate(measure, { title, body, black: look === 'black' });
        report[label] = sample;
        if (prior) check(label, sample, prior[label]);
        if (name === 'cover') {
          assert.ok(sample.body.gaps.length && sample.body.bold.length && sample.body.codes.length, label);
          assert.match(await row.locator('.cover-note').innerText(), /If you don't answer/);
          await row.locator('.ask-review-fresh').waitFor();
        }
        if (name === 'aged') assert.equal(await row.locator('.ask-review-trigger').innerText(), 'Still needed?');
        else if (prior || name !== 'team') assert.ok(sample.title.codes.length, label + ' lacks inline code');
        if (name !== 'aged') {
          await page.screenshot({ path: join(out, label + '.png'), animations: 'disabled' });
          if (!phone && prior) {
            const code = row.locator('.md-code').first();
            await code.hover({ force: true });
            const hover = await code.evaluate(el => ({
              boxed: getComputedStyle(el).boxShadow !== 'none' || getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)',
              copyable: el.matches('.inline-code-click:hover'),
            }));
            assert.equal(hover.boxed, hover.copyable, label + ' hover');
            await page.mouse.move(1, 1);
          }
        }
      }
    };
    try {
      await open('topic=harbor');
      await verifyPencilBuild(page, build);
      const cover = page.locator('#messages .cover-reader-wait[data-question-source="' + id + '"]');
      await capture('cover', cover, '.cover-wait-question', '.cover-choice-message');
      const wheel = page.locator('.wh-wait[data-ask="' + id + '"]');
      const more = wheel.locator('.wh-disclosure');
      // Compare resting controls. Touch WebKit can keep More hovered after
      // a tap until the changed line height moves it away from that point.
      for (let pass = 0; pass < 2; pass++) {
        await more.press('Enter');
        await wheel.locator('.wh-explanation').waitFor();
        if (!pass) await more.press('Enter');
      }
      await more.blur();
      await capture('wheelhouse', wheel, '.wh-question', '.wh-explanation');
      const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
      await press(phone ? page.locator('.for-you-chip[aria-haspopup="dialog"]') : panel.locator('.floating-window-title'));
      await capture('for-you', panel.locator('.for-you-list-row[data-dossier="' + id + '"]'),
        '.agent-card-wait-source', '.for-you-context');
      await open('topic=harbor');
      // The Asks you section replaces the waiting row once the batch arrives.
      let release;
      const batch = new Promise(resolve => { release = resolve; });
      await page.route('**/api/view', async route => {
        if (route.request().postDataJSON()?.name === 'workspace_team_card_messages') await batch;
        await route.continue();
      });
      const team = page.locator('.topic-agents-list .team-grid [data-team-actor="' + agent + '"]');
      try {
        await press(page.locator('#topic-team-link'));
        await capture('waiting', team.locator('.agent-card-wait-row').filter({ hasText: 'Pier 7' }), '.agent-card-wait-source');
      } finally { release(); }
      await capture('team', team.locator('[data-agent-card-ask="' + id + '"]'), '.agent-card-ask-words');
      await open('topic=boats');
      await capture('aged', page.locator('#messages .cover-reader-wait[data-question-source="' + old + '"]'), '.cover-wait-question');
      await open('workspace=w1');
      await capture('outcome', page.locator('#outcome-wheelhouse .wh-wait[data-ask="' + id + '"]'), '.wh-question');
    } catch (error) {
      await page.screenshot({ path: join(out, key + '-error.png') });
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(report));
  await writeFile(join(out, 'failures.json'), JSON.stringify(failures, null, 2));
  assert.equal((await exit).code, 0, errors());
}
assert.deepEqual(failures, []);

// Measure live text separately from the other content in the same card.
function measure(card, { title, body, black }) {
  const css = node => getComputedStyle(node);
  const em = (node, property) => parseFloat(css(node)[property]) / parseFloat(css(node).fontSize);
  const all = (node, selector) => [...node.querySelectorAll(selector)];
  function text(node) {
    if (!node) return null;
    const probe = document.createElement('span');
    node.append(probe);
    const expected = color => {
      probe.style.color = color;
      return css(probe).color;
    };
    const ink = expected('color-mix(in srgb, var(--ink) 90%, transparent)');
    const accent = expected(black ? 'color-mix(in srgb, var(--ink) 76%, transparent)'
      : 'color-mix(in srgb, var(--accent) 40%, var(--ink))');
    probe.remove();
    // Composite translucent text over the entire stack of card and page tints.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
    function luminance() {
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, byte => {
        const c = byte / 255;
        return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    }
    const backgrounds = [];
    for (let el = node; el; el = el.parentElement) backgrounds.unshift(css(el).backgroundColor);
    paint('white');
    backgrounds.forEach(paint);
    const bg = luminance();
    paint(css(node).color);
    const fg = luminance();
    return {
      leading: em(node, 'lineHeight'), weight: css(node).fontWeight, color: css(node).color, ink,
      contrast: (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05),
      bold: all(node, 'strong, b, .md-heading').map(el => css(el).fontWeight),
      gaps: all(node, 'li + li, .md-item + .md-item, .md-list-passage + .md-list-passage').map(el => em(el, 'marginTop')),
      codes: all(node, '.md-code').map(el => ({
        color: css(el).color, accent, background: css(el).backgroundColor, padding: css(el).padding,
        weight: css(el).fontWeight, leading: em(el, 'lineHeight'),
        size: parseFloat(css(el).fontSize) / parseFloat(css(el.parentElement).fontSize),
      })),
    };
  }
  const keep = ':is(button, .ask-choice-detail, .cover-wait-byline, .cover-note, .agent-card-wait-meta, .agent-card-message-meta, .wh-detail)';
  const excluded = all(card, keep + ', ' + keep + ' *').filter(node => !node.closest('.agent-card-wait-source'));
  // Layout coordinates may move with the taller text. Compare the controls'
  // typography, paint, spacing, minimum hit areas and wrapping independently.
  const controls = excluded.map(node => {
    const style = css(node);
    const keys = [...style].filter(key => /^(font|line-height|text-|letter-|word-|white-space|color|background|border|padding|margin|min-|outline|box-shadow|opacity|display|visibility|cursor)/.test(key));
    return { tag: node.localName, classes: node.getAttribute('class'), style: Object.fromEntries(keys.map(key => [key, style.getPropertyValue(key)])) };
  });
  return { title: text(card.querySelector(title)), body: body && text(card.querySelector(body)), controls,
    overflow: card.scrollWidth - card.clientWidth };
}

function check(key, sample, prior) {
  const ok = (valid, detail) => { if (!valid) failures.push(key + ' ' + detail); };
  const near = (actual, expected) => Math.abs(actual - expected) < .015;
  ok(sample.overflow <= 1, 'horizontal overflow ' + sample.overflow);
  ok(sample.controls.length, 'missing controls');
  try { assert.deepEqual(sample.controls, prior?.controls); }
  catch (error) { ok(false, error.message.slice(0, 650)); }
  for (const [part, words] of [['title', sample.title], ['body', sample.body]]) {
    if (!words) continue;
    ok(near(words.leading, part === 'title' ? 1.45 : 1.7), part + ' leading ' + words.leading);
    if (part === 'title') ok(words.weight === '600', 'title weight ' + words.weight);
    ok(words.ink === words.color && words.contrast >= 4.5, part + ' ink ' + words.color + ' contrast ' + words.contrast);
    for (const weight of words.bold) ok(weight === '600', 'bold weight ' + weight);
    for (const gap of words.gaps) ok(near(gap, .4), 'list spacing ' + gap);
    for (const code of words.codes) {
      ok(code.color === code.accent && code.weight === '400' && code.padding === '0px' &&
        code.background === 'rgba(0, 0, 0, 0)', 'code ' + JSON.stringify(code));
      if (key.includes('terminal')) ok(near(code.size, .88) && near(code.leading, 1.7), 'Terminal ' + JSON.stringify(code));
    }
  }
}
