// SPDX-License-Identifier: EUPL-1.2
import { DOCUMENT } from '@angular/common';
import { HttpStatusCode } from '@angular/common/http';
import { computed, inject, Service, signal, type Signal } from '@angular/core';
import {
  applyChanges,
  currentArea,
  type CurrentArea,
  type Change,
  ChangeEntity,
  type Command,
  CommandTag,
  currentDayPlan,
  currentPlannedTasks,
  type DayPlan,
  type DayPlanSummary,
  type DomainState,
  type Instant,
  inboxCount,
  type NowPick,
  pickNow,
  type PlannedTask,
  summariseDayPlan,
} from '@asys/domain';

import {
  DataApi,
  CommandOutcomeTag,
  type CommandOutcome,
  type SnapshotData,
} from '../api/data-api';
import { HttpOutcomeTag, type HttpOutcome } from '../api/http-outcome';
import { Clock } from '../platform/clock';
import { Ids } from '../platform/ids';
import { AreaPickStore } from './area-pick-store';
import { commandSubject, writtenSubjects } from './command-subject';
import { applyHolds, type Hold, type HeldCommand, isStillHeld } from './held-state';
import { withReadableZone } from './readable-zone';

/** Where the store stands with the server. */
export enum SyncStatus {
  Idle = 'idle',
  Loading = 'loading',
  Ready = 'ready',
  Stale = 'stale',
  Failed = 'failed',
}

/** How long after a request settles the next poll starts. */
export const POLL_INTERVAL_MS = 15_000;

/** What a settled request looked like, for the rules that decide what comes next. */
interface Settled {
  readonly request: number;
  readonly isSnapshot: boolean;
  readonly failure: { readonly status: number; readonly errorTag: string | null } | null;
}

const isExpired = (settled: Settled): boolean =>
  !settled.isSnapshot &&
  settled.failure?.status === HttpStatusCode.Gone &&
  settled.failure.errorTag === 'ChangesExpired';

const isUnauthorized = (settled: Settled): boolean =>
  settled.failure?.status === HttpStatusCode.Unauthorized &&
  settled.failure.errorTag === 'Unauthorized';

/** Whether a command outcome changed the server's state, so the store syncs past it. */
export const isApplied = (outcome: CommandOutcome): boolean =>
  outcome._tag === CommandOutcomeTag.Applied || outcome._tag === CommandOutcomeTag.NotApplicable;

/** A snapshot request issued before `start()`, with the generation it belongs to. */
interface Preload {
  readonly generation: number;
  readonly outcome: Promise<HttpOutcome<SnapshotData>>;
}

/** A command waiting for the first request started after its response to settle. */
interface Waiter {
  readonly after: number;
  readonly subject: string;
  readonly resolve: () => void;
}

/**
 * Sends the held Triage of a Task now, so a command that waits for it reaches the server after it. It
 * gets the Task's id and the idempotency key of the waiting command, whose own send it must never wait for.
 */
export type HeldTriageSender = (taskId: string, key: string) => Promise<void>;

/** The signed-in Owner's working set: loaded, kept current by polling, changed by commands. */
@Service()
export class DataStore {
  readonly #api = inject(DataApi);
  readonly #clock = inject(Clock);
  readonly #document = inject(DOCUMENT);
  readonly #ids = inject(Ids);
  readonly #areaPickStore = inject(AreaPickStore);

  readonly #statusSignal = signal<SyncStatus>(SyncStatus.Idle);
  readonly #stateSignal = signal<DomainState | null>(null);
  readonly #syncedAtSignal = signal<Instant | null>(null);
  readonly #holds = signal<readonly Hold[]>([]);
  readonly #awaitingSyncSignal = signal<ReadonlySet<string>>(new Set());

  readonly status = this.#statusSignal.asReadonly();

