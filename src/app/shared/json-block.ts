import { Component, computed, input, signal } from '@angular/core';

/** A collapsed-by-default JSON viewer. JSON is only generated once the block is opened. */
@Component({
  selector: 'app-json-block',
  template: `
    <button type="button" class="toggle" [attr.aria-expanded]="open()" (click)="open.set(!open())">
      <span class="chevron">{{ open() ? '▾' : '▸' }}</span> {{ label() }}
    </button>
    @if (open()) {
      <pre>{{ text() }}</pre>
    }
  `,
  styles: `
    .toggle {
      background: none;
      border: 0;
      padding: 2px 0;
      color: var(--muted);
      font: 12px var(--font-mono);
      cursor: pointer;
    }
    .toggle:hover {
      color: var(--text);
    }
    .chevron {
      display: inline-block;
      width: 1ch;
    }
    pre {
      margin-top: 6px;
      padding: 10px 12px;
      max-height: 420px;
      overflow: auto;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 6px;
    }
  `,
})
export class JsonBlock {
  readonly label = input.required<string>();
  readonly value = input.required<unknown>();
  readonly open = signal(false);
  protected readonly text = computed(() => JSON.stringify(this.value(), null, 2) ?? 'null');
}
