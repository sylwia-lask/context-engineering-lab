import { TestBed } from '@angular/core/testing';
import { createMockModel } from '../benchmark/mock-model';
import { runBenchmark } from '../benchmark/runner';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { BenchmarkStore } from './benchmark.store';
import { SessionStore } from './session.store';

const LITE = 'gemini-3.5-flash-lite';
const LITE_31 = 'gemini-3.1-flash-lite';
const BIG = 'gemini-3.8-flash';
const UNVERIFIED = 'gemini-3.6-flash';
const THROUGH_2026 = 'gemini-3.8-flash:standard:through-2026-12-31';
const FROM_2027 = 'gemini-3.8-flash:standard:from-2027-01-01';

function setup(model: string = LITE) {
  const store = TestBed.inject(BenchmarkStore);
  TestBed.inject(SessionStore).model.set(model);
  return store;
}
const compare = (store: BenchmarkStore, ...models: string[]) => {
  store.setCompareModels(true);
  for (const m of models) {
    store.addComparisonModel(m);
  }
};

describe('automatic pricing in the setup', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('initializes the estimate of a single model with its applicable verified preset', () => {
    const store = setup();
    expect(store.effective().pricing?.presetId).toBe('gemini-3.5-flash-lite:standard:current');
    expect(store.pricingOf(LITE)?.inputPerMillion).toBe(0.3);
    expect(store.effective().incompletePricing).toEqual({});
  });

  it('never enables a spend limit by itself', () => {
    const store = setup();
    expect(store.effective().maxEstimatedUsd).toBeNull();
    compare(store, BIG);
    expect(store.effective().maxEstimatedUsd).toBeNull();
    expect(store.startCheck().errors).toEqual([]);
  });

  it('prices every active model of a comparison with its own preset', () => {
    const store = setup();
    compare(store, BIG, LITE_31);
    const config = store.effective();
    expect(config.pricing?.presetId).toBe('gemini-3.5-flash-lite:standard:current');
    expect(config.pricingByModel[BIG]?.presetId).toBe(THROUGH_2026);
    expect(config.pricingByModel[LITE_31]?.presetId).toBe('gemini-3.1-flash-lite:standard:current');
  });

  it('applies nothing for inactive comparison models', () => {
    const store = setup();
    compare(store, BIG);
    expect(store.effective().pricingByModel[BIG]).toBeDefined();
    store.setCompareModels(false);
    expect(store.effective().pricingByModel).toEqual({});
    expect(Object.keys(store.resolvedPricing())).toEqual([LITE]);
  });

  it('does not invent prices for a model without a verified preset', () => {
    const store = setup(UNVERIFIED);
    expect(store.effective().pricing).toBeNull();
    expect(store.resolvedPricing()[UNVERIFIED].source).toBe('none');
  });

  it('keeps an explicitly selected historical or future schedule', () => {
    const store = setup(BIG);
    store.usePricingPreset(BIG, FROM_2027);
    expect(store.effective().pricing?.presetId).toBe(FROM_2027);
    store.usePricingPreset(BIG, THROUGH_2026);
    expect(store.effective().pricing?.presetId).toBe(THROUGH_2026);
    // A schedule of another model cannot be chosen for this one.
    store.usePricingPreset(BIG, 'gemini-3.5-flash-lite:standard:current');
    expect(store.effective().pricing?.presetId).toBe(THROUGH_2026);
  });

  it('does not silently restore prices after the user turned the estimate off', () => {
    const store = setup();
    store.disablePricing(LITE);
    expect(store.effective().pricing).toBeNull();
    store.update({ repetitions: 2 });
    store.setCompareModels(true);
    store.setCompareModels(false);
    expect(store.effective().pricing).toBeNull();
    store.useAutomaticPricing(LITE);
    expect(store.effective().pricing?.presetId).toBe('gemini-3.5-flash-lite:standard:current');
  });

  it("restores each model's own configuration when the header model changes", () => {
    const store = setup(LITE);
    store.setManualPrice(LITE, 'inputPerMillion', '9');
    store.setManualPrice(LITE, 'cachedInputPerMillion', '1');
    store.setManualPrice(LITE, 'outputPerMillion', '20');
    TestBed.inject(SessionStore).model.set(BIG);
    // Another model: its own automatic prices, nothing carried over.
    expect(store.effective().pricing?.presetId).toBe(THROUGH_2026);
    expect(store.effective().pricing?.inputPerMillion).toBe(0.75);
    TestBed.inject(SessionStore).model.set(LITE);
    expect(store.effective().pricing).toMatchObject({ inputPerMillion: 9, outputPerMillion: 20 });
    expect(store.effective().pricing?.presetId).toBeNull();
  });

  it("does not carry one model's manual prices into another", () => {
    const store = setup();
    compare(store, UNVERIFIED);
    store.setManualPrice(LITE, 'inputPerMillion', '9');
    store.setManualPrice(LITE, 'cachedInputPerMillion', '1');
    store.setManualPrice(LITE, 'outputPerMillion', '20');
    expect(store.effective().pricingByModel[UNVERIFIED]).toBeNull();
  });

  it('resolves the schedule again at start when the setup stayed open across 2027-01-01', async () => {
    vi.setSystemTime(new Date('2026-12-31T23:59:00Z'));
    const store = setup(BIG);
    store.update({ repetitions: 1 });
    expect(store.effective().pricing?.presetId).toBe(THROUGH_2026);
    vi.setSystemTime(new Date('2027-01-01T00:01:00Z'));
    // Still the old schedule until the setup is touched or a benchmark starts...
    await store.start(); // cannot run (no key, not acknowledged), but it resolves the prices first
    expect(store.effective().pricing?.presetId).toBe(FROM_2027);
    expect(store.startCheck().pricing.startDate).toBe('2027-01-01');
    expect(store.startCheck().pricing.models[BIG].differsFromApplicable).toBe(false);
  });

  it('keeps an explicit older schedule across the boundary, and labels it as differing', async () => {
    vi.setSystemTime(new Date('2026-12-31T23:59:00Z'));
    const store = setup(BIG);
    store.usePricingPreset(BIG, THROUGH_2026);
    vi.setSystemTime(new Date('2027-01-01T00:01:00Z'));
    await store.start();
    expect(store.effective().pricing?.presetId).toBe(THROUGH_2026);
    expect(store.startCheck().pricing.models[BIG].differsFromApplicable).toBe(true);
    expect(store.startCheck().warnings.join(' ')).toContain('differs');
  });
});

