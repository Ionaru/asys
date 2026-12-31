// SPDX-License-Identifier: MPL-2.0

import { describe, expect, it } from 'vitest';
import { aLink, aState, aTask, AMS_SETTINGS } from '../../test/builders';
import { seedAreas } from '../area';
import type { DayPlan, Settings } from '../settings';
import { Importance, TaskStatus, type BlockerLink, type Task } from '../task';
import { currentDayPlan, dayPlanChoices } from './index';

const at = (iso: string) => Date.parse(iso);

// Wednesday 14 October 2026, 09:00 in Amsterdam.
const NOW = at('2026-10-14T07:00:00.000Z');

const TODAY = '2026-10-14';

const THIS_EVENING = { date: TODAY, time: '18:00' };

const TOMORROW = { date: '2026-10-15' };

const PASSED_DUE = { date: '2026-10-13', time: '17:00' };

const NEW_YORK: Settings = { ...AMS_SETTINGS, timeZone: 'America/New_York' };

const plainReason = {
  overdue: false,
  urgent: false,
  importance: Importance.Normal,
  latestStart: null,
};

const choices = (tasks: readonly Task[], links: readonly BlockerLink[] = []) =>
  dayPlanChoices(aState({ tasks, links }), NOW);

const ids = (list: readonly { readonly task: Task }[]) => list.map((entry) => entry.task.id);

describe('currentDayPlan', () => {
  const plan: DayPlan = { date: TODAY, minutes: 60, items: [{ taskId: 'a', loggedMinutes: 0 }] };
  const stored: Settings = { ...AMS_SETTINGS, dayPlan: plan };

  it.each([
    ['00:00 on its date', '2026-10-13T22:00:00.000Z'],
    ['09:00 on its date', '2026-10-14T07:00:00.000Z'],
    ['23:59 on its date', '2026-10-14T21:59:00.000Z'],
  ])('holds the stored plan at %s in Amsterdam', (_name, iso) => {
    expect(currentDayPlan(stored, at(iso))).toEqual(plan);
  });

  it.each([
    ['23:59 the day before', '2026-10-13T21:59:00.000Z'],
    ['00:00 the day after', '2026-10-14T22:00:00.000Z'],
  ])('is null at %s in Amsterdam', (_name, iso) => {
    expect(currentDayPlan(stored, at(iso))).toBeNull();
  });

  it('follows the time zone of the Settings', () => {
    const lateEvening = at('2026-10-14T22:00:00.000Z');
    expect(currentDayPlan({ ...NEW_YORK, dayPlan: plan }, lateEvening)).toEqual(plan);
    expect(currentDayPlan(stored, lateEvening)).toBeNull();
  });

  it('is null when no plan is stored', () => {
    expect(currentDayPlan(AMS_SETTINGS, NOW)).toBeNull();
  });
});

