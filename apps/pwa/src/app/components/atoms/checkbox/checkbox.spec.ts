// SPDX-License-Identifier: EUPL-1.2
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Checkbox } from './checkbox';

@Component({
  imports: [Checkbox],
  template: `
    <label>
      <input
        asys-checkbox
        type="checkbox"
        id="today"
        aria-describedby="hint"
        [checked]="checked()"
        [disabled]="disabled()"
        (change)="changes.push(read($event))"
      />
      Add to today
    </label>
  `,
})
class Host {
  readonly checked = signal(false);

  readonly disabled = signal(false);

  readonly changes: boolean[] = [];

  protected read(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }
}

const setup = async () => {
  const fixture = TestBed.createComponent(Host);

  document.body.appendChild(fixture.nativeElement);
  await fixture.whenStable();

  const root: HTMLElement = fixture.nativeElement;
  const input = (): HTMLInputElement => root.querySelector('input') as HTMLInputElement;
  const label = (): HTMLLabelElement => root.querySelector('label') as HTMLLabelElement;

  return { fixture, host: fixture.componentInstance, input, label };
};

describe('Checkbox', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('stays a real checkbox, unticked, with its own attributes', async () => {
    const { input } = await setup();

    expect(input().type).toBe('checkbox');
    expect(input().classList.contains('asys-checkbox')).toBe(true);
    expect(input().checked).toBe(false);
    expect(input().id).toBe('today');
    expect(input().getAttribute('aria-describedby')).toBe('hint');
  });

  it('is toggled by a press on it and on its label', async () => {
    const { host, input, label, fixture } = await setup();

    input().click();
    await fixture.whenStable();

    expect(input().checked).toBe(true);

    label().click();
    await fixture.whenStable();

    expect(input().checked).toBe(false);
    expect(host.changes).toEqual([true, false]);
  });

  it('follows the checked binding', async () => {
    const { host, input, fixture } = await setup();

    host.checked.set(true);
    await fixture.whenStable();

    expect(input().checked).toBe(true);
  });

  it('takes focus, and does not toggle while disabled', async () => {
    const { host, input, fixture } = await setup();

    input().focus();

    expect(document.activeElement).toBe(input());

    host.disabled.set(true);
    await fixture.whenStable();
    input().click();
    await fixture.whenStable();

    expect(input().disabled).toBe(true);
    expect(input().checked).toBe(false);
    expect(host.changes).toEqual([]);
  });
});
