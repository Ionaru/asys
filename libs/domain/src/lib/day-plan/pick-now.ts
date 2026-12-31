// SPDX-License-Identifier: MPL-2.0

import { compareRanked } from '../picker/compare-ranked';
import { pick } from '../picker/picker';
import { reasonOf } from '../picker/reasons';
import { deadlineIndex, type Task } from '../task';
import { addCalendarDays, type Instant } from '../time';
import { dayPlanGraph } from './graph';
import { currentDayPlan, currentPlannedTasks } from './planned';
import type { DayPlanChoices, DayPlanState, NowPick, OutsideTask } from './types';

/**
 * What `pick` makes of every Open, triaged Task when all Areas are current, with the Tasks that are
 * not Available also given a Reason and put in the Picker's order.
 */
const pickEverything = (state: DayPlanState, now: Instant) => {
  const { tasks, links, areas, settings } = state;
  const tz = settings.timeZone;
  const { ranked, waiting } = pick(
    tasks,
    links,
    areas,
    settings,
    now,
    areas.map((area) => area.id),
  );
  const deadlines = deadlineIndex(tasks, links, tz);
  const urgencyCutoff = () => addCalendarDays(now, settings.urgencyWindowDays, tz);
  const unavailable: OutsideTask[] = waiting
    .map(({ task, reasonText }) => ({
      task,
      reason: reasonOf(task, deadlines.latestStart(task), now, tz, urgencyCutoff),
      reasonText,
    }))
    .sort(compareRanked);
  return { ranked, unavailable };
};

/** Whether any Task can be done today, so there is something to choose from. */
export const hasPlannableTask = (state: DayPlanState, now: Instant): boolean =>
  state.tasks.some(dayPlanGraph(state, now).canBeDoneToday);

export const dayPlanChoices = (state: DayPlanState, now: Instant): DayPlanChoices => {
  const { ranked, unavailable } = pickEverything(state, now);
  const { canBeDoneToday } = dayPlanGraph(state, now);
  const all = [
    ...ranked.map(({ task, reason }) => ({ task, reason, waitingText: null })),
    ...unavailable.map(({ task, reason, reasonText }) => ({
      task,
      reason,
      waitingText: reasonText,
    })),
  ].sort(compareRanked);
  return {
    plannable: all.filter(({ task }) => canBeDoneToday(task)),
    // An Available Task can always be done today, so each of these has a waiting text.
    notPossible: all.flatMap(({ task, reason, waitingText }) =>
      canBeDoneToday(task) || waitingText === null ? [] : [{ task, reason, text: waitingText }],
    ),
  };
};

/** `pick`, narrowed to the Day plan while there is one, in the plan's order. */
export const pickNow = (
  state: DayPlanState,
  now: Instant,
  currentAreaIds?: readonly string[],
): NowPick => {
  const { tasks, links, areas, settings } = state;
  if (currentDayPlan(settings, now) === null) {
    return { ...pick(tasks, links, areas, settings, now, currentAreaIds), outside: [] };
  }
  const planned = currentPlannedTasks(state, now).map(({ task }) => task.id);
  const plannedIds = new Set(planned);
  const inPlanOrder = (a: { readonly task: Task }, b: { readonly task: Task }): number =>
    planned.indexOf(a.task.id) - planned.indexOf(b.task.id);
  const picked = pick(tasks, links, areas, settings, now, currentAreaIds, plannedIds);
  const everything = pickEverything(state, now);
  return {
    ranked: picked.ranked.toSorted(inPlanOrder),
    waiting: picked.waiting.toSorted(inPlanOrder),
    otherAreas: picked.otherAreas,
    outside: [...everything.ranked, ...everything.unavailable].filter(
      ({ task }) => !plannedIds.has(task.id),
    ),
  };
};
