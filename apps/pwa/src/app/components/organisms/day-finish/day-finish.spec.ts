// SPDX-License-Identifier: EUPL-1.2
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { DayFinish } from './day-finish';

@Component({
  imports: [DayFinish],
  template: `
    <asys-day-finish
      [heading]="heading()"
      [tally]="tally()"
      [small]="small()"
      [celebrate]="celebrate()"
    />
  `,
})
class Host {
  readonly heading = signal('Today is done');

  readonly tally = signal('4 Tasks, 1 h 35');

  readonly small = signal(false);

  readonly celebrate = signal(false);
}

const setup = async (small: boolean, celebrate: boolean) => {
  const fixture = TestBed.createComponent(Host);

  fixture.componentInstance.small.set(small);
  fixture.componentInstance.celebrate.set(celebrate);
  document.body.appendChild(fixture.nativeElement);
  await fixture.whenStable();

  const finish = (): HTMLElement => {
    const found = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      'asys-day-finish',
    );

    if (found === null) {
      throw new Error('Missing asys-day-finish');
    }

    return found;
  };
  const elements = (): Element[] => [finish(), ...Array.from(finish().querySelectorAll('*'))];
  /** What assistive technology reads: the text outside the `aria-hidden` parts. */
  const spoken = (): string => {
    const copy = finish().cloneNode(true) as HTMLElement;

    for (const hidden of Array.from(copy.querySelectorAll('[aria-hidden="true"]'))) {
      hidden.remove();
    }

    return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
  };
  /** The animation declarations of every element that has one. */
  const animations = (): string[] =>
    elements().flatMap((el) => {
      const style = getComputedStyle(el);
      const names = [
        style.getPropertyValue('animation'),
        style.getPropertyValue('animation-name'),
      ].filter((value) => value !== '' && value !== 'none');

      return names.length === 0
        ? []
        : [
            [
              ...names,
              style.getPropertyValue('animation-duration'),
              style.getPropertyValue('animation-iteration-count'),
            ].join(' '),
          ];
    });

  return { fixture, finish, spoken, animations };
};

const VARIANTS: [string, boolean, boolean][] = [
  ['big and still', false, false],
  ['big and celebrating', false, true],
  ['small and still', true, false],
  ['small and celebrating', true, true],
];

describe('DayFinish', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it.each(VARIANTS)('reads the heading and the tally when %s', async (_, small, celebrate) => {
    const { spoken } = await setup(small, celebrate);

    expect(spoken()).toContain('Today is done');
    expect(spoken()).toContain('4 Tasks, 1 h 35');
  });

  it('follows its heading and tally', async () => {
    const { fixture, spoken } = await setup(true, false);

    fixture.componentInstance.heading.set('Work is done for today');
    fixture.componentInstance.tally.set('2 Tasks, 40 min');
    await fixture.whenStable();

    expect(spoken()).toContain('Work is done for today');
    expect(spoken()).toContain('2 Tasks, 40 min');
    expect(spoken()).not.toContain('Today is done');
  });

  it('hides the dots of the ring from assistive technology', async () => {
    const { finish } = await setup(false, true);
    const hiddenShapes = Array.from(finish().querySelectorAll('*')).filter(
      (el) =>
        el.childElementCount === 0 &&
        (el.textContent ?? '').trim() === '' &&
        el.closest('[aria-hidden="true"]') !== null,
    );

    // About eight dots.
    expect(hiddenShapes.length).toBeGreaterThanOrEqual(7);
  });

  it.each([
    ['big', false],
    ['small', true],
  ])('stands still without celebrate when %s', async (_, small) => {
    const { animations } = await setup(small, false);

    expect(animations()).toEqual([]);
  });

  it.each([
    ['big', false],
    ['small', true],
  ])('plays once, with the motion tokens only, when it celebrates %s', async (_, small) => {
    const { animations } = await setup(small, true);
    const played = animations();

    expect(played.length).toBeGreaterThan(0);

    for (const declaration of played) {
      // A time written out, not zero, once the tokens are taken away.
      const literal = declaration.replace(/var\([^()]*\)/g, '');

      expect(declaration).toContain('var(--duration');
      expect(declaration).not.toContain('infinite');
      expect(literal).not.toMatch(/(?<![\w.-])(?!0m?s\b)\d*\.?\d+m?s\b/);
    }
  });
});
