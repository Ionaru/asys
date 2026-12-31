// SPDX-License-Identifier: MPL-2.0

import { describe, expect, it } from 'vitest';
import { aLink, anArea, aState, aTask, AMS_SETTINGS } from '../../test/builders';
import type { Area } from '../area';
import type { DayPlanItem } from '../settings';
import { TaskStatus, type BlockerLink, type Task } from '../task';
import {
  currentPlannedTasks,
  dayFinishedBy,
  DayFinishTag,
  dayPlanTallyText,
  dayPlanTotalText,
  plannedTasks,
  summariseDayPlan,
  type PlannedTask,
} from './index';

// Wednesday 14 October 2026, 09:00 in Amsterdam.
const NOW = Date.parse('2026-10-14T07:00:00.000Z');

const TODAY = '2026-10-14';

const YESTERDAY = '2026-10-13';

const TOMORROW = { date: '2026-10-15' };

const item = (taskId: string, loggedMinutes = 0): DayPlanItem => ({ taskId, loggedMinutes });

const stateWith = (
  tasks: readonly Task[],
  items: readonly DayPlanItem[],
  {
    date = TODAY,
    links = [],
    areas = [],
  }: {
    readonly date?: string;
    readonly links?: readonly BlockerLink[];
    readonly areas?: readonly Area[];
  } = {},
) =>
  aState({
    tasks,
    links,
    areas,
    settings: { ...AMS_SETTINGS, dayPlan: { date, minutes: 60, items } },
  });

const done = (id: string, overrides: Partial<Task> = {}) =>
  aTask({ id, status: TaskStatus.Done, closedAt: NOW, ...overrides });

describe('plannedTasks', () => {
  it('adds the progress logged since planning to the Estimate', () => {
    const task = aTask({ id: 'a', estimateMinutes: 20 });
    const state = stateWith([task], [item('a', 40)]);
    expect(plannedTasks(state, NOW, ['a'])).toEqual([{ task, minutes: 60, done: false }]);
  });

  it('counts the Estimate alone for a Task that is not in the plan', () => {
    const task = aTask({ id: 'a', estimateMinutes: 20 });
    const state = stateWith([task], [item('other', 40)]);
    expect(plannedTasks(state, NOW, ['a'])).toEqual([{ task, minutes: 20, done: false }]);
  });

  it('ignores what was logged in the plan of another day', () => {
    const task = aTask({ id: 'a', estimateMinutes: 20 });
    const state = stateWith([task], [item('a', 40)], { date: YESTERDAY });
    expect(plannedTasks(state, NOW, ['a'])).toEqual([{ task, minutes: 20, done: false }]);
  });

  it('counts a missing Estimate as 0 minutes', () => {
    // A Done Task, because an Open one without an Estimate is in the Inbox.
    const task = done('a', { estimateMinutes: null });
    const state = stateWith([task], [item('a', 15)]);
    expect(plannedTasks(state, NOW, ['a'])).toEqual([{ task, minutes: 15, done: true }]);
  });

  it('marks a Done Task as done', () => {
    const task = done('a', { estimateMinutes: 20 });
    const state = stateWith([task], [item('a')]);
    expect(plannedTasks(state, NOW, ['a'])).toEqual([{ task, minutes: 20, done: true }]);
  });

  it('inserts the missing blockers and drops the unknown ids', () => {
    const blocker = aTask({ id: 'blocker', estimateMinutes: 40 });
    const task = aTask({ id: 'task', estimateMinutes: 30 });
    const state = stateWith([task, blocker], [], { links: [aLink('task', 'blocker')] });
    expect(plannedTasks(state, NOW, ['task', 'gone'])).toEqual([
      { task: blocker, minutes: 40, done: false },
      { task, minutes: 30, done: false },
    ]);
  });
});

