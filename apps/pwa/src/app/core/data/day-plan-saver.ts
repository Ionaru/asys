// SPDX-License-Identifier: EUPL-1.2
import { DOCUMENT } from '@angular/common';
import { DestroyRef, effect, inject, type Signal, Service, signal } from '@angular/core';
import { CommandTag, type SetDayPlan, toLocalDateTime } from '@asys/domain';

import { CommandOutcomeTag } from '../api/data-api';
import { Clock } from '../platform/clock';
import { Ids } from '../platform/ids';
import { DAY_PLAN_SUBJECT } from './command-subject';
import { DataStore } from './data-store';
import { outcomeMessage } from './outcome-message';
import { zoneOrUtc } from './readable-zone';

/** A save with the key of its hold and its send. */
interface Save {
  readonly command: SetDayPlan;
  readonly key: string;
}

/**
 * Saves the Day plan: shows each edit at once and sends them one at a time, so they reach the server in
 * order. Of the saves made while one is in flight, only the newest is sent. Provide it in the shell, after
 * `UndoWindow`: `providers: [CommandAttempts, CaptureQueue, UndoWindow, DayPlanSaver]`.
 */
@Service({ autoProvided: false })
export class DayPlanSaver {
  readonly #dataStore = inject(DataStore);

  readonly #clock = inject(Clock);

  readonly #ids = inject(Ids);

  readonly #document = inject(DOCUMENT);

  readonly #view = this.#document.defaultView;

  readonly #message = signal('');

  /** How many sends are in flight. */
  #sends = 0;

  /** The newest save, while it waits for the send in flight. */
  #waiting: Save | null = null;

  /** The key of the newest save, whose hold is the one the state shows. */
  #newestKey = '';

  /** The key of an applied save whose sync failed; its hold stays until a later request succeeds. */
  readonly #unsynced = signal<string | null>(null);

  /** Why the last save was not applied, else ''. */
  readonly message: Signal<string> = this.#message.asReadonly();

  constructor() {
    this.#document.addEventListener('visibilitychange', this.#onVisibilityChange);
    this.#view?.addEventListener('pagehide', this.#onPageHide);

    effect(() => {
      const key = this.#unsynced();

      if (key !== null && !this.#dataStore.awaitingSync().has(DAY_PLAN_SUBJECT)) {
        this.#unsynced.set(null);
        this.#dataStore.release(key);
      }
    });

    inject(DestroyRef).onDestroy(() => {
      this.#document.removeEventListener('visibilitychange', this.#onVisibilityChange);
      this.#view?.removeEventListener('pagehide', this.#onPageHide);
      this.#sendWaitingWithKeepalive();
    });
  }

  /** Shows these Tasks and minutes as today's Day plan at once and saves it; does nothing without state. */
  save(minutes: number, taskIds: readonly string[]): void {
    const state = this.#dataStore.state();

    if (state === null) {
      return;
    }

    const zone = zoneOrUtc(state.settings.timeZone);
    const command: SetDayPlan = {
      _tag: CommandTag.SetDayPlan,
      date: toLocalDateTime(this.#clock.now(), zone).date,
      minutes,
      taskIds,
    };
    const save: Save = { command, key: this.#ids.next() };
    const older = this.#newestKey;

    this.#newestKey = save.key;
    this.#message.set('');
    this.#dataStore.hold(save.command, save.key);
    this.#dataStore.release(older);

    if (this.#sends > 0) {
      this.#waiting = save;
    } else {
      void this.#send(save, false);
    }
  }

  /** Forgets why the last save was not applied, once another action has something of its own to say. */
  clearMessage(): void {
    this.#message.set('');
  }

  readonly #onVisibilityChange = (): void => {
    if (this.#document.visibilityState === 'hidden') {
      this.#sendWaitingWithKeepalive();
    }
  };

  readonly #onPageHide = (): void => {
    this.#sendWaitingWithKeepalive();
  };

  /** Sends a waiting save at once, without waiting for the send in flight, so it outlives the page. */
  #sendWaitingWithKeepalive(): void {
    const waiting = this.#waiting;

    if (waiting !== null) {
      this.#waiting = null;
      void this.#send(waiting, true);
    }
  }

  /** Sends the save, lets go of its hold once the outcome is in, and then sends the one that waits. */
  async #send(save: Save, keepalive: boolean): Promise<void> {
    this.#sends += 1;

    const outcome = await this.#dataStore.send(save.command, save.key, { keepalive });

    this.#sends -= 1;

    if (
      outcome._tag === CommandOutcomeTag.Applied &&
      this.#dataStore.awaitingSync().has(DAY_PLAN_SUBJECT)
    ) {
      // The server has it, but the store does not yet: letting go now would show the plan from before.
      this.#unsynced.set(save.key);
    } else {
      this.#dataStore.release(save.key);
    }

    if (save.key === this.#newestKey && outcome._tag !== CommandOutcomeTag.Applied) {
      this.#message.set(outcomeMessage(outcome) ?? '');
    }

    const waiting = this.#waiting;

    if (waiting !== null && this.#sends === 0) {
      this.#waiting = null;
      void this.#send(waiting, false);
    }
  }
}