describe('manual pricing is validated before it counts as complete', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('entering one price on a model without a preset leaves the other categories missing, not zero', () => {
    const store = setup(UNVERIFIED);
    store.setManualPrice(UNVERIFIED, 'inputPerMillion', '1.5');
    expect(store.effective().pricing).toBeNull();
    expect(store.effective().incompletePricing).toEqual({
      [UNVERIFIED]: ['cachedInputPerMillion', 'outputPerMillion'],
    });
    expect(store.incompleteMessage(UNVERIFIED)).toContain('cached input, output');
    const choice = store.pricingChoices()[UNVERIFIED];
    expect(choice).toMatchObject({
      mode: 'manual',
      prices: { inputPerMillion: 1.5, cachedInputPerMillion: null, outputPerMillion: null },
    });
  });

  it('becomes complete only when every category has a price', () => {
    const store = setup(UNVERIFIED);
    store.setManualPrice(UNVERIFIED, 'inputPerMillion', '1');
    store.setManualPrice(UNVERIFIED, 'cachedInputPerMillion', '0.1');
    expect(store.effective().pricing).toBeNull();
    store.setManualPrice(UNVERIFIED, 'outputPerMillion', '4');
    expect(store.effective().pricing).toMatchObject({
      inputPerMillion: 1,
      cachedInputPerMillion: 0.1,
      outputPerMillion: 4,
      thinkingPerMillion: null,
    });
    expect(store.effective().pricing?.label).toContain('user-provided');
    expect(store.effective().incompletePricing).toEqual({});
  });

  it('treats clearing an existing price as missing, not as zero', () => {
    const store = setup(UNVERIFIED);
    for (const [key, value] of [
      ['inputPerMillion', '1'],
      ['cachedInputPerMillion', '0.1'],
      ['outputPerMillion', '4'],
    ] as const) {
      store.setManualPrice(UNVERIFIED, key, value);
    }
    expect(store.effective().pricing).not.toBeNull();
    store.setManualPrice(UNVERIFIED, 'cachedInputPerMillion', '');
    expect(store.effective().pricing).toBeNull();
    expect(store.effective().incompletePricing[UNVERIFIED]).toEqual(['cachedInputPerMillion']);
    expect(store.pricingChoices()[UNVERIFIED]).toMatchObject({
      prices: { cachedInputPerMillion: null },
    });
  });

  it('distinguishes an explicit zero from a missing value', () => {
    const store = setup(UNVERIFIED);
    store.setManualPrice(UNVERIFIED, 'inputPerMillion', '0');
    store.setManualPrice(UNVERIFIED, 'cachedInputPerMillion', '0');
    expect(store.effective().incompletePricing[UNVERIFIED]).toEqual(['outputPerMillion']);
    store.setManualPrice(UNVERIFIED, 'outputPerMillion', '0');
    expect(store.effective().pricing).toMatchObject({
      inputPerMillion: 0,
      cachedInputPerMillion: 0,
      outputPerMillion: 0,
    });
  });

  it('switches between a preset and manual prices without zeros', () => {
    const store = setup(LITE);
    store.setManualPrice(LITE, 'inputPerMillion', '1');
    // The other categories keep the values of the preset they started from.
    expect(store.effective().pricing).toMatchObject({
      inputPerMillion: 1,
      cachedInputPerMillion: 0.03,
      outputPerMillion: 2.5,
      presetId: null,
    });
    expect(store.effective().pricing?.label).toContain('edited from');
    store.useAutomaticPricing(LITE);
    expect(store.effective().pricing?.presetId).toBe('gemini-3.5-flash-lite:standard:current');
    store.disablePricing(LITE);
    store.setManualPrice(LITE, 'inputPerMillion', '1');
    // After "off" nothing is restored: only the entered price exists.
    expect(store.effective().incompletePricing[LITE]).toEqual([
      'cachedInputPerMillion',
      'outputPerMillion',
    ]);
  });

  it('keeps the optional thinking price semantics', () => {
    const store = setup(UNVERIFIED);
    for (const [key, value] of [
      ['inputPerMillion', '1'],
      ['cachedInputPerMillion', '0.1'],
      ['outputPerMillion', '4'],
    ] as const) {
      store.setManualPrice(UNVERIFIED, key, value);
    }
    expect(store.effective().pricing?.thinkingPerMillion).toBeNull();
    store.setManualPrice(UNVERIFIED, 'thinkingPerMillion', '6');
    expect(store.effective().pricing?.thinkingPerMillion).toBe(6);
  });
});

