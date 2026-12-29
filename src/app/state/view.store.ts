import { Injectable, signal } from '@angular/core';

export type AppMode = 'playground' | 'benchmark';

/** Which half of the app is showing. The conversation and the benchmark keep their state when you switch. */
@Injectable({ providedIn: 'root' })
export class ViewStore {
  readonly mode = signal<AppMode>('playground');
  /** True while a benchmark runs. The playground does not send requests then: they would share the API quota and rate limits and are not counted by the benchmark's limits. */
  readonly benchmarkRunning = signal(false);
}
