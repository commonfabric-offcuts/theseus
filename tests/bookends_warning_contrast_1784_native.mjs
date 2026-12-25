// From the checkout under test, use AIM_PLAYWRIGHT_CORE and AIM_CHROME (Chrome for Testing).
// The rail integration check measures rendered links. Each end must also set the
// warning palette independently, including when the wiki editor is outside a dialog.
import assert from 'node:assert/strict';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const surfaces = '<nav class="rail"></nav><aside id="things">' +
  '<button class="open-dossier-row" data-title-star><span class="open-dossier-title">Title</span></button>' +
  '<span class="open-dossier-mark" data-state="starred">★</span></aside>' +
  '<dialog class="notebook-sheet-dialog" open></dialog><div class="wiki-notes-editor"></div>';

async function palettes(page, look, theme) {
  await page.emulateMedia({ colorScheme: theme });
  return page.evaluate(look => {
    const root = document.documentElement;
    if (look) root.dataset.look = look;
    else delete root.dataset.look;
    const read = node => {
      const style = getComputedStyle(node);
      return ['--warn', '--warn-bg', '--alert', '--stack-star'].map(key => style.getPropertyValue(key).trim());
    };
    return { page: read(root), ends: [...document.body.children].map(read) };
  }, look);
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    const page = await browser.newPage();
    await page.setContent(surfaces);
    for (const sheet of ['aim', 'rails', 'stack-look']) {
      await page.addStyleTag({ path: 'web/' + sheet + '.css' });
    }
    const light = (await palettes(page, '', 'light')).page;
    const dark = (await palettes(page, '', 'dark')).page;
    assert.ok([...light, ...dark].every(Boolean));
    assert.notDeepEqual(light, dark);
    await page.addStyleTag({ path: 'web/look.css' });
    for (const theme of ['light', 'dark']) {
      const system = theme === 'light' ? light : dark;
      for (const look of ['', 'paper', 'black']) {
        const actual = await palettes(page, look, theme);
        const neutral = ['#ececec', '#1b1b1b', '#ff8a80', '#ececec'];
        const root = look === 'black' ? neutral : system;
        const ends = look === '' ? dark : root;
        const label = engine.name() + ' ' + (look || 'Bookends') + ' on ' + theme;
        assert.deepEqual(actual, { page: root, ends: Array(4).fill(ends) }, label);
        // Both Dossiers stars prefer --stack-star over the --warn fallback.
        const stars = await page.evaluate(() => [
          getComputedStyle(document.querySelector('.open-dossier-title'), '::before').color,
          getComputedStyle(document.querySelector('.open-dossier-mark')).color,
        ]);
        const expected = 'rgb(' + Buffer.from(ends[3].slice(1), 'hex').join(', ') + ')';
        assert.deepEqual(stars, [expected, expected], label + ' Dossiers stars');
      }
    }
  } finally {
    await browser.close();
  }
}
