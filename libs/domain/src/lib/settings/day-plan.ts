// SPDX-License-Identifier: MPL-2.0

import type { LocalDate } from '../time';

/** A Task in the Day plan, with the minutes of its Estimate taken off by Log progress since it was planned. */
export interface DayPlanItem {
  readonly taskId: string;
  readonly loggedMinutes: number;
}

/** The Tasks chosen for one day, in order, with the time set for them. It holds only on its date. */
export interface DayPlan {
  readonly date: LocalDate;
  readonly minutes: number;
  readonly items: readonly DayPlanItem[];
}
