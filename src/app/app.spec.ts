import { TestBed } from '@angular/core/testing';
import { App } from './app';

describe('App without an API key', () => {
  it('shows the initial state and disables sending', async () => {
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;

    expect(el.querySelector('h1')?.textContent).toContain('Context Engineering Lab');
    expect(el.textContent).toContain('Add your Gemini API key to start');
    expect(el.textContent).toContain('Explore the hidden cost of AI agent memory');
    expect((el.querySelector('button[type=submit]') as HTMLButtonElement).disabled).toBe(true);
    expect(el.textContent).toContain('No request yet');
  });
});
