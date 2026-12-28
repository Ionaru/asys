// SPDX-License-Identifier: EUPL-1.2
import { Service, signal, type WritableSignal } from '@angular/core';
import type { LocalDate } from '@asys/domain';

/** The Day plan being picked on Today, before the day is started. */
export interface DayPlanDraftValue {
  readonly date: LocalDate;
  /** The time for Tasks, or null while Other is open and empty. */
  readonly minutes: number | null;
  /** The ids of the Tasks above the line, in order. */
  readonly above: readonly string[];
  /** The ids of the Tasks below the line, in order. */
  readonly below: readonly string[];
}

/** Keeps the draft across a visit to another screen. Provide it in the shell. */
@Service({ autoProvided: false })
export class DayPlanDraft {
  /** Null until something is set. */
  readonly value: WritableSignal<DayPlanDraftValue | null> = signal<DayPlanDraftValue | null>(null);
}
