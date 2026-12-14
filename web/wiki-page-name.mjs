export const wikiPersonTitle = /^(?:Dr|Mr|Mrs|Ms|Mx)\.?(?=\s|$)\s*/iu;

export function wikiInitials(name) {
  return name.trim().replace(wikiPersonTitle, '').split(/\s+/u).slice(0, 2)
    .map(word => [...word][0]).join('').toLocaleUpperCase();
}
