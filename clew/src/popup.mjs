// Open synchronously in the initiating gesture. The child must never
// have a handle back to the page holding a live draft.
export function openWindow() {
  const child = window.open('about:blank', '_blank', 'popup,width=680,height=840');
  if (child && !child.closed) child.opener = null;
  return child;
}
