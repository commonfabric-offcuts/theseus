export const newPersonAppearanceKey = reader => 'theseus-new-person:' + reader;

export const newPersonLook = {
  'theseus-look': 'paper',
  'theseus-type': 'editorial',
  'theseus-agent-colors': 'vivid',
  'theseus-rail-spacing': 'regular',
};

export function saveNewPersonAppearance(win, reader) {
  if (typeof reader !== 'string' || !reader) return;
  try {
    const storage = win.localStorage;
    for (const [key, value] of Object.entries(newPersonLook)) {
      if (key === 'theseus-rail-spacing' && storage.getItem('theseus-rail-roomy') === '1') continue;
      if (storage.getItem(key) === null) storage.setItem(key, value);
    }
    storage.setItem(newPersonAppearanceKey(reader), '1');
  } catch { /* A browser without usable preferences can still finish setup. */ }
}
