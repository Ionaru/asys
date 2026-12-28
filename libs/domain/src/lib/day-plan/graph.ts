// SPDX-License-Identifier: MPL-2.0

import { compareCodeUnits } from '../compare';
import { isInInbox, TaskStatus, type Task } from '../task';
import { toLocalDateTime, type Instant } from '../time';
import type { DayPlanState } from './types';

/**
 * Indexes the Tasks and their blockers once. A link blocks only while the blocker is a known Task
 * that is Open or Delegated.
 */
export const dayPlanGraph = (state: DayPlanState, now: Instant) => {
  const today = toLocalDateTime(now, state.settings.timeZone).date;
  const tasksById = new Map(state.tasks.map((task) => [task.id, task]));
  const blockers = new Map<string, Set<string>>();
  for (const link of state.links) {
    const status = tasksById.get(link.blockerId)?.status;
    if (status !== TaskStatus.Open && status !== TaskStatus.Delegated) continue;
    const ids = blockers.get(link.taskId) ?? new Set<string>();
    blockers.set(link.taskId, ids.add(link.blockerId));
  }
  const blockerIds = (taskId: string): readonly string[] =>
    [...(blockers.get(taskId) ?? [])].sort(compareCodeUnits);

  const answers = new Map<string, boolean>();
  const canBeDoneToday = (task: Task): boolean => {
    const known = answers.get(task.id);
    if (known !== undefined) return known;
    // Answers no while the Task is on the current path, so a cycle ends.
    answers.set(task.id, false);
    const answer =
      task.status === TaskStatus.Open &&
      !isInInbox(task) &&
      (task.availableFrom === null || compareCodeUnits(task.availableFrom.date, today) <= 0) &&
      blockerIds(task.id).every((id) => {
        const blocker = tasksById.get(id);
        return blocker !== undefined && canBeDoneToday(blocker);
      });
    answers.set(task.id, answer);
    return answer;
  };

  const withBlockers = (taskIds: readonly string[]): readonly string[] => {
    const kept = [...new Set(taskIds)].filter((id) => {
      const task = tasksById.get(id);
      return task !== undefined && (task.status === TaskStatus.Done || canBeDoneToday(task));
    });
    const present = new Set(kept);
    const result: string[] = [];
    const insertBlockers = (taskId: string): void => {
      // A Done Task waits for nothing.
      if (tasksById.get(taskId)?.status !== TaskStatus.Open) return;
      for (const id of blockerIds(taskId)) {
        if (present.has(id)) continue;
        present.add(id);
        insertBlockers(id);
        result.push(id);
      }
    };
    for (const id of kept) {
      insertBlockers(id);
      result.push(id);
    }
    return result;
  };

  return { tasksById, canBeDoneToday, withBlockers };
};
