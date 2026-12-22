/**
 * Counts failures per key in a fixed window (in memory, per process). After `max` failures within `windowMs`
 * the key is locked until its window ends.
 */
export class FailureCounter {
  private readonly entries = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly max: number, private readonly windowMs: number) {
    setInterval(() => this.prune(), Math.min(windowMs, 10 * 60 * 1000)).unref();
  }

  private current(key: string) {
    const e = this.entries.get(key);
    if (e && e.resetAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return e;
  }

  isLocked(key: string): boolean {
    return (this.current(key)?.count ?? 0) >= this.max;
  }

  fail(key: string) {
    const e = this.current(key);
    if (e) e.count++;
    else this.entries.set(key, { count: 1, resetAt: Date.now() + this.windowMs });
  }

  reset(key: string) {
    this.entries.delete(key);
  }

  private prune() {
    const now = Date.now();
    this.entries.forEach((e, k) => {
      if (e.resetAt <= now) this.entries.delete(k);
    });
  }
}
