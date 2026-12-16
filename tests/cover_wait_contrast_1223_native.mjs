import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const [head, tree] = execFileSync('git', ['show', '-s', '--format=%H %T'], { encoding: 'utf8' }).trim().split(' ');
const report = { head, tree, engine, samples: [], pageErrors: [] };
const hues = { green: 'fable', rose: 'aim-spec' };
let browser;

function contrast(ink, fill) {
  const luminance = ([r, g, b, alpha]) => {
    assert.equal(alpha, 255, 'The name and filled choice colors must be opaque.');
    const [red, green, blue] = [r, g, b].map(value => {
      const srgb = value / 255;
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const levels = [luminance(ink), luminance(fill)];
  return (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
}

async function sample(row, setting) {
  const colors = await row.evaluate((wait, state) => {
    const picker = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = value => {
      picker.clearRect(0, 0, 1, 1);
      picker.fillStyle = value;
      picker.fillRect(0, 0, 1, 1);
      return Array.from(picker.getImageData(0, 0, 1, 1).data);
    };
    const author = wait.querySelector('.cover-wait-author');
    const suffix = wait.querySelector('.ask-choice-suffix:not(:empty)');
    const choice = suffix.closest('button');
    const colorsOf = (text, surface) => ({
      ink: rgba(getComputedStyle(text).color),
      fill: rgba(getComputedStyle(surface).backgroundColor),
    });
    return {
      ...(state === 'rest' && { author: colorsOf(author, author) }),
      defaultLabel: colorsOf(choice.querySelector('.ask-choice-label'), choice),
      defaultSuffix: colorsOf(suffix, choice),
    };
  }, setting.state);
  for (const [part, paint] of Object.entries(colors)) {
    report.samples.push({ ...setting, part, ...paint, ratio: contrast(paint.ink, paint.fill) });
  }
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'cover-wait-contrast';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop routes' }] });
  const { message_id: root } = await commit({ method: 'agent_message', source: 'topic', sender: agent, join: true,
    operation_id: '1223-root', topic_id: topic, body: 'Plan the workshop routes.', divergence_reason: 'New fixture subject.' });
  await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
    operation_id: '1223-cover', args: { nature: 'Decision', stands: 'Choose the workshop routes.' } });
  const options = ['River path', 'Ridge path'];
  for (const [hue, sender] of Object.entries(hues)) {
    const cover = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
    const question = `Which route should the ${hue} group use?`;
    await commit({ method: 'agent_message', topic_id: topic, sender, join: true, whole_topic: true,
      operation_id: '1223-ask-' + hue, body: question, post_args: {
        reply_to: root, reply_without_quote: 'This is a choice about the workshop routes.',
        intent: 'ask', addressees: [actor],
        ask_wait: { root_id: root, cover_revision: cover.cover_revision,
          questions: [{ actor_id: actor, text: question, options, default: 'Ridge path', reason: null }] },
      },
    });
  }

  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    for (const look of ['black', 'paper', '']) for (const palette of ['', 'vivid']) {
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, isMobile: phone,
        hasTouch: phone, reducedMotion: 'reduce' });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => report.pageErrors.push(error.message));
        await page.addInitScript(({ look, palette }) => {
          localStorage.setItem('theseus-look', look);
          localStorage.setItem('theseus-agent-colors', palette);
        }, { look, palette });
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        const setting = { width, colorScheme, look: look || 'bookends', palette: palette || 'quiet' };
        assert.deepEqual(await page.evaluate(() => ({
          width: innerWidth, look: document.documentElement.dataset.look || 'bookends',
          palette: document.documentElement.dataset.agentColors || 'quiet',
          colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
        })), setting);
        const block = page.locator('#messages .cover-reader-waits');
        for (const hue of Object.keys(hues)) {
          const row = block.locator('.cover-reader-wait.cover-wait-tagged.agent-' + hue);
          const button = row.getByRole('button', { name: /Ridge path.*default/ });
          await button.waitFor();
          await page.mouse.move(0, 0);
          await sample(row, { ...setting, hue, state: 'rest' });
          if (!phone) {
            await button.hover();
            await sample(row, { ...setting, hue, state: 'hover' });
          }
        }
        if (look === 'black' && colorScheme === 'light') {
          await page.mouse.move(0, 0);
          await block.screenshot({ path: join(output, `black-light-${width}-${setting.palette}.png`) });
        }
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  child.stdin.end();
  const result = await exit;
  await writeFile(join(output, 'contrast.json'), JSON.stringify(report, null, 2) + '\n');
  if (result.code !== 0) throw Error(errors());
}
assert.deepEqual(report.pageErrors, []);
assert.equal(report.samples.length, 192);
assert.deepEqual(report.samples.filter(({ ratio }) => ratio < 4.5).map(({ ratio, ...sample }) => ({
  ...sample, ratio: Number(ratio.toFixed(2)),
})), []);
