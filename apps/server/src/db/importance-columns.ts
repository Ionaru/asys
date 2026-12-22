// SPDX-License-Identifier: EUPL-1.2
import { Importance } from '@asys/domain';

/** What the release before rules 0.9.0 stores: null until Triage, false for Low, true for the other levels. */
export const importantOf = (importance: Importance | null): boolean | null =>
  importance === null ? null : importance !== Importance.Low;

/** The level of a row. `important` decides, because the previous release writes only that column. */
export const importanceOf = (
  important: boolean | null,
  importance: Importance | null,
): Importance | null => {
  if (important === null) return null;
  if (!important) return Importance.Low;
  return importance === Importance.High ? Importance.High : Importance.Normal;
};
