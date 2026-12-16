/** Reorders so each group gives one item per round, keeping the order within and between groups. */
export function takeTurns<T>(items: T[], groupOf: (item: T) => string): T[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const g = groups.get(groupOf(item));
    if (g) g.push(item); else groups.set(groupOf(item), [item]);
  }
  const out: T[] = [];
  for (let round = 0; out.length < items.length; round++) {
    for (const g of groups.values()) if (round < g.length) out.push(g[round]);
  }
  return out;
}
