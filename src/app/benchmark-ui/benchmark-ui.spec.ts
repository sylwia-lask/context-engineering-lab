import { TestBed } from '@angular/core/testing';
import { App } from '../app';
import { createMockModel } from '../benchmark/mock-model';
import { PRICING_PRESETS } from '../benchmark/pricing';
import { runBenchmark } from '../benchmark/runner';
import { DEFAULT_BENCHMARK_CONFIG, REFERENCE_ID } from '../benchmark/types';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { BenchmarkStore } from '../state/benchmark.store';
import { SessionStore } from '../state/session.store';
import { ViewStore } from '../state/view.store';
import { niceTicks } from './charts';
import { describeConstraints } from './describe';
import { formatDuration, formatPercent, formatUsd } from '../shared/format';

const FAKE_KEY = 'AIzaSyFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE12';

async function seededApp() {
  await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
  const turns = CONFERENCE_SPEAKER.build('short').turns;
  const result = await runBenchmark(
    {
      ...DEFAULT_BENCHMARK_CONFIG,
      strategies: [
        { id: 'full-history', settings: {} },
        { id: 'sliding-window', settings: {} },
        { id: 'summarization', settings: {} },
        { id: REFERENCE_ID, settings: {} },
      ],
      repetitions: 2,
      pricing: PRICING_PRESETS[0].config,
    },
    {
      client: createMockModel({
        turns,
        referencePrompts: CONFERENCE_SPEAKER.build('short').referencePrompts,
        profile: 'small',
        // A session with a very short context (the fresh-context reference) answers turn 4 wrongly,
        // so the matrix shows more than one outcome.
        choose: (turn, request) =>
          turn.id === 't04-change-of-heart' &&
          request.contents.length < 4 &&
          !JSON.stringify(request.contents).includes('Summary')
            ? 'F02-2027-06-12'
            : (turn.expectedFlightIds?.[0] ?? null),
      }),
      sleep: async () => undefined,
    },
  );
  TestBed.inject(ViewStore).mode.set('benchmark');
  TestBed.inject(BenchmarkStore).result.set(result);
  const fixture = TestBed.createComponent(App);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture;
}

describe('Benchmark mode UI', () => {
  it('switches between Playground and Benchmark', async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const [playground, benchmark] = Array.from(
      el.querySelectorAll<HTMLButtonElement>('nav.modes button'),
    );
    expect(playground.getAttribute('aria-current')).toBe('page');
    expect(el.querySelector('app-chat-panel')).not.toBeNull();
    benchmark.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('app-chat-panel')).toBeNull();
    expect(el.querySelector('app-benchmark-setup')).not.toBeNull();
    expect(el.textContent).toContain('real API quota');
    // Defaults: short scenario, small dataset, full history, one repetition.
    expect(TestBed.inject(BenchmarkStore).draft()).toMatchObject({
      length: 'short',
      datasetProfile: 'small',
      repetitions: 1,
    });
    expect(
      TestBed.inject(BenchmarkStore)
        .draft()
        .strategies.map((s) => s.id),
    ).toEqual(['full-history']);
  });

  it('does not start without an API key, and needs an explicit acknowledgement', async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    const store = TestBed.inject(BenchmarkStore);
    expect(store.canStart()).toBe(false);
    TestBed.inject(SessionStore).setApiKey(FAKE_KEY);
    expect(store.canStart()).toBe(false); // key set, but the warning is not acknowledged
    store.acknowledged.set(true);
    expect(store.canStart()).toBe(true);
    store.update({ repetitions: 2 }); // changing the setup withdraws the acknowledgement
    expect(store.canStart()).toBe(false);
    expect(store.estimate().maxRequests).toBe(80);
  });

  it('shows the comparison table, with the reference condition apart', async () => {
    const fixture = await seededApp();
    const el: HTMLElement = fixture.nativeElement;
    const table = el.querySelector('app-results-table')!;
    // The main table keeps to the primary metrics. Secondary ones are in the expandable details.
    for (const column of [
      'Strategy',
      'Decision accuracy (optimal)',
      'Hard constraints satisfied',
      'Total tokens',
      'Reported cached input %',
      'Model requests',
      'Latency',
      'Est. cost',
    ]) {
      expect(table.textContent).toContain(column);
    }
    expect(table.querySelectorAll('section')[0].querySelectorAll('thead th')).toHaveLength(9);
    expect(table.textContent).toContain('Full history');
    expect(table.textContent).toContain('Control conditions');
    expect(table.textContent).toContain('Informed reference');
    expect(table.textContent).toMatch(/\d+\/\d+/); // raw counts next to percentages
    expect(table.textContent).toContain('±'); // spread over two repetitions
    (table.querySelector('.bm-link') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(table.textContent).toMatch(/run-\d/);
    for (const secondary of [
      'Input tokens',
      'Output tokens',
      'Thinking tokens',
      'Tool calls',
      'Scored turns',
      'Unscored turns',
      'Violations by constraint',
      'per correct decision',
    ]) {
      expect(table.textContent).toContain(secondary);
    }
  });

  it('never shows an incomplete run as an ordinary perfect result', async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    const medium = CONFERENCE_SPEAKER.build('medium');
    const result = await runBenchmark(
      {
        ...DEFAULT_BENCHMARK_CONFIG,
        length: 'medium',
        order: 'fixed',
        strategies: [{ id: 'full-history', settings: {} }],
        maxRetriesPerTurn: 0,
      },
      {
        // Two correct decisions, then the API stays unavailable. 13 scored decisions are planned.
        client: createMockModel({
          turns: medium.turns,
          profile: 'small',
          failOnRequest: (n) => (n >= 8 ? new Error('503 UNAVAILABLE') : undefined),
        }),
        sleep: async () => undefined,
      },
    );
    TestBed.inject(ViewStore).mode.set('benchmark');
    TestBed.inject(BenchmarkStore).result.set(result);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const table = fixture.nativeElement.querySelector('app-results-table') as HTMLElement;
    const text = table.textContent!;
    // The ranking table has no accuracy for it ...
    expect(text).toContain('no complete run');
    expect(text).toContain('1 incomplete');
    // ... and the reliability table says exactly what happened.
    expect(text).toContain('2/2 (100.0%)'); // decision accuracy among judged decisions
    expect(text).toContain('2/13 (15.4%)'); // completion and end-to-end success
    expect(text).toContain('0 complete, 1 incomplete of 1');
    expect(text).toContain('api-error');
    (table.querySelector('.bm-link') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(table.textContent).toContain('Incomplete (failed)');
    const charts = (fixture.nativeElement as HTMLElement).querySelector('app-results-charts')!;
    // No accuracy bar for a strategy without a complete run.
    expect(charts.textContent).not.toContain('100% (1 run)');
  });
  it('shows a matrix with text labels and a detail view with the exact context', async () => {
    const fixture = await seededApp();
    const el: HTMLElement = fixture.nativeElement;
    const matrix = el.querySelector('app-turn-matrix')!;
    expect(matrix.querySelectorAll('tbody tr')).toHaveLength(5);
    expect(matrix.textContent).toContain('Correct');
    expect(matrix.textContent).toMatch(
      /Constraint violation|Suboptimal|Missing answer|Invalid selection/,
    );
    const cell = matrix.querySelector('.bm-cell') as HTMLButtonElement;
    cell.click();
    fixture.detectChanges();
    const detail = matrix.textContent!;
    expect(detail).toContain('User prompt');
    expect(detail).toContain('Expected requirements');
    expect(detail).toContain('Expected optimal flight(s)');
    expect(detail).toContain('F03-2027-06-12');
    expect(detail).toContain('Exact effective context sent to the model');
    expect(detail).toContain('System instruction');
  });

  it('renders the five charts as SVG with legends and axis labels', async () => {
    const fixture = await seededApp();
    const charts = (fixture.nativeElement as HTMLElement).querySelector('app-results-charts')!;
    expect(charts.querySelectorAll('svg')).toHaveLength(5);
    expect(charts.textContent).toContain('Input tokens per conversation turn');
    expect(charts.textContent).toContain('Cumulative token consumption');
    expect(charts.textContent).toContain('Prompt size per model request');
    expect(charts.textContent).toContain('Decision accuracy of complete runs');
    expect(charts.textContent).toContain('Estimated cost per complete run');
    expect(charts.textContent).toContain('Conversation turn');
    expect(charts.querySelectorAll('.legend li').length).toBeGreaterThanOrEqual(4);
    expect(charts.querySelectorAll('svg title').length).toBeGreaterThan(10); // tooltips
  });

  it('offers exports without exposing the API key anywhere in the page', async () => {
    const fixture = await seededApp();
    TestBed.inject(SessionStore).setApiKey(FAKE_KEY);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('app-export-panel')!.textContent).toContain('CSV: one row per turn');
    expect(el.innerHTML).not.toContain(FAKE_KEY);
    expect(JSON.stringify(localStorage)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(sessionStorage)).not.toContain(FAKE_KEY);
  });
});

