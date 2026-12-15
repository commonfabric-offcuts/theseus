const headlineLimit = 160;
const shortestSentence = 20;
const abbreviation = new RegExp('(?:^|[\\s("“])(?:\\p{L}|(?:\\p{L}\\.)+\\p{L}|' +
  'Dr|Mr|Mrs|Ms|Prof|Gov|Sen|Rep|Gen|Jr|Sr|St|Mt|Ft|Ave|Blvd|Rd|Hwy|Inc|Ltd|Co|Corp|Dept|Fig|No|Nos|' +
  'Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|vs|approx|est|ca)$', 'u');
const size = text => [...text].length;

function* sentenceEnds(text) {
  for (const stop of text.matchAll(/[.!?]["”’)]*(?=\s+["“‘(]?[\p{Lu}\p{N}])/gu)) {
    if (stop[0][0] !== '.' || !abbreviation.test(text.slice(0, stop.index))) {
      yield stop.index + stop[0].length;
    }
  }
}

function detailsOf(text) {
  const ends = sentenceEnds(text);
  ends.next();
  return text.slice(0, ends.next().value).trim();
}

// Keep the author's first line, or a complete short sentence from a long line.
// The full answer stays available in its fact card.
export function headlineOf(words) {
  const text = words.trim();
  if (!text) return null;
  const line = text.split(/\r\n|[\r\n]/u, 1)[0].trim();
  if (size(line) <= headlineLimit) {
    return { headline: line, details: detailsOf(text.slice(line.length).trim()) };
  }
  for (const end of sentenceEnds(line)) {
    const headline = line.slice(0, end);
    const length = size(headline);
    if (length > headlineLimit) break;
    if (length >= shortestSentence) return { headline, details: detailsOf(text.slice(end).trim()) };
  }
  return null;
}
