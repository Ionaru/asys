// SPDX-License-Identifier: EUPL-1.2
import {
  afterNextRender,
  Component,
  computed,
  effect,
  inject,
  Injector,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  blockedReasons,
  byTitleThenId,
  cutDayPlan,
  type DayPlanChoices,
  dayPlanChoices,
  type DayPlanSummary,
  dayPlanTotalText,
  type DomainState,
  formatDate,
  formatMinutes,
  Importance,
  inboxTasks,
  isOverdue,
  movePlannedTask,
  type PlannableTask,
  type PlannedTask,
  plannedTasks,
  planTask,
  summariseDayPlan,
  type Task,
  taskCountText,
  toLocalDateTime,
  unplanTask,
} from '@asys/domain';

import { DataStore, SyncStatus } from '../../core/data/data-store';
import { DayPlanDraft, type DayPlanDraftValue } from '../../core/data/day-plan-draft';
import { DayPlanSaver } from '../../core/data/day-plan-saver';
import { withReadableZone, zoneOrUtc } from '../../core/data/readable-zone';
import { Clock } from '../../core/platform/clock';
import { TaskMorph } from '../../core/platform/task-morph';
import type { SetAsideItem } from '../../components/molecules/set-aside-list/set-aside-list';
import type { PlanRowData } from '../../components/organisms/plan-row/plan-row';
import {
  type TodayDrop,
  type TodayMove,
  type TodayStep,
  TodayTemplate,
} from '../../components/templates/today-template/today-template';
import { estimateText } from '../../components/support/estimate-text';

/** The time for Tasks when no Day plan was ever stored. */
const DEFAULT_MINUTES = 60;

const NO_CHOICES: DayPlanChoices = { plannable: [], notPossible: [] };

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index]);

const summaryText = (summary: DayPlanSummary, areaNames: ReadonlyMap<string, string>): string => {
  if (summary.count === 0) {
    return 'Nothing picked yet';
  }

  const areas = summary.areas
    .map((area) => {
      const name = area.areaId === null ? undefined : areaNames.get(area.areaId);

      return `${name ?? 'No Area'} ${formatMinutes(area.minutes)}`;
    })
    .join(', ');

  return `${taskCountText(summary.count)} · ${formatMinutes(summary.minutes)} · ${areas}`;
};

/**
 * Where the person picks what to do today. Until the day is started, the time and the line are a draft on this
 * device; after it every change is saved at once.
 */
@Component({
  selector: 'app-today',
  imports: [TodayTemplate],
  template: `
    <asys-today-template
      [date]="date()"
      [started]="plan() !== null"
      [statusLine]="saver.message()"
      [announcement]="announcement()"
      [loaded]="dataStore.state() !== null"
      [loadFailed]="dataStore.status() === Status.Failed"
      [empty]="empty()"
      [inboxTaskCount]="inboxTaskCount()"
      [minutes]="pickerMinutes()"
      [above]="aboveRows()"
      [below]="belowRows()"
      [total]="totalText()"
      [over]="over()"
      [canStart]="canStart()"
      [summary]="summary()"
      [notPossible]="notPossible()"
      (retry)="dataStore.refresh()"
      (minutesPicked)="pickMinutes($event)"
      (moved)="move($event)"
      (stepped)="step($event)"
      (droppedTask)="drop($event)"
      (start)="start()"
    />
  `,
})
export class Today {
  protected readonly dataStore = inject(DataStore);

  readonly #draft = inject(DayPlanDraft);

  protected readonly saver = inject(DayPlanSaver);

  readonly #clock = inject(Clock);

  readonly #router = inject(Router);

  readonly #injector = inject(Injector);

  readonly #morphId = inject(TaskMorph).taskId;

  protected readonly Status = SyncStatus;

  private readonly template = viewChild(TodayTemplate);

  /** What the last move by key or button did, for screen readers: the rows show it. */
  protected readonly announcement = signal('');

