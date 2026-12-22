/**
 * Runs check-then-write sequences one after another per key inside this process (e.g. "anomaly for this
 * subject", "rule X for this subject"), so parallel callers cannot all pass the check before the first one
 * has written. Across processes the callers add a database lock (pg_advisory_xact_lock) where they need it.
 */
const tails = new Map<string, Promise<void>>();

export async function withKeyedLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = tails.get(key) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => mine);
  tails.set(key, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}
