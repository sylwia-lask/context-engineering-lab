import { Component, inject } from '@angular/core';
import { BUILD_INFO, revisionLabel } from '../shared/build-info';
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
  protected readonly revision = revisionLabel();
  protected readonly buildTitle = `Git commit: ${BUILD_INFO.gitCommit}. Uncommitted changes: ${BUILD_INFO.workingTreeDirty}. Google Gen AI SDK: ${BUILD_INFO.genaiSdkVersion}. Recorded in every export.`;

  protected setModel(value: string): void {
    const model = value.trim();
    if (model) {
      this.store.model.set(model);
    }
  }
}
