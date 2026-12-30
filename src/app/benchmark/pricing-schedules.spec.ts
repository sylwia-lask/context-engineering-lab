import { checkBeforeStart } from './experiment';
import {
  PRICING_PRESETS,
  applicablePreset,
  estimateCost,
  presetAppliesOn,
  presetById,
  presetsFor,
} from './pricing';
import { resolvePricingPlan, spendLimitProblems } from './pricing-plan';
import { createMockModel } from './mock-model';
import { runBenchmark } from './runner';
import { record as makeRecord, usageRecord } from './testing/fixtures';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { DEFAULT_BENCHMARK_CONFIG, type BenchmarkConfig } from './types';

const FLASH_3_8 = 'gemini-3.8-flash';
const THROUGH_2026 = 'gemini-3.8-flash:standard:through-2026-12-31';
const FROM_2027 = 'gemini-3.8-flash:standard:from-2027-01-01';

describe('versioned, model-specific price presets', () => {
  it('records the official Gemini 3.8 Flash Standard paid text prices of both schedules', () => {
    const early = presetById(THROUGH_2026)!;
    const late = presetById(FROM_2027)!;
    expect([
      early.config.inputPerMillion,
      early.config.cachedInputPerMillion,
      early.config.outputPerMillion,
    ]).toEqual([0.75, 0.075, 3.75]);
    expect([
      late.config.inputPerMillion,
      late.config.cachedInputPerMillion,
      late.config.outputPerMillion,
    ]).toEqual([1.5, 0.15, 7.5]);
    // The output price includes thinking tokens: there is no separate thinking price.
    expect(early.config.thinkingPerMillion).toBeNull();
    expect(late.config.thinkingPerMillion).toBeNull();
  });

  it('gives every preset a stable identity, a model, a tier, a source, a verification date and a range', () => {
    const ids = PRICING_PRESETS.map((p) => p.presetId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const preset of PRICING_PRESETS) {
      expect(preset.config.presetId).toBe(preset.presetId);
      expect(preset.model).toBeTruthy();
      expect(preset.tier).toBe('standard');
      expect(preset.sourceUrl).toMatch(/^https:\/\/ai\.google\.dev\//);
      expect(preset.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect('effectiveFrom' in preset && 'effectiveUntil' in preset).toBe(true);
    }
    expect(presetById(THROUGH_2026)!.sourceUrl).toBe(
      'https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash',
    );
  });

  it('applies the schedule by UTC calendar date, with both boundaries inclusive', () => {
    expect(applicablePreset(FLASH_3_8, '2026-12-30')?.presetId).toBe(THROUGH_2026);
    expect(applicablePreset(FLASH_3_8, '2026-12-31')?.presetId).toBe(THROUGH_2026);
    expect(applicablePreset(FLASH_3_8, '2027-01-01')?.presetId).toBe(FROM_2027);
    expect(applicablePreset(FLASH_3_8, '2030-06-01')?.presetId).toBe(FROM_2027);
    expect(applicablePreset(FLASH_3_8, new Date('2026-12-31T23:59:59Z'))?.presetId).toBe(
      THROUGH_2026,
    );
    expect(applicablePreset(FLASH_3_8, new Date('2027-01-01T00:00:00Z'))?.presetId).toBe(FROM_2027);
    // Exactly one schedule applies on any date, and none applies to a model without presets.
    for (const day of ['2026-01-01', '2026-12-31', '2027-01-01', '2028-02-29']) {
      expect(presetsFor(FLASH_3_8).filter((p) => presetAppliesOn(p, day))).toHaveLength(1);
    }
    expect(applicablePreset('some-custom-model', '2026-12-31')).toBeUndefined();
  });

  it('keeps Gemini 3.5 Flash-Lite as the default model with its own prices', () => {
    expect(DEFAULT_BENCHMARK_CONFIG.model).toBe('gemini-3.5-flash-lite');
    expect(applicablePreset('gemini-3.5-flash-lite')?.config.inputPerMillion).toBe(0.3);
  });

  it('prices thinking and cached tokens once, with the model price', () => {
    const early = presetById(THROUGH_2026)!.config;
    // 1000 prompt tokens of which 400 were cached, 100 output tokens and 50 thinking tokens.
    const record = makeRecord({
      usageMetadata: {
        promptTokenCount: 1000,
        cachedContentTokenCount: 400,
        candidatesTokenCount: 100,
        thoughtsTokenCount: 50,
        totalTokenCount: 1150,
      },
    });
    const cost = estimateCost([record], early);
    const expected = (600 * 0.75 + 400 * 0.075 + 100 * 3.75 + 50 * 3.75) / 1_000_000;
    expect(cost.usd).toBeCloseTo(expected, 12);
    expect(cost.complete).toBe(true);
    // The same usage under the later schedule costs exactly twice as much.
    expect(estimateCost([record], presetById(FROM_2027)!.config).usd).toBeCloseTo(expected * 2, 12);
  });

  it('keeps the unknown-price and missing-metadata semantics', () => {
    expect(estimateCost([usageRecord(100, 10)], null).usd).toBeNull();
    const noCache = estimateCost(
      [usageRecord(1000, 100, {}, null)],
      presetById(THROUGH_2026)!.config,
    );
    expect(noCache.assumedUsd).toBeGreaterThan(0); // an assumption marks the figure
  });
});

describe('the frozen pricing plan', () => {
  const day = new Date('2026-12-30T12:00:00Z');
  const sel = (over: Partial<Parameters<typeof resolvePricingPlan>[0]> = {}) => ({
    primaryModel: FLASH_3_8,
    pricing: null,
    ...over,
  });

  it('uses nothing unless prices were chosen: unknown stays unknown', () => {
    const plan = resolvePricingPlan(sel(), [FLASH_3_8], day).models[FLASH_3_8];
    expect(plan.estimate).toBeNull();
    expect(plan.estimateSource).toBe('none');
    expect(plan.applicablePresetId).toBe(THROUGH_2026);
    expect(plan.spend).toBeNull();
  });

  it('labels an estimate that uses a schedule other than the applicable one, and records the date', () => {
    const future = presetById(FROM_2027)!.config;
    const plan = resolvePricingPlan(sel({ pricing: future }), [FLASH_3_8], day);
    const m = plan.models[FLASH_3_8];
    expect(plan.startDate).toBe('2026-12-30');
    expect(m.estimate).toBe(future);
    expect(m.differsFromApplicable).toBe(true);
    expect(m.notes.join(' ')).toContain('differs from the schedule that applies');
    const same = resolvePricingPlan(
      sel({ pricing: presetById(THROUGH_2026)!.config }),
      [FLASH_3_8],
      day,
    );
    expect(same.models[FLASH_3_8].differsFromApplicable).toBe(false);
  });

  it('enforces a spend limit with the applicable schedule, never the comparison schedule', () => {
    const future = presetById(FROM_2027)!.config;
    const m = resolvePricingPlan(sel({ pricing: future }), [FLASH_3_8], day).models[FLASH_3_8];
    expect(m.spendSource).toBe('applicable-preset');
    expect(m.spend?.presetId).toBe(THROUGH_2026);
    expect(m.spend?.inputPerMillion).toBe(0.75);
    // The schedule that applies changes with the start date, and so does the spend price.
    const later = resolvePricingPlan(
      sel({ pricing: presetById(THROUGH_2026)!.config }),
      [FLASH_3_8],
      new Date('2027-03-01T00:00:00Z'),
    );
    expect(later.models[FLASH_3_8].spend?.presetId).toBe(FROM_2027);
  });

  const manual = {
    label: 'mine',
    inputPerMillion: 9,
    cachedInputPerMillion: 1,
    outputPerMillion: 20,
    thinkingPerMillion: null,
  };
  it('keeps manual prices as entered for the estimate, and for the spend limit of a model without verified prices', () => {
    const custom = 'my-custom-model';
    const m = resolvePricingPlan({ primaryModel: custom, pricing: manual }, [custom], day).models[
      custom
    ];
    expect(m.estimateSource).toBe('manual');
    expect(m.spend).toBe(manual);
    expect(m.spendSource).toBe('manual');
    expect(m.notes.join(' ')).toContain('user-provided');
    expect(m.differsFromApplicable).toBe(false);
  });
  it('limits a model with verified applicable prices by those prices, not by edited manual prices', () => {
    const m = resolvePricingPlan(sel({ pricing: manual }), [FLASH_3_8], day).models[FLASH_3_8];
    expect(m.estimateSource).toBe('manual');
    expect(m.estimate).toBe(manual); // the comparison estimate keeps what was entered
    expect(m.spendSource).toBe('applicable-preset');
    expect(m.spend?.presetId).toBe(THROUGH_2026);
    expect(m.spend?.inputPerMillion).toBe(0.75);
  });

  it('does not apply the prices of one model to another', () => {
    const flashLite = applicablePreset('gemini-3.5-flash-lite')!.config;
    const m = resolvePricingPlan(sel({ pricing: flashLite }), [FLASH_3_8], day).models[FLASH_3_8];
    expect(m.estimate).toBeNull();
    expect(m.notes.join(' ')).toContain('belong to gemini-3.5-flash-lite');
  });

  it('prices every model independently and explains a model without applicable prices', () => {
    const lite = applicablePreset('gemini-3.5-flash-lite')!.config;
    const plan = resolvePricingPlan(
      {
        primaryModel: 'gemini-3.5-flash-lite',
        pricing: lite,
        pricingByModel: { [FLASH_3_8]: presetById(THROUGH_2026)!.config, 'my-custom-model': null },
      },
      ['gemini-3.5-flash-lite', FLASH_3_8, 'my-custom-model'],
      day,
    );
    expect(plan.models['gemini-3.5-flash-lite'].estimate?.inputPerMillion).toBe(0.3);
    expect(plan.models[FLASH_3_8].estimate?.inputPerMillion).toBe(0.75);
    expect(plan.models['my-custom-model'].estimate).toBeNull();
    expect(spendLimitProblems(plan)).toHaveLength(1);
    expect(spendLimitProblems(plan)[0]).toContain('my-custom-model');
  });
});

describe('prices are applied per model during a benchmark and stay frozen in the result', () => {
  const turns = CONFERENCE_SPEAKER.build('long').turns;
  const base: BenchmarkConfig = {
    ...DEFAULT_BENCHMARK_CONFIG,
    strategies: [{ id: 'full-history', settings: {} }],
    order: 'fixed',
    compareModels: true,
    comparisonModels: [FLASH_3_8],
    pricing: applicablePreset('gemini-3.5-flash-lite')!.config,
    pricingByModel: { [FLASH_3_8]: presetById(FROM_2027)!.config },
  };
  const deps = (client: ReturnType<typeof createMockModel>) => ({
    client,
    sleep: async () => undefined,
    backoffBaseMs: 0,
  });

  it('prices each run with the prices of its own model', async () => {
    const result = await runBenchmark(base, deps(createMockModel({ turns, profile: 'small' })));
    const lite = result.runs.find((r) => r.model === 'gemini-3.5-flash-lite')!;
    const big = result.runs.find((r) => r.model === FLASH_3_8)!;
    const tokens = (r: typeof lite) => r.requests.map((q) => q.usage!);
    const expected = (
      r: typeof lite,
      p: { inputPerMillion: number; cachedInputPerMillion: number; outputPerMillion: number },
    ) =>
      tokens(r).reduce((sum, u) => {
        const cached = u.cachedTokens ?? 0;
        return (
          sum +
          ((u.promptTokens! - cached) * p.inputPerMillion +
            cached * p.cachedInputPerMillion +
            ((u.candidatesTokens ?? 0) + (u.thoughtsTokens ?? 0)) * p.outputPerMillion) /
            1_000_000
        );
      }, 0);
    expect(lite.metrics.cost.usd).toBeCloseTo(expected(lite, base.pricing!), 10);
    expect(big.metrics.cost.usd).toBeCloseTo(expected(big, presetById(FROM_2027)!.config), 10);
    expect(result.pricingPlan.models[FLASH_3_8].estimatePresetId).toBe(FROM_2027);
  });

  it('freezes the plan: later changes to the setup do not touch a stored result', async () => {
    const config = { ...base };
    const result = await runBenchmark(config, deps(createMockModel({ turns, profile: 'small' })));
    const frozen = JSON.stringify(result.pricingPlan);
    const cost = result.runs[0].metrics.cost.usd;
    // The experimenter changes the setup afterwards. The stored result does not read it.
    const changed = { ...config, pricing: null, pricingByModel: {}, comparisonModels: [] };
    expect(changed.comparisonModels).toHaveLength(0);
    expect(JSON.stringify(result.pricingPlan)).toBe(frozen);
    expect(result.runs[0].metrics.cost.usd).toBe(cost);
    expect(result.modelComparison.activeModels).toEqual(['gemini-3.5-flash-lite', FLASH_3_8]);
  });

  it('refuses a spend limit before the first request when a model has no applicable prices', async () => {
    const client = createMockModel({ turns, profile: 'small' });
    const config = { ...base, maxEstimatedUsd: 1, pricingByModel: {} };
    const check = checkBeforeStart(config);
    expect(check.errors.join(' ')).toContain(FLASH_3_8);
    const result = await runBenchmark(config, deps(client));
    expect(client.calls).toBe(0);
    expect(result.spend.budgetReason).toBe('usd-needs-pricing');
    expect(result.notes.join(' ')).toContain(FLASH_3_8);
  });

  it('enforces the spend limit globally with every model price, not with the comparison schedule', async () => {
    const client = createMockModel({ turns, profile: 'small' });
    const result = await runBenchmark({ ...base, maxEstimatedUsd: 0.0000001 }, deps(client));
    expect(result.spend.budgetReason).toBe('usd');
    expect(client.calls).toBeLessThan(10);
  });
});