  /** The state with a time zone the rules can read; null without state. */
  readonly #state = computed<DomainState | null>(() => {
    const state = this.dataStore.state();

    return state === null ? null : withReadableZone(state);
  });

  readonly #timeZone = computed(() => zoneOrUtc(this.dataStore.state()?.settings.timeZone));

  readonly #today = computed(() => toLocalDateTime(this.#clock.now(), this.#timeZone()).date);

  protected readonly date = computed(() => formatDate(this.#today(), this.#today()));

  /** Today's Day plan; null until the day is started. */
  protected readonly plan = this.dataStore.dayPlan;

  /** The draft, while it is of today. */
  readonly #todaysDraft = computed<DayPlanDraftValue | null>(() => {
    const draft = this.#draft.value();

    return draft?.date === this.#today() ? draft : null;
  });

  readonly #choices = computed<DayPlanChoices>(() => {
    const state = this.#state();

    return state === null ? NO_CHOICES : dayPlanChoices(state, this.#clock.now());
  });

  readonly #plannable = computed<ReadonlyMap<string, PlannableTask>>(
    () => new Map(this.#choices().plannable.map((entry) => [entry.task.id, entry])),
  );

  /** The minutes of the last stored Day plan of any day, else an hour. */
  readonly #defaultMinutes = computed(
    () => this.#state()?.settings.dayPlan?.minutes ?? DEFAULT_MINUTES,
  );

  protected readonly pickerMinutes = computed<number | null>(() => {
    const plan = this.plan();

    if (plan !== null) {
      return plan.minutes;
    }

    const draft = this.#todaysDraft();

    return draft === null ? this.#defaultMinutes() : draft.minutes;
  });

  /** The last valid time, which the line reads against while Other is empty. */
  readonly #minutes = linkedSignal<number | null, number>({
    source: () => this.pickerMinutes(),
    computation: (minutes, previous) => minutes ?? previous?.value ?? this.#defaultMinutes(),
  });

  /** The Tasks above the line: the Day plan's, else the draft's, else the proposal. */
  readonly #above = computed<readonly PlannedTask[]>(() => {
    const state = this.#state();

    if (state === null) {
      return [];
    }

    if (this.plan() !== null) {
      return this.dataStore.planned();
    }

    const draft = this.#todaysDraft();
    const plannable = this.#plannable();
    const ids =
      draft === null
        ? cutDayPlan(state, this.#clock.now(), [...plannable.keys()], this.#defaultMinutes())
        : draft.above.filter((id) => plannable.has(id));

    return plannedTasks(state, this.#clock.now(), ids);
  });

  readonly #aboveIds = computed<readonly string[]>(() =>
    this.#above().map((entry) => entry.task.id),
  );

  /** The other plannable Tasks: in the draft's order with new ones after them, else in the Picker's. */
  readonly #belowIds = computed<readonly string[]>(() => {
    const plannable = this.#plannable();
    const above = new Set(this.#aboveIds());
    const kept = this.plan() === null ? (this.#todaysDraft()?.below ?? []) : [];

    return [...new Set([...kept, ...plannable.keys()])].filter(
      (id) => plannable.has(id) && !above.has(id),
    );
  });

  readonly #areaNames = computed(
    () => new Map((this.#state()?.areas ?? []).map((area) => [area.id, area.name])),
  );

  protected readonly aboveRows = computed<readonly PlanRowData[]>(() =>
    this.#above().map(({ task, done }) =>
      this.#row(task, done, done ? null : this.#noteAbove(task)),
    ),
  );

  protected readonly belowRows = computed<readonly PlanRowData[]>(() => {
    const plannable = this.#plannable();

    return this.#belowIds().flatMap((id) => {
      const entry = plannable.get(id);

      return entry === undefined ? [] : [this.#row(entry.task, false, entry.waitingText)];
    });
  });

  /** The Tasks above the line in numbers. */
  readonly #numbers = computed(() => summariseDayPlan(this.#above(), this.#state()?.areas ?? []));

  protected readonly totalText = computed(() =>
    dayPlanTotalText(this.#numbers().minutes, this.#minutes()),
  );

  protected readonly over = computed(() => this.#numbers().minutes > this.#minutes());

  protected readonly canStart = computed(
    () => this.pickerMinutes() !== null && this.#above().length > 0,
  );

  protected readonly summary = computed(() => summaryText(this.#numbers(), this.#areaNames()));

  protected readonly empty = computed(() => this.plan() === null && this.#plannable().size === 0);

  protected readonly inboxTaskCount = computed(() => {
    const state = this.dataStore.state();

    return state === null ? 0 : inboxTasks(state).length;
  });

  protected readonly notPossible = computed<readonly SetAsideItem[]>(() =>
    this.#choices().notPossible.map(({ task, reason, text }) => ({
      id: task.id,
      title: task.title,
      reason: text,
      estimate: estimateText(task),
      overdue: reason.overdue,
      morph: this.#morphId() === task.id,
    })),
  );

  constructor() {
    // The draft follows the store: what can no longer be picked leaves it, new Tasks join below the line, and a
    // draft of another day is dropped.
    effect(() => {
      const draft = this.#draft.value();

      if (draft === null || this.#state() === null) {
        return;
      }

      if (draft.date !== this.#today()) {
        this.#draft.value.set(null);
        return;
      }

      if (this.plan() !== null) {
        return;
      }

      const above = this.#aboveIds();
      const below = this.#belowIds();

      if (!sameIds(above, draft.above) || !sameIds(below, draft.below)) {
        this.#draft.value.set({ ...draft, above, below });
      }
    });
  }

  /** Before the day is started, a new time moves the line over the current order; after it, it is saved. */
  protected pickMinutes(minutes: number | null): void {
    const state = this.#state();

    if (state === null) {
      return;
    }

    this.announcement.set('');

    if (this.plan() !== null) {
      if (minutes !== null) {
        this.saver.save(minutes, this.#aboveIds());
      }

      return;
    }

    let above = this.#aboveIds();
    let below = this.#belowIds();

    if (minutes !== null) {
      const order = [...above, ...below];

      above = cutDayPlan(state, this.#clock.now(), order, minutes);
      below = order.filter((id) => !above.includes(id));
    }

    this.#draft.value.set({ date: this.#today(), minutes, above, below });
  }

  /** Moves a Task across the line with its button. */
  protected move({ taskId, above }: TodayMove): void {
    this.announcement.set(above ? this.#takeOff(taskId) : this.#add(taskId));

    this.#afterRender((template) => template.focusMove(taskId));
  }

  /** Moves a Task one place with the arrow keys. */
  protected step({ taskId, step }: TodayStep): void {
    const above = this.#aboveIds();
    const index = above.indexOf(taskId);

    if (index < 0) {
      // Below the line there is no order to change: Up takes the Task into today.
      if (step > 0) {
        return;
      }

      this.announcement.set(this.#add(taskId));
    } else if (step > 0 && index === above.length - 1) {
      this.announcement.set(this.#takeOff(taskId));
    } else if (index + step >= 0) {
      const next = movePlannedTask(above, taskId, index + step);

      this.#change(next);
      this.announcement.set(
        `${this.#titleOf(taskId)} is number ${next.indexOf(taskId) + 1} of ${next.length} today.`,
      );
    } else {
      return;
    }

    this.#afterRender((template) => template.focusHandle(taskId));
  }

  protected drop({ taskId, fromAbove, toAbove, index }: TodayDrop): void {
    const state = this.#state();
    const above = this.#aboveIds();

    if (state === null || (!fromAbove && !toAbove)) {
      return;
    }

    this.announcement.set('');

    if (!toAbove) {
      this.#takeOff(taskId);
      return;
    }

    const next = fromAbove
      ? movePlannedTask(above, taskId, index)
      : planTask(state, this.#clock.now(), above, taskId, index);

    if (!sameIds(next, above)) {
      this.#change(next);
    }
  }

  protected start(): void {
    const minutes = this.pickerMinutes();
    const above = this.#aboveIds();

    if (this.plan() !== null || minutes === null || above.length === 0) {
      return;
    }

    // The draft stays: it shows again if the save fails, and nothing reads it once the day has a plan.
    this.saver.save(minutes, above);
    void this.#router.navigate(['/now']);
  }

  /** Puts a Task last above the line, with the blockers it needs; returns what to announce. */
  #add(taskId: string): string {
    const state = this.#state();

    if (state === null) {
      return '';
    }

    const before = this.#aboveIds();
    const next = planTask(state, this.#clock.now(), before, taskId);

    this.#change(next);

    const blockers = next.filter((id) => id !== taskId && !before.includes(id));
    const along = blockers.length === 0 ? '' : `, with ${this.#titlesOf(blockers)}`;

    return `${this.#titleOf(taskId)} is in today${along}.`;
  }

  /** Takes a Task off, with what it blocks, to the top of the rows below the line; returns what to announce. */
  #takeOff(taskId: string): string {
    const state = this.#state();

    if (state === null) {
      return '';
    }

    const before = this.#aboveIds();
    const next = unplanTask(state, before, taskId);
    const removed = before.filter((id) => !next.includes(id));

    this.#change(next);

    const others = removed.filter((id) => id !== taskId);
    const along = others.length === 0 ? '' : ` ${this.#titlesOf(others)} went with it.`;

    return `${this.#titleOf(taskId)} is not in today.${along}`;
  }

  /** Saves the Tasks for today once the day is started, else keeps them in the draft, the ones taken off first below. */
  #change(above: readonly string[]): void {
    const plan = this.plan();

    if (plan === null) {
      const below = [...this.#aboveIds(), ...this.#belowIds()].filter((id) => !above.includes(id));

      this.#draft.value.set({
        date: this.#today(),
        minutes: this.pickerMinutes(),
        above,
        below,
      });
    } else {
      this.saver.save(plan.minutes, above);
    }
  }

  #row(task: Task, done: boolean, note: string | null): PlanRowData {
    return {
      id: task.id,
      title: task.title,
      area: task.areaId === null ? null : (this.#areaNames().get(task.areaId) ?? null),
      // A Task in a Day plan is triaged, so it has an Importance.
      importance: task.importance ?? Importance.Normal,
      estimate: estimateText(task),
      overdue: !done && isOverdue(task, this.#clock.now(), this.#timeZone()),
      note,
      done,
      morph: this.#morphId() === task.id,
    };
  }

  /** `After` its blockers for a Blocked Task, else why it is not Available yet, if it is not. */
  #noteAbove(task: Task): string | null {
    const state = this.#state();
    const [blocked] = state === null ? [] : blockedReasons(task, state.tasks, state.links);

    if (state === null || blocked === undefined) {
      return this.#plannable().get(task.id)?.waitingText ?? null;
    }

    const titles = state.tasks
      .filter((other) => blocked.taskIds.includes(other.id))
      .sort(byTitleThenId)
      .map((other) => other.title);

    return `After ${titles.join(' and ')}`;
  }

  #titleOf(taskId: string): string {
    return this.#state()?.tasks.find((task) => task.id === taskId)?.title ?? '';
  }

  #titlesOf(taskIds: readonly string[]): string {
    return taskIds.map((id) => this.#titleOf(id)).join(' and ');
  }

  /** After the next render, runs a focus method of the template. */
  #afterRender(focus: (template: TodayTemplate) => void): void {
    afterNextRender(
      () => {
        const template = this.template();

        if (template !== undefined) {
          focus(template);
        }
      },
      { injector: this.#injector },
    );
  }
}