describe('currentPlannedTasks', () => {
  it('is empty when no plan is stored', () => {
    expect(currentPlannedTasks(aState({ tasks: [aTask({ id: 'a' })] }), NOW)).toEqual([]);
  });

  it('is empty when the stored plan is of another day', () => {
    const state = stateWith([aTask({ id: 'a' })], [item('a')], { date: YESTERDAY });
    expect(currentPlannedTasks(state, NOW)).toEqual([]);
  });

  it('gives the items of the plan in their order, the Done ones included', () => {
    const open = aTask({ id: 'open', estimateMinutes: 20 });
    const closed = done('closed', { estimateMinutes: 15 });
    const state = stateWith([closed, open], [item('open', 40), item('closed')]);
    expect(currentPlannedTasks(state, NOW)).toEqual([
      { task: open, minutes: 60, done: false },
      { task: closed, minutes: 15, done: true },
    ]);
  });

  it.each([
    ['is Dropped', { status: TaskStatus.Dropped }],
    ['is moved to tomorrow', { availableFrom: TOMORROW }],
    ['is sent back to the Inbox', { importance: null }],
  ])('leaves out a planned Task that %s', (_name, overrides) => {
    const tasks = [aTask({ id: 'a' }), aTask({ id: 'x', ...overrides })];
    const state = stateWith(tasks, [item('x'), item('a')]);
    expect(currentPlannedTasks(state, NOW).map((entry) => entry.task.id)).toEqual(['a']);
  });

  it('adds a blocker that came after planning before the Task it blocks', () => {
    const tasks = [aTask({ id: 'a' }), aTask({ id: 'b' }), aTask({ id: 'new' })];
    const state = stateWith(tasks, [item('a'), item('b')], { links: [aLink('b', 'new')] });
    expect(currentPlannedTasks(state, NOW).map((entry) => entry.task.id)).toEqual([
      'a',
      'new',
      'b',
    ]);
  });
});

describe('summariseDayPlan', () => {
  const entry = (
    id: string,
    areaId: string | null,
    minutes: number,
    isDone: boolean,
  ): PlannedTask => ({
    task: aTask({ id, areaId, status: isDone ? TaskStatus.Done : TaskStatus.Open }),
    minutes,
    done: isDone,
  });

  it('counts all and the Done ones, with a total per Area and no Area last', () => {
    const areas = [anArea({ id: 'w', name: 'Work' }), anArea({ id: 'p', name: 'Personal' })];
    const planned = [
      entry('1', null, 5, true),
      entry('2', 'w', 40, true),
      entry('3', 'p', 15, true),
      entry('4', 'gone', 10, false),
      entry('5', 'w', 20, false),
    ];
    expect(summariseDayPlan(planned, areas)).toEqual({
      count: 5,
      minutes: 90,
      doneCount: 3,
      areas: [
        { areaId: 'p', count: 1, minutes: 15, finished: true },
        { areaId: 'w', count: 2, minutes: 60, finished: false },
        { areaId: null, count: 2, minutes: 15, finished: false },
      ],
      finished: false,
    });
  });

  it('orders the Areas by name, then by id, in code units', () => {
    const areas = [
      anArea({ id: '1', name: 'b' }),
      anArea({ id: '3', name: 'C' }),
      anArea({ id: '2', name: 'C' }),
    ];
    const planned = [
      entry('x', '1', 10, false),
      entry('y', '3', 10, false),
      entry('z', '2', 10, false),
    ];
    expect(summariseDayPlan(planned, areas).areas.map((area) => area.areaId)).toEqual([
      '2',
      '3',
      '1',
    ]);
  });

  it('is finished when every Task is Done', () => {
    const planned = [entry('1', null, 10, true), entry('2', null, 20, true)];
    expect(summariseDayPlan(planned, []).finished).toBe(true);
  });

  it('is not finished without a Task', () => {
    expect(summariseDayPlan([], [])).toEqual({
      count: 0,
      minutes: 0,
      doneCount: 0,
      areas: [],
      finished: false,
    });
  });
});

