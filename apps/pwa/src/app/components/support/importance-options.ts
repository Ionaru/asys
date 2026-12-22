// SPDX-License-Identifier: EUPL-1.2
import { Importance } from '@asys/domain';

/** The two Importance choices the Task editor and the TriageCard offer, in this order. */
export const IMPORTANCE_OPTIONS: readonly { readonly value: Importance; readonly label: string }[] =
  [
    { value: Importance.Normal, label: 'Important' },
    { value: Importance.Low, label: 'Not important' },
  ];
