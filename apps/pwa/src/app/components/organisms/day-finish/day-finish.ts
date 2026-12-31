// SPDX-License-Identifier: EUPL-1.2
import { Component, input, ViewEncapsulation } from '@angular/core';

import { Text, TextStyle } from '../../atoms/text/text';

/** How many dots burst out of the mark. */
const DOTS = 8;

/**
 * The finish of a Day plan, or of one Area's part of it: a round mark with a drawn check, the heading and the
 * tally. With `celebrate` it plays once on entering; without it, and where motion is off, it stands still.
 */
@Component({
  selector: 'asys-day-finish',
  imports: [Text],
  encapsulation: ViewEncapsulation.None,
  host: {
    class: 'asys-day-finish',
    '[class.asys-day-finish--small]': 'small()',
    '[class.asys-day-finish--celebrate]': 'celebrate()',
  },
  templateUrl: './day-finish.component.html',
  styleUrl: './day-finish.css',
})
export class DayFinish {
  readonly heading = input.required<string>();

  /** The Tasks and their minutes, such as `4 Tasks, 1 h 35`. */
  readonly tally = input.required<string>();

  /** The smaller finish of one Area, without the burst. */
  readonly small = input.required<boolean>();

  readonly celebrate = input.required<boolean>();

  protected readonly Styles = TextStyle;

  protected readonly dots = Array.from({ length: DOTS }, (_, index) => index);
}
