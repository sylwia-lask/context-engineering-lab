import { Component } from '@angular/core';

@Component({
  selector: 'app-empty-state',
  template: `<p><ng-content /></p>`,
  styles: `
    p {
      margin: 24px 0;
      padding: 24px;
      text-align: center;
      color: var(--muted);
      border: 1px dashed var(--border-strong);
      border-radius: var(--radius);
    }
  `,
})
export class EmptyState {}