describe('dayPlanChoices', () => {
  it('mixes Waiting and Available Tasks of every Area in the order of the Picker', () => {
    const areas = seedAreas({ workId: 'work', personalId: 'personal' });
    const low = aTask({ id: 'low', areaId: 'work', importance: Importance.Low, createdAt: 1 });
    const waiting = aTask({
      id: 'waiting',
      areaId: 'work',
      availableFrom: THIS_EVENING,
      createdAt: 2,
    });
    // Personal is outside its Active hours on a Wednesday at 09:00.
    const high = aTask({ id: 'high', areaId: 'personal', importance: Importance.High });
    const late = aTask({
      id: 'late',
      areaId: 'work',
      importance: Importance.Low,
      due: PASSED_DUE,
      availableFrom: THIS_EVENING,
      createdAt: 4,
    });
    const result = dayPlanChoices(aState({ tasks: [low, waiting, high, late], areas }), NOW);
    expect(ids(result.plannable)).toEqual(['late', 'high', 'waiting', 'low']);
    expect(result.notPossible).toEqual([]);
  });

  it('gives a Task that is Available from later today its waiting text', () => {
    const evening = aTask({ id: 'evening', availableFrom: THIS_EVENING });
    expect(choices([evening])).toEqual({
      plannable: [
        { task: evening, reason: plainReason, waitingText: 'Available from today 18:00' },
      ],
      notPossible: [],
    });
  });

  it.each([
    ['no Available from', null],
    ['an Available from date of today', { date: TODAY }],
    ['an Available from earlier today', { date: TODAY, time: '08:00' }],
    ['an Available from in the past', { date: '2026-10-01' }],
  ])('gives a Task with %s no waiting text', (_name, availableFrom) => {
    const task = aTask({ id: 'a', availableFrom });
    expect(choices([task])).toEqual({
      plannable: [{ task, reason: plainReason, waitingText: null }],
      notPossible: [],
    });
  });

  it('puts a Task that is Available from tomorrow in notPossible with its text', () => {
    const later = aTask({ id: 'later', availableFrom: TOMORROW });
    expect(choices([later])).toEqual({
      plannable: [],
      notPossible: [{ task: later, reason: plainReason, text: 'Available from tomorrow' }],
    });
  });

  it('orders notPossible as the Picker does', () => {
    const low = aTask({
      id: 'low',
      importance: Importance.Low,
      availableFrom: TOMORROW,
      createdAt: 1,
    });
    const high = aTask({
      id: 'high',
      importance: Importance.High,
      availableFrom: TOMORROW,
      createdAt: 2,
    });
    const late = aTask({
      id: 'late',
      importance: Importance.Low,
      due: PASSED_DUE,
      availableFrom: TOMORROW,
      createdAt: 3,
    });
    expect(ids(choices([low, high, late]).notPossible)).toEqual(['late', 'high', 'low']);
  });

  it('decides what today is in the time zone of the Settings', () => {
    const task = aTask({ id: 'a', availableFrom: TOMORROW });
    const lateEvening = at('2026-10-14T22:00:00.000Z');
    const amsterdam = dayPlanChoices(aState({ tasks: [task] }), lateEvening);
    const newYork = dayPlanChoices(aState({ tasks: [task], settings: NEW_YORK }), lateEvening);
    expect(ids(amsterdam.plannable)).toEqual(['a']);
    expect(ids(newYork.plannable)).toEqual([]);
    expect(ids(newYork.notPossible)).toEqual(['a']);
  });

  it('lets a Task Blocked by a plannable Task be planned, with the text of the block', () => {
    const order = aTask({ id: 'order', title: 'Order card', createdAt: 1 });
    const send = aTask({ id: 'send', createdAt: 2 });
    const result = choices([send, order], [aLink('send', 'order')]);
    expect(result.plannable.map((entry) => [entry.task.id, entry.waitingText])).toEqual([
      ['order', null],
      ['send', 'Blocked by Order card'],
    ]);
    expect(result.notPossible).toEqual([]);
  });

  it('joins the two texts of a Task that is both later today and Blocked', () => {
    const order = aTask({ id: 'order', title: 'Order card', createdAt: 1 });
    const send = aTask({ id: 'send', availableFrom: THIS_EVENING, createdAt: 2 });
    const result = choices([send, order], [aLink('send', 'order')]);
    expect(result.plannable.find((entry) => entry.task.id === 'send')?.waitingText).toBe(
      'Available from today 18:00 · Blocked by Order card',
    );
  });

  it.each([
    ['still in the Inbox', { importance: null }],
    ['Delegated', { status: TaskStatus.Delegated }],
    ['Available from tomorrow', { availableFrom: TOMORROW }],
  ])('rules out a Task whose blocker is %s', (_name, overrides) => {
    const order = aTask({ id: 'order', title: 'Order card', ...overrides });
    const send = aTask({ id: 'send' });
    const result = choices([send, order], [aLink('send', 'order')]);
    expect(ids(result.plannable)).toEqual([]);
    expect(result.notPossible.find((entry) => entry.task.id === 'send')?.text).toBe(
      'Blocked by Order card',
    );
  });

  it('rules out a whole chain behind a Task that cannot be done today', () => {
    const a = aTask({ id: 'a', importance: null });
    const b = aTask({ id: 'b', createdAt: 1 });
    const c = aTask({ id: 'c', createdAt: 2 });
    const result = choices([a, b, c], [aLink('b', 'a'), aLink('c', 'b')]);
    expect(result.plannable).toEqual([]);
    expect(result.notPossible.map((entry) => [entry.task.id, entry.text])).toEqual([
      ['b', 'Blocked by Task a'],
      ['c', 'Blocked by Task b'],
    ]);
  });

  it.each([
    ['a Done Task', [aTask({ id: 'other', status: TaskStatus.Done })]],
    ['a Dropped Task', [aTask({ id: 'other', status: TaskStatus.Dropped })]],
    ['a Task that is not there', []],
  ])('is not blocked by a link to %s', (_name, others) => {
    const task = aTask({ id: 'a' });
    expect(choices([task, ...others], [aLink('a', 'other')])).toEqual({
      plannable: [{ task, reason: plainReason, waitingText: null }],
      notPossible: [],
    });
  });

  it('lists a Done, a Dropped, a Delegated and an Inbox Task in neither list', () => {
    const tasks = [
      aTask({ id: 'done', status: TaskStatus.Done }),
      aTask({ id: 'dropped', status: TaskStatus.Dropped }),
      aTask({ id: 'delegated', status: TaskStatus.Delegated }),
      aTask({ id: 'inbox', importance: null }),
    ];
    expect(choices(tasks)).toEqual({ plannable: [], notPossible: [] });
  });

  it('ends on a cycle of blockers, with each Task listed once', () => {
    const tasks = [aTask({ id: 'a' }), aTask({ id: 'b' })];
    const result = choices(tasks, [aLink('a', 'b'), aLink('b', 'a')]);
    expect([...ids(result.plannable), ...ids(result.notPossible)].sort()).toEqual(['a', 'b']);
  });
});
