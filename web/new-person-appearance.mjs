export const NEW_PERSON_APPEARANCE = 'theseus-new-person';

const choices = {
  'theseus-look': 'paper',
  'theseus-type': 'editorial',
  'theseus-agent-colors': 'vivid',
  'theseus-rail-roomy': '0',
};

export function saveNewPersonAppearance(win) {
  try {
    const storage = win.localStorage;
    for (const [key, value] of Object.entries(choices)) {
      if (storage.getItem(key) === null) storage.setItem(key, value);
    }
    storage.setItem(NEW_PERSON_APPEARANCE, '1');
  } catch { /* A browser without usable preferences can still finish setup. */ }
}
