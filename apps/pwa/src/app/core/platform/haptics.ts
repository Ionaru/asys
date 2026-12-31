// SPDX-License-Identifier: EUPL-1.2
import { Service } from '@angular/core';

/** Length of the confirming tick, in milliseconds. */
export const HAPTIC_TICK_MS = 15;

/** The celebration's pattern, in milliseconds: buzzes with the pauses between them. */
export const HAPTIC_CELEBRATION_MS: readonly number[] = [30, 60, 30, 60, 80];

/** A guarded `navigator.vibrate`; does nothing where the device or browser cannot vibrate. */
@Service()
export class Haptics {
  /** A short tick that confirms a gesture. It ignores reduced motion on purpose, as a tick is not movement. */
  tick(): void {
    this.#vibrate(HAPTIC_TICK_MS);
  }

  /** A longer pattern for a finished Day plan or Area. It ignores reduced motion, as `tick` does. */
  celebrate(): void {
    this.#vibrate([...HAPTIC_CELEBRATION_MS]);
  }

  #vibrate(pattern: number | number[]): void {
    if (typeof navigator.vibrate !== 'function') {
      return;
    }

    try {
      navigator.vibrate(pattern);
    } catch {
      // A haptic is a courtesy, so a refusal from the browser is not worth surfacing.
    }
  }
}
