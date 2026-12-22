// SPDX-License-Identifier: EUPL-1.2
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Importance } from '@asys/domain';

import { ImportanceLabel } from './importance-label';

@Component({
  imports: [ImportanceLabel],
  template: `
    <asys-importance-label [importance]="importance()" [compact]="compact()" [strong]="strong()" />
    <asys-importance-label id="defaults" [importance]="Importance.High" />
    <ul>
      <li asys-importance-label id="in-list" [importance]="Importance.Normal"></li>
    </ul>
  `,
})
class Host {
  protected readonly Importance = Importance;

  readonly importance = signal(Importance.High);

  readonly compact = signal(false);

  readonly strong = signal(false);
}

const LEVELS = [
  [Importance.Low, 'Low', 1],
  [Importance.Normal, 'Normal', 2],
  [Importance.High, 'High', 3],
] as const;

const BARS = [
  { x: '0.75', y: '10.25', height: '5' },
  { x: '6', y: '5.5', height: '9.75' },
  { x: '11.25', y: '0.75', height: '14.5' },
];

const collapsed = (el: Element | null | undefined): string | undefined =>
  el?.textContent?.replace(/\s+/g, ' ').trim();

const visibleText = (el: Element): string => {
  const copy = el.cloneNode(true) as Element;

  for (const part of Array.from(copy.querySelectorAll('svg, .asys-visually-hidden'))) {
    part.remove();
  }

  return collapsed(copy) ?? '';
};

const rects = (el: Element): SVGRectElement[] =>
  Array.from(el.querySelectorAll('svg.asys-importance__glyph rect'));

// Left to right, `true` for a solid bar.
const solidBars = (el: Element): boolean[] =>
  rects(el)
    .sort((a, b) => Number(a.getAttribute('x')) - Number(b.getAttribute('x')))
    .map((rect) => !rect.hasAttribute('fill-opacity'));

const fromTheLeft = (count: number): boolean[] => [0, 1, 2].map((index) => index < count);

const setup = async () => {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();

  const chip = (): HTMLElement => fixture.nativeElement.querySelector('asys-importance-label');
  const defaults = (): HTMLElement => fixture.nativeElement.querySelector('#defaults');
  const listed = (): HTMLElement =>
    fixture.nativeElement.querySelector('ul li[asys-importance-label]');

  return { fixture, host: fixture.componentInstance, chip, defaults, listed };
};

describe('ImportanceLabel', () => {
  it.each(LEVELS)(
    'draws three bars for %s (%s), %i solid from the left',
    async (importance, _word, count) => {
      const { fixture, host, chip } = await setup();

      host.importance.set(importance);
      await fixture.whenStable();

      expect(rects(chip()).length).toBe(3);
      expect(solidBars(chip())).toEqual(fromTheLeft(count));

      for (const bar of rects(chip()).filter((rect) => rect.hasAttribute('fill-opacity'))) {
        expect(bar.getAttribute('fill-opacity')).toBe('0.35');
      }
    },
  );

  it('draws the glyph as a decorative inline SVG with three rising bars', async () => {
    const { chip } = await setup();

    const glyph = chip().querySelector('svg');

    expect(glyph?.classList.contains('asys-importance__glyph')).toBe(true);
    expect(glyph?.getAttribute('viewBox')).toBe('0 0 16 16');
    expect(glyph?.getAttribute('aria-hidden')).toBe('true');
    expect(glyph?.getAttribute('focusable')).toBe('false');
    expect(
      rects(chip()).map((rect) => ({
        x: rect.getAttribute('x'),
        y: rect.getAttribute('y'),
        height: rect.getAttribute('height'),
      })),
    ).toEqual(BARS);

    for (const bar of rects(chip())) {
      expect(bar.getAttribute('width')).toBe('4');
      expect(bar.getAttribute('rx')).toBe('1.25');
    }
  });

  it.each(LEVELS)(
    'reads Importance: %s with only the prefix visually hidden by default',
    async (importance, word) => {
      const { fixture, host, chip } = await setup();

      host.importance.set(importance);
      await fixture.whenStable();

      const hidden = chip().querySelectorAll('.asys-visually-hidden');

      expect(collapsed(chip())).toBe(`Importance: ${word}`);
      expect(hidden.length).toBe(1);
      expect(collapsed(hidden[0])).toBe('Importance:');
      expect(visibleText(chip())).toBe(word);
    },
  );

  it.each(LEVELS)(
    'has only a hidden sentence for %s (%s) when compact',
    async (importance, word) => {
      const { fixture, host, chip } = await setup();

      host.importance.set(importance);
      host.compact.set(true);
      await fixture.whenStable();

      const hidden = chip().querySelectorAll('.asys-visually-hidden');

      expect(chip().classList.contains('asys-importance--compact')).toBe(true);
      expect(collapsed(chip())).toBe(`Importance: ${word}.`);
      expect(hidden.length).toBe(1);
      expect(collapsed(hidden[0])).toBe(`Importance: ${word}.`);
      expect(visibleText(chip())).toBe('');
    },
  );

  it('has neither compact nor strong when the inputs are not bound', async () => {
    const { defaults } = await setup();

    expect(Array.from(defaults().classList)).toEqual(['asys-importance']);
    expect(collapsed(defaults())).toBe('Importance: High');
    expect(visibleText(defaults())).toBe('High');
  });

  it('adds asys-importance--strong only when strong', async () => {
    const { fixture, host, chip } = await setup();

    expect(chip().classList.contains('asys-importance--strong')).toBe(false);

    host.strong.set(true);
    await fixture.whenStable();

    expect(Array.from(chip().classList).sort()).toEqual([
      'asys-importance',
      'asys-importance--strong',
    ]);

    host.strong.set(false);
    await fixture.whenStable();

    expect(chip().classList.contains('asys-importance--strong')).toBe(false);
  });

  it('carries both modifiers when compact and strong', async () => {
    const { fixture, host, chip } = await setup();

    host.compact.set(true);
    host.strong.set(true);
    await fixture.whenStable();

    expect(Array.from(chip().classList).sort()).toEqual([
      'asys-importance',
      'asys-importance--compact',
      'asys-importance--strong',
    ]);
  });

  it('goes back to the full text when compact is switched off', async () => {
    const { fixture, host, chip } = await setup();

    host.compact.set(true);
    await fixture.whenStable();
    host.compact.set(false);
    await fixture.whenStable();

    expect(chip().classList.contains('asys-importance--compact')).toBe(false);
    expect(collapsed(chip())).toBe('Importance: High');
    expect(visibleText(chip())).toBe('High');
  });

  it('updates the bars and the word when the input changes', async () => {
    const { fixture, host, chip } = await setup();

    host.importance.set(Importance.Low);
    await fixture.whenStable();

    expect(solidBars(chip())).toEqual([true, false, false]);
    expect(collapsed(chip())).toBe('Importance: Low');

    host.importance.set(Importance.High);
    await fixture.whenStable();

    expect(solidBars(chip())).toEqual([true, true, true]);
    expect(collapsed(chip())).toBe('Importance: High');
  });

  it('works on a list item through the li[asys-importance-label] selector', async () => {
    const { listed } = await setup();

    expect(listed().tagName).toBe('LI');
    expect(listed().parentElement?.tagName).toBe('UL');
    expect(Array.from(listed().classList)).toEqual(['asys-importance']);
    expect(collapsed(listed())).toBe('Importance: Normal');
    expect(solidBars(listed())).toEqual([true, true, false]);
  });
});
