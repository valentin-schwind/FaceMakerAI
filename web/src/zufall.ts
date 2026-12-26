/** Immer dieselbe Folge, damit jedes Gesicht bei jedem Besuch dieselben Haare hat. */
export function zufallsfolge(keim: number): () => number {
  return () => {
    keim = (keim + 0x6d2b79f5) | 0;
    let t = Math.imul(keim ^ (keim >>> 15), 1 | keim);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