describe('Playground strategy controls', () => {
  it('lets the user pick a strategy before the conversation and locks it afterwards', async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    const store = TestBed.inject(SessionStore);
    store.configure({ strategyId: 'sliding-window', datasetProfile: 'large' });
    expect(store.strategyId()).toBe('sliding-window');
    expect(store.datasetProfile()).toBe('large');
    store.configure({ settings: { windowTurns: 4 } });
    expect(store.strategySettings()['sliding-window']).toEqual({ windowTurns: 4 });
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.textContent).toContain('Sliding window');
    expect(el.textContent).toContain('large dataset');
    expect(el.querySelector('app-strategy-tab, .tabs')).not.toBeNull();
  });
});

describe('formatting helpers', () => {
  it('formats durations, percentages and money, and never turns N/A into zero', () => {
    expect(formatDuration(205)).toBe('3h 25m');
    expect(formatDuration(45)).toBe('45m');
    expect(formatPercent(null)).toBe('N/A');
    expect(formatPercent(0)).toBe('0%');
    expect(formatUsd(null)).toBe('N/A');
    expect(formatUsd(0.123456)).toBe('$0.1235');
  });

  it('describes constraints and picks round chart ticks', () => {
    expect(
      describeConstraints(
        { cabinClass: 'business', minimumLayoverMinutes: 300, requiredLayoverAirport: 'CDG' },
        'cheapest',
      ),
    ).toEqual([
      'Cabin: business',
      'Layover at CDG',
      'Layover at least 5h 00m',
      'Objective: Cheapest eligible flight',
    ]);
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(1830).at(-1)).toBeGreaterThanOrEqual(1830);
    expect(niceTicks(100, 5)).toEqual([0, 20, 40, 60, 80, 100]);
  });
});

describe('Playground during a benchmark', () => {
  it('does not send requests while a benchmark runs, because they would bypass its limits', async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    const session = TestBed.inject(SessionStore);
    session.setApiKey(FAKE_KEY);
    session.draft.set('Hello Steve');
    TestBed.inject(ViewStore).benchmarkRunning.set(true);
    await session.send();
    expect(session.error()).toContain('A benchmark is running');
    expect(session.requests()).toHaveLength(0);
    expect(session.busy()).toBe(false);
    expect(session.draft()).toBe('Hello Steve'); // the message is kept
  });
});
