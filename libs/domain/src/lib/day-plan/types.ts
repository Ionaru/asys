// SPDX-License-Identifier: MPL-2.0

import type { DomainState } from '../commands/command';
import type { PickResult, Reason } from '../picker/picker';
import type { Task } from '../task';

/** What the rules read. */
export type DayPlanState = Pick<DomainState, 'tasks' | 'links' | 'areas' | 'settings'>;

export interface PlannedTask {
  readonly task: Task;
  /** Its Estimate plus the progress logged since it was planned. */
  readonly minutes: number;
  readonly done: boolean;
}

export interface PlannableTask {
  readonly task: Task;
  readonly reason: Reason;
  /** Why it is not Available yet, such as `Blocked by Order card`, or null when it is Available. */
  readonly waitingText: string | null;
}

export interface DayPlanChoices {
  /** Every Task that can be done today, in the Picker's order. */
  readonly plannable: readonly PlannableTask[];
  /** The other Open, triaged Tasks, in the Picker's order, each with why it cannot be done today. */
  readonly notPossible: readonly {
    readonly task: Task;
    readonly reason: Reason;
    readonly text: string;
  }[];
}

export interface DayPlanAreaSummary {
  readonly areaId: string | null;
  readonly count: number;
  readonly minutes: number;
  readonly finished: boolean;
}

export interface DayPlanSummary {
  readonly count: number;
  readonly minutes: number;
  readonly doneCount: number;
  /** By Area name then id in code units; Tasks without an Area (or with an unknown one) last, as null. */
  readonly areas: readonly DayPlanAreaSummary[];
  /** At least one Task, and all of them Done. */
  readonly finished: boolean;
}

export enum DayFinishTag {
  Day = 'Day',
  Area = 'Area',
}

export type DayFinish =
  | { readonly _tag: DayFinishTag.Day; readonly count: number; readonly minutes: number }
  | {
      readonly _tag: DayFinishTag.Area;
      readonly areaId: string;
      readonly count: number;
      readonly minutes: number;
    };

export interface OutsideTask {
  readonly task: Task;
  readonly reason: Reason;
  readonly reasonText: string;
}

export interface NowPick extends PickResult {
  /** The Open, triaged Tasks outside the Day plan, from every Area; empty without a plan. */
  readonly outside: readonly OutsideTask[];
}
