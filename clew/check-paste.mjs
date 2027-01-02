// Supply synthetic data to the browser's paste listener. Real phone taps
// exercise the controls. The system clipboard is never read or changed.
export function paste(field, type = 'picture', filename = 'orchard.png') {
  return field.evaluate((el, [type, filename]) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    const data = new DataTransfer();
    if (type === 'text' || type === 'picture') data.setData('text/plain', 'Clipboard text');
    if (type === 'picture') {
      const canvas = document.createElement('canvas');
      canvas.width = 120;
      canvas.height = 80;
      const pen = canvas.getContext('2d');
      pen.fillStyle = '#f1d588';
      pen.fillRect(0, 0, 120, 80);
      pen.fillStyle = '#284c34';
      pen.fillRect(0, 50, 120, 30);
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), ch => ch.charCodeAt(0));
      data.items.add(new File([bytes], filename, { type: 'image/png' }));
    }
    const clipboardData = type === 'unreadable'
      ? { items: [{ kind: 'file', type: 'image/png', getAsFile: () => null }] } : data;
    Object.defineProperty(event, 'clipboardData', { value: clipboardData });
    return { native: el.dispatchEvent(event), pictures: data.files.length };
  }, [type, filename]);
}
