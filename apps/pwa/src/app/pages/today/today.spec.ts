// SPDX-License-Identifier: EUPL-1.2
import { CdkDrag, CdkDragHandle, CdkDropList, type CdkDragDrop } from '@angular/cdk/drag-drop';
import { Component, computed, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import {
  currentDayPlan,
  currentPlannedTasks,
  Importance,
  inboxCount,
  IsoWeekday,
  pickNow,
  summariseDayPlan,
  TaskKind,
  TaskStatus,
  type ActiveHours,
  type Area,
  type DayPlan,
  type DomainState,
  type Instant,
  type Task,
} from '@asys/domain';

import {
  EstimateLayout,
  EstimatePicker,
} from '../../components/organisms/estimate-picker/estimate-picker';
import { DataStore, SyncStatus } from '../../core/data/data-store';
import { zoneOrUtc } from '../../core/data/readable-zone';
import { DayPlanDraft } from '../../core/data/day-plan-draft';
import { DayPlanSaver } from '../../core/data/day-plan-saver';
import { Clock } from '../../core/platform/clock';
import { Today } from './today';

const ZONE = 'Europe/Amsterdam';

// Monday 21 December 2026, 10:00 in Amsterdam.
const T0 = Date.parse('2026-12-21T09:00:00.000Z') as Instant;

// Half a minute after midnight, on Tuesday 22 December in Amsterdam.
const AFTER_MIDNIGHT = Date.parse('2026-12-21T23:00:30.000Z') as Instant;

const YESTERDAY = '2026-12-20';

const TODAY = '2026-12-21';

const TOMORROW = '2026-12-22';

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

const ALL_DAY: ActiveHours = {
  [IsoWeekday.Monday]: [[0, 1440]],
  [IsoWeekday.Tuesday]: [[0, 1440]],
  [IsoWeekday.Wednesday]: [[0, 1440]],
  [IsoWeekday.Thursday]: [[0, 1440]],
  [IsoWeekday.Friday]: [[0, 1440]],
  [IsoWeekday.Saturday]: [[0, 1440]],
  [IsoWeekday.Sunday]: [[0, 1440]],
};

const area = (id: string, name: string): Area => ({
  id,
  name,
  activeHours: ALL_DAY,
  defaultPrivacy: null,
  palette: null,
  version: 1,
});

// Nothing has a Due, so the Picker's order is Importance, then capture: the order of this list.
const CASE = task({
  id: 'case',
  title: 'Klant case WebMCP Bart',
  areaId: 'work',
  importance: Importance.High,
  estimateMinutes: 15,
  createdAt: 1,
});

const SURFACE = task({
  id: 'surface',
  title: 'Oppervlakte voor stucadoor',
  areaId: 'personal',
  importance: Importance.High,
  estimateMinutes: 15,
  createdAt: 2,
});

const INTAKE = task({
  id: 'intake',
  title: 'Intranet: Intake gesprek',
  areaId: 'work',
  estimateMinutes: 25,
  createdAt: 3,
});

const TRIMMER = task({
  id: 'trimmer',
  title: 'Trimmer voor Ivy zoeken',
  areaId: 'personal',
  estimateMinutes: 15,
  createdAt: 4,
});

// Blocked by SURFACE.
const PLASTER = task({
  id: 'plaster',
  title: 'Stucadoor zoeken',
  areaId: 'personal',
  estimateMinutes: 60,
  createdAt: 5,
});

const CHECKLIST = task({
  id: 'checklist',
  title: 'Samenleving contact checklist',
  estimateMinutes: 45,
  createdAt: 6,
});

const AGENTIC = task({
  id: 'agentic',
  title: 'Intranet: Agentic engineering',
  areaId: 'work',
  importance: Importance.Low,
  estimateMinutes: 45,
  createdAt: 7,
});

// Available later today, so it can be planned but is not Available yet.
const PLUMBER = task({
  id: 'plumber',
  title: 'Phone the plumber',
  availableFrom: { date: TODAY, time: '18:00' },
  estimateMinutes: 10,
  createdAt: 8,
});

const PASSPORT = task({
  id: 'passport',
  title: 'Renew the passport',
  availableFrom: { date: TOMORROW },
  createdAt: 9,
});

// Not triaged, so what it blocks cannot be done today.
const COLOUR = task({
  id: 'colour',
  title: 'Pick a colour',
  importance: null,
  estimateMinutes: null,
  createdAt: 10,
});

const PAINT = task({ id: 'paint', title: 'Order paint', createdAt: 11 });

const PLASTER_WAITS = { id: 'l1', taskId: 'plaster', blockerId: 'surface' };

const PAINT_WAITS = { id: 'l2', taskId: 'paint', blockerId: 'colour' };

const AREAS = [area('work', 'Work'), area('personal', 'Personal')];

const BASE_TASKS = [CASE, SURFACE, INTAKE, TRIMMER, PLASTER, CHECKLIST, AGENTIC];

const domainState = (
  tasks: readonly Task[] = BASE_TASKS,
  extra: Partial<DomainState> = {},
): DomainState => ({
  tasks,
  links: [PLASTER_WAITS],
  areas: AREAS,
  reviewItems: [],
  settings: { timeZone: ZONE, urgencyWindowDays: 2, dayPlan: null },
  ...extra,
});

const planOf = (minutes: number, taskIds: readonly string[], date = TODAY): DayPlan => ({
  date,
  minutes,
  items: taskIds.map((taskId) => ({ taskId, loggedMinutes: 0 })),
});

const withPlan = (state: DomainState, dayPlan: DayPlan | null): DomainState => ({
  ...state,
  settings: { ...state.settings, dayPlan },
});

const startedState = (
  minutes: number,
  taskIds: readonly string[],
  tasks: readonly Task[] = BASE_TASKS,
): DomainState => withPlan(domainState(tasks), planOf(minutes, taskIds));

const withTask = (state: DomainState, id: string, changes: Partial<Task>): DomainState => ({
  ...state,
  tasks: state.tasks.map((t) => (t.id === id ? { ...t, ...changes } : t)),
});

const done = (t: Task): Task => ({ ...t, status: TaskStatus.Done, closedAt: T0 });

const draftOf = (
  minutes: number,
  above: readonly string[],
  below: readonly string[],
  date = TODAY,
) => ({ date, minutes, above, below });

const must = <T>(value: T | null | undefined, what = 'value'): T => {
  if (value === null || value === undefined) {
    throw new Error(`Missing ${what}`);
  }

  return value;
};

const squash = (text: string | null | undefined): string =>
  (text ?? '').replace(/\s+/g, ' ').trim();

/** What a sighted person reads: the text without the icons and the visually hidden parts. */
const visibleText = (el: Element): string => {
  const copy = el.cloneNode(true) as Element;

  for (const part of Array.from(copy.querySelectorAll('svg, .asys-visually-hidden'))) {
    part.remove();
  }

  return squash(copy.textContent);
};

const nameOf = (el: Element): string => squash(el.getAttribute('aria-label') ?? el.textContent);

const follows = (earlier: Element, later: Element): boolean =>
  (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

@Component({ template: '' })
class Elsewhere {}

interface SetupOptions {
  readonly state?: DomainState | null;
  readonly status?: SyncStatus;
  readonly now?: Instant;
  readonly draft?: ReturnType<typeof draftOf>;
}

const setup = async (options: SetupOptions = {}) => {
  const state = signal<DomainState | null>(
    options.state === undefined ? domainState() : options.state,
  );
  const status = signal<SyncStatus>(options.status ?? SyncStatus.Ready);
  const clockNow = signal<Instant>(options.now ?? T0);
  const zoned = computed<DomainState | null>(() => {
    const s = state();

    return s === null
      ? null
      : { ...s, settings: { ...s.settings, timeZone: zoneOrUtc(s.settings.timeZone) } };
  });
  const dayPlan = computed(() => {
    const s = zoned();

    return s === null ? null : currentDayPlan(s.settings, clockNow());
  });
  const planned = computed(() => {
    const s = zoned();

    return s === null ? [] : currentPlannedTasks(s, clockNow());
  });
  const planSummary = computed(() => {
    const s = zoned();

    return s === null || dayPlan() === null ? null : summariseDayPlan(planned(), s.areas);
  });
  const refresh = vi.fn<() => void>();
  const dataStore = {
    state,
    status,
    dayPlan,
    planned,
    planSummary,
    now: computed(() => {
      const s = zoned();

      return s === null ? null : pickNow(s, clockNow());
    }),
    inboxCount: computed(() => {
      const s = state();

      return s === null ? 0 : inboxCount(s);
    }),
    currentArea: signal(null),
    awaitingSync: signal<ReadonlySet<string>>(new Set()),
    refresh,
    send: vi.fn(),
  };
  const message = signal('');
  // As the saver's hold would: the store shows the plan of today at once.
  const save = vi.fn<(minutes: number, taskIds: readonly string[]) => void>((minutes, taskIds) => {
    state.update((s) => (s === null ? s : withPlan(s, planOf(minutes, taskIds))));
  });

  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: 'now', component: Elsewhere },
        { path: 'inbox', component: Elsewhere },
      ]),
      { provide: DataStore, useValue: dataStore },
      { provide: DayPlanSaver, useValue: { message, saving: signal(false), save } },
      { provide: Clock, useValue: { now: clockNow } },
      DayPlanDraft,
    ],
  });

  const draft = TestBed.inject(DayPlanDraft);

  if (options.draft !== undefined) {
    draft.value.set(options.draft);
  }

  let fixture!: ComponentFixture<Today>;

  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const create = async (): Promise<void> => {
    fixture = TestBed.createComponent(Today);
    document.body.appendChild(fixture.nativeElement);
    await settle();
  };
  /** Leaves the screen and comes back, as a visit to the Task editor does. */
  const revisit = async (): Promise<void> => {
    fixture.destroy();
    await create();
  };

  await create();

  const root = (): HTMLElement => fixture.nativeElement;
  const text = (): string => squash(root().textContent);
  const all = (selector: string): HTMLElement[] =>
    Array.from(root().querySelectorAll<HTMLElement>(selector));
  const withText = (expected: string): HTMLElement | undefined =>
    all('*').find((el) => squash(el.textContent) === expected);
  const heading = (): string => {
    const headings = all('h1');

    expect(headings).toHaveLength(1);

    return squash(headings[0]?.textContent);
  };

  const picker = (): HTMLElement | null => root().querySelector('asys-estimate-picker');
  const cells = (): HTMLButtonElement[] =>
    Array.from(
      root().querySelectorAll<HTMLButtonElement>('asys-estimate-picker button.asys-segment'),
    );
  const pressed = (): (string | null)[] =>
    cells()
      .filter((cell) => cell.getAttribute('aria-pressed') === 'true')
      .map((cell) => cell.getAttribute('aria-label'));
  const chooseTime = async (label: string): Promise<void> => {
    must(
      cells().find((cell) => cell.getAttribute('aria-label') === label),
      `the ${label} cell`,
    ).click();
    await settle();
  };
  const typeOther = async (value: string): Promise<void> => {
    must(root().querySelector<HTMLButtonElement>('.asys-estimate__other-toggle'), 'Other').click();
    await settle();

    const input = must(
      root().querySelector<HTMLTextAreaElement>('asys-estimate-picker textarea'),
      'the minutes field',
    );

    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };

  const lineElement = (): HTMLElement | null =>
    root().querySelector('asys-plan-line, [asys-plan-line]');
  const line = (): string => visibleText(must(lineElement(), 'the line'));
  const lineWarns = (): boolean =>
    must(lineElement(), 'the line').querySelector('svg[data-icon="circle-exclamation"]') !== null;

  const rowElements = (): HTMLElement[] => all('asys-plan-row, [asys-plan-row]');
  /** The Task a row is of: the first Task title it reads, since a note may name another. */
  const idOf = (row: Element): string => {
    const content = squash(row.textContent);
    const found = (state()?.tasks ?? [])
      .map((t) => ({ id: t.id, at: content.indexOf(t.title) }))
      .filter((match) => match.at >= 0)
      .sort((a, b) => a.at - b.at);

    return must(found[0], `a Task title in the row "${content}"`).id;
  };
  const rowOf = (id: string): HTMLElement =>
    must(
      rowElements().find((row) => idOf(row) === id),
      `the row of ${id}`,
    );
  const above = (): string[] =>
    rowElements()
      .filter((row) => follows(row, must(lineElement(), 'the line')))
      .map(idOf);
  const below = (): string[] =>
    rowElements()
      .filter((row) => follows(must(lineElement(), 'the line'), row))
      .map(idOf);

  const button = (name: string): HTMLButtonElement | undefined =>
    Array.from(root().querySelectorAll('button')).find((b) => nameOf(b) === name);
  const click = async (name: string): Promise<void> => {
    must(button(name), `the button "${name}"`).click();
    await settle();
  };
  const takeOff = (t: Task): Promise<void> => click(`Take off today: ${t.title}`);
  const addTo = (t: Task): Promise<void> => click(`Add to today: ${t.title}`);
  const start = (): HTMLButtonElement | undefined => button('Start the day');
  const startDisabled = (): boolean => {
    const b = must(start(), 'Start the day');

    return b.disabled || b.getAttribute('aria-disabled') === 'true';
  };

  const grip = (t: Task): HTMLButtonElement | undefined => button(`Move ${t.title}`);
  const press = async (t: Task, key: 'ArrowUp' | 'ArrowDown'): Promise<KeyboardEvent> => {
    const handle = must(grip(t), `the grip of ${t.id}`);
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });

    handle.focus();
    handle.dispatchEvent(event);
    await settle();

    return event;
  };

  const statuses = (): string[] => all('[role="status"]').map((el) => squash(el.textContent));

  // In document order: the list above the line, then the one below it.
  const dropLists = () =>
    fixture.debugElement
      .queryAll(By.directive(CdkDropList))
      .map((found) => found.injector.get(CdkDropList));
  const drags = () =>
    fixture.debugElement.queryAll(By.directive(CdkDrag)).map((found) => ({
      element: found.nativeElement as HTMLElement,
      drag: found.injector.get(CdkDrag),
    }));
  const dragsOf = (id: string) => {
    const row = rowOf(id);

    return drags().filter(({ element }) => element.contains(row) || row.contains(element));
  };
  /** Drops the Task's row at `index` of the list, as cdk reports it on the list it lands in. */
  const drop = async (t: Task, to: 'above' | 'below', index: number): Promise<void> => {
    const from = above().includes(t.id) ? 'above' : 'below';
    const previousIndex = (from === 'above' ? above() : below()).indexOf(t.id);
    const lists = dropLists();

    expect(lists).toHaveLength(2);

    const listOf = (side: 'above' | 'below') => must(lists[side === 'above' ? 0 : 1]);
    const container = listOf(to);
    const event = {
      item: must(dragsOf(t.id)[0], `the drag of ${t.id}`).drag,
      container,
      previousContainer: listOf(from),
      previousIndex,
      currentIndex: index,
      isPointerOverContainer: true,
      distance: { x: 0, y: 0 },
      dropPoint: { x: 0, y: 0 },
      event: new MouseEvent('mouseup'),
    } as unknown as CdkDragDrop<unknown>;

    container.dropped.emit(event);
    await settle();
  };

  const lastSave = (): [number, string[]] => {
    const call = must(save.mock.calls.at(-1), 'a save');

    return [call[0], [...call[1]]];
  };

  const section = (): HTMLElement | null =>
    root().querySelector('section.asys-collapsible-section');

  return {
    state,
    status,
    clockNow,
    refresh,
    message,
    save,
    lastSave,
    draft,
    settle,
    revisit,
    root,
    text,
    all,
    withText,
    heading,
    picker,
    pressed,
    chooseTime,
    typeOther,
    fixture: () => fixture,
    lineElement,
    line,
    lineWarns,
    rowOf,
    above,
    below,
    button,
    takeOff,
    addTo,
    start,
    startDisabled,
    click,
    grip,
    press,
    statuses,
    dropLists,
    drags,
    dragsOf,
    drop,
    section,
  };
};