describe('a spend limit needs applicable pricing for every active model', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('refuses to start with incomplete pricing, naming the model and the missing categories', () => {
    const store = setup(UNVERIFIED);
    store.update({ maxEstimatedUsd: 1 });
    store.setManualPrice(UNVERIFIED, 'inputPerMillion', '2');
    const errors = store.startCheck().errors.join(' ');
    expect(errors).toContain(UNVERIFIED);
    expect(errors).toContain('cached input');
    expect(errors).toContain('output');
    expect(errors).toContain('clear the spend limit');
    expect(store.canStart()).toBe(false);
  });

  it('refuses to start when no price was entered for a model without a preset', () => {
    const store = setup(UNVERIFIED);
    store.update({ maxEstimatedUsd: 1 });
    expect(store.startCheck().errors.join(' ')).toContain(UNVERIFIED);
  });

  it('allows complete manual prices of a model without a preset, labelled as user-provided', () => {
    const store = setup(UNVERIFIED);
    store.update({ maxEstimatedUsd: 1 });
    for (const [key, value] of [
      ['inputPerMillion', '1'],
      ['cachedInputPerMillion', '0.1'],
      ['outputPerMillion', '4'],
    ] as const) {
      store.setManualPrice(UNVERIFIED, key, value);
    }
    const check = store.startCheck();
    expect(check.errors).toEqual([]);
    expect(check.pricing.models[UNVERIFIED]).toMatchObject({ spendSource: 'manual' });
    expect(check.pricing.models[UNVERIFIED].notes.join(' ')).toContain('user-provided');
  });

  it('validates every model independently', () => {
    const store = setup(LITE);
    compare(store, UNVERIFIED, BIG);
    store.update({ maxEstimatedUsd: 1 });
    store.setManualPrice(UNVERIFIED, 'outputPerMillion', '4');
    const errors = store.startCheck().errors;
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(UNVERIFIED);
    expect(errors[0]).not.toContain(BIG);
    expect(errors[0]).not.toContain(LITE);
    // Completing that one model clears the error and leaves the others untouched.
    store.setManualPrice(UNVERIFIED, 'inputPerMillion', '1');
    store.setManualPrice(UNVERIFIED, 'cachedInputPerMillion', '0.1');
    expect(store.startCheck().errors).toEqual([]);
  });

  it('enforces a model with a verified preset by the official prices even when the manual prices are incomplete or edited', () => {
    const store = setup(LITE);
    store.update({ maxEstimatedUsd: 1 });
    store.setManualPrice(LITE, 'inputPerMillion', '0');
    store.setManualPrice(LITE, 'cachedInputPerMillion', '');
    const plan = store.startCheck().pricing.models[LITE];
    expect(store.startCheck().errors).toEqual([]);
    expect(store.effective().pricing).toBeNull(); // no misleading estimate
    expect(plan.estimate).toBeNull();
    expect(plan.spendSource).toBe('applicable-preset');
    expect(plan.spend?.inputPerMillion).toBe(0.3);
  });

  it('never enforces the current limit with a historical or future schedule, or with prices edited from one', () => {
    const store = setup(BIG);
    store.update({ maxEstimatedUsd: 1 });
    store.usePricingPreset(BIG, FROM_2027);
    expect(store.startCheck().pricing.models[BIG].spend?.presetId).toBe(THROUGH_2026);
    // Edit the historical schedule by hand: the estimate follows the edit, the limit does not.
    store.setManualPrice(BIG, 'inputPerMillion', '0.01');
    const plan = store.startCheck().pricing.models[BIG];
    expect(plan.estimate?.inputPerMillion).toBe(0.01);
    expect(plan.spend?.presetId).toBe(THROUGH_2026);
    expect(plan.spend?.inputPerMillion).toBe(0.75);
    expect(plan.spendSource).toBe('applicable-preset');
  });

  it('blocks a spend limit when the user turned the estimate off', () => {
    const store = setup(LITE);
    store.update({ maxEstimatedUsd: 1 });
    store.disablePricing(LITE);
    expect(store.startCheck().errors.join(' ')).toContain(LITE);
    store.update({ maxEstimatedUsd: null });
    expect(store.startCheck().errors).toEqual([]);
  });
});

