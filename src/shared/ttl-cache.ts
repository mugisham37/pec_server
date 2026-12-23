/** A tiny per-process cache. A load that started before `clear()` is not stored. */
export class TtlCache<T> {
  private readonly entries = new Map<string, { at: number; value: T }>();
  private generation = 0;

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  async get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.value;
    const generation = this.generation;
    const value = await load();
    if (generation === this.generation) {
      // shortcut: no LRU; drop everything when it grows past a bound.
      if (this.entries.size >= 10_000) this.entries.clear();
      this.entries.set(key, { at: this.now(), value });
    }
    return value;
  }

  clear() {
    this.generation++;
    this.entries.clear();
  }
}
