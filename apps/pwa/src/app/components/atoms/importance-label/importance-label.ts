// SPDX-License-Identifier: EUPL-1.2
import { Component, computed, input, ViewEncapsulation } from '@angular/core';
import { Importance } from '@asys/domain';

import { importanceWord } from '../../support/importance-word';

/** The three bars of the glyph, shortest first, left to right. */
const GLYPH_BARS: readonly {
  readonly x: number;
  readonly y: number;
  readonly height: number;
}[] = [
  { x: 0.75, y: 10.25, height: 5 },
  { x: 6, y: 5.5, height: 9.75 },
  { x: 11.25, y: 0.75, height: 14.5 },
];

/** How many bars are solid, counted from the left. */
const SOLID_BARS: Record<Importance, number> = {
  [Importance.Low]: 1,
  [Importance.Normal]: 2,
  [Importance.High]: 3,
};

/**
 * The Importance level of a Task: a glyph of three rising bars, filled up to the level, then its word.
 * Compact shows the glyph alone and keeps the word for screen readers.
 */
@Component({
  selector: 'asys-importance-label, li[asys-importance-label]',
  template: `
    <svg class="asys-importance__glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      @for (bar of bars; track bar.x) {
        <rect
          width="4"
          rx="1.25"
          [attr.x]="bar.x"
          [attr.y]="bar.y"
          [attr.height]="bar.height"
          [attr.fill-opacity]="$index < solid() ? null : 0.35"
        />
      }
    </svg>
    @if (compact()) {
      <span class="asys-visually-hidden">Importance: {{ word() }}.</span>
    } @else {
      <span class="asys-visually-hidden">Importance: </span>{{ word() }}
    }
  `,
  encapsulation: ViewEncapsulation.None,
  host: {
    class: 'asys-importance',
    '[class.asys-importance--compact]': 'compact()',
    '[class.asys-importance--strong]': 'strong()',
  },
  styleUrl: './importance-label.css',
})
export class ImportanceLabel {
  protected readonly bars = GLYPH_BARS;

  readonly importance = input.required<Importance>();

  /** Shows the glyph alone. */
  readonly compact = input<boolean>(false);

  /** Draws the chip in full ink and a heavier weight. */
  readonly strong = input<boolean>(false);

  protected readonly solid = computed(() => SOLID_BARS[this.importance()]);

  protected readonly word = computed(() => importanceWord(this.importance()));
}