describe('prices are frozen when a benchmark starts', () => {
  it('uses the moment the setup resolved the prices at, and never recomputes a stored result', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-31T23:59:00Z'));
      const store = setup(BIG);
      store.update({ strategies: [{ id: 'full-history', settings: {} }] });
      const turns = CONFERENCE_SPEAKER.build('short').turns;
      const now = new Date('2026-12-31T23:59:00Z');
      const result = await runBenchmark(store.effective(), {
        client: createMockModel({ turns, profile: 'small' }),
        sleep: async () => undefined,
        now,
      });
      expect(result.pricingPlan.startDate).toBe('2026-12-31');
      expect(result.pricingPlan.models[BIG].estimatePresetId).toBe(THROUGH_2026);
      expect(result.pricingPlan.models[BIG].differsFromApplicable).toBe(false);
      const frozen = JSON.stringify(result.pricingPlan);
      const cost = result.runs[0].metrics.cost.usd;
      // The setup changes afterwards, and time passes across the boundary.
      vi.setSystemTime(new Date('2027-02-01T00:00:00Z'));
      store.disablePricing(BIG);
      store.update({ repetitions: 5 });
      expect(JSON.stringify(result.pricingPlan)).toBe(frozen);
      expect(result.runs[0].metrics.cost.usd).toBe(cost);
      expect(cost).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the runner enforces the limit with the official prices while an incomplete manual estimate stays unknown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
      const store = setup(LITE);
      store.update({ maxEstimatedUsd: 0.0000001 });
      store.setManualPrice(LITE, 'inputPerMillion', '0');
      store.setManualPrice(LITE, 'cachedInputPerMillion', '');
      const turns = CONFERENCE_SPEAKER.build('short').turns;
      const client = createMockModel({ turns, profile: 'small' });
      const result = await runBenchmark(store.effective(), {
        client,
        sleep: async () => undefined,
      });
      expect(result.spend.budgetReason).toBe('usd'); // not 'usd-needs-pricing'
      expect(result.pricingPlan.models[LITE].spendSource).toBe('applicable-preset');
      expect(result.config.incompletePricing[LITE]).toEqual(['cachedInputPerMillion']);
      expect(result.runs.every((r) => r.metrics.cost.usd === null)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the runner refuses a limit for a model without complete prices before sending anything', async () => {
    const store = setup(UNVERIFIED);
    store.update({ maxEstimatedUsd: 1 });
    store.setManualPrice(UNVERIFIED, 'inputPerMillion', '1');
    const turns = CONFERENCE_SPEAKER.build('short').turns;
    const client = createMockModel({ turns, profile: 'small' });
    const result = await runBenchmark(store.effective(), { client, sleep: async () => undefined });
    expect(client.calls).toBe(0);
    expect(result.spend.budgetReason).toBe('usd-needs-pricing');
    expect(result.notes.join(' ')).toContain('incomplete');
  });
});
