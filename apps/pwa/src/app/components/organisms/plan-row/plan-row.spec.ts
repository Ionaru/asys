// SPDX-License-Identifier: EUPL-1.2
import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Importance } from '@asys/domain';

import { PlanRow, type PlanRowData } from './plan-row';

const TITLE = 'Klant case WebMCP Bart';

const ROW: PlanRowData = {
  id: 'case',
  title: TITLE,
  area: 'Work',
  importance: Importance.High,
  estimate: '15 min',
  overdue: false,
  note: null,
  done: false,
  morph: false,
};

@Component({
  imports: [PlanRow],
  template: `<asys-plan-row
    [row]="row()"
    [above]="above()"
    (move)="moved()"
    (reorder)="reorders.push($event)"
  />`,
})
class Host {
  readonly planRow = viewChild.required(PlanRow);

  readonly row = signal<PlanRowData>(ROW);

  readonly above = signal(true);

  moves = 0;

  readonly reorders: number[] = [];

  moved(): void {
    this.moves += 1;
  }
}

const squash = (text: string | null | undefined): string =>
  (text ?? '').replace(/\s+/g, ' ').trim();

const nameOf = (el: Element): string => squash(el.getAttribute('aria-label') ?? el.textContent);

interface SetupOptions {
  readonly row?: Partial<PlanRowData>;
  readonly above?: boolean;
}

const setup = async (options: SetupOptions = {}) => {
  TestBed.configureTestingModule({ providers: [provideRouter([])] });

  const fixture = TestBed.createComponent(Host);
  const host = fixture.componentInstance;

  host.row.set({ ...ROW, ...options.row });
  host.above.set(options.above ?? true);
  document.body.appendChild(fixture.nativeElement);
  await fixture.whenStable();

  const row = (): HTMLElement => fixture.nativeElement.querySelector('asys-plan-row');
  const button = (name: string): HTMLButtonElement | undefined =>
    Array.from(row().querySelectorAll('button')).find((b) => nameOf(b) === name);
  const grip = (): HTMLButtonElement | undefined => button(`Move ${TITLE}`);
  const takeOff = (): HTMLButtonElement | undefined => button(`Take off today: ${TITLE}`);
  const addTo = (): HTMLButtonElement | undefined => button(`Add to today: ${TITLE}`);
  const link = (): HTMLAnchorElement | null => row().querySelector('a[href="/tasks/case"]');
  const icon = (name: string, within: Element = row()): Element | null =>
    within.querySelector(`asys-icon svg[data-icon="${name}"]`);
  const badge = (): Element | null => row().querySelector('asys-status-badge');
  const key = async (name: string): Promise<KeyboardEvent> => {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });

    (grip() as HTMLButtonElement).dispatchEvent(event);
    await fixture.whenStable();

    return event;
  };

  return { fixture, host, row, grip, takeOff, addTo, link, icon, badge, key };
};

