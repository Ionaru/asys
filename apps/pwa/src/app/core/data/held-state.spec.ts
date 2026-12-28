// SPDX-License-Identifier: EUPL-1.2
import {
  CommandTag,
  Importance,
  inboxCount,
  isBlocked,
  TaskKind,
  TaskStatus,
  type BlockerLink,
  type CompleteTask,
  type DayPlan,
  type DomainState,
  type DropTask,
  type Instant,
  type SetDayPlan,
  type Task,
  type TriageTask,
} from '@asys/domain';

import { applyHolds, isStillHeld, type Hold } from './held-state';

const AT = Date.UTC(2026, 9, 3, 10, 0, 0) as Instant;

const task = (overrides: Partial<Task> & Pick<Task, 'id' | 'title'>): Task => ({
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

const domainState = (tasks: readonly Task[], extra: Partial<DomainState> = {}): DomainState => ({
  tasks,
  links: [],
  areas: [],
  reviewItems: [],
  settings: { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan: null },
  ...extra,
});

const complete = (taskId: string): CompleteTask => ({ _tag: CommandTag.CompleteTask, taskId });

const holdOf = (taskId: string, key = `hold-${taskId}`): Hold => ({
  key,
  command: complete(taskId),
  at: AT,
});

const triage = (taskId: string, overrides: Partial<TriageTask> = {}): TriageTask => ({
  _tag: CommandTag.TriageTask,
  taskId,
  importance: Importance.Normal,
  estimateMinutes: 15,
  expect: { status: TaskStatus.Open },
  ...overrides,
});

const drop = (taskId: string): DropTask => ({
  _tag: CommandTag.DropTask,
  taskId,
  expect: { status: TaskStatus.Open },
});

const triageHold = (taskId: string, key = `triage-${taskId}`): Hold => ({
  key,
  command: triage(taskId),
  at: AT,
});

const dropHold = (taskId: string, key = `drop-${taskId}`): Hold => ({
  key,
  command: drop(taskId),
  at: AT,
});

const taskOf = (state: DomainState, id: string): Task | undefined =>
  state.tasks.find((t) => t.id === id);

const idsOf = (state: DomainState): readonly string[] => state.tasks.map((t) => t.id);

describe('applyHolds', () => {
  it('removes a held Open Task', () => {
    const synced = domainState([task({ id: 'A', title: 'A' }), task({ id: 'B', title: 'B' })]);

    const result = applyHolds(synced, [holdOf('A')]);

    expect(idsOf(result)).toEqual(['B']);
  });

  it('returns synced itself when there are no holds', () => {
    const synced = domainState([task({ id: 'A', title: 'A' })]);

    expect(applyHolds(synced, [])).toBe(synced);
  });

  it('returns synced itself when the held Task is missing', () => {
    const synced = domainState([task({ id: 'B', title: 'B' })]);

    expect(applyHolds(synced, [holdOf('A')])).toBe(synced);
  });

  it('returns synced itself when the held Task is already Done, and it is no longer held', () => {
    const synced = domainState([
      task({ id: 'A', title: 'A', status: TaskStatus.Done, closedAt: AT }),
    ]);
    const hold = holdOf('A');

    expect(applyHolds(synced, [hold])).toBe(synced);
    expect(isStillHeld(synced, hold)).toBe(false);
  });

  it('applies several holds in order', () => {
    const synced = domainState([
      task({ id: 'A', title: 'A' }),
      task({ id: 'B', title: 'B' }),
      task({ id: 'C', title: 'C' }),
    ]);

    const result = applyHolds(synced, [holdOf('A'), holdOf('B')]);

    expect(idsOf(result)).toEqual(['C']);
  });

  it('skips a hold that does not apply and still applies the others', () => {
    const synced = domainState([task({ id: 'A', title: 'A' }), task({ id: 'B', title: 'B' })]);

    const result = applyHolds(synced, [holdOf('missing'), holdOf('A')]);

    expect(idsOf(result)).toEqual(['B']);
  });

  it('drops the Inbox count by 1 when an Inbox Task is held', () => {
    const synced = domainState([
      task({ id: 'A', title: 'A', importance: null }),
      task({ id: 'B', title: 'B', importance: null }),
    ]);

    const result = applyHolds(synced, [holdOf('A')]);

    expect(inboxCount(synced)).toBe(2);
    expect(inboxCount(result)).toBe(1);
  });

  it('keeps the link of a Task that waits for the held Task, and unblocks that Task', () => {
    const a = task({ id: 'A', title: 'A' });
    const c = task({ id: 'C', title: 'C' });
    const link: BlockerLink = { id: 'l1', taskId: 'C', blockerId: 'A' };
    const synced = domainState([a, c], { links: [link] });
    expect(isBlocked(c, synced.tasks, synced.links)).toBe(true);

    const result = applyHolds(synced, [holdOf('A')]);

    expect(idsOf(result)).toEqual(['C']);
    expect(result.links).toEqual([link]);
    expect(isBlocked(c, result.tasks, result.links)).toBe(false);
  });
});

describe('isStillHeld', () => {
  it('is true while the Task is Open', () => {
    const synced = domainState([task({ id: 'A', title: 'A' })]);

    expect(isStillHeld(synced, holdOf('A'))).toBe(true);
  });

  it('is false when the Task is missing', () => {
    expect(isStillHeld(domainState([]), holdOf('A'))).toBe(false);
  });
});

describe('applyHolds with a Triage hold', () => {
  it('sets the Importance and the Estimate on a Task in the Inbox, so the Inbox count drops', () => {
    const synced = domainState([
      task({ id: 'A', title: 'A', importance: null, estimateMinutes: null }),
      task({ id: 'B', title: 'B', importance: null }),
    ]);

    const result = applyHolds(synced, [triageHold('A')]);

    expect(taskOf(result, 'A')).toMatchObject({
      importance: Importance.Normal,
      estimateMinutes: 15,
    });
    expect(inboxCount(synced)).toBe(2);
    expect(inboxCount(result)).toBe(1);
  });

  it('skips the hold when the Task is no longer in the Inbox, so it keeps what was set elsewhere', () => {
    const synced = domainState([
      task({ id: 'A', title: 'A', importance: Importance.Low, estimateMinutes: 60 }),
    ]);

    const result = applyHolds(synced, [triageHold('A')]);

    expect(result).toBe(synced);
    expect(taskOf(result, 'A')).toMatchObject({ importance: Importance.Low, estimateMinutes: 60 });
  });

  it('skips the hold when the Task is missing or not Open, and returns synced itself', () => {
    const closed = domainState([
      task({ id: 'A', title: 'A', importance: null, status: TaskStatus.Done, closedAt: AT }),
    ]);

    expect(applyHolds(closed, [triageHold('A'), triageHold('missing')])).toBe(closed);
  });

  it('applies a Triage hold after a Drop hold of another Task, in order', () => {
    const synced = domainState([
      task({ id: 'A', title: 'A', importance: null }),
      task({ id: 'B', title: 'B', importance: null }),
    ]);

    const result = applyHolds(synced, [dropHold('A'), triageHold('B')]);

    expect(idsOf(result)).toEqual(['B']);
    expect(taskOf(result, 'B')).toMatchObject({ importance: Importance.Normal });
    expect(inboxCount(result)).toBe(0);
  });
});

describe('applyHolds with a Drop hold', () => {
  it('removes a held Open Task', () => {
    const synced = domainState([
      task({ id: 'A', title: 'A', importance: null }),
      task({ id: 'B', title: 'B' }),
    ]);

    const result = applyHolds(synced, [dropHold('A')]);

    expect(idsOf(result)).toEqual(['B']);
    expect(inboxCount(result)).toBe(0);
  });

  it('returns synced itself when the Task is missing or already Dropped', () => {
    const dropped = domainState([
      task({ id: 'A', title: 'A', status: TaskStatus.Dropped, closedAt: AT }),
    ]);

    expect(applyHolds(dropped, [dropHold('A'), dropHold('missing')])).toBe(dropped);
  });
});

describe('isStillHeld with a Triage or Drop hold', () => {
  it('is true for a Triage while the synced Task is in the Inbox', () => {
    const synced = domainState([task({ id: 'A', title: 'A', importance: null })]);

    expect(isStillHeld(synced, triageHold('A'))).toBe(true);
  });

  it('is false for a Triage when the synced Task is missing, closed or already triaged', () => {
    expect(isStillHeld(domainState([]), triageHold('A'))).toBe(false);
    expect(
      isStillHeld(
        domainState([
          task({ id: 'A', title: 'A', importance: null, status: TaskStatus.Done, closedAt: AT }),
        ]),
        triageHold('A'),
      ),
    ).toBe(false);
    expect(isStillHeld(domainState([task({ id: 'A', title: 'A' })]), triageHold('A'))).toBe(false);
  });

  it('is true for a Triage that expects the synced version, and false once the Task has another one', () => {
    const synced = domainState([task({ id: 'A', title: 'A', importance: null, version: 2 })]);
    const expecting = (version: number): Hold => ({
      ...triageHold('A'),
      command: triage('A', { expect: { status: TaskStatus.Open, version } }),
    });

    expect(isStillHeld(synced, expecting(2))).toBe(true);
    expect(isStillHeld(synced, expecting(1))).toBe(false);
  });

  it('applies a Triage that expects the synced version, and leaves the state synced itself for another version', () => {
    const synced = domainState([task({ id: 'A', title: 'A', importance: null, version: 3 })]);
    const expecting = (version: number): Hold => ({
      ...triageHold('A'),
      command: triage('A', { expect: { status: TaskStatus.Open, version } }),
    });

    expect(inboxCount(applyHolds(synced, [expecting(3)]))).toBe(0);
    expect(applyHolds(synced, [expecting(2)])).toBe(synced);
  });

  it('applies and keeps a Triage without an expected version at any version while its Task is in the Inbox', () => {
    const synced = domainState([task({ id: 'A', title: 'A', importance: null, version: 7 })]);

    expect(isStillHeld(synced, triageHold('A'))).toBe(true);
    expect(inboxCount(applyHolds(synced, [triageHold('A')]))).toBe(0);
  });

  it('prunes a Triage, with or without an expected version, once its Task has left the Inbox', () => {
    const synced = domainState([task({ id: 'A', title: 'A', version: 2 })]);
    const expecting: Hold = {
      ...triageHold('A'),
      command: triage('A', { expect: { status: TaskStatus.Open, version: 2 } }),
    };

    expect(isStillHeld(synced, expecting)).toBe(false);
    expect(isStillHeld(synced, triageHold('A'))).toBe(false);
  });

  it('is true for a Drop while the synced Task is Open, false once it is closed or missing', () => {
    expect(isStillHeld(domainState([task({ id: 'A', title: 'A' })]), dropHold('A'))).toBe(true);
    expect(
      isStillHeld(
        domainState([task({ id: 'A', title: 'A', status: TaskStatus.Dropped, closedAt: AT })]),
        dropHold('A'),
      ),
    ).toBe(false);
    expect(isStillHeld(domainState([]), dropHold('A'))).toBe(false);
  });
});

/** The date of AT in Amsterdam. */
const TODAY = '2026-10-03';

const planOf = (minutes: number, taskIds: readonly string[]): DayPlan => ({
  date: TODAY,
  minutes,
  items: taskIds.map((taskId) => ({ taskId, loggedMinutes: 0 })),
});

const withPlan = (tasks: readonly Task[], dayPlan: DayPlan | null): DomainState =>
  domainState(tasks, {
    settings: { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan },
  });

const setDayPlan = (minutes: number, taskIds: readonly string[]): SetDayPlan => ({
  _tag: CommandTag.SetDayPlan,
  date: TODAY,
  minutes,
  taskIds,
});

const planHold = (minutes: number, taskIds: readonly string[]): Hold => ({
  key: 'plan',
  command: setDayPlan(minutes, taskIds),
  at: AT,
});

describe('a SetDayPlan hold', () => {
  const tasks = [task({ id: 'A', title: 'A' }), task({ id: 'B', title: 'B' })];

  it('shows the plan at once', () => {
    const result = applyHolds(withPlan(tasks, null), [planHold(60, ['B', 'A'])]);

    expect(result.settings.dayPlan).toEqual(planOf(60, ['B', 'A']));
  });

  it.each<[string, DayPlan | null]>([
    ['no plan', null],
    ['another time', planOf(90, ['B', 'A'])],
    ['another order', planOf(60, ['A', 'B'])],
    ['other Tasks', planOf(60, ['B'])],
  ])('is still held while the synced state holds %s', (_name, stored) => {
    expect(isStillHeld(withPlan(tasks, stored), planHold(60, ['B', 'A']))).toBe(true);
  });

  it('is no longer held once the synced state holds an equal plan, and changes nothing', () => {
    const synced = withPlan(tasks, planOf(60, ['B', 'A']));
    const hold = planHold(60, ['B', 'A']);

    expect(isStillHeld(synced, hold)).toBe(false);
    expect(applyHolds(synced, [hold])).toEqual(synced);
  });
});

describe('holds on a Task of the Day plan', () => {
  it('leaves a held Done in the state as Done', () => {
    const synced = withPlan(
      [task({ id: 'A', title: 'A' }), task({ id: 'B', title: 'B' })],
      planOf(60, ['A', 'B']),
    );

    const result = applyHolds(synced, [holdOf('A')]);

    expect(idsOf(result)).toEqual(['A', 'B']);
    expect(taskOf(result, 'A')?.status).toBe(TaskStatus.Done);
    expect(taskOf(result, 'B')?.status).toBe(TaskStatus.Open);
  });

  it('reads a time zone this device does not know as UTC, and keeps the stored one', () => {
    const synced = withPlan([task({ id: 'A', title: 'A' })], planOf(60, ['A']));
    const unknown = { ...synced, settings: { ...synced.settings, timeZone: 'Mars/Olympus' } };

    const done = applyHolds(unknown, [holdOf('A')]);
    const planned = applyHolds(unknown, [planHold(90, ['A'])]);

    expect(taskOf(done, 'A')?.status).toBe(TaskStatus.Done);
    expect(planned.settings).toEqual({ ...unknown.settings, dayPlan: planOf(90, ['A']) });
  });

  it('puts the Task of a held Triage that adds to the Day plan last in it', () => {
    const synced = withPlan(
      [task({ id: 'A', title: 'A', importance: null }), task({ id: 'B', title: 'B' })],
      planOf(60, ['B']),
    );
    const hold: Hold = { ...triageHold('A'), command: triage('A', { addToDayPlan: TODAY }) };

    const result = applyHolds(synced, [hold]);

    expect(result.settings.dayPlan).toEqual(planOf(60, ['B', 'A']));
    expect(inboxCount(result)).toBe(0);
  });
});
