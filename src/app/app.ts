import { Component, inject } from '@angular/core';
import { ApiKeyDialog } from './api-key-dialog/api-key-dialog';
import { ChatPanel } from './chat/chat-panel';
import { Header } from './header/header';
import { Inspector } from './inspector/inspector';
import { SessionStore } from './state/session.store';

@Component({
  selector: 'app-root',
  imports: [Header, ChatPanel, Inspector, ApiKeyDialog],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected readonly store = inject(SessionStore);
}
