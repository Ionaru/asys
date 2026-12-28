// SPDX-License-Identifier: MPL-2.0

import { compareCodeUnits } from '../compare';
import { Importance, type Task } from '../task';
import type { Reason } from './reason-types';

const IMPORTANCE_ORDER: Readonly<Record<Importance, number>> = {
  [Importance.High]: 0,
  [Importance.Normal]: 1,
  [Importance.Low]: 2,
};

export const compareCreated = (a: Task, b: Task): number => {
  return a.createdAt - b.createdAt || compareCodeUnits(a.id, b.id);
};

/** The Picker's order: Overdue, then Urgency, Importance, the earliest Latest start and capture. */
export const compareRanked = (
  a: { readonly task: Task; readonly reason: Reason },
  b: { readonly task: Task; readonly reason: Reason },
): number => {
  if (a.reason.overdue !== b.reason.overdue) return a.reason.overdue ? -1 : 1;
  if (a.reason.urgent !== b.reason.urgent) return a.reason.urgent ? -1 : 1;
  const byImportance =
    IMPORTANCE_ORDER[a.reason.importance] - IMPORTANCE_ORDER[b.reason.importance];
  if (byImportance !== 0) return byImportance;
  const x = a.reason.latestStart;
  const y = b.reason.latestStart;
  if (x !== y) {
    if (x === null) return 1;
    if (y === null) return -1;
    return x - y;
  }
  return compareCreated(a.task, b.task);
};