  /** The synced state with the holds applied locally; null without state. */
  readonly state: Signal<DomainState | null> = computed<DomainState | null>(() => {
    const synced = this.#stateSignal();

    return synced === null ? null : applyHolds(synced, this.#holds());
  });

  /** The keys of the commands currently held. */
  readonly heldKeys: Signal<ReadonlySet<string>> = computed<ReadonlySet<string>>(
    () => new Set(this.#holds().map((hold) => hold.key)),
  );

  readonly syncedAt = this.#syncedAtSignal.asReadonly();

  /** The subjects (see commandSubject) whose command applied but whose follow-up request failed; empty once a later request succeeds. */
  readonly awaitingSync: Signal<ReadonlySet<string>> = this.#awaitingSyncSignal.asReadonly();

  /** The state for the rules below; null without state. */
  readonly #zoned: Signal<DomainState | null> = computed<DomainState | null>(() => {
    const state = this.state();

    return state === null ? null : withReadableZone(state);
  });

  /** The Current Area now, from this device's pick and the Areas' Active hours; null without state. */
  readonly currentArea: Signal<CurrentArea | null> = computed<CurrentArea | null>(() => {
    const state = this.#zoned();

    return state === null
      ? null
      : currentArea(state.areas, state.settings, this.#clock.now(), this.#areaPickStore.current());
  });

  /** The ranked tasks for now, narrowed to the Day plan while there is one; null without state. */
  readonly now: Signal<NowPick | null> = computed<NowPick | null>(() => {
    const state = this.#zoned();

    return state === null ? null : pickNow(state, this.#clock.now(), this.currentArea()?.areaIds);
  });

  /** Today's Day plan; null without one or without state. */
  readonly dayPlan: Signal<DayPlan | null> = computed<DayPlan | null>(() => {
    const state = this.#zoned();

    return state === null ? null : currentDayPlan(state.settings, this.#clock.now());
  });

  /** The Tasks of today's Day plan, in order; empty without one or without state. */
  readonly planned: Signal<readonly PlannedTask[]> = computed<readonly PlannedTask[]>(() => {
    const state = this.#zoned();

    return state === null ? [] : currentPlannedTasks(state, this.#clock.now());
  });

  /** Today's Day plan in numbers; null without one or without state. */
  readonly planSummary: Signal<DayPlanSummary | null> = computed<DayPlanSummary | null>(() => {
    const state = this.#zoned();

    return state === null || this.dayPlan() === null
      ? null
      : summariseDayPlan(this.planned(), state.areas);
  });

  /** The number of items waiting in the Inbox; 0 without state. */
  readonly inboxCount = computed<number>(() => {
    const state = this.state();

    return state === null ? 0 : inboxCount(state);
  });

  #started = false;
  #generation = 0;
  #seq = 0;
  #inFlight = false;
  #requestCount = 0;
  #followUpPending = false;
  #forcedFollowUp = false;
  #resumeInFlight = false;
  #needsSnapshot = false;
  #waiters: Waiter[] = [];
  readonly #settingsChecks = new Set<() => void>();
  readonly #heldTriageSenders = new Set<HeldTriageSender>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #preload: Preload | null = null;

  readonly #onFocus = (): void => {
    this.#trigger(true);

    if (this.#started) {
      this.#checkSettings();
    }
  };

  readonly #onOnline = (): void => {
    this.#trigger();
  };

  readonly #onVisibilityChange = (): void => {
    if (this.#isVisible()) {
      this.#trigger(true);
    }
  };

  /** Requests the snapshot ahead of `start()`, which adopts it; its 401 leaves the session alone. Does nothing when started or already preloaded. */
  preload(): void {
    if (this.#started || this.#preload?.generation === this.#generation) {
      return;
    }

    this.#preload = {
      generation: this.#generation,
      outcome: this.#api.snapshot({ ignoreUnauthorized: true }),
    };
  }

  /** Drops the preloaded snapshot request, so the next `start()` asks afresh. */
  discardPreload(): void {
    this.#preload = null;
  }

