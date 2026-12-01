import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode = 'candidate'] = process.argv.slice(2);
assert.ok(output && ['baseline', 'candidate'].includes(mode));
const engine = process.env.AIM_BROWSER ?? 'chromium';
assert.ok(['chromium', 'webkit'].includes(engine));
const browsers = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { mode, cases: [], errors: [] };

const table = (labels, values) => [labels, labels.map(() => '---'), values]
  .map(row => '| ' + row.join(' | ') + ' |').join('\n');
const short = table(['Work', 'Current plan'], ['Seeds',
  'Count the new seedlings and record the ones ready to move. Check the water line and write down what needs a second visit.']);
const wide = table(Array.from({ length: 10 }, (_, n) => 'Plot ' + (n + 1)),
  Array.from({ length: 10 }, () => 'Ready for watering'));

const measure = table => table.evaluate(el => {
  const width = node => node.getBoundingClientRect().width;
  const wrap = el.closest('.md-table-wrap'), body = wrap.parentElement;
  const style = getComputedStyle(body);
  const bodyWidth = body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return { table: width(el), wrap: width(wrap), body: bodyWidth,
    columns: [...el.tHead.rows[0].cells].map(width), layout: getComputedStyle(el).tableLayout,
    overflow: wrap.scrollWidth - wrap.clientWidth, pageOverflow: document.documentElement.scrollWidth - innerWidth };
});

let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  const topic = 'native-message-tables';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Weekend garden work' }] });
  const samples = [];
  for (const [key, prefix, markdown] of [['plan', 'A plan for the weekend.', short], ['plots', 'The ten garden plots.', wide]]) {
    const sent = await control({ method: 'agent_message', operation_id: 'message-table-' + key,
      sender: agent, topic_id: topic, body: prefix + '\n\n' + markdown, read: true, source: 'topic',
      join: key === 'plan', divergence_reason: 'Independent fixture for message tables.' });
    assert.equal(sent.status, 'committed', JSON.stringify(sent));
    samples.push({ key, id: sent.result.message_id });
  }
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browserVersion = browser.version();
  for (const width of [1280, 760, 390]) for (const theme of ['light', 'dark']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme: theme,
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    try {
      const capture = async (sample, surface, page, body) => {
        const contents = body.locator('.md-table');
        await contents.waitFor();
        const dims = await measure(contents);
        report.cases.push({ width, theme, surface, sample: sample.key, ...dims });
        assert.ok(dims.pageOverflow <= 1, JSON.stringify(dims));
        if (mode === 'candidate' && !phone) {
          assert.equal(dims.layout, 'auto');
          assert.ok(Math.abs(dims.wrap - dims.body) <= 1, JSON.stringify(dims));
          if (sample.key === 'plan') {
            assert.ok(Math.abs(dims.table - dims.wrap) <= 1, JSON.stringify(dims));
            assert.ok(dims.columns[0] < 100 && dims.columns[1] > 256, JSON.stringify(dims));
          } else {
            assert.ok(dims.columns.every(size => size >= 127) && dims.overflow > 0, JSON.stringify(dims));
            const wrap = body.locator('.md-table-wrap');
            await wrap.hover();
            await page.mouse.wheel(250, 0);
            await page.waitForFunction(({ surface, id }) => {
              const parent = surface === 'reader' ? document.querySelector('#source-body')
                : document.querySelector(`.message-card[data-id="${id}"] .message-preview`);
              return parent?.querySelector('.md-table-wrap').scrollLeft > 0;
            }, { surface, id: sample.id });
            await wrap.evaluate(node => { node.scrollLeft = 0; });
            await page.mouse.move(0, 0);
          }
        }
        if (phone) {
          assert.equal(dims.layout, 'fixed');
          assert.ok(Math.abs(dims.table - dims.wrap) <= 1 && dims.overflow <= 1, JSON.stringify(dims));
        }
        await body.screenshot({ path: join(output, `${width}-${theme}-${surface}-${sample.key}.png`),
          animations: 'disabled' });
      };
      for (const sample of samples) {
        for (const [surface, route, selector] of [
          ['feed', { topic }, `#messages .message-card[data-id="${sample.id}"] > .message-preview`],
          ['reader', { topic, message: sample.id }, '#reader[open] #source-body'],
        ]) {
          const page = await context.newPage();
          try {
            page.setDefaultTimeout(8000);
            page.on('pageerror', error => report.errors.push(error.message));
            await page.goto(origin + '/?' + new URLSearchParams(route));
            await page.locator('body[data-ready=true]').waitFor();
            await capture(sample, surface, page, page.locator(selector));
          } finally {
            await page.close();
          }
        }
      }
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null }, errors());
  assert.equal(errors(), '');
}
