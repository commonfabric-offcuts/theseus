import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output, mode] = process.argv.slice(2);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit } = fixtureControl(fixture);
const results = [];
const fill = 'rgb(226, 180, 95)';
const ink = 'rgb(27, 20, 4)';
const lightText = 'rgb(128, 91, 25)';
const darkText = 'rgb(240, 207, 142)';

function contrast(left, right) {
  const luminance = color => {
    const linear = color.match(/\d+/g).slice(0, 3).map(value => {
      const channel = Number(value) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const [dark, light] = [luminance(left), luminance(right)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

async function checkLiveCoverCard(page, control, root, label) {
  const cover = page.locator(`#messages [data-dossier="${root}"] > .dossier-cover`);
  await cover.getByRole('button', { name: 'Pop out cover' }).press('Enter');
  const panel = page.locator(`.message-window[data-window-cover="${root}"]`);
  await panel.waitFor();
  if (await panel.getAttribute('data-folded') === 'true') {
    await panel.locator('.message-window-title').press('Enter');
  }
  const reads = Promise.withResolvers();
  await page.route('**/api/command', async route => {
    if (route.request().postDataJSON()?.kind === 'topic.read_through') await reads.promise;
    await route.continue();
  });
  try {
    const id = await control({ method: 'window-header-reply', root });
    const badge = panel.locator(`[data-floating-entry][data-id="${id}"] .cover-window-new-label`);
    await badge.waitFor();
    const colors = await badge.evaluate(el => {
      const card = el.closest('.message-card');
      const style = getComputedStyle(el);
      const surface = [el, el.parentElement, card].find(node =>
        getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)');
      return { text: style.color, background: getComputedStyle(surface).backgroundColor,
        cardBackground: getComputedStyle(card).backgroundColor, onTintedCard: card.classList.contains('agent-card') };
    });
    const ratio = contrast(colors.text, colors.background);
    await writeFile(join(output, label + '-cover-card.json'), JSON.stringify({ ...colors, ratio }, null, 2));
    assert.ok(colors.onTintedCard, label + ' real agent reply');
    assert.ok(ratio >= 4.5, `${label} new label on a real card has ${ratio.toFixed(2)}:1 contrast`);
    await badge.locator('..').screenshot({ path: join(output, label + '-cover-card.png') });
    return { ...colors, ratio };
  } finally {
    reads.resolve();
  }
}

async function checkReviewSignals(page, label, text, soft) {
  const signals = await page.evaluate(() => {
    const sample = document.createElement('div');
    sample.innerHTML = `
      <div class="message-window" data-window-cover>
        <div class="cover-window-messages">
          <article class="message-card agent-card agent-olive" data-cover-window-new>
            <header class="message-author"><span class="cover-window-new-label">new</span></header>
          </article>
        </div>
      </div>
      <aside class="rail"><section class="archive-shelf"><span class="shelf-new">3 new</span></section></aside>
      <div class="notebook-window"><div class="notebook-window-page">
        <a href="#" class="deck-bubble deck-unread">2</a>
      </div></div>`;
    document.body.append(sample);
    const style = (selector, pseudo) => getComputedStyle(sample.querySelector(selector), pseudo);
    const deck = () => [style('.deck-unread').color, style('.deck-unread', '::after').backgroundColor,
      style('.notebook-window-page').backgroundColor];
    const root = document.documentElement;
    const bookends = deck();
    root.dataset.look = 'paper';
    const paper = deck();
    delete root.dataset.look;
    const cover = [style('.cover-window-new-label').color, style('.message-card').outlineColor,
      style('.cover-window-new-label').backgroundColor];
    const shelf = [style('.shelf-new').color, style('.rail').backgroundColor];
    sample.remove();
    return { cover, shelf, bookends, paper };
  });
  const { cover, shelf, bookends, paper } = signals;
  assert.deepEqual([cover.slice(0, 2), shelf[0], bookends.slice(0, 2), paper.slice(0, 2)],
    [[text, fill], darkText, [darkText, fill], [lightText, fill]], label + ' review signals');
  assert.equal(cover[2], soft);
  for (const colors of [cover, shelf, bookends, paper]) {
    assert.ok(contrast(colors[0], colors.at(-1)) >= 4.5, label + ' review contrast');
  }
  return signals;
}

await mkdir(output, { recursive: true });
try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'for-you-topic-header' });
  const { cover } = await control({ method: 'window-header-case' });
  for (const [width, launcher] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    if (phone && mode === 'cover-only') continue;
    const browser = await launcher.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const colorScheme of ['light', 'dark']) {
        const label = `${width}-${colorScheme}`;
        const dark = colorScheme === 'dark';
        const text = dark ? darkText : lightText;
        const soft = dark ? 'rgb(61, 52, 32)' : 'rgb(255, 244, 217)';
        const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme,
          hasTouch: phone, reducedMotion: 'reduce' });
        page.setDefaultTimeout(10000);
        try {
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.goto(origin + '/?topic=t1');
          await page.locator('body[data-ready=true]').waitFor();
          if (mode === 'cover-only') {
            const coverCard = await checkLiveCoverCard(page, control, cover, label);
            assert.deepEqual(errors, []);
            results.push({ label, coverCard });
            continue;
          }
          const reviewSignals = await checkReviewSignals(page, label, text, soft);
          if (mode === 'review-only') {
            assert.deepEqual(errors, []);
            results.push({ label, reviewSignals });
            continue;
          }
          const trigger = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
          await trigger.waitFor();
          const shown = await trigger.evaluate((button, onPhone) => {
            const marker = getComputedStyle(button.querySelector(onPhone ? '.for-you-chip-mark' : '.topic-header-wait-mark'));
            return [getComputedStyle(button).color, marker.color, marker.backgroundColor];
          }, phone);
          assert.deepEqual(shown, [text, ink, fill], label + ' topic header');
          await page.screenshot({ path: join(output, label + '-header.png') });

          if (phone) await page.locator('#rail-open').tap();
          const row = page.locator('#outline a[data-topic-id="t-for-you-elsewhere"]');
          const outcome = page.locator('#outline .ol-outcome').filter({ hasText: 'Release work' }).locator('.ol-disclosure');
          if (!await row.isVisible() && await outcome.getAttribute('aria-expanded') === 'false') {
            await (phone ? outcome.tap() : outcome.click());
          }
          const marker = row.locator('.topic-state.mine');
          await marker.waitFor();
          const rail = await marker.evaluate(el => {
            const badge = getComputedStyle(el, '::before');
            return { count: el.textContent, label: el.getAttribute('aria-label'), color: getComputedStyle(el).color,
              border: getComputedStyle(el).borderTopWidth, mark: [badge.content, badge.width, badge.color, badge.backgroundColor],
              titleEnds: el.parentElement.querySelector('.topic-rail-title')?.getBoundingClientRect().right,
              starts: el.getBoundingClientRect().left, ends: el.getBoundingClientRect().right,
              unreadStarts: el.parentElement.querySelector('.unread-count')?.getBoundingClientRect().left,
              background: getComputedStyle(el.closest('.rail')).backgroundColor };
          });
          assert.equal(rail.count, '7', label + ' rail wait count');
          assert.match(rail.label, /7 questions/);
          assert.equal(rail.color, darkText, label + ' Bookends rail uses the dark palette');
          assert.ok(contrast(rail.color, rail.background) >= 4.5);
          assert.equal(rail.border, '0px');
          assert.deepEqual(rail.mark, ['"?"', '15px', ink, fill]);
          assert.ok(rail.titleEnds <= rail.starts, label + ' title leaves room for the badge');
          if (rail.unreadStarts !== undefined) assert.ok(Math.abs(rail.unreadStarts - rail.ends) <= 5,
            `${label} wait and unread counters share the trailing edge: ${JSON.stringify(rail)}`);
          await page.screenshot({ path: join(output, label + '-rail.png') });

          // Colours on transient surfaces are checked with their actual stylesheets
          // and small examples of their markup. Dossier marks use the real renderer.
          const styles = await page.evaluate(async () => {
            const { makeDossierListRow, paintDossierListRow } = await import('/dossier-list-row.mjs');
            const sample = document.createElement('div');
            sample.innerHTML = `
              <div id="topic-people"><span class="person-pill"><button class="pill-wait-count">2</button></span></div>
              <span class="row-pill" data-state="waiting">Waiting on you</span>
              <span class="outcome-light" data-light="waiting"></span>
              <span class="unread-count">2</span>
              <div class="reply-stack agent-rose" data-color="agent">
                <span class="stack-new">new</span><span class="stack-fresh">new</span>
              </div>
              <div class="message-window"><span class="message-window-new">new</span></div>
              <span class="message-visit-new">new</span>
              <div class="new-line">New above</div>
              <button class="new-below">↓ 2 new</button><button class="new-above">↑ 2 new</button>
              <a class="health-link red">Health</a><button class="primary">Send</button>`;
            const dossier = makeDossierListRow(document, 'button');
            sample.append(dossier.button);
            document.body.append(sample);
            const style = (el, pseudo) => {
              const value = getComputedStyle(el, pseudo);
              return [value.color, value.backgroundColor];
            };
            const read = (selector, pseudo) => style(sample.querySelector(selector), pseudo);
            paintDossierListRow(dossier, { title: 'Dossier', unread: 21, waits: true });
            const waiting = [dossier.unread.textContent, ...style(dossier.unread)];
            paintDossierListRow(dossier, { title: 'Dossier', unread: 21, waits: false });
            const fresh = [dossier.unread.textContent, style(dossier.unread, '::before')[1], dossier.button.getAttribute('aria-label')];
            const colors = {
              agent: read('.pill-wait-count'), row: read('.row-pill'), light: read('.outcome-light')[1],
              count: read('.unread-count'), current: read('.new-line'), line: read('.new-line', '::before')[1],
              newTags: ['.stack-new', '.stack-fresh', '.message-window-new', '.message-visit-new'].map(selector => read(selector)),
              below: read('.new-below'), above: read('.new-above'), waiting, fresh,
              alert: read('.health-link')[0], send: read('.primary')[1],
            };
            sample.remove();
            return colors;
          });
          const expectedCount = dark ? ['rgb(207, 214, 211)', 'rgb(44, 53, 56)'] : ['rgb(56, 66, 71)', 'rgb(231, 232, 232)'];
          assert.deepEqual(styles.count, expectedCount);
          assert.deepEqual(styles.agent, [ink, fill]);
          assert.deepEqual(styles.row, [text, soft]);
          assert.equal(styles.light, fill);
          assert.equal(styles.current[0], text);
          assert.equal(styles.line, fill);
          assert.deepEqual(styles.newTags.map(tag => tag[0]), [text, text, ink, text]);
          assert.deepEqual(styles.newTags[2], [ink, fill]);
          for (const tag of styles.newTags.slice(0, 2)) {
            assert.deepEqual(tag, [text, soft]);
            assert.ok(contrast(...tag) >= 4.5);
          }
          assert.deepEqual(styles.below, [ink, fill]);
          assert.deepEqual(styles.above, [ink, fill]);
          assert.deepEqual(styles.waiting, ['21', ink, fill]);
          assert.deepEqual(styles.fresh, ['', fill, 'Dossier, 21 new']);
          assert.equal(styles.alert, dark ? 'rgb(255, 138, 128)' : 'rgb(180, 35, 24)');
          assert.equal(styles.send, dark ? 'rgb(78, 155, 133)' : 'rgb(35, 105, 94)');
          assert.ok(contrast(...styles.row) >= 4.5);
          assert.ok(contrast(...styles.agent) >= 4.5);
          assert.ok(contrast(...styles.count) >= 4.5);
          const coverCard = phone ? null : await checkLiveCoverCard(page, control, cover, label);
          assert.deepEqual(errors, []);
          results.push({ label, rail, styles, reviewSignals, coverCard,
            contrast: { filled: contrast(ink, fill), soft: contrast(text, soft) } });
        } finally { await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, fixture: ended }, null, 2));
}