  /** Loads the snapshot, adopting a preload of this generation, and starts keeping it current. Does nothing when already started. */
  start(): void {
    if (this.#started) {
      return;
    }

    this.#started = true;

    const preload = this.#preload;

    this.#preload = null;

    const view = this.#document.defaultView;

    view?.addEventListener('focus', this.#onFocus);
    view?.addEventListener('online', this.#onOnline);
    this.#document.addEventListener('visibilitychange', this.#onVisibilityChange);

    this.#requestSnapshot(true, preload?.generation === this.#generation ? preload.outcome : null);
  }

  /** Drops everything the store holds and resolves every waiting command. Requests already out are ignored when they settle. */
  stop(): void {
    this.#generation += 1;
    this.#started = false;
    this.#clearTimer();

    const view = this.#document.defaultView;

    view?.removeEventListener('focus', this.#onFocus);
    view?.removeEventListener('online', this.#onOnline);
    this.#document.removeEventListener('visibilitychange', this.#onVisibilityChange);

    this.#inFlight = false;
    this.#followUpPending = false;
    this.#forcedFollowUp = false;
    this.#resumeInFlight = false;
    this.#needsSnapshot = false;
    this.#seq = 0;
    this.#stateSignal.set(null);
    this.#holds.set([]);
    this.#syncedAtSignal.set(null);
    this.#statusSignal.set(SyncStatus.Idle);
    this.#clearAwaitingSync();

    const waiters = this.#waiters;

    this.#waiters = [];

    for (const waiter of waiters) {
      waiter.resolve();
    }
  }

  /** Applies a Done, a Triage, a Drop or a Day plan to the state at once, before it is sent. A hold with a key already held replaces it. */
  hold(command: HeldCommand, key: string): void {
    const hold: Hold = { key, command, at: this.#clock.now() };

    this.#holds.set([...this.#holds().filter((held) => held.key !== key), hold]);
  }

  /** Lets go of the hold with this key; an unknown key changes nothing. */
  release(key: string): void {
    const holds = this.#holds();

    if (holds.some((hold) => hold.key === key)) {
      this.#holds.set(holds.filter((hold) => hold.key !== key));
    }
  }

  /** Asks for the latest changes now. */
  refresh(): void {
    this.#trigger();
  }

  /**
   * Submits a command and resolves its outcome; an Applied or NotApplicable outcome resolves only after the
   * store has synced past it. A command for a Task whose Triage is held under another key first waits for
   * the senders from `onHeldTriage`, so it never reaches the server ahead of that Triage; a SetDayPlan waits
   * in the same way for every held Triage that adds its Task to the Day plan. Only a held Triage counts: a
   * held Done may itself wait for a send (the editor's save), which must not then wait for it. With
   * `keepalive` it waits for nothing, so the request leaves at once and outlives the page.
   */
  async send(
    command: Command,
    idempotencyKey: string = this.#ids.next(),
    { keepalive = false }: { readonly keepalive?: boolean } = {},
  ): Promise<CommandOutcome> {
    const heldTriage = keepalive ? null : this.#heldTriageFirst(command, idempotencyKey);

    if (heldTriage !== null) {
      await heldTriage;
    }

    // Read after the wait, which a stop may have ended.
    const generation = this.#generation;
    const wasStarted = this.#started;
    const outcome = await this.#api.runCommand(command, idempotencyKey, { keepalive });

    if (wasStarted && this.#isLive(outcome, generation)) {
      await this.syncPast(commandSubject(command));
    }

    return outcome;
  }

  /**
   * Registers the sender a command for a Task waits for while that Task's Triage is held (see `send`). The
   * shell's `UndoWindow` registers one. Returns a function that removes it.
   */
  onHeldTriage(send: HeldTriageSender): () => void {
    this.#heldTriageSenders.add(send);

    return () => {
      this.#heldTriageSenders.delete(send);
    };
  }

  /**
   * Calls the listener at each settings check: after every successful snapshot, after a poll that
   * applied a Settings change, and on focus while started. Returns a function that removes it.
   */
  onSettingsCheck(listener: () => void): () => void {
    this.#settingsChecks.add(listener);

    return () => {
      this.#settingsChecks.delete(listener);
    };
  }

  /**
   * Waits for the first request started after now to settle, starting it at once (even while
   * hidden) when none is in flight. A failed settle holds the subject in `awaitingSync`. Resolves at
   * once when the store is not started.
   */
  syncPast(subject: string): Promise<void> {
    if (!this.#started) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      this.#waiters.push({ after: this.#requestCount, subject, resolve });

      if (this.#inFlight) {
        this.#followUpPending = true;
        this.#forcedFollowUp = true;
      } else {
        this.#startNext();
      }
    });
  }

  /**
   * The wait for the held Triages that go before the command (that of its Task, or for a SetDayPlan each
   * one that adds to the Day plan), or null when nothing needs waiting for. A rejection counts as settled.
   */
  #heldTriageFirst(command: Command, key: string): Promise<void> | null {
    if (this.#heldTriageSenders.size === 0) {
      return null;
    }

    const subject = commandSubject(command);
    const taskIds = new Set(
      this.#holds().flatMap((hold) => {
        const held = hold.command;

        if (held._tag !== CommandTag.TriageTask || hold.key === key) {
          return [];
        }

        return writtenSubjects(held).includes(subject) ? [held.taskId] : [];
      }),
    );

    if (taskIds.size === 0) {
      return null;
    }

    const sends = [...taskIds].flatMap((taskId) =>
      [...this.#heldTriageSenders].map((send) => send(taskId, key)),
    );

    return Promise.allSettled(sends).then(() => undefined);
  }

  /** Whether an outcome applied while the store is started in the given generation. */
  #isLive(outcome: CommandOutcome, generation: number): boolean {
    return generation === this.#generation && this.#started && isApplied(outcome);
  }

  /** Resolves the waiters a settle answers: all on an unauthorized settle, else those waiting for this request or an earlier one. */
  #resolveWaiters(settled: Settled): void {
    const unauthorized = isUnauthorized(settled);
    const done = this.#waiters.filter((waiter) => unauthorized || waiter.after < settled.request);

    if (done.length === 0) {
      return;
    }

    this.#waiters = this.#waiters.filter((waiter) => !done.includes(waiter));

    if (settled.failure !== null) {
      this.#addAwaitingSync(done.map((waiter) => waiter.subject));
    }

    for (const waiter of done) {
      waiter.resolve();
    }
  }

