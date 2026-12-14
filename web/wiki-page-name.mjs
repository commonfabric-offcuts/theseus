export const wikiPersonTitle = /^(?:Dr|Mr|Mrs|Ms|Mx)\.?(?=\s|$)\s*/iu;

export function wikiInitials(name) {
  const words = name.trim();
  return (words.replace(wikiPersonTitle, '') || words).split(/\s+/u).slice(0, 2)
    .map(word => [...word][0]).join('').toLocaleUpperCase();
}
