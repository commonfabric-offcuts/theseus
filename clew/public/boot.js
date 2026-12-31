window.addEventListener('error', event => {
  if (!event.target.matches?.('script[type="module"], link[rel="stylesheet"]')) return;
  const show = () => { document.getElementById('load-error').hidden = false; };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show, { once: true });
  else show();
}, true);
