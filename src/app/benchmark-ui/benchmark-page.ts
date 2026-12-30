import { Component } from '@angular/core';
import { BenchmarkRun } from './benchmark-run';
import { BenchmarkSetup } from './benchmark-setup';
import { ExportPanel } from './export-panel';
import { ModelComparison } from './model-comparison';
import { ResultsCharts } from './results-charts';
import { ResultsTable } from './results-table';
import { TurnMatrix } from './turn-matrix';

/** Benchmark mode: setup and run on the left, results on the right. */
@Component({
  selector: 'app-benchmark-page',
  imports: [
    BenchmarkSetup,
    BenchmarkRun,
    ResultsTable,
    ModelComparison,
    TurnMatrix,
    ResultsCharts,
    ExportPanel,
  ],
  template: `
    <div class="bm-page">
      <div class="bm-col">
        <app-benchmark-setup />
        <app-benchmark-run />
      </div>
      <div class="bm-col">
        <app-results-table />
        <app-model-comparison />
        <app-turn-matrix />
        <app-results-charts />
        <app-export-panel />
      </div>
    </div>
  `,
})
export class BenchmarkPage {}
