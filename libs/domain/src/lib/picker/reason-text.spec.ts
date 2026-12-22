// SPDX-License-Identifier: MPL-2.0

import { describe, expect, it } from 'vitest';
import { aTask } from '../../test/builders';
import { Importance, type Task } from '../task';
import { Quadrant } from '../task/priority';
import type { Reason } from './picker';
import { reasonFact, reasonText } from './reason-text';

const AMS = 'Europe/Amsterdam';

const at = (iso: string) => Date.parse(iso);

// Local Sunday 2026-10-04 10:00 in Amsterdam.
const NOW = at('2026-10-04T08:00:00.000Z');

const reasonOf = (overrides: Partial<Reason> = {}): Reason => {
  return {
    overdue: false,
    quadrant: Quadrant.Plan,
    urgent: false,
    importance: Importance.Normal,
    latestStart: null,
    ...overrides,
  };
};

describe('reasonText of an overdue Task', () => {
  it('says Due with the day and time, then important', () => {
    const task = aTask({
      id: 't',
      importance: Importance.Normal,
      due: { date: '2026-10-03', time: '17:00' },
    });
    expect(reasonText(task, reasonOf({ overdue: true }), NOW, AMS)).toBe(
      'Due yesterday 17:00 · important',
    );
  });

  it('says Due with the day only for a date-only due', () => {
    const task = aTask({ id: 't', importance: Importance.Low, due: { date: '2026-10-03' } });
    expect(reasonText(task, reasonOf({ overdue: true }), NOW, AMS)).toBe('Due yesterday');
  });

  it('says Due with the weekday and date for an older due', () => {
    const task = aTask({
      id: 't',
      importance: Importance.Low,
      due: { date: '2026-10-01', time: '08:00' },
    });
    expect(reasonText(task, reasonOf({ overdue: true }), NOW, AMS)).toBe('Due Thu 1 Oct 08:00');
  });

  it('prefers Due over the latest start', () => {
    const task = aTask({
      id: 't',
      importance: Importance.Low,
      due: { date: '2026-10-03', time: '17:00' },
    });
    const reason = reasonOf({ overdue: true, latestStart: at('2026-10-04T12:30:00.000Z') });
    expect(reasonText(task, reason, NOW, AMS)).toBe('Due yesterday 17:00');
  });

  it('falls back to the latest start when the Task has no due', () => {
    const task = aTask({ id: 't', importance: Importance.Low, due: null });
    const reason = reasonOf({ overdue: true, latestStart: at('2026-10-04T12:30:00.000Z') });
    expect(reasonText(task, reason, NOW, AMS)).toBe('Latest start 14:30');
  });
});

describe('reasonText of a Task that is not overdue', () => {
  it('says Latest start with the clock time for today', () => {
    const task = aTask({ id: 't', importance: Importance.Low });
    const reason = reasonOf({ latestStart: at('2026-10-04T12:30:00.000Z') });
    expect(reasonText(task, reason, NOW, AMS)).toBe('Latest start 14:30');
  });

  it('says Latest start with the weekday and date for a later day, then important', () => {
    const task = aTask({ id: 't', importance: Importance.Normal });
    const reason = reasonOf({ latestStart: at('2026-10-10T12:30:00.000Z') });
    expect(reasonText(task, reason, NOW, AMS)).toBe('Latest start Sat 10 Oct 14:30 · important');
  });

  it('says Latest start yesterday for a latest start in the past', () => {
    const task = aTask({ id: 't', importance: Importance.Low });
    const reason = reasonOf({ latestStart: at('2026-10-03T12:00:00.000Z') });
    expect(reasonText(task, reason, NOW, AMS)).toBe('Latest start yesterday 14:00');
  });

  it('says No Due without a latest start, then important', () => {
    const task = aTask({ id: 't', importance: Importance.Normal });
    expect(reasonText(task, reasonOf(), NOW, AMS)).toBe('No Due · important');
  });

  it('says only No Due for a Task that is not important', () => {
    const task = aTask({ id: 't', importance: Importance.Low });
    expect(reasonText(task, reasonOf(), NOW, AMS)).toBe('No Due');
  });
});

describe('reasonText ignores quadrant and urgent', () => {
  it.each([Quadrant.Do, Quadrant.Plan, Quadrant.Delegate, Quadrant.Drop])(
    'gives the same text for the %s quadrant',
    (quadrant) => {
      const task = aTask({ id: 't', importance: Importance.Normal });
      const reason = reasonOf({
        quadrant,
        urgent: quadrant === Quadrant.Do || quadrant === Quadrant.Delegate,
        latestStart: at('2026-10-04T12:30:00.000Z'),
      });
      expect(reasonText(task, reason, NOW, AMS)).toBe('Latest start 14:30 · important');
    },
  );
});

