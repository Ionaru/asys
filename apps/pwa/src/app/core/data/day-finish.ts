// SPDX-License-Identifier: EUPL-1.2
import { Service } from '@angular/core';

/** Remembers which finishes of a Day plan have been celebrated, across the screens that show them. */
@Service()
export class DayFinishes {
  readonly #claimed = new Set<string>();

  /** True the first time it is asked for this Undo window, so a finish is celebrated once. */
  claim(windowKey: string): boolean {
    if (this.#claimed.has(windowKey)) {
      return false;
    }

    this.#claimed.add(windowKey);

    return true;
  }

  /** Forgets every finish, after an Undo of a Done: the same Done again has the same window key. */
  reset(): void {
    this.#claimed.clear();
  }
}
