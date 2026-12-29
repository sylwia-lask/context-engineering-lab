import { Rng, hashSeed } from '../../shared/rng';

/**
 * How `searchFlights` orders its results.
 *  - "original": the dataset order. The 16 original flights of the main route come first, so the
 *    correct answers sit near the top of the list in every dataset profile. This reproduces the
 *    behaviour of dataset version 2.0.0 and earlier benchmark exports.
 *  - "seeded-shuffle": a deterministic permutation derived from the seed and the query (origin,
 *    destination, date). The same seed gives the same permutation for every strategy, so a
 *    comparison block shares one ordering. Results are never sorted by eligibility or correctness.
 */
export type ResultOrder =
  { readonly policy: 'original' } | { readonly policy: 'seeded-shuffle'; readonly seed: number };

export const ORIGINAL_ORDER: ResultOrder = { policy: 'original' };

/** Returns a new array in the order the policy prescribes. Never mutates its input. */
export function orderResults<T>(items: readonly T[], order: ResultOrder, queryKey: string): T[] {
  const result = [...items];
  if (order.policy === 'original') {
    return result;
  }
  const rng = new Rng(hashSeed(`${order.seed}:${queryKey}`));
  for (let i = result.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function describeOrder(order: ResultOrder): string {
  return order.policy === 'original' ? 'original' : `seeded-shuffle (seed ${order.seed})`;
}
