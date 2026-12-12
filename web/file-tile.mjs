export function fileGlyph(doc) {
  const ns = 'http://www.w3.org/2000/svg';
  const icon = doc.createElementNS(ns, 'svg'), path = doc.createElementNS(ns, 'path');
  for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.3', 'aria-hidden': 'true' })) icon.setAttribute(key, value);
  path.setAttribute('d', 'M4 1.5h5.5L13 5v9.5H4z M9.5 1.5V5H13');
  icon.append(path);
  return icon;
}

export const fileKind = attachment => attachment.content_type === 'application/pdf' ? 'PDF' : 'FILE';

export function fileSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Number((bytes / 1024).toFixed(1))} KB`;
  return `${Number((bytes / 1024 ** 2).toFixed(1))} MB`;
}

export function paintFileTile(doc, link, { name, kind, words = name, time, showNameTitle = true }) {
  link.className = 'thumb file-tile';
  if (showNameTitle) link.title = name;
  else link.removeAttribute('title');
  link.setAttribute('aria-label', name);
  const type = doc.createElement('span'), label = doc.createElement('span');
  type.className = 'file-kind';
  type.append(fileGlyph(doc), kind);
  label.className = 'file-name';
  label.textContent = words;
  link.replaceChildren(type, label);
  if (time) link.append(time);
  return link;
}
