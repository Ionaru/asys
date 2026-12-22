// SPDX-License-Identifier: EUPL-1.2
import { Importance } from '@asys/domain';

const IMPORTANCE_WORDS: Record<Importance, string> = {
  [Importance.High]: 'High',
  [Importance.Normal]: 'Normal',
  [Importance.Low]: 'Low',
};

/** The word for an Importance level as the screens show it: High, Normal or Low. */
export const importanceWord = (importance: Importance): string => IMPORTANCE_WORDS[importance];