describe('reasonFact', () => {
  it('says Due with the day and time, without important', () => {
    const task = aTask({
      id: 't',
      importance: Importance.Normal,
      due: { date: '2026-10-03', time: '17:00' },
    });
    expect(reasonFact(task, reasonOf({ overdue: true }), NOW, AMS)).toBe('Due yesterday 17:00');
  });

  it('says Due with the day only for a date-only due', () => {
    const task = aTask({ id: 't', importance: Importance.Low, due: { date: '2026-10-03' } });
    expect(reasonFact(task, reasonOf({ overdue: true }), NOW, AMS)).toBe('Due yesterday');
  });

  it('says Due with the weekday and date for an older due', () => {
    const task = aTask({
      id: 't',
      importance: Importance.Low,
      due: { date: '2026-10-01', time: '08:00' },
    });
    expect(reasonFact(task, reasonOf({ overdue: true }), NOW, AMS)).toBe('Due Thu 1 Oct 08:00');
  });

  it('prefers Due over the latest start', () => {
    const task = aTask({
      id: 't',
      importance: Importance.Normal,
      due: { date: '2026-10-03', time: '17:00' },
    });
    const reason = reasonOf({ overdue: true, latestStart: at('2026-10-04T12:30:00.000Z') });
    expect(reasonFact(task, reason, NOW, AMS)).toBe('Due yesterday 17:00');
  });

  it('falls back to the latest start when an overdue Task has no due', () => {
    const task = aTask({ id: 't', importance: Importance.Normal, due: null });
    const reason = reasonOf({ overdue: true, latestStart: at('2026-10-04T12:30:00.000Z') });
    expect(reasonFact(task, reason, NOW, AMS)).toBe('Latest start 14:30');
  });

  it('says Latest start with the clock time for a Task that is not overdue', () => {
    const task = aTask({ id: 't', importance: Importance.Normal });
    const reason = reasonOf({ latestStart: at('2026-10-04T12:30:00.000Z') });
    expect(reasonFact(task, reason, NOW, AMS)).toBe('Latest start 14:30');
  });

  it('says Latest start with the weekday and date for a later day', () => {
    const task = aTask({ id: 't', importance: Importance.Normal });
    const reason = reasonOf({ latestStart: at('2026-10-10T12:30:00.000Z') });
    expect(reasonFact(task, reason, NOW, AMS)).toBe('Latest start Sat 10 Oct 14:30');
  });

  it('says No Due without a latest start', () => {
    const task = aTask({ id: 't', importance: Importance.Normal });
    expect(reasonFact(task, reasonOf(), NOW, AMS)).toBe('No Due');
  });

  it('ignores a due when the Task is not overdue', () => {
    const task = aTask({ id: 't', importance: Importance.Low, due: { date: '2026-10-10' } });
    expect(reasonFact(task, reasonOf(), NOW, AMS)).toBe('No Due');
  });
});

describe('reasonText is reasonFact plus important', () => {
  const cases: readonly [string, Partial<Reason>, Partial<Task>][] = [
    [
      'an overdue Task with a due',
      { overdue: true },
      { due: { date: '2026-10-03', time: '17:00' } },
    ],
    [
      'an overdue Task without a due',
      { overdue: true, latestStart: at('2026-10-04T12:30:00.000Z') },
      { due: null },
    ],
    ['a Task with a latest start', { latestStart: at('2026-10-10T12:30:00.000Z') }, {}],
    ['a Task without a latest start', {}, {}],
  ];

  describe.each(cases)('for %s', (_name, reasonOverrides, taskOverrides) => {
    const reason = reasonOf(reasonOverrides);

    it('appends " · important" exactly when the Task is important', () => {
      const task = aTask({ id: 't', ...taskOverrides, importance: Importance.Normal });
      expect(reasonText(task, reason, NOW, AMS)).toBe(
        `${reasonFact(task, reason, NOW, AMS)} · important`,
      );
    });

    it('adds nothing when the Task is not important', () => {
      const task = aTask({ id: 't', ...taskOverrides, importance: Importance.Low });
      expect(reasonText(task, reason, NOW, AMS)).toBe(reasonFact(task, reason, NOW, AMS));
    });

    it('adds nothing when importance is not set', () => {
      const task = aTask({ id: 't', ...taskOverrides, importance: null });
      expect(reasonText(task, reason, NOW, AMS)).toBe(reasonFact(task, reason, NOW, AMS));
    });
  });

  it('gives Due yesterday 17:00 and Due yesterday 17:00 · important for the same Task', () => {
    const task = aTask({
      id: 't',
      importance: Importance.Normal,
      due: { date: '2026-10-03', time: '17:00' },
    });
    const reason = reasonOf({ overdue: true });
    expect(reasonFact(task, reason, NOW, AMS)).toBe('Due yesterday 17:00');
    expect(reasonText(task, reason, NOW, AMS)).toBe('Due yesterday 17:00 · important');
  });
});
