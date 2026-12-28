// SPDX-License-Identifier: MPL-2.0

import type { TimeZone } from '../time';
import type { DayPlan } from './day-plan';

export interface Settings {
  readonly timeZone: TimeZone;
  readonly urgencyWindowDays: number;
  /** The latest Day plan made; it is over once its date has passed, and then only its time is still used. */
  readonly dayPlan: DayPlan | null;
}

export const DEFAULT_URGENCY_WINDOW_DAYS = 2;
