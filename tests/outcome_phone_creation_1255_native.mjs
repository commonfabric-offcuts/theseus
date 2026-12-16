import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine] = process.argv.slice(2);
const playwright = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const report = {
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  engine, runs: [],
};
await mkdir(output, { recursive: true });

function measure(row) {
  const box = element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  };
  const title = row.querySelector('.ol-title');
  const status = row.querySelector('.standing');
  return {
    row: box(row), title: box(title), fits: title.scrollWidth <= title.clientWidth,
    status: box(status),
    balloon: box(row.querySelector('.ol-conversation-control')),
    folder: box(row.querySelector('.ol-new-folder')),
    topic: box(row.querySelector('.ol-new-topic')),
  };
}

const right = box => box.x + box.width;
const bottom = box => box.y + box.height;
const sameLine = (a, b) => a.y < bottom(b) && b.y < bottom(a);

async function check(browser, width, look) {
  const phone = width === 390;
  const run = { width, look, pageErrors: [], opened: [] };
  report.runs.push(run);
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outcome_balloon_1239.py', '--phone-creation']);
  const { control, exit, errors } = fixtureControl(fixture);
  const context = await browser.newContext({
    viewport: { width, height: 900 }, colorScheme: look === 'black' ? 'dark' : 'light',
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce',
  });
  try {
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    const { origin, empty_conversation: conversation } = await control({ method: 'ready' });
    await control({ method: 'asks' });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', error => run.pageErrors.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    if (phone) await press(page.locator('#rail-open'));
    const outcome = page.locator('.ol-outcome[data-workspace-id="empty"]');
    const row = outcome.locator(':scope > .ol-row');
    const name = row.locator('.ol-name');
    const disclosure = row.locator('.ol-disclosure');
    const folder = row.locator('.ol-new-folder');
    const topic = row.locator('.ol-new-topic');
    const balloon = row.locator('.ol-conversation-control');
    await balloon.waitFor();
    assert.equal(await balloon.getAttribute('aria-label'), 'Good life, its page');
    assert.equal(await folder.getAttribute('aria-label'), 'New folder in Good life');
    assert.equal(await topic.getAttribute('aria-label'), 'New topic in Good life');
    const other = page.locator('.ol-outcome[data-workspace-id="short"] > .ol-row');
    await other.getByText('12', { exact: true }).waitFor();
    assert.equal((await other.evaluate(measure)).fits, true, 'the folded row fits with an unread count of 12');
    if (phone) {
      assert.equal(await row.locator('.ol-pencil:visible').count(), 0);
      assert.equal(await other.locator('.ol-pencil:visible').count(), 0);
    }

    // Reopen twice using the native disclosure control.
    for (let repetition = 0; repetition < 2; repetition++) {
      await press(disclosure);
      await outcome.and(page.locator('[data-open]')).waitFor();
      assert.equal(await row.locator('.ol-title').textContent(), 'Good life');
      const geometry = await row.evaluate(measure);
      run.opened.push(geometry);
      const { title, status, balloon: balloonBox, folder: folderBox, topic: topicBox } = geometry;
      assert(geometry.fits, 'the open outcome title fits');
      assert(sameLine(balloonBox, title));
      assert(right(title) <= balloonBox.x + 1);
      assert(right(folderBox) <= topicBox.x + 1);
      const visible = [title, balloonBox, folderBox, topicBox];
      if (phone) visible.push(status);
      for (const box of visible) {
        assert(box.x >= geometry.row.x - 1 && right(box) <= right(geometry.row) + 1);
      }
      if (phone) {
        assert.match(await row.locator('.standing').textContent(), /^Quiet(?: since .+)?$/);
        assert(sameLine(status, folderBox) && sameLine(status, topicBox), 'both creation buttons share the status line');
        assert(bottom(balloonBox) <= folderBox.y + 1, 'the balloon is above the creation controls');
        assert(right(status) <= folderBox.x + 1, 'the status does not run under either control');
        assert([folderBox, topicBox, balloonBox].every(box => box.width >= 44 && box.height >= 44));
      } else {
        assert(sameLine(title, folderBox) && sameLine(title, topicBox), 'desktop creation controls stay on the title line');
      }
      if (!repetition) await press(disclosure);
    }
    await row.screenshot({ path: join(output, `${width}-${look}-open.png`) });

    await name.focus();
    await page.keyboard.press('ArrowDown');
    assert(await balloon.evaluate(node => node === document.activeElement));
    await page.keyboard.press('ArrowLeft');
    assert(await name.evaluate(node => node === document.activeElement));

    await press(topic);
    const pencil = outcome.getByRole('textbox', { name: 'Title of the new topic in Good life' });
    await pencil.waitFor();
    await pencil.press('Escape');
    await pencil.waitFor({ state: 'hidden' });
    await press(folder);
    const folderName = outcome.getByRole('textbox', { name: 'Folder name' });
    await folderName.waitFor();
    await folderName.fill('Phone layout folder');
    await folderName.press('Enter');
    await outcome.getByRole('treeitem', { name: 'Phone layout folder', exact: true }).waitFor();
    await press(balloon);
    await page.waitForURL(url => url.searchParams.get('topic') === conversation);
    assert.deepEqual(run.pageErrors, []);
  } finally {
    await context.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) await check(browser, width, look);
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
