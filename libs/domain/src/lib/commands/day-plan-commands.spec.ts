// SPDX-License-Identifier: MPL-2.0

import { describe, expect, it } from 'vitest';
import { aLink, aState, aTask } from '../../test/builders';
import type { DayPlan, DayPlanItem, Settings } from '../settings';
import { type Task, TaskStatus } from '../task';
import {
  ChangeEntity,
  ChangeOp,
  CommandTag,
  RejectedReason,
  TransitionResultTag,
  type DomainState,
  type SetDayPlan,
  type TransitionResult,
} from './command';
import { setDayPlan } from './day-plan-commands';

/** 10:00 on 2026-10-14 in Amsterdam. */
const now = Date.parse('2026-10-14T08:00:00.000Z');

const TODAY = '2026-10-14';

const YESTERDAY = '2026-10-13';

const TOMORROW = '2026-10-15';

const item = (taskId: string, loggedMinutes = 0): DayPlanItem => ({ taskId, loggedMinutes });

const plan = (items: readonly DayPlanItem[], date = TODAY, minutes = 60): DayPlan => ({
  date,
  minutes,
  items,
});

const settingsWith = (dayPlan: DayPlan | null): Settings => ({
  timeZone: 'Europe/Amsterdam',
  urgencyWindowDays: 5,
  dayPlan,
});

const open = (id: string): Task => aTask({ id });

const done = (id: string): Task => aTask({ id, status: TaskStatus.Done, closedAt: now });

const stateWith = (
  tasks: readonly Task[],
  dayPlan: DayPlan | null = null,
  partial: Partial<DomainState> = {},
): DomainState => aState({ tasks, settings: settingsWith(dayPlan), ...partial });

const command = (taskIds: readonly string[], overrides: Partial<SetDayPlan> = {}): SetDayPlan => ({
  _tag: CommandTag.SetDayPlan,
  date: TODAY,
  minutes: 60,
  taskIds,
  ...overrides,
});

const rejected = (reason: RejectedReason) => ({ _tag: TransitionResultTag.Rejected, reason });

const noChanges = { _tag: TransitionResultTag.Applied, changes: [] };

const planPut = (dayPlan: DayPlan) => ({
  _tag: TransitionResultTag.Applied,
  changes: [{ entity: ChangeEntity.Settings, op: ChangeOp.Put, after: settingsWith(dayPlan) }],
});

const itemsOf = (result: TransitionResult): readonly DayPlanItem[] => {
  const change = result._tag === TransitionResultTag.Applied ? result.changes[0] : undefined;
  if (change?.entity !== ChangeEntity.Settings || change.after.dayPlan === null) {
    throw new Error(`expected a settings put with a plan, got ${JSON.stringify(result)}`);
  }
  return change.after.dayPlan.items;
};

describe('setDayPlan validation', () => {
  const state = stateWith([open('a')]);

  it.each(['2026-02-30', '2026-13-01', '', 'today', '2026-10-14T10:00'])(
    'rejects the date %j with invalid_date',
    (date) => {
      expect(setDayPlan(state, command(['a'], { date }), now)).toEqual(
        rejected(RejectedReason.InvalidDate),
      );
    },
  );

  it.each([0, -5, 2.5, 100_001, Number.NaN])(
    'rejects %s minutes with invalid_day_plan',
    (minutes) => {
      expect(setDayPlan(state, command(['a'], { minutes }), now)).toEqual(
        rejected(RejectedReason.InvalidDayPlan),
      );
    },
  );

  it.each([1, 100_000])('accepts %i minutes at the boundary', (minutes) => {
    expect(setDayPlan(state, command(['a'], { minutes }), now)).toEqual(
      planPut(plan([item('a')], TODAY, minutes)),
    );
  });

  it('checks the date before the minutes', () => {
    expect(setDayPlan(state, command(['a'], { date: 'x', minutes: 0 }), now)).toEqual(
      rejected(RejectedReason.InvalidDate),
    );
  });

  it.each([YESTERDAY, TOMORROW])(
    'checks the minutes before comparing the date %s with today',
    (date) => {
      expect(setDayPlan(state, command(['a'], { date, minutes: 0 }), now)).toEqual(
        rejected(RejectedReason.InvalidDayPlan),
      );
    },
  );
});

