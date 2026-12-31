// SPDX-License-Identifier: EUPL-1.2
import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ChangeEntity,
  ChangeOp,
  CommandTag,
  Importance,
  NotApplicableReason,
  RejectedReason,
  TaskKind,
  TaskStatus,
  type AreaPick,
  type Command,
  type DayPlan,
  type DomainState,
  type Instant,
  type SetDayPlan,
  type Task,
  type TriageTask,
} from '@asys/domain';

import { CommandOutcomeTag, DataApi, type CommandOutcome } from '../api/data-api';
import { HttpOutcomeTag } from '../api/http-outcome';
import { Clock } from '../platform/clock';
import { Haptics } from '../platform/haptics';
import { Ids } from '../platform/ids';
import { AreaPickStore } from './area-pick-store';
import { CommandAttempts } from './command-attempts';
import { DataStore } from './data-store';
import { DayPlanSaver } from './day-plan-saver';
import { DoneOrigin, UNDO_WINDOW_MS, UndoWindow } from './undo-window';

/** 12:00 in Amsterdam on 2026-10-03. */
const NOW = Date.UTC(2026, 9, 3, 10, 0, 0) as Instant;

const TODAY = '2026-10-03';

const APPLIED: CommandOutcome = { _tag: CommandOutcomeTag.Applied, seq: 2 };

const NOT_APPLICABLE: CommandOutcome = {
  _tag: CommandOutcomeTag.NotApplicable,
  reason: NotApplicableReason.NotOpen,
  reviewItemId: 'review-1',
};

const REJECTED: CommandOutcome = {
  _tag: CommandOutcomeTag.Rejected,
  reason: RejectedReason.InvalidDayPlan,
};

const KEY_REUSED: CommandOutcome = { _tag: CommandOutcomeTag.KeyReused };

const SIGNED_OUT: CommandOutcome = { _tag: CommandOutcomeTag.SignedOut };

const UNREACHABLE: CommandOutcome = { _tag: CommandOutcomeTag.Failed, status: 0 };

const SERVER_ERROR: CommandOutcome = { _tag: CommandOutcomeTag.Failed, status: 500 };

/** Each outcome that is not Applied, with the sentence it leaves behind. */
const NOT_APPLIED: readonly [string, CommandOutcome, string][] = [
  ['Failed without a connection', UNREACHABLE, 'ASYS cannot reach the server. Try again.'],
  ['Failed on the server', SERVER_ERROR, 'Something went wrong. Try again.'],
  ['Rejected', REJECTED, 'Check the time for today.'],
  ['KeyReused', KEY_REUSED, 'Something went wrong. Try again.'],
  [
    'NotApplicable',
    NOT_APPLICABLE,
    'That no longer applied, so it waits in the Inbox as a Review item.',
  ],
  ['SignedOut', SIGNED_OUT, ''],
];

const task = (id: string, overrides: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  kind: TaskKind.Task,
  status: TaskStatus.Open,
  notes: '',
  captureText: '',
  areaId: null,
  availableFrom: null,
  due: null,
  estimateMinutes: 30,
  importance: Importance.Normal,
  voice: null,
  privacy: null,
  dueMoveCount: 0,
  version: 1,
  createdAt: 1,
  closedAt: null,
  ...overrides,
});

const planOf = (minutes: number, taskIds: readonly string[], date = TODAY): DayPlan => ({
  date,
  minutes,
  items: taskIds.map((taskId) => ({ taskId, loggedMinutes: 0 })),
});

const setDayPlan = (minutes: number, taskIds: readonly string[], date = TODAY): SetDayPlan => ({
  _tag: CommandTag.SetDayPlan,
  date,
  minutes,
  taskIds,
});

const stateWith = (tasks: readonly Task[], dayPlan: DayPlan | null): DomainState => ({
  tasks,
  links: [],
  areas: [],
  reviewItems: [],
  settings: { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan },
});

/** The shell's providers in its order: the Undo window, then the saver. */
@Component({ template: '', providers: [CommandAttempts, UndoWindow, DayPlanSaver] })
class Shell {
  readonly undoWindow = inject(UndoWindow);

  readonly saver = inject(DayPlanSaver);
}

interface Run {
  readonly command: Command;
  readonly key: string;
  readonly options: { readonly keepalive?: boolean } | undefined;
  readonly resolve: (outcome: CommandOutcome) => void;
}