describe('PlanRow', () => {
  describe('an open Task', () => {
    it('links its title to the Task, with the Task id on it', async () => {
      const { link } = await setup();

      const anchor = link() as HTMLAnchorElement;
      const hook = anchor.matches('[data-task-id="case"]')
        ? anchor
        : anchor.querySelector('[data-task-id="case"]');

      expect(anchor).not.toBeNull();
      expect(squash(anchor.textContent)).toBe(TITLE);
      expect(hook).not.toBeNull();
    });

    it('shows the Area with a folder, the Importance with its word and the Estimate', async () => {
      const { row, icon } = await setup();

      const importance = row().querySelector('asys-importance-label') as HTMLElement;
      const word = importance.cloneNode(true) as HTMLElement;

      for (const hidden of Array.from(word.querySelectorAll('svg, .asys-visually-hidden'))) {
        hidden.remove();
      }

      expect(squash(row().textContent)).toContain('Work');
      expect(icon('folder')).not.toBeNull();
      expect(squash(word.textContent)).toBe('High');
      expect(squash(row().querySelector('.asys-num')?.textContent)).toBe('15 min');
    });

    it('shows no folder and no Area name without an Area', async () => {
      const { row, icon } = await setup({ row: { area: null } });

      expect(icon('folder')).toBeNull();
      expect(squash(row().textContent)).not.toContain('Work');
    });

    it('has an Overdue badge only when the Task is Overdue', async () => {
      const { fixture, host, badge } = await setup();

      expect(badge()).toBeNull();

      host.row.set({ ...ROW, overdue: true });
      await fixture.whenStable();

      expect(squash(badge()?.textContent)).toBe('Overdue');
    });

    it('shows the note when there is one', async () => {
      const { fixture, host, row } = await setup();

      expect(squash(row().textContent)).not.toContain('After Order card');

      host.row.set({ ...ROW, note: 'After Order card' });
      await fixture.whenStable();

      expect(squash(row().textContent)).toContain('After Order card');
    });

    it('has a grip button named after the Task', async () => {
      const { grip, icon } = await setup();

      expect(grip()).toBeDefined();
      expect(icon('grip-dots-vertical', grip() as HTMLElement)).not.toBeNull();
    });
  });

  describe('the move button', () => {
    it('takes a Task above the line off today, pointing down', async () => {
      const { takeOff, addTo, icon } = await setup({ above: true });

      expect(takeOff()).toBeDefined();
      expect(addTo()).toBeUndefined();
      expect(icon('arrow-down', takeOff() as HTMLElement)).not.toBeNull();
    });

    it('adds a Task below the line to today, pointing up', async () => {
      const { takeOff, addTo, icon } = await setup({ above: false });

      expect(addTo()).toBeDefined();
      expect(takeOff()).toBeUndefined();
      expect(icon('arrow-up', addTo() as HTMLElement)).not.toBeNull();
    });

    it('emits move once for a press, and no reorder', async () => {
      const { fixture, host, takeOff } = await setup();

      (takeOff() as HTMLButtonElement).click();
      await fixture.whenStable();

      expect(host.moves).toBe(1);
      expect(host.reorders).toEqual([]);
    });
  });

  describe('keys on the grip', () => {
    it.each([
      ['ArrowUp', -1],
      ['ArrowDown', 1],
    ])('%s asks for one place (%i) and prevents the default', async (name, step) => {
      const { host, key } = await setup();

      const event = await key(name);

      expect(host.reorders).toEqual([step]);
      expect(event.defaultPrevented).toBe(true);
      expect(host.moves).toBe(0);
    });

    it('leaves other keys alone', async () => {
      const { host, key } = await setup();

      const event = await key('Tab');

      expect(host.reorders).toEqual([]);
      expect(event.defaultPrevented).toBe(false);
    });
  });

  describe('focus methods', () => {
    it('focusMove() focuses the move button', async () => {
      const { host, takeOff } = await setup();

      host.planRow().focusMove();

      expect(document.activeElement).toBe(takeOff());
    });

    it('focusHandle() focuses the grip', async () => {
      const { host, grip } = await setup();

      host.planRow().focusHandle();

      expect(document.activeElement).toBe(grip());
    });
  });

  describe('a Done Task', () => {
    it('has a check in place of the grip', async () => {
      const { grip, icon } = await setup({ row: { done: true } });

      expect(grip()).toBeUndefined();
      expect(icon('grip-dots-vertical')).toBeNull();
      expect(icon('check')).not.toBeNull();
    });

    it('says Done to screen readers, and its title is not a link', async () => {
      const { row, link } = await setup({ row: { done: true } });
      const hidden = Array.from(row().querySelectorAll('.asys-visually-hidden')).map((el) =>
        squash(el.textContent),
      );

      expect(hidden.some((text) => /\bDone\b/.test(text))).toBe(true);
      expect(squash(row().textContent)).toContain(TITLE);
      expect(link()).toBeNull();
    });

    it('has no move button', async () => {
      const { takeOff, addTo, row } = await setup({ row: { done: true } });

      expect(takeOff()).toBeUndefined();
      expect(addTo()).toBeUndefined();
      expect(row().querySelectorAll('button')).toHaveLength(0);
    });
  });
});