describe('setDayPlan and today', () => {
  const state = stateWith([open('a')]);

  it('applies nothing for a date before today, a late replay', () => {
    expect(setDayPlan(state, command(['a'], { date: YESTERDAY }), now)).toEqual(noChanges);
  });

  it('rejects a date after today with invalid_date', () => {
    expect(setDayPlan(state, command(['a'], { date: TOMORROW }), now)).toEqual(
      rejected(RejectedReason.InvalidDate),
    );
  });

  // 22:30 UTC on 2026-10-14 is already 2026-10-15 in Amsterdam.
  const lateEvening = Date.parse('2026-10-14T22:30:00.000Z');

  it('takes today from the Settings time zone, not from UTC', () => {
    expect(setDayPlan(state, command(['a'], { date: TOMORROW }), lateEvening)).toEqual(
      planPut(plan([item('a')], TOMORROW)),
    );
    expect(setDayPlan(state, command(['a'], { date: TODAY }), lateEvening)).toEqual(noChanges);
  });

  it('takes today from a time zone behind UTC too', () => {
    const settings: Settings = { ...settingsWith(null), timeZone: 'America/New_York' };
    // 22:00 on 2026-10-14 in New York.
    const instant = Date.parse('2026-10-15T02:00:00.000Z');

    expect(setDayPlan({ ...state, settings }, command(['a']), instant)).toEqual({
      _tag: TransitionResultTag.Applied,
      changes: [
        {
          entity: ChangeEntity.Settings,
          op: ChangeOp.Put,
          after: { ...settings, dayPlan: plan([item('a')]) },
        },
      ],
    });
  });
});

