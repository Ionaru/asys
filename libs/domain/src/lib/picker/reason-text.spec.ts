// SPDX-License-Identifier: MPL-2.0

import { describe, expect, it } from 'vitest';
import { aTask } from '../../test/builders';
import { Importance } from '../task';
import type { Reason } from './picker';
import { reasonText } from './reason-text';

const AMS = 'Europe/Amsterdam';

const at = (iso: string) => Date.parse(iso);

// Local Sunday 2026-10-04 10:00 in Amsterdam.
const NOW = at('2026-10-04T08:00:00.000Z');

const reasonOf = (overrides: Partial<Reason> = {}): Reason => {
  return {
    overdue: false,
    urgent: false,
    importance: Importance.Normal,
    latestStart: null,
    ...overrides,
  };
};

describe('reasonText of an overdue Task', () => {
  it('says Due with the day and time', () => {
    const task = aTask({
      id: 't',
      importance: Importance.Normal,
      due: { date: '2026-10-03', time: '17:00' },
    });
    expect(reasonText(task, reasonOf({ overdue: true }), NOW, AMS)).toBe('Due yesterday 17:00');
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

  it('says Latest start with the weekday and date for a later day', () => {
    const task = aTask({ id: 't', importance: Importance.Normal });
    const reason = reasonOf({ latestStart: at('2026-10-10T12:30:00.000Z') });
    expect(reasonText(task, reason, NOW, AMS)).toBe('Latest start Sat 10 Oct 14:30');
  });

  it('says Latest start yesterday for a latest start in the past', () => {
    const task = aTask({ id: 't', importance: Importance.Low });
    const reason = reasonOf({ latestStart: at('2026-10-03T12:00:00.000Z') });
    expect(reasonText(task, reason, NOW, AMS)).toBe('Latest start yesterday 14:00');
  });

  it('says No Due without a latest start', () => {
    const task = aTask({ id: 't', importance: Importance.Normal });
    expect(reasonText(task, reasonOf(), NOW, AMS)).toBe('No Due');
  });

  it('ignores a due when the Task is not overdue', () => {
    const task = aTask({ id: 't', importance: Importance.Low, due: { date: '2026-10-10' } });
    expect(reasonText(task, reasonOf(), NOW, AMS)).toBe('No Due');
  });
});

describe.each([Importance.High, Importance.Normal, Importance.Low])(
  'reasonText for a %s Task',
  (importance) => {
    const due = { date: '2026-10-03', time: '17:00' };

    it.each([
      ['Due yesterday 17:00', { overdue: true, urgent: true }, due],
      [
        'Latest start tomorrow 11:30',
        { urgent: true, latestStart: at('2026-10-05T09:30:00.000Z') },
        null,
      ],
      ['No Due', {}, null],
    ])('is %s alone, without naming the level', (expected, overrides, taskDue) => {
      const task = aTask({ id: 't', importance, due: taskDue });
      const text = reasonText(task, reasonOf({ ...overrides, importance }), NOW, AMS);
      expect(text).toBe(expected);
      expect(text).not.toContain('important');
    });
  },
);
