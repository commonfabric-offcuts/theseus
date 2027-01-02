// Keep these first-use checks on the path where the user beats the first
// speculative fetch. No dynamic import, stylesheet or data request is mocked.
// check-release.mjs separately exercises the complete browser preload cache.
export async function beforePreload(page) {
  await page.addInitScript(() => {
    const append = HTMLHeadElement.prototype.append;
    HTMLHeadElement.prototype.append = function(...nodes) {
      if (nodes[0]?.matches?.('link[rel=modulepreload][fetchpriority=low]')) return;
      return append.apply(this, nodes);
    };
  });
}
