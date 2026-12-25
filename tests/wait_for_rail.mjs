// Playwright waitForFunction evaluates a string, which the page CSP blocks.
export async function waitForRail(page, predicate, arg) {
  const deadline = Date.now() + 8000;
  while (!await page.evaluate(predicate, arg)) {
    if (Date.now() > deadline) throw Error('Rail did not settle for ' + JSON.stringify(arg));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  }
}
