/**
 * The same lead alert can reach the app three ways (push, socket, polling).
 * Remember recently shown alerts so each one is toasted only once.
 */
const seen = new Map<string, number>();
const WINDOW_MS = 5 * 60_000;

export function alertKey(type?: string, entityId?: string) {
  return `${type || "?"}:${entityId || "?"}`;
}

/** Returns true the first time a key is seen within the window, false afterwards. */
export function firstSighting(key: string): boolean {
  const now = Date.now();
  for (const [k, t] of seen) if (now - t > WINDOW_MS) seen.delete(k);
  if (seen.has(key)) return false;
  seen.set(key, now);
  return true;
}