describe('dayFinishedBy', () => {
  const areas = [anArea({ id: 'work' }), anArea({ id: 'home' })];

  it('is null for a Task that is not Done', () => {
    const tasks = [aTask({ id: 'a', areaId: 'work' }), done('b', { areaId: 'work' })];
    const state = stateWith(tasks, [item('a'), item('b')], { areas });
    expect(dayFinishedBy(state, NOW, 'a')).toBeNull();
  });

  it('is null for a Done Task that is not in the plan', () => {
    const tasks = [done('planned', { areaId: 'work' }), done('other', { areaId: 'work' })];
    const state = stateWith(tasks, [item('planned')], { areas });
    expect(dayFinishedBy(state, NOW, 'other')).toBeNull();
  });

  it('is null when the plan is of another day', () => {
    const state = stateWith([done('a', { areaId: 'work' })], [item('a')], {
      areas,
      date: YESTERDAY,
    });
    expect(dayFinishedBy(state, NOW, 'a')).toBeNull();
  });

  it('finishes the day with the count and minutes of the whole plan', () => {
    const tasks = [
      done('a', { areaId: 'work', estimateMinutes: 20 }),
      done('b', { areaId: 'work', estimateMinutes: 15 }),
    ];
    const state = stateWith(tasks, [item('a', 40), item('b')], { areas });
    expect(dayFinishedBy(state, NOW, 'b')).toEqual({
      _tag: DayFinishTag.Day,
      count: 2,
      minutes: 75,
    });
  });

  it('finishes an Area with its count and minutes while the day goes on', () => {
    const tasks = [
      done('a', { areaId: 'work', estimateMinutes: 20 }),
      done('b', { areaId: 'work', estimateMinutes: 15 }),
      aTask({ id: 'c', areaId: 'home', estimateMinutes: 45 }),
      aTask({ id: 'unplanned', areaId: 'work' }),
    ];
    const state = stateWith(tasks, [item('a', 40), item('b'), item('c')], { areas });
    expect(dayFinishedBy(state, NOW, 'a')).toEqual({
      _tag: DayFinishTag.Area,
      areaId: 'work',
      count: 2,
      minutes: 75,
    });
  });

  it('is null while the Area has a planned Task that is not Done', () => {
    const tasks = [
      done('a', { areaId: 'work' }),
      aTask({ id: 'b', areaId: 'work' }),
      done('c', { areaId: 'home' }),
    ];
    const state = stateWith(tasks, [item('a'), item('b'), item('c')], { areas });
    expect(dayFinishedBy(state, NOW, 'a')).toBeNull();
  });

  it.each([
    ['no Area', null],
    ['an Area that is not known', 'gone'],
  ])('finishes no Area for a Task with %s', (_name, areaId) => {
    const tasks = [done('a', { areaId }), aTask({ id: 'b', areaId: 'work' })];
    const state = stateWith(tasks, [item('a'), item('b')], { areas });
    expect(dayFinishedBy(state, NOW, 'a')).toBeNull();
  });

  it('does not wait for a planned Task that was Dropped', () => {
    const tasks = [
      done('a', { estimateMinutes: 20 }),
      aTask({ id: 'x', status: TaskStatus.Dropped }),
    ];
    const state = stateWith(tasks, [item('a'), item('x')]);
    expect(dayFinishedBy(state, NOW, 'a')).toEqual({
      _tag: DayFinishTag.Day,
      count: 1,
      minutes: 20,
    });
  });
});

describe('dayPlanTotalText', () => {
  it.each([
    [55, 60, '55 min of 1 h'],
    [60, 60, '1 h of 1 h'],
    [70, 60, '1 h 10 of 1 h, 10 min over'],
    [0, 60, '0 min of 1 h'],
  ])('writes %i of %i minutes as %s', (total, minutes, text) => {
    expect(dayPlanTotalText(total, minutes)).toBe(text);
  });
});

describe('dayPlanTallyText', () => {
  it.each([
    [1, 15, '1 Task, 15 min'],
    [4, 95, '4 Tasks, 1 h 35'],
  ])('writes %i Tasks of %i minutes as %s', (count, minutes, text) => {
    expect(dayPlanTallyText(count, minutes)).toBe(text);
  });
});
