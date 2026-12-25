// The catalog is public and shared. Only a viewer's Reactions owner keeps
// their suggestions. A warm picker can build all nine groups synchronously.
export const emojiKey = emoji => emoji.replaceAll('\ufe0f', '');
export let emojiCatalog;
let loading;

export function loadEmojiCatalog() {
  return loading ??= import('./data/emoji-picker-data.mjs').then(({ categories }) => {
    const entries = categories.flatMap(([, group]) => group);
    const byEmoji = new Map(entries.map(entry => [emojiKey(entry[0]), entry]));
    emojiCatalog = { categories, entries, byEmoji };
    return emojiCatalog;
  }).catch(error => {
    loading = null;
    throw error;
  });
}
