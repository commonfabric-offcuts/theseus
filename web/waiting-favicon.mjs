const GREEN = '#45c08a';
const FALLBACK = '#e2b45f';
const DEFAULT_ICON = '/favicon.svg';

const linear = byte => {
  const channel = byte / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
};

// The paper boat in favicon.svg, with the tile and fold line in the highlight.
function iconURL(highlight, facet, boat = '#111416') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${highlight}"/><path d="M1.5 14.5L9 19 16 4l7 15 7.5-4.5L25 27H7Z" fill="${boat}"/><path d="M16 4l7 15h-7Z" fill="${facet}"/><path d="M9 19h14" stroke="${highlight}" stroke-width="1.2"/></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

// A white boat distinguishes an alert from the reader's red waiting highlight.
const ALERT_ICON = iconURL('#e5484d', '#111416', '#fff');
const icons = new WeakMap();

export function waitingFavicon(doc) {
  return boardFavicon(doc)?.waiting;
}

// The outline survives navigation and a new Health link can arrive on each page.
// Keep their two inputs on the same document, with one observer and one writer.
export function boardFavicon(doc) {
  if (icons.has(doc)) return icons.get(doc);
  const icon = doc?.head?.querySelector('link[rel="icon"][type="image/svg+xml"]');
  if (!icon) return;

  const root = doc.documentElement, win = doc.defaultView;
  let lit = false, alert = false, latest = -1, sample, lastColor;
  const setIcon = href => {
    if (icon.getAttribute('href') !== href) icon.setAttribute('href', href);
  };
  const paint = () => {
    if (alert || !lit) {
      lastColor = undefined;
      setIcon(alert ? ALERT_ICON : DEFAULT_ICON);
      return;
    }
    const color = win.getComputedStyle(root).getPropertyValue('--highlight').trim();
    if (color === lastColor) return;
    lastColor = color;
    if (!sample) {
      const canvas = doc.createElement('canvas');
      canvas.width = canvas.height = 1;
      sample = canvas.getContext('2d', { willReadFrequently: true });
    }
    let highlight = FALLBACK, facet = '#fff';
    if (sample) {
      sample.fillStyle = FALLBACK;
      sample.fillStyle = color;
      highlight = sample.fillStyle;
      sample.clearRect(0, 0, 1, 1);
      sample.fillRect(0, 0, 1, 1);
      const [red, green, blue] = sample.getImageData(0, 0, 1, 1).data;
      const luminance = 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
      // Keep the waiting state visible against the idle green (69, 192, 138).
      if (Math.hypot(red - 69, green - 192, blue - 138) <= 16) highlight = FALLBACK;
      // The palette's White swatch is just below the luminance cutoff.
      else if (highlight === '#ededed' || luminance > 0.85) facet = GREEN;
    }
    setIcon(iconURL(highlight, facet));
  };
  // Look switches set data-highlight on the retained document root. The waiting
  // count need not repaint for a highlight change to reach the tab.
  new win.MutationObserver(() => { if (lit && !alert) paint(); }).observe(root, {
    attributeFilter: ['data-highlight'],
  });
  const controls = {
    waiting(value) {
      if (lit === value) return;
      lit = value;
      if (!alert) paint();
    },
    attention(value, seq) {
      // A read from the previous page can finish after the new page's live update.
      if (seq < latest) return;
      latest = seq;
      if (alert === value) return;
      alert = value;
      paint();
    },
  };
  icons.set(doc, controls);
  return controls;
}