  #addAwaitingSync(subjects: readonly string[]): void {
    const current = this.#awaitingSyncSignal();

    if (subjects.every((subject) => current.has(subject))) {
      return;
    }

    this.#awaitingSyncSignal.set(new Set([...current, ...subjects]));
  }

  #clearAwaitingSync(): void {
    if (this.#awaitingSyncSignal().size > 0) {
      this.#awaitingSyncSignal.set(new Set());
    }
  }

  /**
   * Drops the holds the new synced state no longer needs. A Day plan stays until its owner releases it: an
   * older one still being sent may yet replace the stored plan it equals.
   */
  #pruneHolds(synced: DomainState): void {
    const holds = this.#holds();
    const kept = holds.filter(
      (hold) => hold.command._tag === CommandTag.SetDayPlan || isStillHeld(synced, hold),
    );

    if (kept.length !== holds.length) {
      this.#holds.set(kept);
    }
  }

  #isVisible(): boolean {
    return this.#document.visibilityState === 'visible';
  }

  #clearTimer(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /**
   * A trigger: poll (or load the snapshot) now, or remember one follow-up when a request is out.
   * Focus and visibilitychange pass `resume`: returning to the app fires both, so while a request
   * one of them started is out, the other adds no follow-up. Every other trigger still does.
   */
  #trigger(resume = false): void {
    if (!this.#started) {
      return;
    }

    if (!this.#isVisible() && this.#stateSignal() !== null) {
      return;
    }

    if (this.#inFlight) {
      if (!(resume && this.#resumeInFlight)) {
        this.#followUpPending = true;
      }

      return;
    }

    this.#resumeInFlight = resume;
    this.#startNext();
  }

  /** Starts a snapshot when there is no state or the store needs one, else a poll. */
  #startNext(): void {
    if (this.#stateSignal() === null) {
      this.#requestSnapshot(true);
    } else if (this.#needsSnapshot) {
      this.#requestSnapshot(false);
    } else {
      this.#requestPoll();
    }
  }

  #requestSnapshot(
    setLoading: boolean,
    adopted: Promise<HttpOutcome<SnapshotData>> | null = null,
  ): void {
    this.#clearTimer();
    this.#inFlight = true;
    this.#requestCount += 1;

    const request = this.#requestCount;

    if (setLoading) {
      this.#statusSignal.set(SyncStatus.Loading);
    }

    const generation = this.#generation;

    void this.#snapshotOutcome(adopted, generation).then((outcome) => {
      if (generation !== this.#generation) {
        return;
      }

      this.#inFlight = false;

      if (outcome._tag === HttpOutcomeTag.Ok) {
        this.#stateSignal.set(outcome.value.state);
        this.#pruneHolds(outcome.value.state);
        this.#seq = outcome.value.seq;
        this.#needsSnapshot = false;
        this.#statusSignal.set(SyncStatus.Ready);
        this.#syncedAtSignal.set(Date.now() as Instant);
        this.#checkSettings();
        this.#settle({ request, isSnapshot: true, failure: null });

        return;
      }

      const failure = { status: outcome.status, errorTag: outcome.errorTag };

      const settled: Settled = { request, isSnapshot: true, failure };

      if (this.#stateSignal() !== null && !isUnauthorized(settled)) {
        this.#statusSignal.set(SyncStatus.Stale);
        this.#needsSnapshot = true;
      }

      this.#settle(settled);
    });
  }

  /** A fresh snapshot request, or the adopted one when it succeeded; a failed one is asked again unless the generation moved on. */
  #snapshotOutcome(
    adopted: Promise<HttpOutcome<SnapshotData>> | null,
    generation: number,
  ): Promise<HttpOutcome<SnapshotData>> {
    if (adopted === null) {
      return this.#api.snapshot();
    }

    return adopted.then((outcome) =>
      outcome._tag === HttpOutcomeTag.Ok || generation !== this.#generation
        ? outcome
        : this.#api.snapshot(),
    );
  }

  #requestPoll(): void {
    this.#clearTimer();
    this.#inFlight = true;
    this.#requestCount += 1;

    const request = this.#requestCount;

    const generation = this.#generation;

    void this.#api.changes(this.#seq).then((outcome) => {
      if (generation !== this.#generation) {
        return;
      }

      this.#inFlight = false;

      if (outcome._tag === HttpOutcomeTag.Ok) {
        this.#applyPoll(outcome.value.seq, outcome.value.entries);
        this.#settle({ request, isSnapshot: false, failure: null });

        return;
      }

      const failure = { status: outcome.status, errorTag: outcome.errorTag };
      const settled: Settled = { request, isSnapshot: false, failure };

      if (!isExpired(settled) && !isUnauthorized(settled)) {
        this.#statusSignal.set(SyncStatus.Stale);
      }

      this.#settle(settled);
    });
  }

  #applyPoll(seq: number, entries: readonly (Change & { readonly seq: number })[]): void {
    const state = this.#stateSignal();

    if (state === null) {
      return;
    }

    const fresh = entries.filter((entry) => entry.seq > this.#seq);

    const next = applyChanges(state, fresh);

    this.#stateSignal.set(next);
    this.#pruneHolds(next);
    this.#seq = seq;
    this.#statusSignal.set(SyncStatus.Ready);
    this.#syncedAtSignal.set(Date.now() as Instant);

    if (fresh.some((entry) => entry.entity === ChangeEntity.Settings)) {
      this.#checkSettings();
    }
  }

  /**
   * Decides what comes next after a request of the current generation settled, and resolves the
   * commands waiting for it. A follow-up forced by a command runs even while hidden.
   */
  #settle(settled: Settled): void {
    const followUp = this.#followUpPending;
    const forced = this.#forcedFollowUp;

    this.#followUpPending = false;
    this.#forcedFollowUp = false;
    this.#resumeInFlight = false;

    if (isExpired(settled)) {
      this.#requestSnapshot(false);

      return;
    }

    if (settled.failure === null) {
      this.#clearAwaitingSync();
    }

    this.#resolveWaiters(settled);

    if (isUnauthorized(settled)) {
      return;
    }

    if (settled.isSnapshot && settled.failure !== null && this.#stateSignal() === null) {
      this.#statusSignal.set(SyncStatus.Failed);

      if (followUp) {
        this.#requestSnapshot(true);
      }

      return;
    }

    if (followUp && (forced || this.#isVisible())) {
      this.#startNext();

      return;
    }

    this.#clearTimer();

    if (this.#isVisible()) {
      this.#timer = setTimeout(() => {
        this.#timer = undefined;

        if (this.#started && this.#isVisible() && !this.#inFlight) {
          this.#startNext();
        }
      }, POLL_INTERVAL_MS);
    }
  }

  /** Calls every settings check listener. */
  #checkSettings(): void {
    for (const listener of this.#settingsChecks) {
      listener();
    }
  }
}
