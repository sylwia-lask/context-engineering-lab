import { TestBed } from '@angular/core/testing';
import { App } from '../app';
import { createMockModel } from '../benchmark/mock-model';
import { runBenchmark } from '../benchmark/runner';
import {
  DEFAULT_BENCHMARK_CONFIG,
  type BenchmarkConfig,
  type BenchmarkResult,
} from '../benchmark/types';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { BenchmarkStore } from '../state/benchmark.store';
import { SessionStore } from '../state/session.store';
import { ViewStore } from '../state/view.store';

const LITE = 'gemini-3.5-flash-lite';
const BIG = 'gemini-3.8-flash';

async function execute(over: Partial<BenchmarkConfig>): Promise<BenchmarkResult> {
  const turns = CONFERENCE_SPEAKER.build('short').turns;
  return runBenchmark(
    { ...DEFAULT_BENCHMARK_CONFIG, order: 'fixed', ...over },
    {
      client: createMockModel({ turns, profile: 'small' }),
      sleep: async () => undefined,
    },
  );
}

async function app(result: BenchmarkResult | null = null) {
  await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
  TestBed.inject(ViewStore).mode.set('benchmark');
  if (result) {
    TestBed.inject(BenchmarkStore).result.set(result);
  }
  const fixture = TestBed.createComponent(App);
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  return { fixture, el: fixture.nativeElement as HTMLElement, settle };
}

const checkboxOf = (el: HTMLElement, text: string) =>
  Array.from(el.querySelectorAll('label'))
    .find((l) => l.textContent?.includes(text))!
    .querySelector('input') as HTMLInputElement;

describe('the Benchmark setup keeps comparison and hybrid architectures optional', () => {
  it('shows neither a comparison panel nor a selected hybrid architecture by default', async () => {
    const { el } = await app();
    const toggle = checkboxOf(el, 'Compare models');
    expect(toggle.checked).toBe(false);
    expect(el.textContent).toContain(
      'Run the same experiment with multiple models to compare decision quality, token usage, latency and estimated cost.',
    );
    expect(el.querySelector('[aria-label="Models to compare"]')).toBeNull();
    expect(el.textContent).toContain('Hybrid architectures');
    expect(el.textContent).toContain(
      'The model interprets travel requirements. TypeScript searches, filters and selects flights deterministically.',
    );
    expect(checkboxOf(el, 'Full history + deterministic selection').checked).toBe(false);
    expect(checkboxOf(el, 'Incremental state + deterministic selection').checked).toBe(false);
    // The default selection is unchanged.
    expect(checkboxOf(el, 'Full history').checked).toBe(true);
    expect(
      TestBed.inject(BenchmarkStore)
        .draft()
        .strategies.map((s) => s.id),
    ).toEqual(['full-history']);
    expect(el.textContent).not.toContain('Experimental cells');
  });

  it('reveals the model list only on request, offers Gemini 3.8 Flash first and hides it again', async () => {
    const { el, settle } = await app();
    const store = TestBed.inject(BenchmarkStore);
    checkboxOf(el, 'Compare models').click();
    await settle();
    const panel = el.querySelector('[aria-label="Models to compare"]')!;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain(LITE);
    expect(panel.textContent).toContain('selected in the header');
    const add = Array.from(panel.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Add '),
    );
    expect(add[0].textContent).toContain(BIG);
    expect(el.textContent).toContain('increases the number of requests and the potential cost');
    // Nothing starts: comparison with one model is reported and Start stays disabled.
    expect(store.activeModels()).toEqual([LITE]);
    expect(el.textContent).toContain('at least two distinct models');
    expect((el.querySelector('button.primary') as HTMLButtonElement).disabled).toBe(true);
    add[0].click();
    await settle();
    expect(store.activeModels()).toEqual([LITE, BIG]);
    expect(el.textContent).toContain('Experimental cells');
    expect(panel.textContent).toContain('Remove');
    checkboxOf(el, 'Compare models').click();
    await settle();
    expect(el.querySelector('[aria-label="Models to compare"]')).toBeNull();
    expect(store.activeModels()).toEqual([LITE]);
    expect(el.textContent).not.toContain('Experimental cells');
  });

  it('runs Gemini 3.8 Flash alone when it is the only selected model', async () => {
    const { el, settle } = await app();
    TestBed.inject(SessionStore).model.set(BIG);
    await settle();
    const store = TestBed.inject(BenchmarkStore);
    expect(store.activeModels()).toEqual([BIG]);
    expect(store.draft().compareModels).toBe(false);
    expect(el.textContent).toContain(BIG);
    expect(store.estimate()).toMatchObject({ activeModels: 1, cells: 1 });
    // The official price of the schedule that applies today is offered for it.
    expect(el.textContent).toContain('Use official list prices for gemini-3.8-flash');
  });

  it('keeps historical and future price schedules in the advanced pricing settings', async () => {
    const { el, settle } = await app();
    TestBed.inject(SessionStore).model.set(BIG);
    await settle();
    const advanced = el.querySelector('details.bm-advanced')!;
    expect(advanced).not.toBeNull();
    expect(advanced.textContent).toContain('gemini-3.8-flash:standard:through-2026-12-31');
    expect(advanced.textContent).toContain('gemini-3.8-flash:standard:from-2027-01-01');
    const future = Array.from(advanced.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('from 2027-01-01'),
    )!;
    future.click();
    await settle();
    expect(TestBed.inject(BenchmarkStore).effective().pricing?.presetId).toBe(
      'gemini-3.8-flash:standard:from-2027-01-01',
    );
  });
});

