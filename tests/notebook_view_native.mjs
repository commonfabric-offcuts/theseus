import assert from 'node:assert/strict';

// A topic's page link opens the remembered view (Text on a fresh page).
// Use the sheet's own menu, including on a docked sheet without inline tools.
export const sheet = '#notebook-sheet-dialog';
export const sheetPage = sheet + ' .notebook-sheet-page:not([hidden])';
export const pageAction = key => `.message-menu-list.notebook-palette [data-notebook-action="${key}"]`;

export async function chooseSheetAction(p, until, key, press = selector => p.point(selector)) {
  const more = sheet + ' button.notebook-menu', choice = pageAction(key);
  const available = selector => p.evaluate(`(b => b && !b.disabled && b.getClientRects().length)(document.querySelector(${JSON.stringify(selector)}))`);
  await until(() => available(more), 'the Notebook sheet menu is available');
  await press(more);
  await until(() => available(choice), 'the sheet offers ' + key);
  await press(choice);
  await until(() => p.evaluate("!document.querySelector('.message-menu-list.notebook-palette')"), 'the Notebook menu closes');
}

export async function showSheetCards(p, until, press) {
  await chooseSheetAction(p, until, 'cards', press);
  assert.equal(await p.evaluate(`document.querySelector('${sheetPage} .notebook-text-panel').hidden`), true, 'Cards replaces Text');
}
