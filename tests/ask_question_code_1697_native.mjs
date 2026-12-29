// Run from the control with --before, then run the candidate with --compare < control/results.json.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { json } from 'node:stream/consumers';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, comparison] = process.argv.slice(2);
const before = comparison === '--before';
const baseline = comparison === '--compare' ? await json(process.stdin) : null;
const build = pencilBuild(['ask-choice-controls.mjs', 'message-format.mjs', 'look.css', 'stack-look.css']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const markup = process.argv.includes('--markup');
const extra = markup ? ' [Map](https://example.org) **\n```\n`sample`\n```' : '';
const text = 'Can we reopen `Pier 7` today?' + extra;
const options = [markup ? 'Open `Pier 7`' : 'Open today', 'Wait'];
const report = {}, failures = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'harbor';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Harbor access' }] });
  const ask = await control({ method: 'agent_message', operation_id: 'harbor-ask', topic_id: topic,
    sender: agent, join: true, member: true, whole_topic: true, read: true,
    // A separate choice heading only appears when the message does not
    // already contain the question. Keep the code in that heading.
    body: 'The morning crew inspected the east gate. The ramp is clear.',
    post_args: { intent: 'ask', go_ahead: false, addressees: [actor], divergence_reason: 'Decide when to reopen the pier.',
      ask_wait: { root_id: null, cover_revision: 0, questions: [
        { actor_id: actor, text, options, default: options[0], reason: null },
      ] } } });
  assert.equal(ask.status, 'committed');
  const id = ask.result.message_id;
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['paper', 'black']) for (const surface of ['feed', 'reader']) {
    const reader = surface === 'reader';
    const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => failures.push(error.message));
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=' + topic + '&message=' + id + (reader ? '' : '&land=ask'));
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    const card = page.locator(reader ? '#reader[open]' : '#messages .message-card[data-id="' + id + '"]');
    const panel = card.locator(reader ? '#reader-ask-choices' : '.message-ask-choices');
    await card.waitFor();
    if (!reader && !await panel.isVisible()) await card.locator('.stack-head .stack-who').click();
    const question = panel.locator('.ask-choice-question');
    await question.waitFor();
    for (const type of ['system', 'terminal']) {
      const key = [engine, look, type, surface].join('-');
      await question.evaluate(async (node, type) => {
        document.documentElement.dataset.type = type;
        node.scrollIntoView({ block: 'center', behavior: 'instant' });
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, type);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const linked = !before && !reader && markup;
      const shown = value => linked ? value.replace('[Map](https://example.org)', 'Map') : value;
      assert.equal(await question.textContent(), before ? text : shown('Can we reopen Pier 7 today?' + extra), key);
      assert.equal(await question.locator('em, strong, pre').count(), 0, key);
      assert.deepEqual(await question.locator('a').evaluateAll(nodes => nodes.map(node => node.href)),
        linked ? ['https://example.org/'] : [], key);
      assert.equal(await question.locator('.md-code').count(), before ? 0 : 1, key);
      assert.equal(await panel.locator('.ask-choice-group').getAttribute('aria-label'), shown(text));
      assert.deepEqual(await panel.locator('.ask-choice-label').allTextContents(), options);
      assert.equal(await panel.locator('.ask-choice-group .md-code').count(), 0, key);
      const sample = await card.evaluate(measure, reader);
      report[key] = sample;
      assert.ok(sample.excluded.length >= 4, key);
      if (baseline) assert.deepEqual(sample.excluded, baseline[key].excluded, key);
      if (before) assert.equal(sample.code, null);
      else {
        const code = sample.code;
        assert.equal(code?.text, 'Pier 7', key);
        assert.equal(code.color, sample.expected, key);
        assert.equal(code.weight, '400', key);
        assert.equal(code.background, 'rgba(0, 0, 0, 0)', key);
        assert.equal(code.shadow, 'none', key);
        assert.deepEqual(code.padding, ['0px', '0px', '0px', '0px'], key);
        if (type === 'terminal') assert.ok(Math.abs(code.size / sample.size - .88) < .01, key);
      }
      await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
      console.log(key, 'passed');
    }
    await page.close();
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}

function measure(card, reader) {
  const panel = card.querySelector(reader ? '#reader-ask-choices' : '.message-ask-choices');
  const node = panel.querySelector('.ask-choice-question');
  const code = node.querySelector('code.md-code'), style = code && getComputedStyle(code);
  const probe = document.createElement('span');
  probe.style.color = document.documentElement.dataset.look === 'black'
    ? 'color-mix(in srgb, var(--ink) 76%, transparent)' : 'color-mix(in srgb, var(--accent) 40%, var(--ink))';
  node.append(probe);
  const expected = getComputedStyle(probe).color;
  probe.remove();
  const controls = [...panel.querySelectorAll('.ask-choice-chip, .ask-choice-suffix, .ask-choice-status'),
    card.querySelector(reader ? '#reader-origin' : '.message-author')];
  const excluded = controls.map(el => {
    const css = getComputedStyle(el);
    return [el.className, css.color, css.fontSize, css.fontWeight, css.lineHeight, css.padding, css.backgroundColor];
  });
  return { excluded, expected, size: parseFloat(getComputedStyle(node).fontSize), code: code && {
    text: code.textContent, color: style.color, background: style.backgroundColor, shadow: style.boxShadow,
    weight: style.fontWeight, size: parseFloat(style.fontSize),
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
  } };
}
