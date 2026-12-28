// SPDX-License-Identifier: MPL-2.0

import { describe, expect, it } from 'vitest';
import { aLink, aState, aTask, AMS_SETTINGS } from '../../test/builders';
import { seedAreas } from '../area';
import { pick } from '../picker';
import { Importance, TaskStatus, type BlockerLink, type Task } from '../task';
import { dayPlanChoices, hasPlannableTask, pickNow } from './index';

// Wednesday 14 October 2026, 09:00 in Amsterdam: Work is in its Active hours, Personal is not.
const NOW = Date.parse('2026-10-14T07:00:00.000Z');

const SATURDAY = Date.parse('2026-10-17T07:00:00.000Z');

const TODAY = '2026-10-14';

const THIS_EVENING = { date: TODAY, time: '18:00' };

const TOMORROW = { date: '2026-10-15' };

const PASSED_DUE = { date: '2026-10-13', time: '17:00' };

const AREAS = seedAreas({ workId: 'work', personalId: 'personal' });

const BOTH = ['work', 'personal'];

const stateWith = (
  tasks: readonly Task[],
  planned: readonly string[] | null,
  links: readonly BlockerLink[] = [],
  date = TODAY,
) =>
  aState({
    tasks,
    links,
    areas: AREAS,
    settings: {
      ...AMS_SETTINGS,
      dayPlan:
        planned === null
          ? null
          : { date, minutes: 60, items: planned.map((taskId) => ({ taskId, loggedMinutes: 0 })) },
    },
  });

const ids = (list: readonly { readonly task: Task }[]) => list.map((entry) => entry.task.id);

describe('pickNow without a current Day plan', () => {
  const tasks = [
    aTask({ id: 'work', areaId: 'work', createdAt: 1 }),
    aTask({ id: 'home', areaId: 'personal', createdAt: 2 }),
    aTask({ id: 'evening', areaId: 'work', availableFrom: THIS_EVENING }),
    aTask({ id: 'none', areaId: null, createdAt: 3 }),
  ];

  it.each([
    ['no plan is stored', stateWith(tasks, null)],
    ['the stored plan is of another day', stateWith(tasks, ['home'], [], '2026-10-13')],
  ])('is what pick gives, with nothing outside, when %s', (_name, state) => {
    for (const current of [undefined, ['personal'], []]) {
      expect(pickNow(state, NOW, current)).toEqual({
        ...pick(tasks, [], AREAS, state.settings, NOW, current),
        outside: [],
      });
    }
  });
});

