import { TestBed } from '@angular/core/testing';
import { App } from '../app';
import { createMockModel } from '../benchmark/mock-model';
import { PRICING_PRESETS } from '../benchmark/pricing';
import { runBenchmark } from '../benchmark/runner';
import { DEFAULT_BENCHMARK_CONFIG, REFERENCE_ID, STATELESS_ID } from '../benchmark/types';
import { RETENTION } from '../scenarios/retention';
import { BenchmarkStore } from '../state/benchmark.store';
import { ViewStore } from '../state/view.store';
import { revisionLabel } from '../shared/build-info';

const OFF = { includePreviousAssistantResponse: 0 };

async function seeded(wrongTurn?: string) {
  await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
  const instance = RETENTION.build('medium');
  const result = await runBenchmark(
    {
      ...DEFAULT_BENCHMARK_CONFIG,
      scenarioId: 'retention',
      length: 'medium',
      order: 'fixed',
      maxTotalRequests: 2000,
      maxTotalTokens: null,
      strategies: [
        { id: 'full-history', settings: {} },
        { id: 'structured-state', settings: {} },
        { id: 'structured-state', settings: OFF },
        { id: REFERENCE_ID, settings: {} },
        { id: STATELESS_ID, settings: {} },
      ],
      repetitions: 2,
      pricing: PRICING_PRESETS[0].config,
    },
    {
      client: createMockModel({
        turns: instance.turns,
        referencePrompts: instance.referencePrompts,
        profile: 'small',
        // One decision of the stateless baseline breaks a mandatory constraint (it picks a flight
        // that leaves before 9 AM), another is valid but not optimal.
        choose: (turn, request) =>
          !JSON.stringify(request.contents).includes('Your previous answer') &&
          turn.id === wrongTurn &&
          request.contents.length < 4
            ? 'F05-2027-06-12'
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

describe('Phase 4 benchmark UI', () => {
  it('shows both Structured State configurations as separate rows, legend entries and bars', async () => {
    const fixture = await seeded();
    const el: HTMLElement = fixture.nativeElement;
    const table = el.querySelector('app-results-table')!;
    const rows = Array.from(
      table.querySelectorAll('section')[0].querySelectorAll('tbody tr th button'),
    );
    const names = rows.map((r) => r.textContent!.replace(/[▸▾]/g, '').trim());
    expect(names).toContain('Structured state + previous response');
    expect(names).toContain('Structured state only');
    expect(new Set(names).size).toBe(names.length);
    const charts = el.querySelector('app-results-charts')!;
    const legend = Array.from(charts.querySelectorAll('.legend li')).map((l) =>
      l.textContent!.trim(),
    );
    // Three line charts have a legend, with one entry per configuration in each.
    expect(legend.filter((l) => l.startsWith('Structured state'))).toHaveLength(6);
    // The two are drawn in different colors.
    const swatches = Array.from(table.querySelectorAll<HTMLElement>('.swatch')).map(
      (s) => s.style.background,
    );
    expect(new Set(swatches).size).toBeGreaterThanOrEqual(5);
    const matrix = el.querySelector('app-turn-matrix')!;
    expect(matrix.textContent).toContain('Structured state only');
    expect(matrix.textContent).toContain('Structured state + previous response');
  });

  it('shows optimal decisions and hard constraint satisfaction as separate columns', async () => {
    const fixture = await seeded();
    const table = fixture.nativeElement.querySelector('app-results-table') as HTMLElement;
    const text = table.textContent!;
    expect(text).toContain('Decision accuracy (optimal)');
    expect(text).toContain('Hard constraints satisfied');
    expect(text).toMatch(/22\/22 \(100\.0%\)/); // two complete runs of 11 decisions
  });

  it('switches the resource accounting between full conversation, scored and unscored turns', async () => {
    const fixture = await seeded();
    const el: HTMLElement = fixture.nativeElement;
    const table = el.querySelector('app-results-table') as HTMLElement;
    const radios = Array.from(
      table.querySelectorAll<HTMLInputElement>('input[name="resource-scope"]'),
    );
    expect(radios.map((r) => r.parentElement!.textContent!.trim())).toEqual([
      'Full conversation',
      'Scored turns',
      'Unscored turns',
    ]);
    expect(radios[0].checked).toBe(true);
    const totalFor = (name: string) => {
      const row = Array.from(
        table.querySelectorAll('section')[0].querySelectorAll('tbody tr'),
      ).find((r) => r.querySelector('th')?.textContent?.includes(name))!;
      return row.querySelectorAll('td')[3].textContent!.trim();
    };
    const fullHistoryAll = totalFor('Full history');
    const referenceAll = totalFor('Informed reference');
    radios[1].click();
    radios[1].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(table.textContent).toContain('Showing: Scored turns');
    const fullHistoryScored = totalFor('Full history');
    expect(fullHistoryScored).not.toBe(fullHistoryAll);
    // Controls execute only scored turns, so their scored and full totals coincide.
    expect(totalFor('Informed reference')).toBe(referenceAll);
    radios[2].click();
    radios[2].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(table.textContent).toContain('Showing: Unscored turns');
    // A control ran no unscored turn: no number, and no zero.
    expect(totalFor('Informed reference')).toBe('—');
    expect(totalFor('Full history')).not.toBe('—');
  });

  it('says that controls execute fewer turns and that scored-turn accounting does not isolate decisions', async () => {
    const fixture = await seeded();
    const table = fixture.nativeElement.querySelector('app-results-table') as HTMLElement;
    expect(table.textContent).toContain('executes 11/15 turns');
    expect(table.textContent).toContain('skip the unscored turns on purpose');
    expect(table.textContent).toMatch(/does not isolate the cost of decision making/);
    expect(table.textContent).not.toMatch(/isolates the cost of decision making/);
  });

  it('opens a row for the resource breakdown, the constraint diagnostics and the memory classes', async () => {
    const fixture = await seeded();
    const table = fixture.nativeElement.querySelector('app-results-table') as HTMLElement;
    const button = table.querySelector('.bm-link') as HTMLButtonElement;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const text = table.textContent!;
    for (const expected of [
      'Resource breakdown',
      'Turns executed (of planned)',
      'Total conversation tokens per correct decision',
      'Scored-turn cost per correct decision',
      'Valid but suboptimal',
      'Constraint violations',
      'Missing selections',
      'Invalid selections',
      'Violations by constraint',
      'earliestDeparture',
      'checkedBaggageRequired',
      'Strongly memory dependent',
      'Weakly memory dependent',
      'Memory independent',
    ]) {
      expect(text, expected).toContain(expected);
    }
    expect(text).toMatch(/does not prove that a correct\s+answer retrieved the memory/);
  });

  it('presents the accuracy by memory dependence with raw counts next to percentages', async () => {
    const fixture = await seeded();
    const card = fixture.nativeElement.querySelector(
      'app-results-table section[aria-label="Accuracy by memory dependence"]',
    ) as HTMLElement;
    expect(card).not.toBeNull();
    // 18 strong decisions over two runs, 2 weak, 2 independent, 22 in total.
    expect(card.textContent).toContain('22/22 (100.0%)');
    expect(card.textContent).toContain('18/18 (100.0%)');
    expect(card.textContent).toContain('2/2 (100.0%)');
    expect(card.textContent).toMatch(/does not prove/);
  });

  it('shows the counterfactual analysis of a scored turn in the inspector, labelled as evaluator metadata', async () => {
    const fixture = await seeded();
    const matrix = fixture.nativeElement.querySelector('app-turn-matrix') as HTMLElement;
    // Turn 3 of the medium scenario (r03-business): needs the Paris layover wish from turn 2.
    const cell = matrix
      .querySelectorAll('tbody tr')[2]
      .querySelector('.bm-cell') as HTMLButtonElement;
    cell.click();
    fixture.detectChanges();
    const text = matrix.textContent!;
    expect(text).toContain('Memory dependence');
    expect(text).toContain('Strong');
    expect(text).toContain('Remembered requirements');
    expect(text).toContain('Counterfactual tests');
    expect(text).toContain('Expected optimal flights');
    expect(text).toContain('F12-2027-06-12');
    expect(text).toContain('F16-2027-06-12'); // the counterfactual optimal flight
    expect(text).toContain('introduced in turn 2');
    expect(text).toContain('Distance');
    expect(text).toContain('Evaluator metadata, never sent to the agent');
    expect(text).toContain('Hard constraints');
  });

  it('lists the weakly dependent decision and says that its flag overstates the need for memory', async () => {
    const fixture = await seeded();
    const matrix = fixture.nativeElement.querySelector('app-turn-matrix') as HTMLElement;
    // Turn 14 (r14-early-riser) is weak on the small dataset.
    const cell = matrix
      .querySelectorAll('tbody tr')[13]
      .querySelector('.bm-cell') as HTMLButtonElement;
    cell.click();
    fixture.detectChanges();
    expect(matrix.textContent).toContain('Weak');
    expect(matrix.textContent).toContain('overstates the need for memory');
  });

  it('shows the compact version and revision in the header', async () => {
    const fixture = await seeded();
    const header = fixture.nativeElement.querySelector('app-header') as HTMLElement;
    expect(header.querySelector('.build')!.textContent!.trim()).toBe(revisionLabel());
    expect(revisionLabel()).toMatch(
      /^v\d+\.\d+\.\d+ · (revision unavailable|[0-9a-f]{7}(\+dirty)?)$/,
    );
  });

  it('never shows mock results before a benchmark has run', async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    TestBed.inject(ViewStore).mode.set('benchmark');
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    // No result, so no table, no chart and no placeholder numbers.
    expect(el.querySelector('app-results-table')!.textContent!.trim()).toBe('');
    expect(el.querySelector('app-results-charts section')).toBeNull();
    expect(el.querySelector('app-turn-matrix section')).toBeNull();
  });
});

describe('Structured State ablation in the setup', () => {
  it('offers the setting, and "compare both" selects two separate conditions', async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    const store = TestBed.inject(BenchmarkStore);
    store.toggleStrategy('structured-state', true);
    expect(store.variantMode('structured-state', 'includePreviousAssistantResponse', 1)).toBe('on');
    store.setVariantMode('structured-state', 'includePreviousAssistantResponse', 'both');
    const selected = store.draft().strategies.filter((s) => s.id === 'structured-state');
    expect(selected.map((s) => s.settings['includePreviousAssistantResponse'])).toEqual([1, 0]);
    expect(store.variantMode('structured-state', 'includePreviousAssistantResponse', 1)).toBe(
      'both',
    );
    expect(store.estimate().runs).toBe(3); // full history (default selection) and two structured states
    store.setVariantMode('structured-state', 'includePreviousAssistantResponse', 'off');
    expect(store.draft().strategies.filter((s) => s.id === 'structured-state')).toHaveLength(1);
    expect(store.variantMode('structured-state', 'includePreviousAssistantResponse', 1)).toBe(
      'off',
    );
    store.toggleStrategy('structured-state', false);
    expect(store.isSelected('structured-state')).toBe(false);
  });

  it('renders a labelled control for it', async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    TestBed.inject(ViewStore).mode.set('benchmark');
    TestBed.inject(BenchmarkStore).toggleStrategy('structured-state', true);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const select = fixture.nativeElement.querySelector(
      'select[aria-label="Include the previous assistant response for Structured state"]',
    ) as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(Array.from(select.options).map((o) => o.textContent!.trim())).toEqual([
      'Yes (default)',
      'No',
      'Compare both (two conditions)',
    ]);
  });
});
