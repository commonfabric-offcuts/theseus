// A Live echo can arrive just after a receipt has repainted the topic.
// Give the existing busy backoff time to recover on painted surfaces.
// Keep initial reads and genuine failures on their normal error paths.
export function passiveRead(signal) {
  const until = performance.now() + 30000;
  return { signal, readClass: 'background', quietBusy: true,
    whileBusy: () => !signal.aborted && performance.now() < until };
}