describe('results belong to the executed benchmark', () => {
  it('a single-model result has no comparison view and survives later setup changes', async () => {
    const single = await execute({
      strategies: [
        { id: 'full-history', settings: {} },
        { id: 'sliding-window', settings: {} },
      ],
    });
    const { el, settle } = await app(single);
    expect(el.querySelector('app-model-comparison section')).toBeNull();
    expect(el.querySelector('app-results-table')!.textContent).toContain(`Model: ${LITE}`);
    expect(el.querySelector('app-results-table')!.textContent).not.toContain(`· ${LITE}`);
    const before = el.querySelector('app-results-table')!.textContent;
    const store = TestBed.inject(BenchmarkStore);
    store.setCompareModels(true);
    store.addComparisonModel(BIG);
    store.update({ strategies: [{ id: 'summarization', settings: {} }], repetitions: 9 });
    TestBed.inject(SessionStore).model.set('another-model');
    await settle();
    expect(el.querySelector('app-results-table')!.textContent).toBe(before);
    expect(store.result()).toBe(single);
    expect(single.modelComparison.activeModels).toEqual([LITE]);
  });

  it('a multi-model result gets the comparison views, and focus only hides cells', async () => {
    const multi = await execute({
      strategies: [
        { id: 'full-history', settings: {} },
        { id: 'structured-state', settings: {} },
      ],
      compareModels: true,
      comparisonModels: [BIG],
    });
    const { el, settle } = await app(multi);
    const store = TestBed.inject(BenchmarkStore);
    const section = el.querySelector('app-model-comparison section')!;
    expect(section).not.toBeNull();
    expect(store.isMultiModel()).toBe(true);
    for (const column of [
      'Decision accuracy',
      'Hard constraints',
      'Strong-memory accuracy',
      'Input tokens',
      'Output tokens',
      'Thinking tokens',
      'Total tokens',
      'Cached input',
      'Requests',
      'Tool calls',
      'Latency',
      'Est. cost',
      'Tokens / correct',
      'Cost / correct',
    ]) {
      expect(section.textContent).toContain(column);
    }
    expect(section.textContent).toContain(`Within ${LITE}`);
    expect(section.textContent).toContain(`Within ${BIG}`);
    expect(el.querySelector('app-results-table')!.textContent).toContain(`Full history · ${BIG}`);
    // The second perspective groups by condition.
    (section.querySelectorAll('input[type=radio]')[1] as HTMLInputElement).click();
    await settle();
    expect(section.textContent).toContain('Full history, across models');
    // Focus on one model: the other disappears from the views, nothing is rerun.
    const calls = JSON.stringify(multi);
    store.focusModel.set(BIG);
    await settle();
    expect(el.querySelector('app-results-table')!.textContent).not.toContain(
      `Full history · ${LITE}`,
    );
    expect(el.querySelector('app-results-table')!.textContent).toContain(`Full history · ${BIG}`);
    expect(JSON.stringify(store.result())).toBe(calls);
    store.focusModel.set(null);
    store.focusCondition.set('structured-state');
    await settle();
    expect(store.visibleSummaries().map((s) => s.configId)).toEqual([
      'structured-state',
      'structured-state',
    ]);
  });
});
describe('the pricing section of the setup', () => {
  const priceInput = (el: HTMLElement, label: string) =>
    Array.from(el.querySelectorAll('.bm-model-pricing label'))
      .find((l) => l.textContent?.includes(label))!
      .querySelector('input') as HTMLInputElement;
  const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('change'));
  };

  it('names the automatic source and its effective dates without a click', async () => {
    const { el, settle } = await app();
    TestBed.inject(SessionStore).model.set(BIG);
    await settle();
    const text = el.querySelector('.bm-model-pricing')!.textContent!;
    expect(text).toContain('Automatic: official list prices');
    expect(text).toMatch(/through 2026-12-31|from 2027-01-01/);
    expect(priceInput(el, 'Uncached input').value).not.toBe('');
  });

  it('shows an incomplete manual entry as incomplete, with the missing categories, and keeps the empty fields empty', async () => {
    const { el, settle } = await app();
    TestBed.inject(SessionStore).model.set('gemini-3.6-flash');
    await settle();
    type(priceInput(el, 'Uncached input'), '1.5');
    await settle();
    const text = el.querySelector('.bm-model-pricing')!.textContent!;
    expect(text).toContain('incomplete');
    expect(text).toContain('cached input, output');
    expect(priceInput(el, 'Cached input').value).toBe('');
    expect(priceInput(el, 'Output').value).toBe('');
    expect(TestBed.inject(BenchmarkStore).effective().pricing).toBeNull();
  });

  it('turns the estimate off and keeps it off', async () => {
    const { el, settle } = await app();
    await settle();
    const off = Array.from(el.querySelectorAll('.bm-model-pricing button')).find((b) =>
      b.textContent?.includes('Turn off cost estimate'),
    ) as HTMLButtonElement;
    off.click();
    await settle();
    expect(TestBed.inject(BenchmarkStore).effective().pricing).toBeNull();
    expect(el.querySelector('.bm-model-pricing')!.textContent).toContain(
      'Cost estimation is turned off',
    );
  });
});
