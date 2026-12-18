import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-frame-fixture', '--wiki-proposed-fixture', '--wiki-new-wiki-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const [head, tree] = execFileSync('git', ['show', '-s', '--format=%H %T'], { encoding: 'utf8' }).trim().split(' ');
const report = { head, tree, engine, checks: [], errors: [] };
let browser;

function textContrast(element) {
  const painter = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = color => {
    painter.clearRect(0, 0, 1, 1);
    painter.fillStyle = color;
    painter.fillRect(0, 0, 1, 1);
    return Array.from(painter.getImageData(0, 0, 1, 1).data, value => value / 255);
  };
  const over = (front, back) => {
    const covered = back[3] * (1 - front[3]);
    const opacity = front[3] + covered;
    if (opacity === 0) return [0, 0, 0, 0];
    return [...front.slice(0, 3).map((value, channel) =>
      (value * front[3] + back[channel] * covered) / opacity), opacity];
  };
  const luminance = color => {
    const [red, green, blue] = color.map(value =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };

  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const matches = [];
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const label = text.textContent.trim();
    if (!label) continue;
    const owner = text.parentElement;
    if (owner.closest('.sr-only, .new-wiki-hidden-label, svg, [hidden]')) continue;
    const range = new Range();
    range.selectNodeContents(text);
    if (!range.getClientRects().length || getComputedStyle(owner).visibility !== 'visible') continue;

    const ink = getComputedStyle(owner).color;
    let foreground = rgba(ink);
    let background = [0, 0, 0, 0];
    for (let node = owner; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const fill = rgba(style.backgroundColor);
      foreground = over(foreground, fill);
      background = over(background, fill);
      foreground[3] *= Number(style.opacity);
      background[3] *= Number(style.opacity);
    }
    const screen = getComputedStyle(document.documentElement).colorScheme.includes('dark') &&
      matchMedia('(prefers-color-scheme: dark)').matches ? [0, 0, 0, 1] : [1, 1, 1, 1];
    const lightness = [luminance(over(foreground, screen)), luminance(over(background, screen))];
    matches.push({ label, ink, ratio: (Math.max(...lightness) + 0.05) / (Math.min(...lightness) + 0.05) });
  }
  return matches;
}

