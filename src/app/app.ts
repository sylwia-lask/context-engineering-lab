import { Component, inject } from '@angular/core';
import { ApiKeyDialog } from './api-key-dialog/api-key-dialog';
import { BenchmarkPage } from './benchmark-ui/benchmark-page';
import { ChatPanel } from './chat/chat-panel';
import { Header } from './header/header';
import { Inspector } from './inspector/inspector';
import { SessionStore } from './state/session.store';
import { ViewStore } from './state/view.store';

@Component({
  selector: 'app-root',
  imports: [Header, ChatPanel, Inspector, ApiKeyDialog, BenchmarkPage],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected readonly store = inject(SessionStore);
  protected readonly view = inject(ViewStore);
}
