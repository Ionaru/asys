// SPDX-License-Identifier: MPL-2.0

import type { Area } from '../area';
import { compareCodeUnits } from '../compare';
import type { DayPlan, Settings } from '../settings';
import { TaskStatus, type Task } from '../task';
import { toLocalDateTime, type Instant } from '../time';
import { dayPlanGraph } from './graph';
import {
  DayFinishTag,
  type DayFinish,
  type DayPlanAreaSummary,
  type DayPlanState,
  type DayPlanSummary,
  type PlannedTask,
} from './types';

/** The stored Day plan while its date is today, else null. */
export const currentDayPlan = (settings: Settings, now: Instant): DayPlan | null => {
  const plan = settings.dayPlan;
  if (plan === null) return null;
  return plan.date === toLocalDateTime(now, settings.timeZone).date ? plan : null;
};

/** The minutes a Task counts for: its Estimate plus the progress logged since it was planned. */
export const plannedMinutesOf = (settings: Settings, now: Instant): ((task: Task) => number) => {
  const items = currentDayPlan(settings, now)?.items ?? [];
  const logged = new Map(items.map((item) => [item.taskId, item.loggedMinutes]));
  return (task) => (task.estimateMinutes ?? 0) + (logged.get(task.id) ?? 0);
};

export const plannedTasks = (
  state: DayPlanState,
  now: Instant,
  taskIds: readonly string[],
): readonly PlannedTask[] => {
  const { tasksById, withBlockers } = dayPlanGraph(state, now);
  const minutesOf = plannedMinutesOf(state.settings, now);
  return withBlockers(taskIds).flatMap((id) => {
    const task = tasksById.get(id);
    if (task === undefined) return [];
    return [{ task, minutes: minutesOf(task), done: task.status === TaskStatus.Done }];
  });
};

export const currentPlannedTasks = (state: DayPlanState, now: Instant): readonly PlannedTask[] => {
  const plan = currentDayPlan(state.settings, now);
  if (plan === null) return [];
  return plannedTasks(
    state,
    now,
    plan.items.map((item) => item.taskId),
  );
};

/**
 * The current Day plan with an item for this Task, when the Task is in it only because it blocks one
 * of its Tasks: placed where the plan shows it. Null without a current plan or when it is not in it.
 */
export const dayPlanHolding = (
  state: DayPlanState,
  now: Instant,
  taskId: string,
): DayPlan | null => {
  const plan = currentDayPlan(state.settings, now);
  if (plan === null || plan.items.some((item) => item.taskId === taskId)) return plan;
  const shown = currentPlannedTasks(state, now).map((entry) => entry.task.id);
  const at = shown.indexOf(taskId);
  if (at === -1) return null;
  const after = new Set(shown.slice(at + 1));
  const index = plan.items.findIndex((item) => after.has(item.taskId));
  const items = plan.items.toSpliced(index, 0, { taskId, loggedMinutes: 0 });
  return { ...plan, items };
};

export const summariseDayPlan = (
  planned: readonly PlannedTask[],
  areas: readonly Area[],
): DayPlanSummary => {
  const areasById = new Map(areas.map((area) => [area.id, area]));
  const groups = new Map<string | null, PlannedTask[]>();
  for (const entry of planned) {
    const { areaId } = entry.task;
    const known = areaId !== null && areasById.has(areaId) ? areaId : null;
    const group = groups.get(known);
    if (group === undefined) groups.set(known, [entry]);
    else group.push(entry);
  }
  const total = (entries: readonly PlannedTask[]): number =>
    entries.reduce((sum, entry) => sum + entry.minutes, 0);
  const byNameThenId = (a: DayPlanAreaSummary, b: DayPlanAreaSummary): number => {
    if (a.areaId === null) return 1;
    if (b.areaId === null) return -1;
    return (
      compareCodeUnits(areasById.get(a.areaId)?.name ?? '', areasById.get(b.areaId)?.name ?? '') ||
      compareCodeUnits(a.areaId, b.areaId)
    );
  };
  const doneCount = planned.filter((entry) => entry.done).length;
  return {
    count: planned.length,
    minutes: total(planned),
    doneCount,
    areas: [...groups]
      .map(([areaId, entries]) => ({
        areaId,
        count: entries.length,
        minutes: total(entries),
        finished: entries.every((entry) => entry.done),
      }))
      .sort(byNameThenId),
    finished: planned.length > 0 && doneCount === planned.length,
  };
};

/** What completing this Task finished: the whole Day plan, its Area's part of it, or nothing. */
export const dayFinishedBy = (
  state: DayPlanState,
  now: Instant,
  taskId: string,
): DayFinish | null => {
  const planned = currentPlannedTasks(state, now);
  const completed = planned.find((entry) => entry.task.id === taskId);
  if (completed === undefined || !completed.done) return null;
  const summary = summariseDayPlan(planned, state.areas);
  if (summary.finished) {
    return { _tag: DayFinishTag.Day, count: summary.count, minutes: summary.minutes };
  }
  const { areaId } = completed.task;
  // An unknown Area has no entry of its own, so it is not found here.
  const area = summary.areas.find((entry) => entry.areaId === areaId);
  if (areaId === null || area === undefined || !area.finished) return null;
  return { _tag: DayFinishTag.Area, areaId, count: area.count, minutes: area.minutes };
};
