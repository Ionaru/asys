// SPDX-License-Identifier: MPL-2.0

import { compareCodeUnits } from '../compare';
import type { DayPlan, Settings } from '../settings';
import { TaskStatus } from '../task';
import { isLocalDate, toLocalDateTime, type Instant } from '../time';
import {
  ChangeEntity,
  ChangeOp,
  RejectedReason,
  TransitionResultTag,
  isMinutes,
  type Change,
  type DomainState,
  type SetDayPlan,
  type TransitionResult,
} from './command';

/** The change that stores a Day plan, with the other Settings untouched. */
export const dayPlanChange = (settings: Settings, dayPlan: DayPlan): Change => {
  return { entity: ChangeEntity.Settings, op: ChangeOp.Put, after: { ...settings, dayPlan } };
};

/** Whether two plans have the same date, time and items in order. */
export const sameDayPlan = (a: DayPlan | null, b: DayPlan | null): boolean => {
  if (a === null || b === null) return a === b;
  return (
    a.date === b.date &&
    a.minutes === b.minutes &&
    a.items.length === b.items.length &&
    a.items.every(
      (item, at) =>
        item.taskId === b.items[at]?.taskId && item.loggedMinutes === b.items[at]?.loggedMinutes,
    )
  );
};

export const setDayPlan = (
  state: DomainState,
  command: SetDayPlan,
  now: Instant,
): TransitionResult => {
  const { date, minutes, taskIds } = command;
  if (typeof date !== 'string' || !isLocalDate(date)) {
    return { _tag: TransitionResultTag.Rejected, reason: RejectedReason.InvalidDate };
  }
  if (!isMinutes(minutes)) {
    return { _tag: TransitionResultTag.Rejected, reason: RejectedReason.InvalidDayPlan };
  }
  const fromToday = compareCodeUnits(date, toLocalDateTime(now, state.settings.timeZone).date);
  // A late replay: that day is over.
  if (fromToday < 0) return { _tag: TransitionResultTag.Applied, changes: [] };
  if (fromToday > 0) {
    return { _tag: TransitionResultTag.Rejected, reason: RejectedReason.InvalidDate };
  }

  const current = state.settings.dayPlan;
  const stored = current?.date === date ? current.items : [];
  const loggedById = new Map(stored.map((item) => [item.taskId, item.loggedMinutes]));
  const statusById = new Map(state.tasks.map((task) => [task.id, task.status]));
  const chosen = [...new Set(taskIds)].filter((id) => {
    const status = statusById.get(id);
    return status === TaskStatus.Open || (status === TaskStatus.Done && loggedById.has(id));
  });
  const chosenIds = new Set(chosen);
  const keptDone = stored
    .map((item) => item.taskId)
    .filter((id) => statusById.get(id) === TaskStatus.Done && !chosenIds.has(id));
  const items = [...keptDone, ...chosen].map((taskId) => ({
    taskId,
    loggedMinutes: loggedById.get(taskId) ?? 0,
  }));
  const dayPlan: DayPlan = { date, minutes, items };

  if (sameDayPlan(current, dayPlan)) return { _tag: TransitionResultTag.Applied, changes: [] };
  return {
    _tag: TransitionResultTag.Applied,
    changes: [dayPlanChange(state.settings, dayPlan)],
  };
};
