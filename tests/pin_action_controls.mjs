// Native pin checks also run against the pre-header control.
export async function openPinMenu(panel, press) {
  const more = panel.locator('.topic-pin-menu');
  if (await more.isVisible()) return press(more);
  // Avoid a WebKit secondary press on a word, which selects it.
  await panel.locator('.topic-pin-head-icon').click({ button: 'right' });
}

export async function launchPinnedWindow(page) {
  const panel = page.locator('.topic-pin-panel:visible');
  const direct = panel.locator('.topic-pin-launch');
  if (await direct.isVisible()) return direct.click();
  await openPinMenu(panel, node => node.click());
  await page.getByRole('menuitem', { name: 'Open in window', exact: true }).click();
}