describe('setDayPlan items', () => {
  it('keeps the order of the ids and drops repeats, the first winning', () => {
    const state = stateWith([open('a'), open('b'), open('c')]);

    expect(setDayPlan(state, command(['c', 'a', 'c', 'b', 'a']), now)).toEqual(
      planPut(plan([item('c'), item('a'), item('b')])),
    );
  });

  it('leaves out unknown, Dropped, Delegated and Skipped Tasks without an error', () => {
    const state = stateWith([
      open('a'),
      aTask({ id: 'dropped', status: TaskStatus.Dropped }),
      aTask({ id: 'delegated', status: TaskStatus.Delegated }),
      aTask({ id: 'skipped', status: TaskStatus.Skipped }),
      open('b'),
    ]);

    expect(
      setDayPlan(state, command(['unknown', 'a', 'dropped', 'delegated', 'skipped', 'b']), now),
    ).toEqual(planPut(plan([item('a'), item('b')])));
  });

  it('keeps an untriaged Open Task', () => {
    const inbox = aTask({ id: 'inbox', estimateMinutes: null, importance: null });

    expect(setDayPlan(stateWith([inbox]), command(['inbox']), now)).toEqual(
      planPut(plan([item('inbox')])),
    );
  });

  it('leaves out a Done Task that no stored plan has', () => {
    const state = stateWith([open('a'), done('d')], plan([item('a')]));

    expect(itemsOf(setDayPlan(state, command(['d', 'a'], { minutes: 90 }), now))).toEqual([
      item('a'),
    ]);
  });

  it('leaves out a Done Task that only a plan of another date has', () => {
    const state = stateWith([open('a'), done('d')], plan([item('d', 10)], YESTERDAY));

    expect(setDayPlan(state, command(['d', 'a']), now)).toEqual(planPut(plan([item('a')])));
  });

  it('leaves out a Dropped Task that the stored plan of the same date has', () => {
    const dropped = aTask({ id: 'x', status: TaskStatus.Dropped });
    const state = stateWith([open('a'), dropped], plan([item('x', 5), item('a')]));

    expect(setDayPlan(state, command(['x', 'a']), now)).toEqual(planPut(plan([item('a')])));
  });

  it('keeps the logged minutes of an item the stored plan of the same date has, else 0', () => {
    const state = stateWith(
      [open('a'), open('b'), open('c')],
      plan([item('a', 15), item('b', 25)]),
    );

    expect(setDayPlan(state, command(['c', 'b', 'a']), now)).toEqual(
      planPut(plan([item('c'), item('b', 25), item('a', 15)])),
    );
  });

  it('starts every item at 0 when the stored plan is of another date', () => {
    const state = stateWith([open('a'), open('b')], plan([item('a', 15)], YESTERDAY));

    expect(setDayPlan(state, command(['a', 'b']), now)).toEqual(
      planPut(plan([item('a'), item('b')])),
    );
  });

  it('keeps the Done Tasks the command leaves out, in stored order, before all other items', () => {
    const state = stateWith(
      [open('a'), done('d1'), open('b'), done('d2'), open('c')],
      plan([item('a'), item('d1', 5), item('b'), item('d2', 7)]),
    );

    expect(setDayPlan(state, command(['c', 'a']), now)).toEqual(
      planPut(plan([item('d1', 5), item('d2', 7), item('c'), item('a')])),
    );
  });

  it('puts a left out Done Task before a Done Task that the command lists', () => {
    const state = stateWith(
      [open('a'), done('d1'), done('d2')],
      plan([item('d1', 5), item('d2', 7), item('a')]),
    );

    expect(setDayPlan(state, command(['a', 'd1']), now)).toEqual(
      planPut(plan([item('d2', 7), item('a'), item('d1', 5)])),
    );
  });

  it('keeps the Done Tasks of the same date when the command has no ids', () => {
    const state = stateWith([open('a'), done('d')], plan([item('a'), item('d', 5)]));

    expect(setDayPlan(state, command([]), now)).toEqual(planPut(plan([item('d', 5)])));
  });

  it('takes an empty list as a plan without items', () => {
    expect(setDayPlan(stateWith([open('a')]), command([]), now)).toEqual(planPut(plan([])));
  });

  it('keeps a Blocked Task and does not add its blocker', () => {
    const state = stateWith([open('a'), open('blocker')], null, {
      links: [aLink('a', 'blocker')],
    });

    expect(setDayPlan(state, command(['a']), now)).toEqual(planPut(plan([item('a')])));
  });
});

describe('setDayPlan change', () => {
  const state = stateWith([open('a'), open('b')], plan([item('a', 15), item('b')]));

  it('applies nothing for the stored plan again', () => {
    expect(setDayPlan(state, command(['a', 'b']), now)).toEqual(noChanges);
  });

  it('applies nothing when only repeats and unknown ids differ', () => {
    expect(setDayPlan(state, command(['a', 'nope', 'b', 'a']), now)).toEqual(noChanges);
  });

  it('puts the plan when only the minutes differ', () => {
    expect(setDayPlan(state, command(['a', 'b'], { minutes: 61 }), now)).toEqual(
      planPut(plan([item('a', 15), item('b')], TODAY, 61)),
    );
  });

  it('puts the plan when only the order differs', () => {
    expect(setDayPlan(state, command(['b', 'a']), now)).toEqual(
      planPut(plan([item('b'), item('a', 15)])),
    );
  });

  it('puts the plan when only the date differs from the stored one', () => {
    const stale = stateWith([open('a')], plan([item('a')], YESTERDAY));

    expect(setDayPlan(stale, command(['a']), now)).toEqual(planPut(plan([item('a')])));
  });

  it('puts an empty plan over no plan, then nothing over the empty plan', () => {
    expect(setDayPlan(stateWith([], null), command([]), now)).toEqual(planPut(plan([])));
    expect(setDayPlan(stateWith([], plan([])), command([]), now)).toEqual(noChanges);
  });
});