interface SetupOptions {
  readonly plan?: DayPlan | null;
  readonly tasks?: readonly Task[];
  readonly start?: boolean;
  readonly now?: Instant;
  /** Runs once the store is ready, before the shell's services are made. */
  readonly beforeShell?: () => void;
}

const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

const must = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) {
    throw new Error(`Missing ${what}`);
  }

  return value;
};

const setVisibility = (value: 'visible' | 'hidden'): void => {
  Object.defineProperty(document, 'visibilityState', { value, configurable: true });
};

const hidePage = (): void => {
  setVisibility('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
};

const pageHide = (): void => {
  window.dispatchEvent(new Event('pagehide'));
};

describe('DayPlanSaver', () => {
  let store: DataStore | undefined;

  const setup = async (options: SetupOptions = {}) => {
    const {
      plan = null,
      tasks = [task('a'), task('b'), task('c')],
      start = true,
      now = NOW,
      beforeShell,
    } = options;
    const runs: Run[] = [];
    const runCommand = vi.fn<
      (
        command: Command,
        key: string,
        options?: { readonly keepalive?: boolean },
      ) => Promise<CommandOutcome>
    >(
      (command, key, runOptions) =>
        new Promise<CommandOutcome>((resolve) => {
          runs.push({ command, key, options: runOptions, resolve });
        }),
    );
    let seq = 1;
    const polls: ((dayPlan: DayPlan | undefined) => void)[] = [];
    let failNextPoll = false;
    const changes = vi.fn(
      () =>
        new Promise((resolve) => {
          polls.push((dayPlan) => {
            if (failNextPoll) {
              failNextPoll = false;
              resolve({ _tag: HttpOutcomeTag.Failed, status: 0, errorTag: null });

              return;
            }

            const entries: object[] = [];

            if (dayPlan !== undefined) {
              seq += 1;
              entries.push({
                entity: ChangeEntity.Settings,
                op: ChangeOp.Put,
                seq,
                after: { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan },
              });
            }

            resolve({ _tag: HttpOutcomeTag.Ok, value: { seq, entries } });
          });
        }),
    );
    const snapshot = vi.fn(() =>
      Promise.resolve({
        _tag: HttpOutcomeTag.Ok,
        value: { seq, state: stateWith(tasks, plan) },
      }),
    );
    let keys = 0;

    TestBed.configureTestingModule({
      providers: [
        { provide: DataApi, useValue: { snapshot, changes, runCommand } },
        { provide: Clock, useValue: { now: signal(now) } },
        { provide: Ids, useValue: { next: () => `key-${++keys}` } },
        {
          provide: AreaPickStore,
          useValue: { current: signal<AreaPick | null>(null), pick: vi.fn(), clear: vi.fn() },
        },
        { provide: Haptics, useValue: { tick: vi.fn() } },
      ],
    });

    const dataStore = TestBed.inject(DataStore);

    store = dataStore;

    if (start) {
      dataStore.start();
      await settle();
    }

    beforeShell?.();

    const fixture = TestBed.createComponent(Shell);
    const { saver, undoWindow } = fixture.componentInstance;

    /** Answers the pending poll with no changes, or with a Settings change that stores `dayPlan`. */
    const sync = async (dayPlan?: DayPlan): Promise<void> => {
      must(polls.shift(), 'pending poll')(dayPlan);
      await settle();
    };

    /** Fails the pending poll, as without a connection. */
    const syncFails = async (): Promise<void> => {
      failNextPoll = true;
      await sync();
    };

    /** Answers request `index`, then the sync that follows it, which brings no changes. */
    const finish = async (index: number, outcome: CommandOutcome): Promise<void> => {
      must(runs[index], `request ${index}`).resolve(outcome);
      await settle();

      while (polls.length > 0) {
        await sync();
      }
    };

    const shownPlan = (): DayPlan | null | undefined => dataStore.state()?.settings.dayPlan;

    const heldKeys = (): readonly string[] => [...dataStore.heldKeys()];

    return {
      dataStore,
      fixture,
      saver,
      undoWindow,
      runs,
      runCommand,
      sync,
      syncFails,
      finish,
      shownPlan,
      heldKeys,
    };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    store?.stop();
    store = undefined;
    Reflect.deleteProperty(document, 'visibilityState');
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('starts with no message and nothing being saved', async () => {
    const { saver, runCommand } = await setup();

    expect(saver.message()).toBe('');
    expect(runCommand).not.toHaveBeenCalled();
  });

  describe('save', () => {
    it('shows the plan of today in the DataStore at once', async () => {
      const { saver, shownPlan, heldKeys } = await setup();

      saver.save(60, ['b', 'a']);

      expect(shownPlan()).toEqual(planOf(60, ['b', 'a']));
      expect(heldKeys()).toHaveLength(1);
    });

    it("sends SetDayPlan with the hold's key", async () => {
      const { saver, runs, heldKeys } = await setup();

      saver.save(60, ['b', 'a']);
      await settle();

      expect(runs).toHaveLength(1);
      expect(runs[0]?.command).toStrictEqual(setDayPlan(60, ['b', 'a']));
      expect(heldKeys()).toEqual([runs[0]?.key]);
      expect(runs[0]?.options?.keepalive).toBeFalsy();
    });

    it('takes today from the Settings time zone', async () => {
      // 00:30 on 2026-10-04 in Amsterdam, still 2026-10-03 in UTC.
      const { saver, runs, shownPlan } = await setup({
        now: Date.UTC(2026, 9, 3, 22, 30, 0) as Instant,
      });

      saver.save(60, ['a']);
      await settle();

      expect(runs[0]?.command).toStrictEqual(setDayPlan(60, ['a'], '2026-10-04'));
      expect(shownPlan()).toEqual(planOf(60, ['a'], '2026-10-04'));
    });

    it('does nothing without state', async () => {
      const { saver, dataStore, runCommand, shownPlan, heldKeys } = await setup({ start: false });

      saver.save(60, ['a']);
      await settle();

      expect(heldKeys()).toEqual([]);
      expect(runCommand).not.toHaveBeenCalled();
      expect(saver.message()).toBe('');

      dataStore.start();
      await settle();
      hidePage();
      await settle();

      expect(shownPlan()).toBeNull();
      expect(runCommand).not.toHaveBeenCalled();
    });
  });

  describe('a newer save while one is in flight', () => {
    it('waits, and only the newest waiting one is sent', async () => {
      const { saver, runs, finish, shownPlan, heldKeys } = await setup();

      saver.save(60, ['a']);
      await settle();
      saver.save(90, ['b']);
      await settle();
      saver.save(30, ['c']);
      await settle();

      expect(runs).toHaveLength(1);

      await finish(0, APPLIED);

      expect(runs).toHaveLength(2);
      expect(runs[1]?.command).toStrictEqual(setDayPlan(30, ['c']));
      expect(runs[1]?.key).not.toBe(runs[0]?.key);
      expect(heldKeys()).toEqual([runs[1]?.key]);
      expect(shownPlan()).toEqual(planOf(30, ['c']));

      await finish(1, APPLIED);

      expect(runs).toHaveLength(2);
    });

    it('shows the newest save at every moment, with only its hold left', async () => {
      const { saver, shownPlan, heldKeys } = await setup();

      saver.save(60, ['a']);
      const first = heldKeys();

      saver.save(90, ['b']);

      expect(shownPlan()).toEqual(planOf(90, ['b']));
      expect(heldKeys()).toHaveLength(1);
      expect(heldKeys()).not.toEqual(first);

      saver.save(30, ['c']);

      expect(shownPlan()).toEqual(planOf(30, ['c']));
      expect(heldKeys()).toHaveLength(1);
    });

    it.each<[string, CommandOutcome]>([
      ['Applied', APPLIED],
      ...NOT_APPLIED.map(([name, outcome]): [string, CommandOutcome] => [name, outcome]),
    ])('sends the waiting one once the first settles as %s', async (_name, outcome) => {
      const { saver, runs, finish, shownPlan, heldKeys } = await setup();

      saver.save(60, ['a']);
      await settle();
      saver.save(90, ['b']);
      await settle();

      expect(runs).toHaveLength(1);

      await finish(0, outcome);

      expect(runs).toHaveLength(2);
      expect(runs[1]?.command).toStrictEqual(setDayPlan(90, ['b']));
      expect(heldKeys()).toEqual([runs[1]?.key]);
      expect(shownPlan()).toEqual(planOf(90, ['b']));
      expect(saver.message()).toBe('');
    });
  });

  describe('outcomes', () => {
    it('keeps the hold after Applied until the sync, then releases it', async () => {
      const { saver, runs, sync, shownPlan, heldKeys } = await setup();

      saver.save(60, ['a']);
      await settle();
      must(runs[0], 'request 0').resolve(APPLIED);
      await settle();

      expect(heldKeys()).toEqual([runs[0]?.key]);
      expect(shownPlan()).toEqual(planOf(60, ['a']));

      // This sync brings no plan, so only the saver's release can let go of the hold.
      await sync();

      expect(heldKeys()).toEqual([]);
      expect(shownPlan()).toBeNull();
      expect(saver.message()).toBe('');
    });

    it('goes on showing the plan after Applied once the sync has stored it', async () => {
      const { saver, runs, sync, shownPlan, heldKeys } = await setup();

      saver.save(60, ['a']);
      await settle();
      must(runs[0], 'request 0').resolve(APPLIED);
      await settle();
      await sync(planOf(60, ['a']));

      expect(heldKeys()).toEqual([]);
      expect(shownPlan()).toEqual(planOf(60, ['a']));
    });

    it('keeps showing the plan after Applied while the sync fails, until a later one succeeds', async () => {
      const { dataStore, fixture, saver, runs, sync, syncFails, shownPlan, heldKeys } =
        await setup();

      saver.save(60, ['a']);
      await settle();
      must(runs[0], 'request 0').resolve(APPLIED);
      await settle();
      await syncFails();
      await fixture.whenStable();

      expect(shownPlan()).toEqual(planOf(60, ['a']));

      dataStore.refresh();
      await settle();
      // Another device has changed the plan since, so the hold must not hide it.
      await sync(planOf(30, ['b']));
      await fixture.whenStable();

      expect(heldKeys()).toEqual([]);
      expect(shownPlan()).toEqual(planOf(30, ['b']));
    });

    it.each(NOT_APPLIED)(
      'after %s shows the stored plan again and says why',
      async (_name, outcome, message) => {
        const { saver, finish, shownPlan, heldKeys } = await setup({
          plan: planOf(45, ['c']),
        });

        saver.save(60, ['a']);
        await settle();
        await finish(0, outcome);

        expect(heldKeys()).toEqual([]);
        expect(shownPlan()).toEqual(planOf(45, ['c']));
        expect(saver.message()).toBe(message);
      },
    );

    it('forgets the message when asked', async () => {
      const { saver, finish } = await setup();

      saver.save(60, ['a']);
      await settle();
      await finish(0, UNREACHABLE);
      saver.clearMessage();

      expect(saver.message()).toBe('');
    });

    it('clears the message at the next save', async () => {
      const { saver, runs, finish } = await setup();

      saver.save(60, ['a']);
      await settle();
      await finish(0, UNREACHABLE);

      expect(saver.message()).toBe('ASYS cannot reach the server. Try again.');

      saver.save(60, ['a']);

      expect(saver.message()).toBe('');

      await settle();

      expect(runs).toHaveLength(2);
      expect(runs[1]?.command).toStrictEqual(setDayPlan(60, ['a']));
    });

    it('says why when the save that waited fails in turn', async () => {
      const { saver, finish, shownPlan } = await setup();

      saver.save(60, ['a']);
      await settle();
      saver.save(90, ['b']);
      await settle();
      await finish(0, UNREACHABLE);
      await finish(1, REJECTED);

      expect(saver.message()).toBe('Check the time for today.');
      expect(shownPlan()).toBeNull();
    });
  });

  describe('when the page goes away', () => {
    const triggers: readonly [string, (destroy: () => void) => void][] = [
      ['the page becomes hidden', () => hidePage()],
      ['on pagehide', () => pageHide()],
      ['on destroy', (destroy) => destroy()],
    ];

    it.each(triggers)('sends a waiting save once with keepalive when %s', async (_name, leave) => {
      const { saver, fixture, runs, finish, heldKeys } = await setup();

      saver.save(60, ['a']);
      await settle();
      saver.save(90, ['b']);
      await settle();
      const [key] = heldKeys();

      leave(() => fixture.destroy());
      await settle();

      expect(runs).toHaveLength(2);
      expect(runs[1]?.command).toStrictEqual(setDayPlan(90, ['b']));
      expect(runs[1]?.key).toBe(key);
      expect(runs[1]?.options).toEqual({ keepalive: true });

      hidePage();
      pageHide();
      await finish(0, APPLIED);

      expect(runs).toHaveLength(2);
    });

    it.each(triggers)('leaves a save already in flight alone when %s', async (_name, leave) => {
      const { saver, fixture, runs } = await setup();

      saver.save(60, ['a']);
      await settle();
      leave(() => fixture.destroy());
      await settle();

      expect(runs).toHaveLength(1);
    });

    it('keeps the waiting save while the page stays visible', async () => {
      const { saver, runs } = await setup();

      saver.save(60, ['a']);
      await settle();
      saver.save(90, ['b']);
      setVisibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();

      expect(runs).toHaveLength(1);
    });

    it('removes its visibilitychange and pagehide listeners on destroy', async () => {
      const spyOnShell = () => ({
        addDocument: vi.spyOn(document, 'addEventListener'),
        addWindow: vi.spyOn(window, 'addEventListener'),
        removeDocument: vi.spyOn(document, 'removeEventListener'),
        removeWindow: vi.spyOn(window, 'removeEventListener'),
      });
      let spies: ReturnType<typeof spyOnShell> | undefined;
      const { saver, fixture } = await setup({
        beforeShell: () => {
          spies = spyOnShell();
        },
      });
      const { addDocument, addWindow, removeDocument, removeWindow } = must(spies, 'spies');

      saver.save(60, ['a']);
      await settle();
      saver.save(90, ['b']);
      fixture.destroy();

      const leaving = (calls: readonly (readonly unknown[])[]) =>
        calls.filter(([type]) => type === 'visibilitychange' || type === 'pagehide');
      const added = [
        ...leaving(addDocument.mock.calls).map((call) => ({ call, removals: removeDocument })),
        ...leaving(addWindow.mock.calls).map((call) => ({ call, removals: removeWindow })),
      ];

      expect(added.length).toBeGreaterThan(0);

      for (const { call, removals } of added) {
        const [type, listener, options] = call;
        const aborted =
          typeof options === 'object' &&
          options !== null &&
          'signal' in options &&
          options.signal instanceof AbortSignal &&
          options.signal.aborted;
        const removed = removals.mock.calls.some(
          (removal) => removal[0] === type && removal[1] === listener,
        );

        expect(removed || aborted, `${String(type)} listener is removed`).toBe(true);
      }
    });
  });

  describe('order with the Undo window', () => {
    const inbox = task('n', { importance: null, estimateMinutes: null });

    const triage: TriageTask = {
      _tag: CommandTag.TriageTask,
      taskId: 'n',
      importance: Importance.Normal,
      estimateMinutes: 15,
      expect: { status: TaskStatus.Open },
    };

    const withInbox = { plan: planOf(60, ['a']), tasks: [task('a'), task('b'), inbox] };

    it('sends a held Triage that adds to the Day plan first', async () => {
      const { saver, undoWindow, runs, finish } = await setup(withInbox);
      const adding: TriageTask = { ...triage, addToDayPlan: TODAY };

      undoWindow.triage(inbox, adding, 'Normal');
      saver.save(90, ['a', 'n']);
      await settle();

      expect(runs.map((run) => run.command)).toStrictEqual([adding]);
      expect(undoWindow.pending()).toBeNull();

      await finish(0, APPLIED);

      expect(runs.map((run) => run.command)).toStrictEqual([adding, setDayPlan(90, ['a', 'n'])]);
    });

    it.each<[string, (window: UndoWindow) => void, Command['_tag']]>([
      ['Done', (window) => window.complete(task('b'), DoneOrigin.Button), CommandTag.CompleteTask],
      ['Drop', (window) => window.drop(task('b')), CommandTag.DropTask],
      ['Triage', (window) => window.triage(inbox, triage, 'Normal'), CommandTag.TriageTask],
    ])('leaves a held plain %s its Undo window', async (_name, holdIt, tag) => {
      const { saver, undoWindow, runs } = await setup(withInbox);

      holdIt(undoWindow);
      saver.save(90, ['a']);
      await settle();

      expect(runs.map((run) => run.command._tag)).toEqual([CommandTag.SetDayPlan]);
      expect(undoWindow.pending()).not.toBeNull();

      await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);

      expect(runs.map((run) => run.command._tag)).toEqual([CommandTag.SetDayPlan, tag]);
    });
  });
});
