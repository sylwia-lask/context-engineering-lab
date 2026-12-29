import { Component, inject } from '@angular/core';
import { MODEL_SUGGESTIONS } from '../state/models';
import { SessionStore } from '../state/session.store';
import { ViewStore } from '../state/view.store';

@Component({
  selector: 'app-header',
  templateUrl: './header.html',
  styleUrl: './header.scss',
})
export class Header {
  protected readonly store = inject(SessionStore);
  protected readonly view = inject(ViewStore);
  protected readonly models = MODEL_SUGGESTIONS;

  protected setModel(value: string): void {
    const model = value.trim();
    if (model) {
      this.store.model.set(model);
    }
  }
}
