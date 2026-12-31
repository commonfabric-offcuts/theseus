// The shared code-copy formatter listens for document events and drops
// pending selections and repaints on navigation. Clew owns that lifecycle.
const observers = new Set();
export const listen = (target, name, fn, options) => target.addEventListener(name, fn, options);
export const shell = {
  follow(observer) {
    observers.add(observer);
    return () => observers.delete(observer);
  },
};

export function leaveFormattedText() {
  for (const observer of observers) observer.begin();
}
