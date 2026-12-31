// Only the reader's three choices belong in the opening. The page, its
// sections and their styles are loaded by You. Never store topic content.
export function readingOptions(win, { instance_id, actor }) {
  const key = 'clew.reading.v1:' + JSON.stringify([instance_id, actor]);
  const flags = ['shrink', 'unlit', 'expanded'];
  let saved, temporary = false;
  try { saved = win.localStorage.getItem(key); }
  catch { temporary = true; }
  let values;
  try { values = JSON.parse(saved); } catch { /* Ignore malformed preferences. */ }
  const root = win.document.documentElement;
  for (const name of flags) root.toggleAttribute('data-' + name, values?.[name] === true);
  return {
    get temporary() { return temporary; },
    get(name) { return root.hasAttribute('data-' + name); },
    set(name, enabled) {
      if (!flags.includes(name) || typeof enabled !== 'boolean') return;
      const changed = this.get(name) !== enabled;
      root.toggleAttribute('data-' + name, enabled);
      if (changed) root.dispatchEvent(new win.CustomEvent('readingchoice', { detail: name }));
      try {
        win.localStorage.setItem(key, JSON.stringify(Object.fromEntries(flags.map(k => [k, this.get(k)]))));
        temporary = false;
      } catch { temporary = true; }
    },
  };
}
