// From the checkout under test, use AIM_PLAYWRIGHT_CORE and AIM_CHROME (Chrome for Testing).
// The rail integration check measures rendered links. Each end must also set the
// warning palette independently, including when the wiki editor is outside a dialog.
import assert from 'node:assert/strict';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const surfaces = '<nav class="rail"></nav><aside id="things"></aside>' +
  '<dialog class="notebook-sheet-dialog" open></dialog><div class="wiki-notes-editor"></div>';

async function palettes(page, look, theme) {
  await page.emulateMedia({ colorScheme: theme });
  return page.evaluate(look => {
    const root = document.documentElement;
    if (look) root.dataset.look = look;
    else delete root.dataset.look;
    const read = node => {
      const style = getComputedStyle(node);
      return ['--warn', '--warn-bg', '--alert'].map(key => style.getPropertyValue(key).trim());
    };
    return { page: read(root), ends: [...document.body.children].map(read) };
  }, look);
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    const page = await browser.newPage();
    await page.setContent(surfaces);
    await page.addStyleTag({ path: 'web/aim.css' });
    const light = (await palettes(page, '', 'light')).page;
    const dark = (await palettes(page, '', 'dark')).page;
    assert.ok([...light, ...dark].every(Boolean));
    assert.notDeepEqual(light, dark);
    await page.addStyleTag({ path: 'web/look.css' });
    for (const theme of ['light', 'dark']) {
      const system = theme === 'light' ? light : dark;
      for (const look of ['', 'paper', 'black']) {
        const actual = await palettes(page, look, theme);
        const neutral = ['#ececec', '#1b1b1b', '#ff8a80'];
        const root = look === 'black' ? neutral : system;
        const ends = look === '' ? dark : root;
        assert.deepEqual(actual, { page: root, ends: Array(4).fill(ends) },
          engine.name() + ' ' + (look || 'Bookends') + ' on ' + theme);
      }
    }
  } finally {
    await browser.close();
  }
}
