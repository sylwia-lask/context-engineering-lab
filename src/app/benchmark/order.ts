import { Rng } from '../shared/rng';
import { activeModels } from './experiment';
import type { BenchmarkConfig, StrategySelection } from './types';

export interface Plan {
  readonly runIndex: number;
  readonly repetition: number;
  /** 1-based position inside the repetition. */
  readonly position: number;
  /** The model of this run. Every run of a benchmark with one active model has the same one. */
  readonly model: string;
  readonly selection: StrategySelection;
}

/** One experimental cell: an active model and one selected condition. */
interface Cell {
  readonly model: string;
  readonly selection: StrategySelection;
}

function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Rows of a balanced Latin square (Williams design) for n conditions.
 *
 * For even n there are n rows. Every condition takes every position exactly once, and every condition
 * is immediately preceded by every other condition exactly once, so first-order carry-over effects
 * (a warm provider cache left by the previous run, for instance) are balanced.
 * For odd n the design needs 2n rows: the n rotations and their mirror images.
 * For n = 1 there is one row.
 */
export function balancedRows(n: number): number[][] {
  if (n <= 1) {
    return [[0]];
  }
  // First row: 0, 1, n-1, 2, n-2, ... (a zig-zag), then every row adds 1 modulo n.
  const first: number[] = [0];
  let lo = 1;
  let hi = n - 1;
  while (first.length < n) {
    first.push(lo++);
    if (first.length < n) {
      first.push(hi--);
    }
  }
  const rows = Array.from({ length: n }, (_, k) => first.map((v) => (v + k) % n));
  return n % 2 === 0 ? rows : [...rows, ...rows.map((row) => [...row].reverse())];
}

export interface OrderPlan {
  readonly plans: readonly Plan[];
  readonly balanced: boolean;
  readonly rotations: number;
  readonly note: string;
}

/**
 * The order of runs. Every repetition covers every EXPERIMENTAL CELL once. A cell is an active model
 * together with one selected condition (strategy configuration, control or hybrid architecture), so
 * with a single active model the cells are the conditions and the design is the one it always was.
 * Balancing works on the complete set of cells: with m models and k conditions the Williams design has
 * n = m x k positions, hence n rows (n even) or 2n rows (n odd).
 *  - fixed: the order the strategies were selected, every repetition.
 *  - random: a seeded shuffle per repetition. Reproducible but not balanced.
 *  - counterbalanced: the conditions are first labelled by a seeded shuffle, then repetition r uses
 *    row ((r - 1) mod rows) of a balanced Latin square. Balanced when `repetitions` is a multiple of
 *    the number of rows. Otherwise the leftover repetitions are an incomplete block, and `note` says so.
 */
export function planOrder(config: BenchmarkConfig): OrderPlan {
  const models = activeModels(config);
  const items: Cell[] = models.flatMap((model) =>
    config.strategies.map((selection) => ({ model, selection })),
  );
  const n = items.length;
  const cellNote =
    models.length > 1
      ? ` Order is over ${n} experimental cells (${models.length} models x ${config.strategies.length} conditions).`
      : '';
  const plans: Plan[] = [];
  let rows = 1;
  let balanced = n <= 1;
  let note = n <= 1 ? 'A single condition: nothing to balance.' : '';
  const labelled =
    config.order === 'counterbalanced' ? shuffled(items, new Rng(config.seed)) : items;
  const square = balancedRows(n);
  if (config.order === 'counterbalanced' && n > 1) {
    rows = square.length;
    balanced = config.repetitions % rows === 0;
    note = balanced
      ? `Balanced: ${config.repetitions} repetitions cover the ${rows} rotations of a Williams design ${config.repetitions / rows} time(s).`
      : `Incomplete block: ${rows} repetitions are needed for one balanced set of rotations, ${config.repetitions} were planned. Positions are only approximately balanced.`;
  } else if (config.order === 'fixed' && n > 1) {
    note =
      'Fixed order: the same condition runs first in every repetition. Order effects such as a warm provider cache are not balanced.';
  } else if (config.order === 'random' && n > 1) {
    note =
      'Seeded random order per repetition: reproducible, but positions are balanced only in expectation.';
  }
  for (let repetition = 1; repetition <= config.repetitions; repetition++) {
    let order: Cell[];
    if (config.order === 'random') {
      order = shuffled(items, new Rng(config.seed * 1000 + repetition));
    } else if (config.order === 'counterbalanced') {
      order = square[(repetition - 1) % square.length].map((i) => labelled[i]);
    } else {
      order = [...items];
    }
    order.forEach(({ model, selection }, i) =>
      plans.push({ runIndex: plans.length + 1, repetition, position: i + 1, model, selection }),
    );
  }
  return { plans, balanced, rotations: rows, note: note + cellNote };
}

export const planRuns = (config: BenchmarkConfig): Plan[] => [...planOrder(config).plans];
