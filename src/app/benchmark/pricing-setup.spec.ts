import { applicablePreset } from './pricing';
import {
  NO_MANUAL_PRICES,
  isPrice,
  manualFromConfig,
  missingCategories,
  parsePriceInput,
  resolveChoice,
  type ManualPrices,
} from './pricing-setup';

const LITE = 'gemini-3.5-flash-lite';
const BIG = 'gemini-3.8-flash';
const THROUGH_2026 = 'gemini-3.8-flash:standard:through-2026-12-31';
const FROM_2027 = 'gemini-3.8-flash:standard:from-2027-01-01';
const day = new Date('2026-12-30T12:00:00Z');

describe('a missing price is not a zero price', () => {
  it('reads an empty or invalid input as missing, and a typed zero as zero', () => {
    expect(parsePriceInput('')).toBeNull();
    expect(parsePriceInput('   ')).toBeNull();
    expect(parsePriceInput('abc')).toBeNull();
    expect(parsePriceInput('-1')).toBeNull();
    expect(parsePriceInput('0')).toBe(0);
    expect(parsePriceInput('0.25')).toBe(0.25);
    expect(isPrice(0)).toBe(true);
    expect(isPrice(null)).toBe(false);
    expect(isPrice(Number.NaN)).toBe(false);
  });
  it('lists every required category that has no price', () => {
    expect(missingCategories(NO_MANUAL_PRICES)).toEqual([
      'inputPerMillion',
      'cachedInputPerMillion',
      'outputPerMillion',
    ]);
    expect(missingCategories({ ...NO_MANUAL_PRICES, inputPerMillion: 1 })).toEqual([
      'cachedInputPerMillion',
      'outputPerMillion',
    ]);
    expect(
      missingCategories({
        ...NO_MANUAL_PRICES,
        inputPerMillion: 0,
        cachedInputPerMillion: 0,
        outputPerMillion: 0,
      }),
    ).toEqual([]);
  });
  it('makes no estimate from incomplete manual prices, and never fills the gaps with zeros', () => {
    const one = resolveChoice(
      'custom',
      { mode: 'manual', prices: { ...NO_MANUAL_PRICES, inputPerMillion: 2 } },
      day,
    );
    expect(one.source).toBe('manual-incomplete');
    expect(one.config).toBeNull();
    expect(one.missing).toEqual(['cachedInputPerMillion', 'outputPerMillion']);
    expect(one.description).toContain('cached input');
    expect(one.description).toContain('output');
  });
  it('accepts explicit zeros as complete prices and keeps the optional thinking price', () => {
    const zeros: ManualPrices = {
      inputPerMillion: 0,
      cachedInputPerMillion: 0,
      outputPerMillion: 0,
      thinkingPerMillion: null,
    };
    const free = resolveChoice('custom', { mode: 'manual', prices: zeros }, day);
    expect(free.source).toBe('manual');
    expect(free.config).toMatchObject({ inputPerMillion: 0, thinkingPerMillion: null });
    expect(free.config?.presetId).toBeNull();
    const withThinking = resolveChoice(
      'custom',
      { mode: 'manual', prices: { ...zeros, outputPerMillion: 4, thinkingPerMillion: 6 } },
      day,
    );
    expect(withThinking.config?.thinkingPerMillion).toBe(6);
  });
  it('labels complete manual prices as user-provided', () => {
    const copied = manualFromConfig(applicablePreset(LITE, day)!.config);
    const resolved = resolveChoice('custom', { mode: 'manual', prices: copied }, day);
    expect(resolved.config?.label).toContain('user-provided');
    expect(resolved.config?.label).toContain('edited from');
  });
});

describe('automatic pricing follows the price schedule of the date', () => {
  it('picks the applicable verified preset of each model independently', () => {
    expect(resolveChoice(LITE, undefined, day).config?.presetId).toBe(
      'gemini-3.5-flash-lite:standard:current',
    );
    expect(resolveChoice(BIG, undefined, day).config?.presetId).toBe(THROUGH_2026);
    expect(resolveChoice(BIG, { mode: 'auto' }, day).source).toBe('automatic-preset');
  });
  it('switches schedule exactly at the 2027-01-01 boundary (UTC)', () => {
    const at = (iso: string) => resolveChoice(BIG, undefined, new Date(iso)).config?.presetId;
    expect(at('2026-12-31T23:59:59Z')).toBe(THROUGH_2026);
    expect(at('2027-01-01T00:00:00Z')).toBe(FROM_2027);
    expect(at('2027-06-01T00:00:00Z')).toBe(FROM_2027);
  });
  it('does not guess prices for a model without a verified preset', () => {
    const resolved = resolveChoice('gemini-3.6-flash', undefined, day);
    expect(resolved.source).toBe('none');
    expect(resolved.config).toBeNull();
  });
  it('names the source and the effective dates', () => {
    const text = resolveChoice(BIG, undefined, day).description;
    expect(text).toContain('Automatic');
    expect(text).toContain('through 2026-12-31');
    expect(text).toContain('https://');
    expect(resolveChoice(BIG, { mode: 'preset', presetId: FROM_2027 }, day).description).toContain(
      'from 2027-01-01',
    );
  });
  it("keeps an explicitly selected schedule whatever the date, and refuses another model's schedule", () => {
    const chosen = { mode: 'preset', presetId: THROUGH_2026 } as const;
    expect(resolveChoice(BIG, chosen, new Date('2027-03-01T00:00:00Z')).config?.presetId).toBe(
      THROUGH_2026,
    );
    const foreign = resolveChoice(LITE, chosen, day);
    expect(foreign.config).toBeNull();
    expect(foreign.source).toBe('none');
  });
  it('makes no estimate when the user turned it off', () => {
    expect(resolveChoice(LITE, { mode: 'off' }, day)).toMatchObject({
      source: 'off',
      config: null,
    });
  });
});
