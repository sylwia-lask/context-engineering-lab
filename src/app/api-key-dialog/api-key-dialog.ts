import { Component, inject, signal } from '@angular/core';
import { SessionStore } from '../state/session.store';

@Component({
  selector: 'app-api-key-dialog',
  templateUrl: './api-key-dialog.html',
  styleUrl: './api-key-dialog.scss',
  host: { '(document:keydown.escape)': 'close()' },
})
export class ApiKeyDialog {
  protected readonly store = inject(SessionStore);
  /** The text being typed. It is cleared as soon as the key is handed to the store. */
  protected readonly input = signal('');

  protected save(): void {
    this.store.setApiKey(this.input());
    this.input.set('');
    this.close();
  }

  protected clear(): void {
    this.store.clearApiKey();
    this.input.set('');
  }

  protected close(): void {
    this.input.set('');
    this.store.keyDialogOpen.set(false);
  }
}