describe('pickNow with a Day plan', () => {
  const tasks = [
    aTask({ id: 'low', areaId: 'work', importance: Importance.Low, createdAt: 1 }),
    aTask({ id: 'later', areaId: 'work', availableFrom: THIS_EVENING, createdAt: 2 }),
    aTask({ id: 'home', areaId: 'personal', createdAt: 3 }),
    aTask({ id: 'high', areaId: 'work', importance: Importance.High, createdAt: 4 }),
    aTask({ id: 'none', areaId: null, createdAt: 5 }),
    aTask({ id: 'homeLater', areaId: 'personal', availableFrom: THIS_EVENING, createdAt: 6 }),
    aTask({ id: 'after', areaId: 'work', createdAt: 7 }),
    aTask({ id: 'finished', areaId: 'work', status: TaskStatus.Done }),
    aTask({ id: 'xHigh', areaId: 'personal', importance: Importance.High, createdAt: 8 }),
    aTask({ id: 'xLow', areaId: 'work', importance: Importance.Low, createdAt: 9 }),
    // Due tomorrow, so it hands its Latest start to `low`, which blocks it.
    aTask({ id: 'xDependent', areaId: 'work', due: { date: '2026-10-15', time: '12:00' } }),
    aTask({ id: 'xSoon', areaId: 'work', availableFrom: TOMORROW, createdAt: 11 }),
    aTask({
      id: 'xLate',
      areaId: 'personal',
      availableFrom: TOMORROW,
      due: PASSED_DUE,
      createdAt: 12,
    }),
    aTask({ id: 'xDone', status: TaskStatus.Done }),
    aTask({ id: 'xDropped', status: TaskStatus.Dropped }),
    aTask({ id: 'xDelegated', status: TaskStatus.Delegated }),
    aTask({ id: 'xInbox', importance: null }),
  ];

  const links = [aLink('after', 'low'), aLink('xDependent', 'low')];

  const planned = ['none', 'home', 'low', 'after', 'finished', 'high', 'later', 'homeLater'];

  const state = stateWith(tasks, planned, links);

  // What pick gives when every Area is current.
  const all = pick(tasks, links, AREAS, state.settings, NOW, BOTH);

  const rankedOfAll = (id: string) => all.ranked.find((entry) => entry.task.id === id);

  const waitingOfAll = (id: string) => all.waiting.find((entry) => entry.task.id === id);

  it('ranks the planned Available Tasks of the Current Area in plan order', () => {
    const result = pickNow(state, NOW);
    expect(ids(result.ranked)).toEqual(['none', 'low', 'high']);
    expect(result.ranked).toEqual(['none', 'low', 'high'].map(rankedOfAll));
  });

  it('lists the planned Tasks that are not Available in plan order', () => {
    const result = pickNow(state, NOW);
    expect(ids(result.waiting)).toEqual(['after', 'later']);
    expect(result.waiting).toEqual(['after', 'later'].map(waitingOfAll));
  });

  it('counts only planned Available Tasks in the other Areas', () => {
    expect(pickNow(state, NOW).otherAreas).toEqual([{ areaId: 'personal', count: 1, overdue: 0 }]);
  });

  it('lists the other Open, triaged Tasks of every Area, the Available ones first', () => {
    const { outside } = pickNow(state, NOW);
    expect(ids(outside)).toEqual(['xHigh', 'xLow', 'xLate', 'xDependent', 'xSoon']);
    expect(outside.slice(0, 2)).toEqual(['xHigh', 'xLow'].map(rankedOfAll));
    expect(outside.slice(2).map((entry) => entry.reasonText)).toEqual(
      ['xLate', 'xDependent', 'xSoon'].map((id) => waitingOfAll(id)?.reasonText),
    );
    expect(outside.slice(2).map((entry) => entry.reason.overdue)).toEqual([true, false, false]);
  });

  it('follows a given Current Area', () => {
    const result = pickNow(state, NOW, ['personal']);
    expect(ids(result.ranked)).toEqual(['none', 'home']);
    expect(ids(result.waiting)).toEqual(['homeLater']);
    expect(result.otherAreas).toEqual([{ areaId: 'work', count: 2, overdue: 0 }]);
    expect(result.outside).toEqual(pickNow(state, NOW).outside);
  });

  it('keeps a Task without an Area when no Area is current', () => {
    const result = pickNow(state, NOW, []);
    expect(ids(result.ranked)).toEqual(['none']);
    expect(result.waiting).toEqual([]);
    expect(result.otherAreas).toEqual([
      { areaId: 'personal', count: 1, overdue: 0 },
      { areaId: 'work', count: 2, overdue: 0 },
    ]);
  });

  it('takes the Current Area from the Active hours when none is given', () => {
    const items = [aTask({ id: 'w', areaId: 'work' }), aTask({ id: 'p', areaId: 'personal' })];
    const saturday = stateWith(items, ['w', 'p'], [], '2026-10-17');
    const result = pickNow(saturday, SATURDAY);
    expect(ids(result.ranked)).toEqual(['p']);
    expect(result.otherAreas).toEqual([{ areaId: 'work', count: 1, overdue: 0 }]);
  });

  it('counts the planned Overdue Tasks of another Area, and no others', () => {
    const items = [
      aTask({ id: 'late', areaId: 'personal', due: PASSED_DUE }),
      aTask({ id: 'fine', areaId: 'personal' }),
      aTask({ id: 'unplanned', areaId: 'personal', due: PASSED_DUE }),
    ];
    expect(pickNow(stateWith(items, ['late', 'fine']), NOW).otherAreas).toEqual([
      { areaId: 'personal', count: 2, overdue: 1 },
    ]);
  });

  it('shows a planned Task moved to tomorrow only outside the plan', () => {
    const items = [aTask({ id: 'a' }), aTask({ id: 'moved', availableFrom: TOMORROW })];
    const result = pickNow(stateWith(items, ['moved', 'a']), NOW);
    expect(ids(result.ranked)).toEqual(['a']);
    expect(result.waiting).toEqual([]);
    expect(ids(result.outside)).toEqual(['moved']);
  });

  it.each([
    ['Dropped', { status: TaskStatus.Dropped }],
    ['sent back to the Inbox', { importance: null }],
  ])('shows a planned Task that is %s nowhere', (_name, overrides) => {
    const items = [aTask({ id: 'a' }), aTask({ id: 'x', ...overrides })];
    const result = pickNow(stateWith(items, ['x', 'a']), NOW);
    expect(ids(result.ranked)).toEqual(['a']);
    expect(result.waiting).toEqual([]);
    expect(result.outside).toEqual([]);
  });

  it('ranks a blocker that came after planning, and holds the Task it blocks', () => {
    const items = [aTask({ id: 'a' }), aTask({ id: 'new' })];
    const result = pickNow(stateWith(items, ['a'], [aLink('a', 'new')]), NOW);
    expect(ids(result.ranked)).toEqual(['new']);
    expect(ids(result.waiting)).toEqual(['a']);
    expect(result.outside).toEqual([]);
  });

  it('shows a Done Task nowhere, and ranks the Task it blocked', () => {
    const items = [aTask({ id: 'a' }), aTask({ id: 'done', status: TaskStatus.Done })];
    const result = pickNow(stateWith(items, ['done', 'a'], [aLink('a', 'done')]), NOW);
    expect(ids(result.ranked)).toEqual(['a']);
    expect(result.waiting).toEqual([]);
    expect(result.outside).toEqual([]);
  });

  it('lists every Open, triaged Task outside a plan without Tasks', () => {
    const items = [
      aTask({ id: 'a', areaId: 'personal' }),
      aTask({ id: 'later', availableFrom: TOMORROW }),
    ];
    const result = pickNow(stateWith(items, []), NOW);
    expect(result.ranked).toEqual([]);
    expect(result.waiting).toEqual([]);
    expect(result.otherAreas).toEqual([]);
    expect(ids(result.outside)).toEqual(['a', 'later']);
  });
});

describe('hasPlannableTask', () => {
  it.each([
    ['there is no Task', []],
    ['the only Task is Available', [aTask({ id: 'a' })]],
    ['the only Task is Available this evening', [aTask({ id: 'a', availableFrom: THIS_EVENING })]],
    ['the only Task is Available tomorrow', [aTask({ id: 'a', availableFrom: TOMORROW })]],
    ['the only Task is in the Inbox', [aTask({ id: 'a', importance: null })]],
    ['the only Task is Done', [aTask({ id: 'a', status: TaskStatus.Done })]],
  ])('says whether dayPlanChoices has a Task to pick when %s', (_name, tasks) => {
    const state = stateWith(tasks, null);

    expect(hasPlannableTask(state, NOW)).toBe(dayPlanChoices(state, NOW).plannable.length > 0);
  });
});
