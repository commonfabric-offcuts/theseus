export const newPersonAppearanceKey = reader => 'theseus-new-person:' + reader;

const choices = {
  'theseus-look': 'paper',
  'theseus-type': 'editorial',
  'theseus-agent-colors': 'vivid',
  'theseus-rail-roomy': '0',
};

export function saveNewPersonAppearance(win, reader) {
  if (typeof reader !== 'string' || !reader) return;
  try {
    const storage = win.localStorage;
    for (const [key, value] of Object.entries(choices)) {
      if (storage.getItem(key) === null) storage.setItem(key, value);
    }
    storage.setItem(newPersonAppearanceKey(reader), '1');
  } catch { /* A browser without usable preferences can still finish setup. */ }
}
