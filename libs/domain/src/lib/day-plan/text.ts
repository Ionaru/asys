// SPDX-License-Identifier: MPL-2.0

import { formatMinutes } from '../time';

/** The total against the time set for the day, such as '1 h 10 of 1 h, 10 min over'. */
export const dayPlanTotalText = (total: number, minutes: number): string => {
  const text = `${formatMinutes(total)} of ${formatMinutes(minutes)}`;
  return total > minutes ? `${text}, ${formatMinutes(total - minutes)} over` : text;
};

/** A number of Tasks, such as '4 Tasks'. */
export const taskCountText = (count: number): string => (count === 1 ? '1 Task' : `${count} Tasks`);

/** A number of Tasks and their minutes, such as '4 Tasks, 1 h 35'. */
export const dayPlanTallyText = (count: number, minutes: number): string => {
  return `${taskCountText(count)}, ${formatMinutes(minutes)}`;
};
