import { Component, inject } from '@angular/core';
import { BenchmarkStore, type ExportKind } from '../state/benchmark.store';

@Component({
  selector: 'app-export-panel',
  template: `
    @if (store.result(); as r) {
      <section class="bm-card" aria-label="Export">
        <h2>Export</h2>
        <p class="hint">
          Every export contains the configuration, versions and fingerprints (application, export
          schema, scenario, dataset, system prompt, tool declarations), the source revision (git
          commit, uncommitted changes, SDK version; "unavailable" when not known), the exact
          configuration of every condition, resource use for the full conversation, the scored turns
          and the unscored turns, hard constraint metrics, counterfactual memory classifications,
          the search result ordering, the planned and actual execution order, seeds, timestamps, the
          pricing configuration, the cache interpretation policy, completion status and errors. They
          never contain your API key. They do contain the expected answers, so keep them out of any
          agent prompt.
        </p>
        <div class="bm-actions">
          @for (b of buttons; track b.kind) {
            <button
              type="button"
              class="btn"
              [disabled]="
                r.runs.length === 0 || (b.needsSnapshots && !r.config.keepRequestSnapshots)
              "
              [title]="b.title"
              (click)="store.download(b.kind)"
            >
              {{ b.label }}
            </button>
          }
        </div>
        <p class="hint">
          Summary and CSV files are small. The diagnostic file is NDJSON (one JSON object per line)
          and stores every message once per run, so it grows linearly with the conversation. Cached
          tokens are exported as reported, with the metadata coverage next to them. Missing values
          are empty cells, never zeros.
        </p>
      </section>
    }
  `,
})
export class ExportPanel {
  protected readonly store = inject(BenchmarkStore);
  protected readonly buttons: {
    kind: ExportKind;
    label: string;
    title: string;
    needsSnapshots: boolean;
  }[] = [
    {
      kind: 'summary',
      label: 'Summary (JSON)',
      title: 'Configuration, reliability and results per condition.',
      needsSnapshots: false,
    },
    {
      kind: 'strategies',
      label: 'CSV: one row per condition',
      title: 'Ranking figures use complete runs only.',
      needsSnapshots: false,
    },
    {
      kind: 'runs',
      label: 'CSV: one row per run',
      title: 'Every run, with completion and failure information.',
      needsSnapshots: false,
    },
    {
      kind: 'turns',
      label: 'CSV: one row per turn',
      title: 'Verdicts, selection and claim diagnostics.',
      needsSnapshots: false,
    },
    {
      kind: 'detailed',
      label: 'Detailed (JSON)',
      title: 'Every run with every turn. No individual requests.',
      needsSnapshots: false,
    },
    {
      kind: 'diagnostic',
      label: 'Diagnostic (NDJSON)',
      title: 'Every request with usage. No messages.',
      needsSnapshots: false,
    },
    {
      kind: 'diagnostic-snapshots',
      label: 'Diagnostic with messages (NDJSON)',
      title: 'Every request and the exact messages it sent, stored once per run.',
      needsSnapshots: true,
    },
  ];
}
