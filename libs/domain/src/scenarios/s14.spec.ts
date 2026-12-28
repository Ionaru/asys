// SPDX-License-Identifier: MPL-2.0

import { describe, expect, it } from 'vitest';
import {
  applyChanges,
  applyCommand,
  type Command,
  CommandTag,
  currentPlannedTasks,
  cutDayPlan,
  DayFinishTag,
  dayFinishedBy,
  dayPlanChoices,
  dayPlanTotalText,
  type DomainState,
  Importance,
  plannedTasks,
  pickNow,
  planTask,
  seedAreas,
  summariseDayPlan,
  type Task,
  TransitionResultTag,
  unplanTask,
} from '../index';
import { aLink, aState, aTask } from '../test/builders';

const at = (iso: string) => Date.parse(iso);

/** Monday 21 December 2026, 08:30 in Amsterdam. */
const MORNING = at('2026-12-21T07:30:00.000Z');

const task = (
  id: string,
  areaId: string,
  importance: Importance,
  estimateMinutes: number,
  createdAt: number,
): Task => aTask({ id, areaId, importance, estimateMinutes, createdAt });

const state: DomainState = aState({
  areas: seedAreas({ workId: 'work', personalId: 'personal' }),
  tasks: [
    task('case', 'work', Importance.High, 15, 1),
    task('surface', 'personal', Importance.High, 15, 2),
    task('intake', 'work', Importance.Normal, 25, 3),
    task('trimmer', 'personal', Importance.Normal, 15, 4),
    task('plasterer', 'personal', Importance.Normal, 60, 5),
    task('agents', 'work', Importance.Low, 45, 6),
  ],
  links: [aLink('plasterer', 'surface')],
});

const send = (from: DomainState, command: Command, now: number): DomainState => {
  const result = applyCommand(from, command, now);

  if (result._tag !== TransitionResultTag.Applied) throw new Error(`Not applied: ${result._tag}`);

  return applyChanges(from, result.changes);
};

const ranking = dayPlanChoices(state, MORNING).plannable.map((choice) => choice.task.id);

const proposal = cutDayPlan(state, MORNING, ranking, 60);

const totalOf = (ids: readonly string[]) =>
  summariseDayPlan(plannedTasks(state, MORNING, ids), state.areas).minutes;

const started = send(
  state,
  { _tag: CommandTag.SetDayPlan, date: '2026-12-21', minutes: 60, taskIds: proposal },
  MORNING,
);

const done = (from: DomainState, taskId: string, now: number) =>
  send(from, { _tag: CommandTag.CompleteTask, taskId }, now);

const idsOf = (entries: readonly { readonly task: Task }[]) => entries.map((e) => e.task.id);

describe("S14 Picking the day's Tasks", () => {
  it("S14.1 The line falls where the Estimates fill the time, over every Area's Tasks", () => {
    expect(ranking).toEqual(['case', 'surface', 'intake', 'trimmer', 'plasterer', 'agents']);
    expect(proposal).toEqual(['case', 'surface', 'intake']);
    expect(dayPlanTotalText(totalOf(proposal), 60)).toBe('55 min of 1 h');
  });

  it('S14.2 Pulling a Task in over the time says by how much, and nothing stops it', () => {
    const ids = planTask(state, MORNING, proposal, 'trimmer');

    expect(ids).toEqual(['case', 'surface', 'intake', 'trimmer']);
    expect(dayPlanTotalText(totalOf(ids), 60)).toBe('1 h 10 of 1 h, 10 min over');
  });

  it('S14.3 A Blocked Task comes and goes with its blocker', () => {
    expect(planTask(state, MORNING, ['case'], 'plasterer')).toEqual([
      'case',
      'surface',
      'plasterer',
    ]);

    const ids = planTask(state, MORNING, proposal, 'plasterer');

    expect(ids).toEqual(['case', 'surface', 'intake', 'plasterer']);
    expect(unplanTask(state, ids, 'surface')).toEqual(['case', 'intake']);
  });

  it('S14.4 Now follows the Day plan, filtered by the Current Area', () => {
    const now = pickNow(started, at('2026-12-21T08:00:00.000Z'));

    expect(idsOf(now.ranked)).toEqual(['case', 'intake']);
    expect(now.otherAreas).toEqual([{ areaId: 'personal', count: 1, overdue: 0 }]);
    expect(idsOf(now.outside)).toEqual(['trimmer', 'agents', 'plasterer']);
  });

  it('S14.5 Progress logged on a planned Task still counts', () => {
    const noon = at('2026-12-21T11:00:00.000Z');
    const logged = send(
      started,
      { _tag: CommandTag.LogProgress, taskId: 'intake', remainingMinutes: 10 },
      noon,
    );
    const planned = currentPlannedTasks(done(logged, 'intake', noon), noon);

    expect(planned.find((entry) => entry.task.id === 'intake')).toMatchObject({
      minutes: 25,
      done: true,
    });
  });

  it('S14.6 The last Task of an Area finishes its part, and the last of all finishes the day', () => {
    const noon = at('2026-12-21T11:00:00.000Z');
    const evening = at('2026-12-21T19:00:00.000Z');
    const workDone = done(done(started, 'case', noon), 'intake', noon);
    const allDone = done(workDone, 'surface', evening);

    expect(dayFinishedBy(workDone, noon, 'intake')).toEqual({
      _tag: DayFinishTag.Area,
      areaId: 'work',
      count: 2,
      minutes: 40,
    });
    expect(dayFinishedBy(allDone, evening, 'surface')).toEqual({
      _tag: DayFinishTag.Day,
      count: 3,
      minutes: 55,
    });
  });

  it('S14.7 At midnight the Day plan is over and its open Tasks are ranked as before', () => {
    const nextMorning = at('2026-12-22T08:00:00.000Z');

    expect(currentPlannedTasks(started, nextMorning)).toEqual([]);
    expect(pickNow(started, nextMorning)).toEqual(pickNow(state, nextMorning));
  });
});
