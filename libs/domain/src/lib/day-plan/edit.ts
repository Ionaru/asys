// SPDX-License-Identifier: MPL-2.0

import { TaskStatus } from '../task';
import type { Instant } from '../time';
import { dayPlanGraph } from './graph';
import { plannedMinutesOf } from './planned';
import type { DayPlanState } from './types';

const insertedAt = (
  taskIds: readonly string[],
  taskId: string,
  index: number,
): readonly string[] => {
  const result = taskIds.filter((id) => id !== taskId);
  result.splice(Math.min(Math.max(index, 0), result.length), 0, taskId);
  return result;
};

/**
 * The ids of the Tasks that are Done or can be done today, each once, with every missing Open
 * blocker inserted before the first Task that needs it.
 */
export const withBlockers = (
  state: DayPlanState,
  now: Instant,
  taskIds: readonly string[],
): readonly string[] => dayPlanGraph(state, now).withBlockers(taskIds);

/** The proposal: the Tasks of `order`, with their blockers, until the first that does not fit. */
export const cutDayPlan = (
  state: DayPlanState,
  now: Instant,
  order: readonly string[],
  minutes: number,
): readonly string[] => {
  const graph = dayPlanGraph(state, now);
  const minutesOf = plannedMinutesOf(state.settings, now);
  const totalOf = (taskIds: readonly string[]): number =>
    taskIds.reduce((sum, id) => {
      const task = graph.tasksById.get(id);
      return task === undefined ? sum : sum + minutesOf(task);
    }, 0);
  let taken: readonly string[] = [];
  for (const id of order) {
    const task = graph.tasksById.get(id);
    if (task === undefined || taken.includes(id) || !graph.canBeDoneToday(task)) continue;
    const next = graph.withBlockers([...taken, id]);
    if (totalOf(next) > minutes) break;
    taken = next;
  }
  return taken;
};

export const planTask = (
  state: DayPlanState,
  now: Instant,
  taskIds: readonly string[],
  taskId: string,
  index = taskIds.length,
): readonly string[] => {
  const graph = dayPlanGraph(state, now);
  const task = graph.tasksById.get(taskId);
  if (task === undefined || !graph.canBeDoneToday(task)) return graph.withBlockers(taskIds);
  return graph.withBlockers(insertedAt(taskIds, taskId, index));
};

/** Takes the Task off, with every Task that waits for it. A Done Task stays. */
export const unplanTask = (
  state: DayPlanState,
  taskIds: readonly string[],
  taskId: string,
): readonly string[] => {
  const tasksById = new Map(state.tasks.map((task) => [task.id, task]));
  const status = tasksById.get(taskId)?.status;
  if (status === TaskStatus.Done) return taskIds;
  const removed = new Set([taskId]);
  const queue = status === TaskStatus.Open || status === TaskStatus.Delegated ? [taskId] : [];
  // The queue grows while it is read, so this follows the whole chain.
  for (const blockerId of queue) {
    for (const link of state.links) {
      if (link.blockerId !== blockerId || removed.has(link.taskId)) continue;
      if (tasksById.get(link.taskId)?.status !== TaskStatus.Open) continue;
      removed.add(link.taskId);
      queue.push(link.taskId);
    }
  }
  return taskIds.filter((id) => !removed.has(id));
};

export const movePlannedTask = (
  taskIds: readonly string[],
  taskId: string,
  index: number,
): readonly string[] => {
  return taskIds.includes(taskId) ? insertedAt(taskIds, taskId, index) : taskIds;
};
