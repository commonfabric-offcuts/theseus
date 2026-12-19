// Run from either checkout with OUTPUT [chromium|webkit]. Measure the rendered
// name on its own pill, excluding the header's hidden width-measurement copies.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'look.css', 'agent-colors.css']);
const [head, tree] = execFileSync('git', ['show', '-s', '--format=%H %T'], { encoding: 'utf8' }).trim().split(' ');
const report = { engine, head, tree, build, samples: [], errors: [] };

function luminance(rgb) {
  const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(rgb);
  assert.ok(channels, 'Expected opaque sRGB, got ' + rgb);
  const [r, g, b] = channels.slice(1).map(value => {
    const c = Number(value) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function sample(page, origin, { surface, width, look, colorScheme }) {
  const label = [surface, width, look, colorScheme].join('-');
  page.on('pageerror', err => report.errors.push(label + ' ' + err.message));
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await verifyPencilBuild(page, build);
  await page.evaluate(() => window.scrollTo(0, 0));
  const roster = page.locator('.topic-header-roster');
  await roster.locator('#participants .chips > .person-pill').first().waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const folded = surface === 'folded';
  if (folded) {
    const more = roster.locator('.topic-header-more');
    if (width === 390) await more.tap();
    else await more.click();
  }
  const pills = roster.locator((folded ? '.topic-header-folded-pills' : '#participants .chips') + ' > .person-pill:visible');
  await pills.filter({ hasText: /^Lin$/ }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-look'), look);
  assert.ok(await page.evaluate(scheme => matchMedia('(prefers-color-scheme: ' + scheme + ')').matches, colorScheme));
  await page.screenshot({ path: join(output, label + '.png') });
  for (const mode of ['quiet', 'vivid', 'grey']) {
    const paints = await pills.evaluateAll((elements, mode) => {
      const root = document.documentElement;
      if (mode === 'vivid') root.dataset.agentColors = 'vivid';
      else delete root.dataset.agentColors;
      if (mode === 'grey') root.dataset.agentPills = 'grey';
      else delete root.dataset.agentPills;
      const color = document.createElement('span').style;
      return elements.map(el => {
        const name = el.querySelector('.pill-name');
        const style = getComputedStyle(el);
        const token = key => style.getPropertyValue('--' + key).trim();
        const role = el.matches('.own-pill') ? 'viewer' : el.matches('.agent-pill') ? 'agent' : 'other';
        color.backgroundColor = token('agent-tag');
        const darkTints = color.backgroundColor === style.backgroundColor && ['card', 'tag', 'hover'].every(key =>
          token('agent-' + key) && token('agent-' + key) === token(mode + '-' + key));
        return { role, name: name.textContent, ink: getComputedStyle(name).color, fill: style.backgroundColor,
          edge: style.boxShadow, darkTints };
      });
    }, mode);
    assert.deepEqual([...new Set(paints.map(p => p.role))].sort(), ['agent', 'other', 'viewer'], label);
    for (const paint of paints) {
      const levels = [luminance(paint.ink), luminance(paint.fill)];
      const ratio = (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
      report.samples.push({ label, mode, ...paint, ratio });
      const where = [label, mode, paint.name].join(' ');
      if (ratio < 4.5) report.errors.push(where + ' contrast ' + ratio);
      if (look !== 'black') continue;
      if (paint.role === 'viewer' && (paint.fill !== 'rgb(0, 0, 0)' ||
          !paint.edge.includes('rgb(42, 42, 42)') || !paint.edge.includes('0px 0px 0px 1px'))) {
        report.errors.push(where + ' viewer edge ' + paint.edge);
      }
      if (paint.role === 'agent' && (mode === 'grey' ? paint.fill !== 'rgb(42, 42, 42)' : !paint.darkTints)) {
        report.errors.push(where + ' wrong agent palette');
      }
    }
  }
}

const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const surface of ['header', 'folded']) {
    const flag = surface === 'header' ? '--topic-pill-actions' : '--topic-pill-menu';
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', flag]);
    const { control, exit, errors } = fixtureControl(fixture);
    try {
      const { origin } = await control({ method: 'ready' });
      for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const colorScheme of ['light', 'dark']) {
        const phone = width === 390;
        const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
          isMobile: phone, hasTouch: phone, colorScheme, reducedMotion: 'reduce' });
        try { await sample(page, origin, { surface, width, look, colorScheme }); }
        finally { await page.close(); }
      }
    } finally {
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
console.log(engine, report.samples.length, 'samples, minimum contrast', Math.min(...report.samples.map(p => p.ratio)));
assert.deepEqual(report.errors, []);