const PROPOSED = ['case', 'surface', 'intake'];

const PROPOSED_BELOW = ['trimmer', 'plaster', 'checklist', 'agentic'];

describe('Today', () => {
  describe('before the day is started', () => {
    it('shows, from the top, the date, the heading, the time, the rows around the line, Start the day and the summary', async () => {
      const { heading, withText, picker, rowOf, lineElement, start } = await setup();
      const order = [
        must(withText('Mon 21 Dec'), 'the date'),
        must(withText("Pick today's Tasks"), 'the heading'),
        must(picker(), 'the picker'),
        must(withText('Today'), 'the Today caption'),
        rowOf('case'),
        rowOf('intake'),
        must(lineElement(), 'the line'),
        must(withText('Not today'), 'the Not today caption'),
        rowOf('trimmer'),
        rowOf('agentic'),
        must(start(), 'Start the day'),
        must(withText('3 Tasks · 55 min · Personal 15 min, Work 40 min'), 'the summary'),
      ];

      expect(heading()).toBe("Pick today's Tasks");

      for (let i = 1; i < order.length; i += 1) {
        const earlier = must(order[i - 1]);
        const later = must(order[i]);

        expect(follows(earlier, later), `${i - 1} comes before ${i}`).toBe(true);
      }
    });

    it("asks for the time with Triage's own Estimate picker, as a ruler of four choices", async () => {
      const { fixture, root } = await setup();
      const pickers = fixture().debugElement.queryAll(By.directive(EstimatePicker));

      expect(pickers).toHaveLength(1);

      const instance = must(pickers[0]).componentInstance as EstimatePicker;
      const legend = root().querySelector('asys-estimate-picker .asys-estimate__legend');
      const cells = Array.from(
        root().querySelectorAll('asys-estimate-picker .asys-estimate__ruler button'),
      ).map((cell) => cell.getAttribute('aria-label'));

      expect(instance.layout()).toBe(EstimateLayout.Ruler);
      expect(instance.choices()).toEqual([30, 60, 120, 240]);
      expect(squash(legend?.textContent)).toBe('How much time for Tasks today?');
      expect(cells).toEqual(['30 min', '1 h', '2 h', '4 h']);
    });

    it('draws Start the day as a large Primary button across the screen', async () => {
      const { start } = await setup();
      const classes = must(start()).classList;

      expect(classes.contains('asys-button--primary')).toBe(true);
      expect(classes.contains('asys-button--large')).toBe(true);
      expect(classes.contains('asys-button--block')).toBe(true);
    });

    it('shows each row with its Area, Importance and Estimate, and a link to the Task', async () => {
      const { rowOf } = await setup();
      const row = rowOf('case');

      expect(visibleText(row)).toContain('Work');
      expect(visibleText(row)).toContain('High');
      expect(visibleText(row)).toContain('15 min');
      expect(row.querySelector('a[href="/tasks/case"]')).not.toBeNull();
      expect(visibleText(rowOf('plaster'))).toContain('1 h');
    });

    it('marks an Overdue Task with a badge', async () => {
      const late = task({
        id: 'tax',
        title: 'File the tax return',
        due: { date: YESTERDAY },
        estimateMinutes: 5,
        createdAt: 12,
      });
      const { rowOf } = await setup({ state: domainState([CASE, late]) });

      expect(squash(rowOf('tax').querySelector('asys-status-badge')?.textContent)).toBe('Overdue');
      expect(rowOf('case').querySelector('asys-status-badge')).toBeNull();
    });

    it('proposes the Picker order up to 1 h, with the other Tasks below the line', async () => {
      const { pressed, above, below, line, save } = await setup();

      expect(pressed()).toEqual(['1 h']);
      expect(above()).toEqual(PROPOSED);
      expect(below()).toEqual(PROPOSED_BELOW);
      expect(line()).toBe('55 min of 1 h');
      expect(save).not.toHaveBeenCalled();
    });

    it('starts at the time of the last stored Day plan, of whichever day', async () => {
      const state = withPlan(domainState(), planOf(120, ['agentic'], YESTERDAY));
      const { heading, pressed, above, below, line } = await setup({ state });

      expect(heading()).toBe("Pick today's Tasks");
      expect(pressed()).toEqual(['2 h']);
      expect(above()).toEqual(['case', 'surface', 'intake', 'trimmer']);
      expect(below()).toEqual(['plaster', 'checklist', 'agentic']);
      expect(line()).toBe('1 h 10 of 2 h');
    });

    it("starts from the draft of today, its time over the stored plan's", async () => {
      const { pressed, above, below } = await setup({
        state: withPlan(domainState(), planOf(120, ['case'], YESTERDAY)),
        draft: draftOf(
          30,
          ['agentic'],
          ['case', 'surface', 'intake', ...PROPOSED_BELOW.slice(0, 3)],
        ),
      });

      expect(pressed()).toEqual(['30 min']);
      expect(above()).toEqual(['agentic']);
      expect(below()).toEqual(['case', 'surface', 'intake', 'trimmer', 'plaster', 'checklist']);
    });

    it('drops a draft of another date', async () => {
      const { pressed, above, below } = await setup({
        draft: draftOf(240, ['agentic'], [...PROPOSED, ...PROPOSED_BELOW.slice(0, 3)], YESTERDAY),
      });

      expect(pressed()).toEqual(['1 h']);
      expect(above()).toEqual(PROPOSED);
      expect(below()).toEqual(PROPOSED_BELOW);
    });
  });

  describe('choosing the time before the start', () => {
    it("cuts the line again over the person's order, not the Picker order", async () => {
      const { takeOff, chooseTime, above, below } = await setup();

      await takeOff(CASE);
      // The order is now surface, intake, case, trimmer and so on.
      await chooseTime('30 min');

      expect(above()).toEqual(['surface']);
      expect(below()).toEqual(['intake', 'case', ...PROPOSED_BELOW]);

      await chooseTime('2 h');

      expect(above()).toEqual(['surface', 'intake', 'case', 'trimmer']);
      expect(below()).toEqual(['plaster', 'checklist', 'agentic']);
    });

    it('saves nothing', async () => {
      const { chooseTime, save } = await setup();

      await chooseTime('4 h');

      expect(save).not.toHaveBeenCalled();
    });

    it('keeps the line and the total while Other is empty, and cannot start the day', async () => {
      const { typeOther, above, below, line, startDisabled } = await setup();

      await typeOther('');

      expect(above()).toEqual(PROPOSED);
      expect(below()).toEqual(PROPOSED_BELOW);
      expect(line()).toBe('55 min of 1 h');
      expect(startDisabled()).toBe(true);
    });

    it('cuts the line at a number of minutes typed in Other', async () => {
      const { typeOther, above, line, startDisabled } = await setup();

      await typeOther('45');

      expect(above()).toEqual(['case', 'surface']);
      expect(line()).toBe('30 min of 45 min');
      expect(startDisabled()).toBe(false);
    });
  });

  describe('the move button', () => {
    it('takes a Task off with everything it blocks, to the top of the rows below in their order', async () => {
      const { takeOff, above, below } = await setup({
        draft: draftOf(
          240,
          ['case', 'surface', 'plaster'],
          ['intake', 'trimmer', 'checklist', 'agentic'],
        ),
      });

      await takeOff(SURFACE);

      expect(above()).toEqual(['case']);
      expect(below()).toEqual(['surface', 'plaster', 'intake', 'trimmer', 'checklist', 'agentic']);
    });

    it('adds a Task last above the line, with its blockers', async () => {
      const { addTo, above, below } = await setup({
        draft: draftOf(
          60,
          ['case'],
          ['surface', 'intake', 'trimmer', 'plaster', 'checklist', 'agentic'],
        ),
      });

      await addTo(PLASTER);

      expect(above()).toEqual(['case', 'surface', 'plaster']);
      expect(below()).toEqual(['intake', 'trimmer', 'checklist', 'agentic']);
    });

    it('keeps the draft as the screen shows it', async () => {
      const { takeOff, draft } = await setup();

      await takeOff(CASE);

      expect(draft.value()).toEqual(
        draftOf(60, ['surface', 'intake'], ['case', ...PROPOSED_BELOW]),
      );
    });

    it('keeps the time and the order over a visit to another screen', async () => {
      const { takeOff, chooseTime, revisit, pressed, above, below } = await setup();

      await chooseTime('2 h');
      await takeOff(CASE);
      const shownAbove = above();
      const shownBelow = below();

      await revisit();

      expect(shownAbove).toEqual(['surface', 'intake', 'trimmer']);
      expect(pressed()).toEqual(['2 h']);
      expect(above()).toEqual(shownAbove);
      expect(below()).toEqual(shownBelow);
    });
  });

  describe('dragging', () => {
    it('drags by the grip only, and only up and down', async () => {
      const { fixture, drags, dropLists, grip } = await setup();
      const handles = fixture()
        .debugElement.queryAll(By.directive(CdkDragHandle))
        .map((found) => found.nativeElement as HTMLElement);

      expect(dropLists()).toHaveLength(2);
      expect(drags()).toHaveLength(BASE_TASKS.length);
      expect(handles).toHaveLength(BASE_TASKS.length);

      for (const t of BASE_TASKS) {
        expect(handles).toContain(grip(t));
      }

      for (const { drag } of drags()) {
        expect(drag.lockAxis ?? drag.dropContainer?.lockAxis).toBe('y');
      }
    });

    it('reorders within the rows above the line', async () => {
      const { drop, above, below, save } = await setup();

      await drop(INTAKE, 'above', 0);

      expect(above()).toEqual(['intake', 'case', 'surface']);
      expect(below()).toEqual(PROPOSED_BELOW);
      expect(save).not.toHaveBeenCalled();
    });

    it('plans a Task dragged up at the place it is dropped', async () => {
      const { drop, above, below } = await setup();

      await drop(CHECKLIST, 'above', 1);

      expect(above()).toEqual(['case', 'checklist', 'surface', 'intake']);
      expect(below()).toEqual(['trimmer', 'plaster', 'agentic']);
    });

    it('brings the blockers along with a Task dragged up', async () => {
      const { drop, above } = await setup({
        draft: draftOf(
          60,
          ['case'],
          ['surface', 'intake', 'trimmer', 'plaster', 'checklist', 'agentic'],
        ),
      });

      await drop(PLASTER, 'above', 0);

      expect(above()).toEqual(['surface', 'plaster', 'case']);
    });

    it('takes a Task dragged down off, with everything it blocks', async () => {
      const { drop, above, below } = await setup({
        draft: draftOf(
          240,
          ['case', 'surface', 'plaster'],
          ['intake', 'trimmer', 'checklist', 'agentic'],
        ),
      });

      await drop(SURFACE, 'below', 1);

      expect(above()).toEqual(['case']);
      expect([...below()].sort()).toEqual(
        ['agentic', 'checklist', 'intake', 'plaster', 'surface', 'trimmer'].sort(),
      );
    });

    it('changes nothing when a row is dropped within the rows below', async () => {
      const { drop, above, below } = await setup();

      await drop(AGENTIC, 'below', 0);

      expect(above()).toEqual(PROPOSED);
      expect(below()).toEqual(PROPOSED_BELOW);
    });

    it('takes a drop while nothing is above the line', async () => {
      const { drop, above, dropLists } = await setup({
        draft: draftOf(60, [], [...PROPOSED, ...PROPOSED_BELOW]),
      });

      expect(dropLists()).toHaveLength(2);

      await drop(INTAKE, 'above', 0);

      expect(above()).toEqual(['intake']);
    });
  });

  describe('moving with the keyboard', () => {
    it('names each grip after its Task', async () => {
      const { grip } = await setup();

      for (const t of BASE_TASKS) {
        expect(grip(t), t.id).toBeDefined();
      }
    });

    it('swaps a Task with the one before it on Arrow Up, and says its new place', async () => {
      const { press, above, statuses, grip } = await setup();

      const event = await press(INTAKE, 'ArrowUp');

      expect(event.defaultPrevented).toBe(true);
      expect(above()).toEqual(['case', 'intake', 'surface']);
      expect(statuses()).toContain('Intranet: Intake gesprek is number 2 of 3 today.');
      expect(document.activeElement).toBe(grip(INTAKE));
    });

    it('swaps a Task with the one after it on Arrow Down, and says its new place', async () => {
      const { press, above, statuses, grip } = await setup();

      const event = await press(CASE, 'ArrowDown');

      expect(event.defaultPrevented).toBe(true);
      expect(above()).toEqual(['surface', 'case', 'intake']);
      expect(statuses()).toContain('Klant case WebMCP Bart is number 2 of 3 today.');
      expect(document.activeElement).toBe(grip(CASE));
    });

    it('takes the last Task above the line off on Arrow Down', async () => {
      const { press, above, below, statuses, grip } = await setup();

      await press(INTAKE, 'ArrowDown');

      expect(above()).toEqual(['case', 'surface']);
      expect(below()).toEqual(['intake', ...PROPOSED_BELOW]);
      expect(statuses()).toContain('Intranet: Intake gesprek is not in today.');
      expect(document.activeElement).toBe(grip(INTAKE));
    });

    it('plans the first Task below the line last on Arrow Up', async () => {
      const { press, above, below, statuses, grip } = await setup();

      await press(TRIMMER, 'ArrowUp');

      expect(above()).toEqual([...PROPOSED, 'trimmer']);
      expect(below()).toEqual(['plaster', 'checklist', 'agentic']);
      expect(statuses()).toContain('Trimmer voor Ivy zoeken is in today.');
      expect(document.activeElement).toBe(grip(TRIMMER));
    });

    it('takes another row below straight above the line on Arrow Up', async () => {
      const { press, above, below, grip } = await setup();

      await press(CHECKLIST, 'ArrowUp');

      expect(above()).toEqual([...PROPOSED, 'checklist']);
      expect(below()).toEqual(['trimmer', 'plaster', 'agentic']);
      expect(document.activeElement).toBe(grip(CHECKLIST));
    });

    it('does nothing on Arrow Down below the line, or on Arrow Up at the top', async () => {
      const { press, above, below } = await setup();

      await press(TRIMMER, 'ArrowDown');
      await press(CHECKLIST, 'ArrowDown');
      await press(CASE, 'ArrowUp');

      expect(above()).toEqual(PROPOSED);
      expect(below()).toEqual(PROPOSED_BELOW);
    });
  });

  describe('announcing a move by button', () => {
    it('says a Task is in today', async () => {
      const { addTo, statuses } = await setup();

      await addTo(CHECKLIST);

      expect(statuses()).toContain('Samenleving contact checklist is in today.');
    });

    it('names the blocker that came along', async () => {
      const { addTo, statuses } = await setup({
        draft: draftOf(
          60,
          ['case'],
          ['surface', 'intake', 'trimmer', 'plaster', 'checklist', 'agentic'],
        ),
      });

      await addTo(PLASTER);

      expect(statuses()).toContain(
        'Stucadoor zoeken is in today, with Oppervlakte voor stucadoor.',
      );
    });

    it('names no blocker that was in today already', async () => {
      const { addTo, statuses } = await setup();

      await addTo(PLASTER);

      expect(statuses()).toContain('Stucadoor zoeken is in today.');
    });

    it('joins two blockers that came along with "and"', async () => {
      const state = domainState(BASE_TASKS, {
        links: [PLASTER_WAITS, { id: 'l3', taskId: 'plaster', blockerId: 'trimmer' }],
      });
      const { addTo, statuses } = await setup({
        state,
        draft: draftOf(
          60,
          ['case'],
          ['surface', 'intake', 'trimmer', 'plaster', 'checklist', 'agentic'],
        ),
      });

      await addTo(PLASTER);

      expect(statuses()).toContain(
        'Stucadoor zoeken is in today, with Oppervlakte voor stucadoor and Trimmer voor Ivy zoeken.',
      );
    });

    it('says a Task is not in today', async () => {
      const { takeOff, statuses } = await setup();

      await takeOff(CASE);

      expect(statuses()).toContain('Klant case WebMCP Bart is not in today.');
    });

    it('names the Tasks that went off with it', async () => {
      const { takeOff, statuses } = await setup({
        draft: draftOf(
          240,
          ['case', 'surface', 'plaster'],
          ['intake', 'trimmer', 'checklist', 'agentic'],
        ),
      });

      await takeOff(SURFACE);

      expect(statuses()).toContain(
        'Oppervlakte voor stucadoor is not in today. Stucadoor zoeken went with it.',
      );
    });
  });

  describe('a Task that is not Available yet', () => {
    const state = domainState([...BASE_TASKS, PLUMBER]);

    it('says below the line why it waits', async () => {
      const { rowOf } = await setup({ state });

      expect(squash(rowOf('plaster').textContent)).toContain(
        'Blocked by Oppervlakte voor stucadoor',
      );
      expect(squash(rowOf('plumber').textContent)).toContain('Available from today 18:00');
      expect(squash(rowOf('trimmer').textContent)).not.toContain('Blocked by');
    });

    it('says above the line what a Blocked Task comes after, and when another is Available', async () => {
      const { addTo, rowOf } = await setup({ state });

      await addTo(PLASTER);
      await addTo(PLUMBER);

      expect(squash(rowOf('plaster').textContent)).toContain('After Oppervlakte voor stucadoor');
      expect(squash(rowOf('plaster').textContent)).not.toContain('Blocked by');
      expect(squash(rowOf('plumber').textContent)).toContain('Available from today 18:00');
      expect(squash(rowOf('surface').textContent)).not.toContain('After');
    });

    it('joins two blockers with "and"', async () => {
      const { rowOf } = await setup({
        state: domainState(BASE_TASKS, {
          links: [PLASTER_WAITS, { id: 'l3', taskId: 'plaster', blockerId: 'trimmer' }],
        }),
        draft: draftOf(
          240,
          ['surface', 'trimmer', 'plaster'],
          ['case', 'intake', 'checklist', 'agentic'],
        ),
      });

      expect(squash(rowOf('plaster').textContent)).toContain(
        'After Oppervlakte voor stucadoor and Trimmer voor Ivy zoeken',
      );
    });
  });

  describe('the line', () => {
    it('is not over when the total equals the time', async () => {
      const { line, lineWarns } = await setup({
        draft: draftOf(60, ['checklist', 'surface'], ['case', 'intake', 'trimmer', 'agentic']),
      });

      expect(line()).toBe('1 h of 1 h');
      expect(lineWarns()).toBe(false);
    });

    it('says how far the total is over, and lets the day start all the same', async () => {
      const { addTo, line, lineWarns, startDisabled, click, lastSave } = await setup();

      await addTo(TRIMMER);

      expect(line()).toBe('1 h 10 of 1 h, 10 min over');
      expect(lineWarns()).toBe(true);
      expect(startDisabled()).toBe(false);

      await click('Start the day');

      expect(lastSave()).toEqual([60, [...PROPOSED, 'trimmer']]);
    });
  });

  describe('the summary', () => {
    it.each([
      [['case', 'surface', 'intake'], '3 Tasks · 55 min · Personal 15 min, Work 40 min'],
      [
        ['checklist', 'case', 'surface'],
        '3 Tasks · 1 h 15 · Personal 15 min, Work 15 min, No Area 45 min',
      ],
      [['case'], '1 Task · 15 min · Work 15 min'],
      [['case', 'intake'], '2 Tasks · 40 min · Work 40 min'],
      [['checklist'], '1 Task · 45 min · No Area 45 min'],
      [[], 'Nothing picked yet'],
    ])('reads %j as "%s"', async (picked, expected) => {
      const rest = BASE_TASKS.map((t) => t.id).filter((id) => !picked.includes(id));
      const { withText } = await setup({ draft: draftOf(60, picked, rest) });

      expect(withText(expected)).toBeDefined();
    });
  });

  describe('Start the day', () => {
    it('saves the time and the Tasks above the line, keeps the draft for a failed save and goes to Now', async () => {
      const { takeOff, click, save, lastSave, draft } = await setup();

      await takeOff(CASE);
      await click('Start the day');

      expect(save).toHaveBeenCalledTimes(1);
      expect(lastSave()).toEqual([60, ['surface', 'intake']]);
      expect(draft.value()).toMatchObject({ minutes: 60, above: ['surface', 'intake'] });
      expect(TestBed.inject(Router).url).toBe('/now');
    });

    it('is disabled while nothing is above the line', async () => {
      const { startDisabled, start, settle, save, line, withText } = await setup({
        draft: draftOf(60, [], [...PROPOSED, ...PROPOSED_BELOW]),
      });

      expect(startDisabled()).toBe(true);
      expect(line()).toBe('0 min of 1 h');
      expect(withText('Nothing picked yet')).toBeDefined();

      must(start()).click();
      await settle();

      expect(save).not.toHaveBeenCalled();
    });
  });

  describe('a draft while the Tasks change', () => {
    const fresh = task({
      id: 'fresh',
      title: 'Buy a doormat',
      importance: Importance.High,
      estimateMinutes: 5,
      createdAt: 20,
    });

    it('loses a Done or Dropped Task and gets a newly triaged one at the end below', async () => {
      const { takeOff, state, settle, above, below } = await setup();

      await takeOff(CASE);
      state.set(
        domainState([
          CASE,
          SURFACE,
          done(INTAKE),
          { ...TRIMMER, status: TaskStatus.Dropped, closedAt: T0 },
          PLASTER,
          CHECKLIST,
          AGENTIC,
          fresh,
        ]),
      );
      await settle();

      expect(above()).toEqual(['surface']);
      expect(below()).toEqual(['case', 'plaster', 'checklist', 'agentic', 'fresh']);
    });

    it('loses a Task that can no longer be done today', async () => {
      const { takeOff, state, settle, above, below } = await setup();

      await takeOff(CASE);
      state.update((s) =>
        withTask(withTask(must(s), 'intake', { availableFrom: { date: TOMORROW } }), 'checklist', {
          availableFrom: { date: TOMORROW },
        }),
      );
      await settle();

      expect(above()).toEqual(['surface']);
      expect(below()).toEqual(['case', 'trimmer', 'plaster', 'agentic']);
    });
  });

  describe('once the day is started', () => {
    it("shows the plan in order, with the other Tasks below in the Picker's order", async () => {
      const { heading, start, pressed, above, below, line, withText } = await setup({
        state: startedState(120, ['intake', 'case']),
      });

      expect(heading()).toBe("Today's Tasks");
      expect(start()).toBeUndefined();
      expect(pressed()).toEqual(['2 h']);
      expect(above()).toEqual(['intake', 'case']);
      expect(below()).toEqual(['surface', 'trimmer', 'plaster', 'checklist', 'agentic']);
      expect(line()).toBe('40 min of 2 h');
      expect(withText('2 Tasks · 40 min · Work 40 min')).toBeDefined();
    });

    it('saves another time at once and leaves the rows alone', async () => {
      const { chooseTime, save, lastSave, above, below, line, lineWarns } = await setup({
        state: startedState(120, ['intake', 'case']),
      });

      await chooseTime('30 min');

      expect(save).toHaveBeenCalledTimes(1);
      expect(lastSave()).toEqual([30, ['intake', 'case']]);
      expect(above()).toEqual(['intake', 'case']);
      expect(below()).toEqual(['surface', 'trimmer', 'plaster', 'checklist', 'agentic']);
      expect(line()).toBe('40 min of 30 min, 10 min over');
      expect(lineWarns()).toBe(true);
    });

    it('saves nothing while Other is empty', async () => {
      const { typeOther, save, line } = await setup({
        state: startedState(120, ['intake', 'case']),
      });

      await typeOther('');

      expect(save).not.toHaveBeenCalled();
      expect(line()).toBe('40 min of 2 h');
    });

    it('saves a Task taken off with the move button', async () => {
      const { takeOff, save, lastSave, above } = await setup({
        state: startedState(120, ['surface', 'case', 'plaster']),
      });

      await takeOff(SURFACE);

      expect(save).toHaveBeenCalledTimes(1);
      expect(lastSave()).toEqual([120, ['case']]);
      expect(above()).toEqual(['case']);
    });

    it('saves a Task added with the move button', async () => {
      const { addTo, save, lastSave } = await setup({
        state: startedState(120, ['intake', 'case']),
      });

      await addTo(PLASTER);

      expect(save).toHaveBeenCalledTimes(1);
      expect(lastSave()).toEqual([120, ['intake', 'case', 'surface', 'plaster']]);
    });

    it('saves a drag', async () => {
      const { drop, save, lastSave, above } = await setup({
        state: startedState(120, ['intake', 'case']),
      });

      await drop(CASE, 'above', 0);

      expect(save).toHaveBeenCalledTimes(1);
      expect(lastSave()).toEqual([120, ['case', 'intake']]);
      expect(above()).toEqual(['case', 'intake']);
    });

    it('saves nothing for a drop within the rows below', async () => {
      const { drop, save } = await setup({ state: startedState(120, ['intake', 'case']) });

      await drop(AGENTIC, 'below', 0);

      expect(save).not.toHaveBeenCalled();
    });

    it('saves a move by key, and announces it', async () => {
      const { press, save, lastSave, statuses, grip } = await setup({
        state: startedState(120, ['intake', 'case']),
      });

      await press(INTAKE, 'ArrowDown');

      expect(save).toHaveBeenCalledTimes(1);
      expect(lastSave()).toEqual([120, ['case', 'intake']]);
      expect(statuses()).toContain('Intranet: Intake gesprek is number 2 of 2 today.');
      expect(document.activeElement).toBe(grip(INTAKE));
    });

    it("shows the saver's message in the status region under the heading", async () => {
      const { message, settle, all } = await setup({
        state: startedState(120, ['intake', 'case']),
      });

      message.set('ASYS cannot reach the server. Try again.');
      await settle();

      const region = must(
        all('[role="status"]').find(
          (el) => squash(el.textContent) === 'ASYS cannot reach the server. Try again.',
        ),
        'the status region with the message',
      );

      expect(follows(must(all('h1')[0]), region)).toBe(true);
    });

    it('links to Now under the summary', async () => {
      const { all, withText } = await setup({ state: startedState(120, ['intake', 'case']) });
      const link = must(
        all('a[href="/now"]').find((a) => squash(a.textContent) === 'Go to Now'),
        'Go to Now',
      );

      expect(follows(must(withText('2 Tasks · 40 min · Work 40 min')), link)).toBe(true);
    });

    it('has no Go to Now link before the start', async () => {
      const { all } = await setup();

      expect(all('a[href="/now"]')).toHaveLength(0);
    });
  });

  describe('a Done Task in the plan', () => {
    const tasks = [CASE, SURFACE, done(INTAKE), TRIMMER, PLASTER, CHECKLIST, AGENTIC];
    const state = startedState(120, ['case', 'intake', 'surface'], tasks);

    it('stays above the line at its place and counts in the total', async () => {
      const { above, below, line, withText } = await setup({ state });

      expect(above()).toEqual(['case', 'intake', 'surface']);
      expect(below()).not.toContain('intake');
      expect(line()).toBe('55 min of 2 h');
      expect(withText('3 Tasks · 55 min · Personal 15 min, Work 40 min')).toBeDefined();
    });

    it('has a check instead of a grip, no link, no move button, and does not drag', async () => {
      const { rowOf, grip, button, dragsOf } = await setup({ state });
      const row = rowOf('intake');

      expect(row.querySelector('svg[data-icon="check"]')).not.toBeNull();
      expect(row.querySelector('a')).toBeNull();
      expect(grip(INTAKE)).toBeUndefined();
      expect(button(`Take off today: ${INTAKE.title}`)).toBeUndefined();
      expect(button(`Add to today: ${INTAKE.title}`)).toBeUndefined();
      expect(dragsOf('intake').filter(({ drag }) => !drag.disabled)).toHaveLength(0);
      expect(dragsOf('case').filter(({ drag }) => !drag.disabled)).toHaveLength(1);
    });

    it('is sent along with every save', async () => {
      const { chooseTime, addTo, lastSave } = await setup({ state });

      await chooseTime('4 h');

      expect(lastSave()).toEqual([240, ['case', 'intake', 'surface']]);

      await addTo(TRIMMER);

      expect(lastSave()).toEqual([240, ['case', 'intake', 'surface', 'trimmer']]);
    });
  });

  describe('Not possible today', () => {
    const tasks = [...BASE_TASKS, PASSPORT, COLOUR, PAINT];
    const state = domainState(tasks, { links: [PLASTER_WAITS, PAINT_WAITS] });

    it('holds the Tasks that cannot be done today in a closed section with their count', async () => {
      const { section, rowOf, above, below } = await setup({ state });
      const card = must(section(), 'the section');
      const header = must(card.querySelector('button'), 'the section header');

      expect(card.getAttribute('aria-label')).toBe('Not possible today');
      expect(visibleText(header)).toContain('Not possible today');
      expect(visibleText(header)).toContain('2');
      expect(header.getAttribute('aria-expanded')).toBe('false');
      expect([...above(), ...below()]).not.toContain('passport');
      expect([...above(), ...below()]).not.toContain('paint');
      expect(rowOf('case')).toBeDefined();
    });

    it('lists each as a waiting Task row linked to its editor, with its reason', async () => {
      const { section, settle } = await setup({ state });

      must(must(section()).querySelector('button')).click();
      await settle();

      const rows = Array.from(must(section()).querySelectorAll('a.asys-task-row'));

      expect(must(section()).querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
      expect(rows.map((row) => row.getAttribute('href'))).toEqual([
        '/tasks/passport',
        '/tasks/paint',
      ]);
      expect(rows.every((row) => row.classList.contains('asys-task-row--waiting'))).toBe(true);
      expect(squash(rows[0]?.textContent)).toContain('Renew the passport');
      expect(squash(rows[0]?.textContent)).toContain('Available from tomorrow');
      expect(squash(rows[1]?.textContent)).toContain('Order paint');
      expect(squash(rows[1]?.textContent)).toContain('Blocked by Pick a colour');
    });

    it('stays once the day is started', async () => {
      const { section } = await setup({
        state: withPlan(state, planOf(60, ['case'])),
      });

      expect(section()?.getAttribute('aria-label')).toBe('Not possible today');
    });

    it('is absent when every Task can be done today', async () => {
      const { section, text } = await setup();

      expect(section()).toBeNull();
      expect(text()).not.toContain('Not possible today');
    });
  });

  describe('with nothing to plan', () => {
    const NOTHING = 'No Tasks to plan. Capture one, or triage your Inbox.';

    it('has the heading and the text, and no time, line or Start the day', async () => {
      const { heading, withText, picker, lineElement, start, section, root } = await setup({
        state: domainState([], { links: [] }),
      });

      expect(heading()).toBe("Pick today's Tasks");
      expect(withText(NOTHING)).toBeDefined();
      expect(picker()).toBeNull();
      expect(lineElement()).toBeNull();
      expect(start()).toBeUndefined();
      expect(section()).toBeNull();
      expect(root().querySelector('a[href="/inbox"]')).toBeNull();
    });

    it.each([
      [[COLOUR], '1 Task waits for Triage.'],
      [
        [COLOUR, task({ id: 'nap', title: 'Plan a nap', estimateMinutes: null })],
        '2 Tasks wait for Triage.',
      ],
    ])('links to the Inbox when it holds Tasks', async (tasks, expected) => {
      const { root, withText } = await setup({ state: domainState(tasks, { links: [] }) });

      expect(withText(NOTHING)).toBeDefined();
      expect(squash(root().querySelector('a[href="/inbox"]')?.textContent)).toBe(expected);
    });

    it('still shows what is not possible today', async () => {
      const { withText, section, picker } = await setup({
        state: domainState([PASSPORT], { links: [] }),
      });

      expect(withText(NOTHING)).toBeDefined();
      expect(picker()).toBeNull();
      expect(section()?.getAttribute('aria-label')).toBe('Not possible today');
    });
  });

  describe('without state', () => {
    it('shows the loading line', async () => {
      const { root, text, picker, start } = await setup({
        state: null,
        status: SyncStatus.Loading,
      });

      expect(root().querySelector('asys-load-state')).not.toBeNull();
      expect(text()).toContain('Loading…');
      expect(picker()).toBeNull();
      expect(start()).toBeUndefined();
    });

    it('offers to try again when loading failed', async () => {
      const { root, click, refresh } = await setup({ state: null, status: SyncStatus.Failed });

      expect(root().querySelector('asys-load-state [role="alert"]')).not.toBeNull();

      await click('Try again');

      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('shows the screen once the state arrives', async () => {
      const { state, settle, root, above } = await setup({
        state: null,
        status: SyncStatus.Loading,
      });

      state.set(domainState());
      await settle();

      expect(root().querySelector('asys-load-state')).toBeNull();
      expect(above()).toEqual(PROPOSED);
    });
  });

  describe('without a reload', () => {
    it('goes back to picking when the day rolls over at midnight', async () => {
      const { clockNow, settle, heading, withText, start, pressed } = await setup({
        state: startedState(120, ['intake', 'case']),
      });

      clockNow.set(AFTER_MIDNIGHT);
      await settle();

      expect(heading()).toBe("Pick today's Tasks");
      expect(withText('Tue 22 Dec')).toBeDefined();
      expect(start()).toBeDefined();
      expect(pressed()).toEqual(['2 h']);
    });

    it("drops yesterday's draft when the day rolls over", async () => {
      const { takeOff, clockNow, settle, above, below } = await setup();

      await takeOff(CASE);
      clockNow.set(AFTER_MIDNIGHT);
      await settle();

      expect(above()).toEqual(PROPOSED);
      expect(below()).toEqual(PROPOSED_BELOW);
    });

    it('follows a Day plan started on another device', async () => {
      const { state, settle, heading, start, pressed, above } = await setup();

      state.update((s) => withPlan(must(s), planOf(30, ['agentic', 'case'])));
      await settle();

      expect(heading()).toBe("Today's Tasks");
      expect(start()).toBeUndefined();
      expect(pressed()).toEqual(['30 min']);
      expect(above()).toEqual(['agentic', 'case']);
    });
  });
});
