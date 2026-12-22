// SPDX-License-Identifier: EUPL-1.2
import { Importance } from '@asys/domain';

import { importanceWord } from './importance-word';

/** The three Importance choices the Task editor and the TriageCard offer, in this order. */
export const IMPORTANCE_OPTIONS: readonly { readonly value: Importance; readonly label: string }[] =
  [
    { value: Importance.Low, label: importanceWord(Importance.Low) },
    { value: Importance.Normal, label: importanceWord(Importance.Normal) },
    { value: Importance.High, label: importanceWord(Importance.High) },
  ];