try {
  const { origin } = await control({ method: 'ready' });
  const notebook = await control({ method: 'agent_page', operation_id: '1094-notebook', item_id: '1094-notebook',
    topic_id: 't1', title: 'Travel notes', body: 'Planning\nThe earlier trip took a train.' });
  assert.equal(notebook.status, 'committed');
  await control({ method: 'wiki_proposed_setup', notebook: '1094-notebook' });
  await control({ method: 'wiki_frame_setup' });
  await control({ method: 'wiki_new_researcher' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const look of ['paper', 'black']) {
    for (const scheme of ['light', 'dark']) {
      const pairing = look + '-' + scheme;
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
      page.setDefaultTimeout(9000);
      page.on('pageerror', error => report.errors.push({ pairing, message: error.message }));
      try {
        const sample = async (control, surface, state) => {
          const rows = await control.evaluate(textContrast);
          for (const row of rows) report.checks.push({ pairing, surface, state, ...row });
        };
        const buttons = async (scope, surface) => {
          const controls = await scope.locator('button:visible').all();
          assert.ok(controls.length, surface + ' did not render any controls');
          for (const button of controls) {
            await page.mouse.move(0, 0);
            const disabled = await button.isDisabled();
            await sample(button, surface, disabled ? 'disabled' : 'rest');
            await button.hover();
            await sample(button, surface, disabled ? 'disabled hover' : 'hover');
          }
        };
        const shot = name => page.screenshot({ path: join(output, pairing + '-' + name + '.png') });
        const knowledge = page.locator('#topic-knowledge');
        const tab = page.getByRole('tab', { name: /^Knowledge/ });
        const frame = knowledge.locator('.wiki-page-frame');
        const back = frame.getByRole('button', { name: '‹ Wikis', exact: true });
        await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await tab.click();
        const newWiki = knowledge.getByRole('button', { name: '＋ New wiki…', exact: true });
        await newWiki.waitFor();
        for (const heading of await knowledge.locator('.knowledge-eyebrow:visible,.knowledge-summary:visible,h2:visible').all()) {
          await sample(heading, 'Knowledge headings', 'rest');
        }
        await sample(tab, 'Knowledge tab', 'rest');
        await tab.hover();
        await sample(tab, 'Knowledge tab', 'hover');
        await buttons(knowledge, 'Knowledge home');
        await shot('knowledge');

        await knowledge.getByRole('button', { name: 'Rivera household', exact: true }).click();
        await frame.getByRole('heading', { name: 'Rivera household', exact: true }).waitFor();
        await buttons(frame, 'Wiki overview');
        await frame.getByRole('button', { name: /^✦ Proposed/ }).click();
        const proposed = frame.locator('.wiki-proposal-queue');
        await proposed.getByRole('button', { name: 'All', exact: true }).click();
        const proposal = proposed.getByRole('checkbox', { name: 'Select The earlier trip took a train.' });
        await proposal.waitFor();
        await buttons(frame, 'Proposed');
        await proposal.check();
        await proposed.getByRole('button', { name: /set aside.*show/ }).click();
        await proposed.getByRole('button', { name: 'Keep this', exact: true }).waitFor();
        await buttons(frame, 'Proposed with selection and Set aside');

        await frame.getByRole('button', { name: '＋ New page', exact: true }).click();
        const newPage = page.getByRole('dialog', { name: 'New page' });
        await newPage.waitFor();
        const photo = newPage.locator('.wiki-new-photo-circle');
        await photo.hover();
        assert.equal(await photo.innerText(), '＋');
        await buttons(newPage, 'New page');
        await newPage.getByLabel('Name', { exact: true }).fill('Sam Rivera');
        await buttons(newPage, 'New page with a name');
        await shot('new-page');
        await newPage.getByRole('button', { name: 'Cancel', exact: true }).click();

        await back.click();
        await knowledge.getByRole('button', { name: 'Harbor Field Guide Learns', exact: true }).click();
        await frame.getByRole('button', { name: /Restore the pier/ }).click();
        await frame.getByRole('button', { name: 'Fields', exact: true }).waitFor();
        await buttons(frame, 'Wiki page');
        await back.click();

        await newWiki.click();
        const sheet = page.getByRole('dialog', { name: 'New wiki' });
        await sheet.getByLabel('Name', { exact: true }).fill('Field observations');
        await buttons(sheet, 'New wiki Keeps');
        await sheet.getByRole('radio', { name: /Learns a subject/ }).check();
        await sheet.getByLabel('Question 1', { exact: true }).fill('What changed this year?');
        await sheet.getByRole('button', { name: '＋ Add', exact: true }).click();
        await buttons(sheet, 'New wiki Learns');
        await shot('new-wiki');
        const wikiName = 'Field observations ' + pairing;
        await sheet.getByLabel('Name', { exact: true }).fill(wikiName);

        // Keep the real request in flight so the browser renders the disabled controls.
        let releaseCreate;
        const createHeld = new Promise(resolve => { releaseCreate = resolve; });
        await page.route('**/api/command', async route => {
          if (route.request().postDataJSON().kind === 'wiki.create') await createHeld;
          await route.continue();
        });
        const create = sheet.getByRole('button', { name: 'Create wiki', exact: true });
        try {
          const createRequest = page.waitForRequest(request => request.method() === 'POST' &&
            request.url().endsWith('/api/command') && request.postDataJSON().kind === 'wiki.create');
          await create.click();
          await createRequest;
          assert.equal(await create.isDisabled(), true);
          assert.equal(await sheet.getByRole('button', { name: '＋ Add', exact: true }).isDisabled(), true);
          await buttons(sheet, 'New wiki while saving');
        } finally {
          releaseCreate();
        }
        await sheet.waitFor({ state: 'hidden' });
        await frame.getByRole('heading', { name: wikiName, exact: true }).waitFor();
      } finally {
        await page.context().close();
      }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  await writeFile(join(output, 'contrast.json'), JSON.stringify(report, null, 2) + '\n');
  if (result.code !== 0) throw Error(errors());
}

const failures = report.checks.filter(sample => sample.ratio < 4.5);
assert.deepEqual(report.errors, []);
assert.ok(report.checks.length >= 200, 'The matrix should cover all four pairings and all surfaces');
assert.deepEqual(failures.map(({ pairing, surface, label, state, ratio }) =>
  [pairing, surface, label, state, Number(ratio.toFixed(2))]), []);
process.stdout.write(`${report.checks.length} Knowledge and Wiki contrast samples passed in ${engine}.\n`);
