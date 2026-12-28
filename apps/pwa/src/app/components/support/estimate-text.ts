// SPDX-License-Identifier: EUPL-1.2
import { formatMinutes, type Task } from '@asys/domain';

/** The Estimate of a Task as a row shows it; empty without one. */
export const estimateText = (task: Task): string =>
  task.estimateMinutes === null ? '' : formatMinutes(task.estimateMinutes);
