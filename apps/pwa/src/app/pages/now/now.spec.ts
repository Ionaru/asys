// SPDX-License-Identifier: EUPL-1.2
import {
  computed,
  ErrorHandler,
  signal,
  type AnimationCallbackEvent,
  type DebugElement,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import {
  CommandTag,
  currentArea,
  currentDayPlan,
  currentPlannedTasks,
  Importance,
  IsoWeekday,
  pick,
  pickNow,
  RejectedReason,
  summariseDayPlan,
  TaskKind,
  TaskStatus,
  waitingSummary,
  type ActiveHours,
  type Area,
  type AreaPick,
  type Command,
  type DayPlan,
  type DomainState,
  type Instant,
  type Task,
} from '@asys/domain';

import { CommandOutcomeTag, type CommandOutcome } from '../../core/api/data-api';
import { AreaPickStore } from '../../core/data/area-pick-store';
import { DayFinishes } from '../../core/data/day-finish';
import { DayPlanSaver } from '../../core/data/day-plan-saver';
import { outcomeMessage } from '../../core/data/outcome-message';
import { DataStore, SyncStatus } from '../../core/data/data-store';
import {
  DoneOrigin,
  UndoKind,
  UndoWindow,
  type UndoFailure,
  type Undone,
  type PendingUndo,
} from '../../core/data/undo-window';
import { Clock } from '../../core/platform/clock';
import { Haptics } from '../../core/platform/haptics';
import { Ids } from '../../core/platform/ids';
import { Motion, MotionDuration, MotionEasing } from '../../core/platform/motion';
import { TaskMorph } from '../../core/platform/task-morph';
import { SwipeActions } from '../../components/organisms/swipe-actions/swipe-actions';
import { Now } from './now';

const ZONE = 'Europe/Amsterdam';

// Sunday 4 October 2026, 10:00 in Amsterdam.
const T0 = Date.parse('2026-10-04T08:00:00.000Z') as Instant;

const MINUTE = 60_000;

const APPLIED: CommandOutcome = { _tag: CommandOutcomeTag.Applied, seq: 1 };

const FAILED: CommandOutcome = { _tag: CommandOutcomeTag.Failed, status: 0 };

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

const domainState = (tasks: readonly Task[], extra: Partial<DomainState> = {}): DomainState => ({
  tasks,
  links: [],
  areas: [],
  reviewItems: [],
  settings: { timeZone: ZONE, urgencyWindowDays: 2, dayPlan: null },
  ...extra,
});

// Overdue, so it ranks first.
const INVOICE = task({
  id: 'invoice',
  title: 'Pay the invoice',
  due: { date: '2026-10-01' },
  estimateMinutes: 30,
  importance: Importance.Normal,
  createdAt: 1,
});

const DENTIST = task({
  id: 'dentist',
  title: 'Call the dentist',
  estimateMinutes: 20,
  importance: Importance.Normal,
  createdAt: 2,
});

const PLANTS = task({
  id: 'plants',
  title: 'Water the plants',
  estimateMinutes: 1,
  importance: Importance.Low,
  createdAt: 3,
});

const FLIGHTS = task({
  id: 'flights',
  title: 'Book flights',
  availableFrom: { date: '2026-10-10' },
  estimateMinutes: 10,
  createdAt: 4,
});

// Available from tomorrow 09:00 in the test zone, so Waiting reads "Next Available tomorrow 09:00".
const VISA = task({
  id: 'visa',
  title: 'Collect the visa',
  availableFrom: { date: '2026-10-05', time: '09:00' },
  estimateMinutes: 15,
  createdAt: 6,
});

// Overdue and blocked by the dentist call.
const REPORT = task({
  id: 'report',
  title: 'Send the report',
  due: { date: '2026-10-01' },
  estimateMinutes: 45,
  createdAt: 5,
});

const FULL = domainState([INVOICE, DENTIST, PLANTS, FLIGHTS, REPORT], {
  links: [{ id: 'l1', taskId: 'report', blockerId: 'dentist' }],
});

// Active at every minute of the week, so an Area never moves a Task out of the ranking.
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

const HOME = area('home', 'Home');

const must = <T>(value: T | null | undefined, what = 'value'): T => {
  if (value === null || value === undefined) {
    throw new Error(`Missing ${what}`);
  }

  return value;
};

/** What a sighted person reads: the text without the icons and the visually hidden parts. */
const visibleText = (el: Element): string => {
  const copy = el.cloneNode(true) as Element;

  for (const part of Array.from(copy.querySelectorAll('svg, .asys-visually-hidden'))) {
    part.remove();
  }

  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });

  return { promise, resolve };
};

const without = (state: DomainState, ...ids: string[]): DomainState => ({
  ...state,
  tasks: state.tasks.filter((t) => !ids.includes(t.id)),
});

const EXIT_KEYFRAMES = [
  { translate: '0 0', opacity: 1 },
  { translate: '100% 0', opacity: 0 },
];

const RISE_KEYFRAMES = [
  { opacity: 0, translate: '0 8px' },
  { opacity: 1, translate: '0 0' },
];

interface Play {
  readonly el: Element;
  readonly keyframes: unknown;
  readonly options: unknown;
  /** The title the card showed, and the inline opacity it had, when the play started. */
  readonly title: string | null;
  readonly opacity: string | null;
}

/** The handlers of Now that jsdom never reaches through the template. */
interface NowInternals {
  done(task: Task, origin?: DoneOrigin, keyboard?: boolean): unknown;
  expand(event: AnimationCallbackEvent, id: string): unknown;
  collapse(event: AnimationCallbackEvent): unknown;
}

interface SetupOptions {
  readonly state?: DomainState | null;
  readonly status?: SyncStatus;
  /** What `Motion.allowed()` answers; false unless a case needs the exit phase. */
  readonly allowed?: boolean;
  /** Whether `Motion.play` stays pending until `motion.release()`. */
  readonly hold?: boolean;
  /** The value of `UndoWindow.undone` when Now is created. */
  readonly undone?: Undone | null;
  /** Whether Now gets the real `Motion` instead of the fake; `allowed` and `hold` then do nothing. */
  readonly realMotion?: boolean;
  /** The Clock when Now is created; Sunday 4 October 2026, 10:00 in Amsterdam when absent. */
  readonly now?: Instant;
  /** The open Undo window when Now is created, as after a Done made in the Task editor. */
  readonly pending?: PendingUndo | null;
  /** Window keys already claimed when Now is created. */
  readonly claimed?: readonly string[];
}

/** The Undo window of a Done: the same Task gets the same window key, as its command keeps its key. */
const pendingDone = (done: Task, origin: DoneOrigin = DoneOrigin.Button): PendingUndo => ({
  taskId: done.id,
  title: done.title,
  kind: UndoKind.Done,
  status: 'Done',
  undoLabel: `Undo Done: ${done.title}`,
  origin,
  remainingMs: 5_000,
  windowKey: `window-${done.id}`,
});

const fakeAnimationEvent = (height = 56) => {
  const target = document.createElement('li');

  Object.defineProperty(target, 'offsetHeight', { configurable: true, value: height });

  const animationComplete = vi.fn();

  return {
    target,
    animationComplete,
    event: { target, animationComplete } as unknown as AnimationCallbackEvent,
  };
};

const swipeOf = (el: DebugElement): SwipeActions => el.componentInstance as SwipeActions;

const setup = async (options: SetupOptions = {}) => {
  const state = signal<DomainState | null>(options.state === undefined ? FULL : options.state);
  const status = signal<SyncStatus>(options.status ?? SyncStatus.Ready);
  const awaitingSync = signal<ReadonlySet<string>>(new Set());
  const clockNow = signal<Instant>(options.now ?? T0);
  const pickSignal = signal<AreaPick | null>(null);
  const currentAreaOf = computed(() => {
    const s = state();

    return s === null ? null : currentArea(s.areas, s.settings, clockNow(), pickSignal());
  });
  const now = computed(() => {
    const s = state();

    return s === null ? null : pickNow(s, clockNow(), currentAreaOf()?.areaIds);
  });
  const dayPlan = computed(() => {
    const s = state();

    return s === null ? null : currentDayPlan(s.settings, clockNow());
  });
  const planned = computed(() => {
    const s = state();

    return s === null ? [] : currentPlannedTasks(s, clockNow());
  });
  const planSummary = computed(() => {
    const s = state();

    return s === null || dayPlan() === null ? null : summariseDayPlan(planned(), s.areas);
  });
  const saverMessage = signal('');
  const dayPlanSaver = {
    message: saverMessage,
    saving: signal(false),
    clearMessage: () => saverMessage.set(''),
    save: vi.fn<(minutes: number, taskIds: readonly string[]) => void>(),
  };
  const haptics = { tick: vi.fn<() => void>(), celebrate: vi.fn<() => void>() };
  const areaPickStore = {
    current: pickSignal,
    pick: vi.fn<(value: AreaPick) => void>((value) => pickSignal.set(value)),
    clear: vi.fn<() => void>(() => pickSignal.set(null)),
  };
  const sends: ReturnType<typeof deferred<CommandOutcome>>[] = [];
  const send = vi.fn<(command: Command, key?: string) => Promise<CommandOutcome>>(() => {
    const d = deferred<CommandOutcome>();

    sends.push(d);

    return d.promise;
  });
  const refresh = vi.fn<() => void>();
  let counter = 0;
  const next = vi.fn<() => string>(() => `key-${++counter}`);
  const handleError = vi.fn<(error: unknown) => void>();
  const pending = signal<PendingUndo | null>(options.pending ?? null);
  const undone = signal<Undone | null>(options.undone ?? null);
  const failure = signal<UndoFailure | null>(null);
  // As a hold would: the Task disappears from the state at once. With a Day plan, a planned Task stays as
  // Done, and the Undo window opens.
  const complete = vi.fn<(task: Task, origin: DoneOrigin) => void>((done, origin) => {
    const stored = state()?.settings.dayPlan ?? null;

    if (stored === null || !stored.items.some((item) => item.taskId === done.id)) {
      state.update((s) => (s === null ? s : without(s, done.id)));
    } else {
      state.update((s) =>
        s === null
          ? s
          : {
              ...s,
              tasks: s.tasks.map((t) =>
                t.id === done.id ? { ...t, status: TaskStatus.Done, closedAt: clockNow() } : t,
              ),
            },
      );
    }

    if (stored !== null) {
      pending.set(pendingDone(done, origin));
    }
  });
  const requestFocus = vi.fn<() => void>();
  const undoWindow = { complete, requestFocus, pending, failure: failure.asReadonly(), undone };
  const plays: Play[] = [];
  const held: ReturnType<typeof deferred<void>>[] = [];
  let holding = options.hold ?? false;
  const play = vi.fn((el: Element, keyframes: unknown, playOptions: unknown): Promise<void> => {
    plays.push({
      el,
      keyframes,
      options: playOptions,
      title: el.querySelector('.asys-top-pick__title-text')?.textContent?.trim() ?? null,
      opacity: el instanceof HTMLElement ? el.style.opacity : null,
    });

    if (!holding) {
      return Promise.resolve();
    }

    const d = deferred<void>();

    held.push(d);

    return d.promise;
  });
  const motion = {
    plays,
    play,
    /** Resolves every pending play, and lets later ones resolve at once. */
    release: (): void => {
      holding = false;
      held.splice(0).forEach((d) => d.resolve());
    },
  };

  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      {
        provide: DataStore,
        useValue: {
          state,
          status,
          awaitingSync,
          now,
          currentArea: currentAreaOf,
          dayPlan,
          planned,
          planSummary,
          send,
          refresh,
        },
      },
      { provide: DayPlanSaver, useValue: dayPlanSaver },
      { provide: Haptics, useValue: haptics },
      { provide: AreaPickStore, useValue: areaPickStore },
      { provide: UndoWindow, useValue: undoWindow },
      ...(options.realMotion === true
        ? []
        : [
            {
              provide: Motion,
              useValue: {
                allowed: () => options.allowed ?? false,
                reduced: signal(false),
                play,
                // The real `leave` over the fake `play`: it only uses `this.play`.
                leave: Motion.prototype.leave,
              },
            },
          ]),
      { provide: Clock, useValue: { now: clockNow } },
      { provide: Ids, useValue: { next } },
      { provide: ErrorHandler, useValue: { handleError } },
    ],
  });

  const dayFinishes = TestBed.inject(DayFinishes);

  options.claimed?.forEach((key) => dayFinishes.claim(key));

  let fixture = TestBed.createComponent(Now);

  document.body.appendChild(fixture.nativeElement);
  await fixture.whenStable();

  const root = (): HTMLElement => fixture.nativeElement;
  const text = (el: Element = root()): string => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const screenHeader = (): HTMLElement => must(root().querySelector('asys-screen-header'));
  const heading = (): HTMLElement => must(root().querySelector('asys-screen-header h1'));
  const moreLink = (): HTMLAnchorElement => must(root().querySelector('asys-screen-header a'));
  const statusLine = (): HTMLElement => must(root().querySelector('p.now__status'));
  const announcement = (): HTMLElement => must(root().querySelector('p.now__announcement'));
  const topPick = (): HTMLElement | null => root().querySelector('asys-top-pick');
  // The title text carries the Task id and morph hooks; the link around it takes focus.
  const topTitle = (): HTMLElement => must(root().querySelector('.asys-top-pick__title-text'));
  const topLink = (): HTMLAnchorElement => must(root().querySelector('a.asys-top-pick__link'));
  const topFacts = (): HTMLElement[] =>
    Array.from(root().querySelectorAll('asys-top-pick ul.asys-facts > li'));
  const topButton = (name: string): HTMLButtonElement | undefined =>
    Array.from(topPick()?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === name,
    );
  const click = async (el: HTMLElement | undefined): Promise<void> => {
    must(el).click();
    await settle();
  };
  // A pointer press: `click()` has detail 0, which counts as a keyboard activation.
  const press = async (el: HTMLElement | undefined): Promise<void> => {
    must(el).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await settle();
  };
  const article = (): HTMLElement => must(root().querySelector('.asys-top-pick'));
  const internals = (): NowInternals => fixture.componentInstance as unknown as NowInternals;
  const form = (): HTMLFormElement | null => root().querySelector('asys-log-progress-form form');
  const formInput = (): HTMLTextAreaElement | null =>
    root().querySelector('asys-log-progress-form textarea');
  const formButton = (name: string): HTMLButtonElement | undefined =>
    Array.from(root().querySelectorAll('asys-log-progress-form button')).find(
      (b) => (b.textContent ?? '').trim() === name,
    ) as HTMLButtonElement | undefined;
  const typeIntoForm = async (value: string): Promise<void> => {
    must(formInput()).value = value;
    must(formInput()).dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  // The ranked list only: the Waiting list is also a `ul.now__list`, inside the section card.
  const rankedList = (): HTMLElement | null => root().querySelector('ul.now__list');
  const rows = (): HTMLAnchorElement[] =>
    Array.from(root().querySelectorAll<HTMLAnchorElement>('ul.now__list a.asys-task-row'));
  const waitingSection = (): HTMLElement | null =>
    root().querySelector('section.asys-collapsible-section');
  const waitingHeader = (): HTMLButtonElement | null =>
    root().querySelector('section.asys-collapsible-section > button.asys-section-header');
  const waitingBody = (): HTMLElement | null =>
    root().querySelector('.asys-collapsible-section__body');
  const waitingList = (): HTMLElement | null => root().querySelector('ul.asys-set-aside-list');
  const waitingRows = (): HTMLAnchorElement[] =>
    Array.from(
      root().querySelectorAll<HTMLAnchorElement>('ul.asys-set-aside-list a.asys-task-row'),
    );
  const waitingSummaryText = (): string | undefined =>
    root()
      .querySelector('.asys-collapsible-section .asys-section-header__summary')
      ?.textContent?.trim();
  const swipes = (): DebugElement[] => fixture.debugElement.queryAll(By.directive(SwipeActions));
  const swipe = (id: string): DebugElement =>
    must(
      swipes().find((s) => swipeOf(s).taskId() === id),
      `swipe for ${id}`,
    );
  const topSwipe = (): DebugElement =>
    must(fixture.debugElement.query(By.css('asys-swipe-actions.now__top-swipe')), 'top swipe');
  // As the gesture would: a commit of the swipe for `id` emits the id it recorded, here `emitted`.
  const swipeEnd = async (id: string, emitted = id): Promise<void> => {
    swipeOf(swipe(id)).commitEnd.emit(emitted);
    await settle();
  };
  const swipeStart = async (id: string, emitted = id): Promise<void> => {
    swipeOf(swipe(id)).commitStart.emit(emitted);
    await settle();
  };
  const rowLink = (id: string): HTMLAnchorElement =>
    must(
      rows().find((a) => a.getAttribute('href') === `/tasks/${id}`),
      `row link for ${id}`,
    );
  const rowItem = (id: string): HTMLElement =>
    must(rowLink(id).closest('li'), `row item for ${id}`);

  /** Leaves Now and opens it again, with the same services. */
  const comeBack = async (): Promise<void> => {
    const left: HTMLElement = fixture.nativeElement;

    fixture.destroy();
    left.remove();
    fixture = TestBed.createComponent(Now);
    document.body.appendChild(fixture.nativeElement);
    await settle();
  };
  /** As `UndoWindow.undo` does: the state goes back, the window closes and `undone` reports it. */
  const undo = async (
    restored: DomainState,
    taskId: string,
    kind: UndoKind = UndoKind.Done,
    seq = 1,
  ): Promise<void> => {
    state.set(restored);
    pending.set(null);
    undone.set({ taskId, kind, seq });
    await settle();
  };
  /** The server refuses the pending Done: the Task comes back and the failure shows. */
  const refuse = async (restored: DomainState, taskId: string): Promise<void> => {
    state.set(restored);
    pending.set(null);
    failure.set({
      taskId,
      title: '',
      kind: UndoKind.Done,
      text: '',
      message: '',
      canRetry: true,
      closedElsewhere: false,
    });
    await settle();
  };
  const finishes = (): HTMLElement[] =>
    Array.from(root().querySelectorAll<HTMLElement>('asys-day-finish'));
  const finishValues = () =>
    fixture.debugElement.queryAll(By.css('asys-day-finish')).map((el) => {
      const finish = el.componentInstance as {
        heading(): string;
        tally(): string;
        small(): boolean;
        celebrate(): boolean;
      };

      return {
        heading: finish.heading(),
        tally: finish.tally(),
        small: finish.small(),
        celebrate: finish.celebrate(),
      };
    });
  const todayLinks = (): HTMLAnchorElement[] =>
    Array.from(root().querySelectorAll<HTMLAnchorElement>('a[href="/today"]'));
  const messages = (): string[] =>
    Array.from(root().querySelectorAll('p.now__text'), (p) => text(p));
  const sectionNamed = (name: string): HTMLElement | null =>
    root().querySelector(`section.asys-collapsible-section[aria-label="${name}"]`);
  // The ranked rows: the ones outside every collapsible section.
  const rankedHrefs = (): (string | null)[] =>
    Array.from(root().querySelectorAll('a.asys-task-row'))
      .filter((a) => a.closest('section.asys-collapsible-section') === null)
      .map((a) => a.getAttribute('href'));

  return {
    comeBack,
    undo,
    refuse,
    finishes,
    finishValues,
    todayLinks,
    messages,
    sectionNamed,
    rankedHrefs,
    pending,
    saverMessage,
    haptics,
    dayFinishes,
    fixture,
    state,
    status,
    awaitingSync,
    clockNow,
    pickSignal,
    areaPickStore,
    now: () => must(now()),
    send,
    sends,
    refresh,
    next,
    handleError,
    undoWindow,
    motion,
    internals,
    article,
    press,
    root,
    text,
    settle,
    screenHeader,
    heading,
    moreLink,
    statusLine,
    announcement,
    topPick,
    topTitle,
    topLink,
    topFacts,
    topButton,
    click,
    form,
    formInput,
    formButton,
    typeIntoForm,
    rankedList,
    rows,
    waitingSection,
    waitingHeader,
    waitingBody,
    waitingList,
    waitingRows,
    waitingSummaryText,
    swipes,
    swipe,
    topSwipe,
    swipeEnd,
    swipeStart,
    rowLink,
    rowItem,
  };
};

describe('Now', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  describe('without state', () => {
    it('shows Loading… and no alert while there is no state', async () => {
      const { root, text } = await setup({ state: null, status: SyncStatus.Loading });

      expect(text()).toContain('Loading…');
      expect(root().querySelector('[role="alert"]')).toBeNull();
      expect(root().querySelector('asys-top-pick')).toBeNull();
    });

    it.each([SyncStatus.Idle, SyncStatus.Ready, SyncStatus.Stale])(
      'shows Loading… for status %s',
      async (status) => {
        const { text } = await setup({ state: null, status });

        expect(text()).toContain('Loading…');
        expect(text()).not.toContain('Nothing to show yet.');
      },
    );

    it('shows an alert and Try again when loading failed, and Try again refreshes', async () => {
      const { root, text, topButton, refresh, settle } = await setup({
        state: null,
        status: SyncStatus.Failed,
      });

      expect(root().querySelector('p[role="alert"]')?.textContent?.trim()).toBe(
        'ASYS could not load your Tasks.',
      );
      expect(text()).not.toContain('Loading…');

      const retry = Array.from(root().querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Try again',
      );

      must(retry).click();
      await settle();

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(topButton('Done')).toBeUndefined();
    });

    it('always has the heading and an empty status line', async () => {
      const { heading, statusLine, text } = await setup({ state: null });

      expect(text(heading())).toMatch(/^Now, \S/);
      expect(heading().tagName).toBe('H1');
      expect(heading().getAttribute('tabindex')).toBe('-1');
      expect(statusLine().getAttribute('role')).toBe('status');
      expect(statusLine().textContent?.trim()).toBe('');
    });

    it('shows the Tasks, not the alert, when there is state although the status is Failed', async () => {
      const { root, topPick } = await setup({ status: SyncStatus.Failed });

      expect(root().querySelector('[role="alert"]')).toBeNull();
      expect(topPick()).not.toBeNull();
    });
  });

  describe('the header', () => {
    const STATES: [string, SetupOptions][] = [
      ['loaded', {}],
      ['loading', { state: null, status: SyncStatus.Loading }],
      ['failed', { state: null, status: SyncStatus.Failed }],
    ];

    it.each(STATES)(
      'is the ScreenHeader, first in the template, in the %s state',
      async (_, options) => {
        const { root, screenHeader, heading, statusLine } = await setup(options);

        expect(root().querySelector('asys-now-template')?.firstElementChild).toBe(screenHeader());
        expect(root().querySelectorAll('asys-screen-header')).toHaveLength(1);
        expect(root().querySelectorAll('h1')).toHaveLength(1);
        expect(heading().closest('asys-screen-header')).toBe(screenHeader());
        expect(screenHeader().nextElementSibling).toBe(statusLine());
      },
    );

    it('reads Now and the moment from the clock in the zone of the Settings', async () => {
      const { heading, text } = await setup();
      const time = must(heading().querySelector('time'));

      expect(text(heading())).toBe('Now, Sun 4 Oct · 10:00');
      expect(time.getAttribute('datetime')).toBe('2026-10-04T10:00');
      expect(text(time)).toBe('Sun 4 Oct · 10:00');
    });

    it('shows another day and time when the clock says so', async () => {
      const { heading, clockNow, text, settle } = await setup();

      // Friday 9 October 2026, 14:05 in Amsterdam.
      clockNow.set(Date.parse('2026-10-09T12:05:00.000Z') as Instant);
      await settle();

      expect(text(heading())).toBe('Now, Fri 9 Oct · 14:05');
      expect(must(heading().querySelector('time')).getAttribute('datetime')).toBe(
        '2026-10-09T14:05',
      );
    });

    it('follows each tick of the clock', async () => {
      const { heading, clockNow, text, settle } = await setup();

      clockNow.set(T0 + MINUTE);
      await settle();

      expect(text(heading())).toBe('Now, Sun 4 Oct · 10:01');
      expect(must(heading().querySelector('time')).getAttribute('datetime')).toBe(
        '2026-10-04T10:01',
      );

      clockNow.set(T0 + 60 * MINUTE);
      await settle();

      expect(text(heading())).toBe('Now, Sun 4 Oct · 11:00');
    });

    it('uses the time zone of the Settings', async () => {
      const { heading, text } = await setup({
        state: domainState([INVOICE], {
          settings: { timeZone: 'America/New_York', urgencyWindowDays: 2, dayPlan: null },
        }),
      });

      expect(text(heading())).toBe('Now, Sun 4 Oct · 04:00');
      expect(must(heading().querySelector('time')).getAttribute('datetime')).toBe(
        '2026-10-04T04:00',
      );
    });

    it('shows UTC while there is no state', async () => {
      const { heading, text } = await setup({ state: null, status: SyncStatus.Loading });

      expect(text(heading())).toBe('Now, Sun 4 Oct · 08:00');
    });

    // The Current Area control shows only with state; it and More follow the moment as one group.
    const ACTIONS: [string, SetupOptions, readonly string[]][] = [
      ['loaded', {}, ['asys-area-pick', 'a']],
      ['loading', { state: null, status: SyncStatus.Loading }, ['a']],
      ['failed', { state: null, status: SyncStatus.Failed }, ['a']],
    ];

    it.each(ACTIONS)(
      'has a More link to Settings after the heading in the %s state',
      async (_, options, tags) => {
        const { heading, moreLink, text } = await setup(options);
        const link = moreLink();
        const actions = must(heading().nextElementSibling);

        expect(link.getAttribute('href')).toBe('/settings');
        expect(link.getAttribute('aria-label')).toBe('More: Settings');
        expect(link.classList.contains('asys-button--icon')).toBe(true);
        expect(link.classList.contains('asys-button--quiet')).toBe(true);
        expect(link.querySelector('svg[data-icon]')?.getAttribute('data-icon')).toBe('ellipsis');
        expect(text(link)).toBe('');
        expect(actions.classList.contains('now__header-actions')).toBe(true);
        expect(Array.from(actions.children).map((child) => child.tagName.toLowerCase())).toEqual(
          tags,
        );
        expect(actions.lastElementChild).toBe(link);
        expect(actions.parentElement).toBe(heading().parentElement);
      },
    );
  });

  describe('the status line', () => {
    it('follows the header when there is state', async () => {
      const { screenHeader, statusLine } = await setup();

      expect(screenHeader().nextElementSibling).toBe(statusLine());
      expect(statusLine().textContent?.trim()).toBe('');
    });

    it('stays displayed while it is empty, so later messages are announced', async () => {
      const { statusLine } = await setup();

      expect(statusLine().textContent?.trim()).toBe('');
      expect(getComputedStyle(statusLine()).display).not.toBe('none');
    });

    it('follows the header without state', async () => {
      const { screenHeader, statusLine } = await setup({ state: null });

      expect(screenHeader().nextElementSibling).toBe(statusLine());
    });
  });

  describe('the top pick', () => {
    it('shows the first ranked Task with its reason from the domain, level, estimate and badge', async () => {
      const { topPick, topTitle, topFacts, now, text } = await setup();
      const first = must(now().ranked[0]);

      expect(first.task.id).toBe('invoice');
      expect(topTitle().textContent?.trim()).toBe('Pay the invoice');
      expect(text(must(must(topPick()).querySelector('.asys-top-pick__reason')))).toBe(
        first.reasonText,
      );
      expect(first.reasonText).toBe('Due Thu 1 Oct');
      expect(text(must(must(topPick()).querySelector('li.asys-importance')))).toBe(
        'Importance: Normal',
      );
      expect(must(topFacts()[0]).querySelector('.asys-num')?.textContent?.trim()).toBe('30 min');
      expect(
        must(topPick())
          .querySelector('.asys-top-pick__flags asys-status-badge')
          ?.textContent?.trim(),
      ).toBe('Overdue');
    });

    it('shows no flags and no Overdue badge for a Task that is not overdue', async () => {
      const { topPick, topTitle, topFacts, now } = await setup({ state: without(FULL, 'invoice') });

      expect(must(now().ranked[0]).task.id).toBe('dentist');
      expect(topTitle().textContent?.trim()).toBe('Call the dentist');
      expect(must(topPick()).querySelector('.asys-top-pick__flags')).toBeNull();
      expect(must(topPick()).querySelector('asys-status-badge')).toBeNull();
      expect(must(topFacts()[0]).querySelector('.asys-num')?.textContent?.trim()).toBe('20 min');
    });

    it('offers Done and Log progress, enabled, and no Open', async () => {
      const { topPick, topButton } = await setup();

      expect(
        Array.from(must(topPick()).querySelectorAll('button'), (b) => b.textContent?.trim()),
      ).toEqual(['Done', 'Log progress']);
      expect(topButton('Done')?.disabled).toBe(false);
      expect(topButton('Log progress')?.disabled).toBe(false);
      expect(topButton('Open')).toBeUndefined();
    });

    it('hides Log progress when the Estimate is 1', async () => {
      const { topButton, topTitle } = await setup({
        state: without(FULL, 'invoice', 'dentist', 'report'),
      });

      expect(topTitle().textContent?.trim()).toBe('Water the plants');
      expect(topButton('Done')).toBeDefined();
      expect(topButton('Log progress')).toBeUndefined();
    });

    it('shows Log progress for an Estimate of 2', async () => {
      const { topButton } = await setup({
        state: domainState([task({ id: 't', title: 'Two minutes', estimateMinutes: 2 })]),
      });

      expect(topButton('Log progress')).toBeDefined();
    });

    it('links the title to the Task, with href /tasks/<id>', async () => {
      const { topLink, topPick } = await setup();

      expect(topLink().getAttribute('href')).toBe('/tasks/invoice');
      expect(topLink().textContent?.trim()).toBe('Pay the invoice');
      expect(topLink().closest('h2')).not.toBeNull();
      expect(must(topPick()).querySelectorAll('a')).toHaveLength(1);
    });

    it('points the title link at the next Task once the top pick changes', async () => {
      const { state, topLink, settle } = await setup();

      state.set(without(FULL, 'invoice'));
      await settle();

      expect(topLink().getAttribute('href')).toBe('/tasks/dentist');
      expect(topLink().textContent?.trim()).toBe('Call the dentist');
    });

    describe('the Area', () => {
      const withArea = (areaId: string | null, ...areas: Area[]): DomainState =>
        domainState([task({ id: 'tap', title: 'Fix the tap', areaId })], { areas });

      const kinds = (facts: HTMLElement[]): string[] =>
        facts.map((li) =>
          li.matches('.asys-importance')
            ? 'importance'
            : (li.querySelector('svg[data-icon]')?.getAttribute('data-icon') ?? ''),
        );

      it('is the name of the Area of the Task, between the Estimate and the Importance', async () => {
        const { topFacts, text } = await setup({ state: withArea('home', HOME) });
        const fact = must(topFacts()[1]);

        expect(kinds(topFacts())).toEqual(['stopwatch', 'folder', 'importance']);
        expect(text(must(fact.querySelector('.asys-visually-hidden')))).toBe('Area:');
        expect(visibleText(fact)).toBe('Home');
      });

      it.each([
        [Importance.High, 'Importance: High'],
        [Importance.Normal, 'Importance: Normal'],
        [Importance.Low, 'Importance: Low'],
      ])('comes before the level %s, the last fact', async (importance, words) => {
        const { topFacts, text } = await setup({
          state: domainState(
            [task({ id: 'tap', title: 'Fix the tap', areaId: 'home', importance })],
            {
              areas: [HOME],
            },
          ),
        });

        expect(topFacts()).toHaveLength(3);
        expect(must(topFacts()[0]).querySelector('.asys-num')?.textContent?.trim()).toBe('30 min');
        expect(visibleText(must(topFacts()[1]))).toBe('Home');
        expect(text(must(topFacts()[2]))).toBe(words);
      });

      it('is picked by id among the Areas', async () => {
        const { topFacts } = await setup({
          state: withArea('home', area('work', 'Work'), HOME, area('other', 'Other')),
        });

        expect(topFacts()[1]?.textContent).toContain('Home');
        expect(topFacts()[1]?.textContent).not.toContain('Work');
        expect(topFacts()[1]?.textContent).not.toContain('Other');
      });

      it('is absent for a Task without an Area', async () => {
        const { topFacts } = await setup({ state: withArea(null, HOME) });

        expect(kinds(topFacts())).toEqual(['stopwatch', 'importance']);
      });

      it('is absent when no listed Area has the id of the Task', async () => {
        const { topTitle, topFacts } = await setup({ state: withArea('gone', HOME) });

        expect(topTitle().textContent?.trim()).toBe('Fix the tap');
        expect(kinds(topFacts())).toEqual(['stopwatch', 'importance']);
      });

      it('follows the store when the Area is renamed', async () => {
        const { state, topFacts, settle } = await setup({ state: withArea('home', HOME) });

        state.update((s) => ({ ...must(s), areas: [{ ...HOME, name: 'House' }] }));
        await settle();

        expect(topFacts()[1]?.textContent).toContain('House');
        expect(topFacts()[1]?.textContent).not.toContain('Home');
      });
    });

    describe('the reason of an Overdue Task', () => {
      const dangerOf = (topPick: () => HTMLElement | null): HTMLElement[] =>
        Array.from(must(topPick()).querySelectorAll('.asys-top-pick__reason .asys-danger-text'));

      it('is drawn in danger as a whole', async () => {
        const { topPick, now, text } = await setup();
        const first = must(now().ranked[0]);
        const reason = must(must(topPick()).querySelector('.asys-top-pick__reason'));

        expect(first.reason.overdue).toBe(true);
        expect(dangerOf(topPick)).toHaveLength(1);
        expect(text(must(dangerOf(topPick)[0]))).toBe('Due Thu 1 Oct');
        expect(text(reason)).toBe('Due Thu 1 Oct');
      });

      it('is not drawn for a Task that is not overdue', async () => {
        const { topPick, now, text } = await setup({ state: without(FULL, 'invoice') });
        const first = must(now().ranked[0]);

        expect(first.reason.overdue).toBe(false);
        expect(dangerOf(topPick)).toEqual([]);
        expect(text(must(must(topPick()).querySelector('.asys-top-pick__reason')))).toBe(
          first.reasonText,
        );
      });

      it('follows the clock: a Task becoming overdue has its reason drawn in danger', async () => {
        const steady = task({
          id: 'steady',
          title: 'Steady one',
          due: { date: '2026-10-04', time: '18:00' },
          createdAt: 1,
        });
        const early = task({
          id: 'early',
          title: 'Early bird',
          importance: Importance.Low,
          due: { date: '2026-10-04', time: '10:15' },
          estimateMinutes: 20,
          createdAt: 2,
        });
        const { topPick, topTitle, clockNow, now, text, settle } = await setup({
          state: domainState([steady, early]),
        });

        expect(topTitle().textContent?.trim()).toBe('Steady one');
        expect(dangerOf(topPick)).toEqual([]);

        clockNow.set(T0 + 16 * MINUTE);
        await settle();

        const first = must(now().ranked[0]);

        expect(first.task.id).toBe('early');
        expect(dangerOf(topPick)).toHaveLength(1);
        expect(text(must(dangerOf(topPick)[0]))).toBe(first.reasonText);
      });
    });
  });

  describe('when the server has not confirmed yet', () => {
    it('shows Saved. Waiting for the server. in the top pick and disables its actions', async () => {
      const { topPick, topButton, awaitingSync, settle } = await setup();

      expect(must(topPick()).querySelector('p[asys-sync-note]')).toBeNull();

      awaitingSync.set(new Set(['invoice']));
      await settle();

      expect(must(topPick()).querySelector('p[asys-sync-note]')?.textContent?.trim()).toBe(
        'Saved. Waiting for the server.',
      );
      expect(topButton('Done')?.disabled).toBe(true);
      expect(topButton('Log progress')?.disabled).toBe(true);
    });

    it('ignores ids of other Tasks', async () => {
      const { topPick, topButton, awaitingSync, settle } = await setup();

      awaitingSync.set(new Set(['dentist']));
      await settle();

      expect(must(topPick()).querySelector('p[asys-sync-note]')).toBeNull();
      expect(topButton('Done')?.disabled).toBe(false);
    });

    it('sends and holds nothing for Done', async () => {
      const { undoWindow, internals, topButton, awaitingSync, send, press, settle } = await setup();

      awaitingSync.set(new Set(['invoice']));
      await press(topButton('Done'));
      await internals().done(INVOICE, DoneOrigin.Button, false);
      await settle();

      expect(send).not.toHaveBeenCalled();
      expect(undoWindow.complete).not.toHaveBeenCalled();
    });

    it('shows the note before the Log progress form', async () => {
      const { topPick, topButton, click, awaitingSync, settle } = await setup();

      await click(topButton('Log progress'));
      awaitingSync.set(new Set(['invoice']));
      await settle();

      const note = must(must(topPick()).querySelector('p[asys-sync-note]'));
      const form = must(must(topPick()).querySelector('asys-log-progress-form'));

      expect(note.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  describe('with nothing ranked', () => {
    it('says Nothing to do right now. and has no top pick, no list and no Triage line', async () => {
      const { root, topPick, rankedList } = await setup({ state: domainState([]) });

      expect(root().querySelector('p.now__text')?.textContent?.trim()).toBe(
        'Nothing to do right now.',
      );
      expect(topPick()).toBeNull();
      expect(rankedList()).toBeNull();
      expect(root().querySelector('a[href="/inbox"]')).toBeNull();
    });

    it('links to the Inbox for one Task that waits for Triage', async () => {
      const { root } = await setup({
        state: domainState([task({ id: 'x', title: 'X', importance: null })]),
      });
      const link = must(root().querySelector('p.now__text a'));

      expect(link.getAttribute('href')).toBe('/inbox');
      expect(link.textContent?.trim()).toBe('1 Task waits for Triage.');
    });

    it('links to the Inbox for several Tasks that wait for Triage', async () => {
      const { root } = await setup({
        state: domainState([
          task({ id: 'x', title: 'X', importance: null }),
          task({ id: 'y', title: 'Y', estimateMinutes: null, createdAt: 2 }),
        ]),
      });

      expect(root().querySelector('p.now__text a')?.textContent?.trim()).toBe(
        '2 Tasks wait for Triage.',
      );
    });

    it('does not count Review items', async () => {
      const { root } = await setup({
        state: domainState([], {
          reviewItems: [
            {
              id: 'r1',
              kind: 'whatever',
              subjects: [],
              payload: null,
              dedupeKey: null,
              createdAt: 1,
              resolvedAt: null,
            },
          ],
        }),
      });

      expect(root().querySelector('a[href="/inbox"]')).toBeNull();
    });

    it('does not say it when a Task is ranked', async () => {
      const { text } = await setup();

      expect(text()).not.toContain('Nothing to do right now.');
    });
  });

  describe('the other ranked Tasks', () => {
    it('are rows in rank order that link to their Task', async () => {
      const { rows, now } = await setup();

      expect(now().ranked.map((r) => r.task.id)).toEqual(['invoice', 'dentist', 'plants']);
      expect(rows().map((a) => a.getAttribute('href'))).toEqual([
        '/tasks/dentist',
        '/tasks/plants',
      ]);
      expect(
        rows().map((a) => a.querySelector('.asys-task-row__title')?.textContent?.trim()),
      ).toEqual(['Call the dentist', 'Water the plants']);
    });

    it('show the reason from the domain, the estimate and a compact Importance label first in the reason', async () => {
      const { rows, now } = await setup();
      const [dentist, plants] = now().ranked.slice(1);
      const labelOf = (row: HTMLAnchorElement | undefined): Element | null | undefined =>
        row?.querySelector('.asys-task-row__reason asys-importance-label');

      expect(
        must(rows()[0]).querySelector('.asys-task-row__reason-text')?.textContent?.trim(),
      ).toBe(must(dentist).reasonText);
      expect(
        must(rows()[1]).querySelector('.asys-task-row__reason-text')?.textContent?.trim(),
      ).toBe(must(plants).reasonText);
      expect(must(rows()[0]).querySelector('.asys-task-row__estimate')?.textContent?.trim()).toBe(
        '20 min',
      );
      expect(must(rows()[1]).querySelector('.asys-task-row__estimate')?.textContent?.trim()).toBe(
        '1 min',
      );
      expect(labelOf(rows()[0])?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        'Importance: Normal.',
      );
      expect(labelOf(rows()[1])?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Importance: Low.');
      expect(
        rows().every(
          (a) => a.querySelector('.asys-task-row__reason')?.firstElementChild === labelOf(a),
        ),
      ).toBe(true);
      expect(rows().every((a) => labelOf(a)?.classList.contains('asys-importance--compact'))).toBe(
        true,
      );
      expect(
        rows().some((a) => a.querySelector('.asys-task-row__side asys-importance-label') !== null),
      ).toBe(false);
    });

    it('read Low for an urgent Low Task and one that is not, whatever its Due becomes', async () => {
      const urgent = task({
        id: 'urgent',
        title: 'Urgent one',
        due: { date: '2026-10-01' },
        importance: Importance.Low,
        createdAt: 1,
      });
      const calm = task({
        id: 'calm',
        title: 'Calm one',
        importance: Importance.Low,
        createdAt: 2,
      });
      const { state, topPick, rows, settle, text } = await setup({
        state: domainState([urgent, calm]),
      });
      const topLevel = (): string => text(must(must(topPick()).querySelector('.asys-importance')));
      const rowLevels = (): (string | undefined)[] =>
        rows().map((a) =>
          a.querySelector('asys-importance-label')?.textContent?.replace(/\s+/g, ' ').trim(),
        );

      expect(topLevel()).toBe('Importance: Low');
      expect(rowLevels()).toEqual(['Importance: Low.']);

      state.set(domainState([urgent, { ...calm, due: { date: '2026-10-02' }, version: 2 }]));
      await settle();

      expect(topLevel()).toBe('Importance: Low');
      expect(rowLevels()).toEqual(['Importance: Low.']);

      state.set(domainState([{ ...urgent, due: null, version: 2 }, calm]));
      await settle();

      expect(topLevel()).toBe('Importance: Low');
      expect(rowLevels()).toEqual(['Importance: Low.']);
    });

    it('show an Overdue badge only for overdue Tasks', async () => {
      const { rows, now } = await setup({
        state: domainState([
          INVOICE,
          task({ id: 'second', title: 'Second late', due: { date: '2026-10-02' }, createdAt: 2 }),
          DENTIST,
        ]),
      });

      expect(now().ranked.map((r) => r.reason.overdue)).toEqual([true, true, false]);
      expect(
        rows().map((a) => a.querySelector('asys-status-badge')?.textContent?.trim() ?? null),
      ).toEqual(['Overdue', null]);
    });

    it('are absent when only the top pick is ranked', async () => {
      const { rankedList } = await setup({ state: domainState([INVOICE]) });

      expect(rankedList()).toBeNull();
    });

    it('stay absent when only the top pick is ranked, although Tasks wait', async () => {
      const { rankedList, waitingList, waitingHeader, click } = await setup({
        state: domainState([INVOICE, FLIGHTS]),
      });

      await click(must(waitingHeader()));

      expect(rankedList()).toBeNull();
      expect(waitingList()).not.toBeNull();
    });

    it('follow the clock: a Task becoming overdue moves up', async () => {
      const early = task({
        id: 'early',
        title: 'Early bird',
        importance: Importance.Low,
        due: { date: '2026-10-04', time: '10:15' },
        estimateMinutes: 20,
        createdAt: 2,
      });
      const { topTitle, clockNow, settle } = await setup({
        state: domainState([
          task({
            id: 'steady',
            title: 'Steady one',
            due: { date: '2026-10-04', time: '18:00' },
            createdAt: 1,
          }),
          early,
        ]),
      });

      expect(topTitle().textContent?.trim()).toBe('Steady one');

      clockNow.set(T0 + 16 * MINUTE);
      await settle();

      expect(topTitle().textContent?.trim()).toBe('Early bird');
    });
  });

  describe('Waiting', () => {
    it('has no section when nothing waits', async () => {
      const { root, waitingHeader, waitingSection } = await setup({
        state: domainState([INVOICE]),
      });

      expect(waitingHeader()).toBeNull();
      expect(waitingSection()).toBeNull();
      expect(root().querySelector('section.asys-collapsible-section')).toBeNull();
    });

    it('shows a collapsed section card with the hourglass, the title and the count', async () => {
      const { waitingSection, waitingHeader, waitingBody, waitingList, waitingRows, text } =
        await setup();
      const header = must(waitingHeader());
      const title = must(header.querySelector('.asys-section-header__title'));

      expect(must(waitingSection()).getAttribute('aria-label')).toBe('Waiting');
      expect(
        header
          .querySelector('.asys-section-header__icon svg[data-icon]')
          ?.getAttribute('data-icon'),
      ).toBe('hourglass-half');
      expect(text(title)).toMatch(/^Waiting\s*2$/);
      expect(title.querySelector('.asys-section-header__count')?.textContent?.trim()).toBe('2');
      expect(header.getAttribute('aria-expanded')).toBe('false');
      expect(header.getAttribute('aria-controls')).toBe(must(waitingBody()).id);
      expect(must(waitingBody()).hidden).toBe(true);
      expect(waitingList()).toBeNull();
      expect(waitingRows()).toEqual([]);
      expect(text()).not.toContain('Book flights');
      expect(text()).not.toContain('Send the report');
    });

    it('puts the Waiting list inside the section body once expanded', async () => {
      const { waitingSection, waitingHeader, waitingBody, waitingList, waitingRows, rows, click } =
        await setup();

      await click(must(waitingHeader()));

      const body = must(waitingBody());
      const list = must(waitingList());

      expect(must(waitingHeader()).getAttribute('aria-expanded')).toBe('true');
      expect(body.hidden).toBe(false);
      expect(body.closest('section.asys-collapsible-section')).toBe(waitingSection());
      expect(list.classList.contains('asys-set-aside-list')).toBe(true);
      expect(list.closest('.asys-collapsible-section__body')).toBe(body);
      expect(waitingRows()).toHaveLength(2);
      expect(waitingRows().every((a) => body.contains(a))).toBe(true);
      expect(rows().some((a) => body.contains(a))).toBe(false);
    });

    it('keeps the Waiting rows out of the ranked rows, and the ranked rows out of the card', async () => {
      const { root, waitingHeader, waitingSection, waitingRows, rows, click } = await setup();

      await click(must(waitingHeader()));

      expect(rows().map((a) => a.getAttribute('href'))).toEqual([
        '/tasks/dentist',
        '/tasks/plants',
      ]);
      expect(waitingRows().map((a) => a.getAttribute('href'))).toEqual([
        '/tasks/flights',
        '/tasks/report',
      ]);
      expect(
        must(root().querySelector('ul.now__list')).closest('section.asys-collapsible-section'),
      ).toBeNull();
      expect(rows().some((a) => must(waitingSection()).contains(a))).toBe(false);
    });

    it('lists the Tasks that wait with their reason and estimate when expanded', async () => {
      const { waitingHeader, click, waitingRows, now } = await setup();

      await click(must(waitingHeader()));

      const rows = waitingRows();
      const [flights, report] = now().waiting;

      expect(rows.every((a) => a.classList.contains('asys-task-row--waiting'))).toBe(true);
      expect(rows.map((a) => a.getAttribute('href'))).toEqual(['/tasks/flights', '/tasks/report']);
      expect(
        rows.map((a) => a.querySelector('.asys-task-row__title')?.textContent?.trim()),
      ).toEqual(['Book flights', 'Send the report']);
      expect(must(rows[0]).querySelector('.asys-task-row__reason-text')?.textContent?.trim()).toBe(
        must(flights).reasonText,
      );
      expect(must(flights).reasonText).toContain('Available from');
      expect(must(rows[1]).querySelector('.asys-task-row__reason-text')?.textContent?.trim()).toBe(
        must(report).reasonText,
      );
      expect(must(report).reasonText).toContain('Blocked by Call the dentist');
      expect(
        rows.map((a) => a.querySelector('.asys-task-row__estimate')?.textContent?.trim()),
      ).toEqual(['10 min', '45 min']);
    });

    it('shows no Importance label and an Overdue badge only for overdue Tasks', async () => {
      const { waitingHeader, click, waitingRows } = await setup();

      await click(must(waitingHeader()));

      const rows = waitingRows();
      const reasonKinds = (row: HTMLAnchorElement | undefined): string[] =>
        Array.from(must(row).querySelector('.asys-task-row__reason')?.children ?? [], (c) =>
          c.tagName === 'ASYS-STATUS-BADGE' ? 'badge' : 'text',
        );

      expect(rows).toHaveLength(2);
      expect(rows.every((a) => a.querySelector('asys-importance-label') === null)).toBe(true);
      expect(
        rows.map((a) => a.querySelector('asys-status-badge')?.textContent?.trim() ?? null),
      ).toEqual([null, 'Overdue']);
      expect(reasonKinds(rows[0])).toEqual(['text']);
      expect(reasonKinds(rows[1])).toEqual(['badge', 'text']);
    });

    it('collapses again', async () => {
      const { waitingHeader, waitingBody, waitingList, waitingRows, click, text } = await setup();

      await click(must(waitingHeader()));
      await click(must(waitingHeader()));

      expect(must(waitingHeader()).getAttribute('aria-expanded')).toBe('false');
      expect(must(waitingBody()).hidden).toBe(true);
      expect(waitingList()).toBeNull();
      expect(waitingRows()).toEqual([]);
      expect(text()).not.toContain('Book flights');
    });

    it('is shown even when no Task is ranked', async () => {
      const { waitingHeader, text } = await setup({ state: domainState([FLIGHTS]) });

      expect(waitingHeader()).not.toBeNull();
      expect(text()).toContain('Nothing to do right now.');
    });

    describe('the summary', () => {
      it('reads the next Available from beside the title, collapsed and expanded', async () => {
        const { waitingHeader, waitingSummaryText, click, now } = await setup();
        const summary = (): Element | null | undefined =>
          waitingHeader()?.querySelector('.asys-section-header__summary');

        expect(waitingSummaryText()).toBe('Next Available Sat 10 Oct');
        expect(waitingSummaryText()).toBe(waitingSummary(now().waiting, T0, ZONE));
        expect(summary()?.parentElement?.classList.contains('asys-section-header__text')).toBe(
          true,
        );

        await click(must(waitingHeader()));

        expect(must(waitingHeader()).getAttribute('aria-expanded')).toBe('true');
        expect(waitingSummaryText()).toBe('Next Available Sat 10 Oct');
      });

      it('reads Next Available tomorrow 09:00 for a Task Available from tomorrow 09:00', async () => {
        const { waitingHeader, waitingSummaryText, waitingRows, click, now } = await setup({
          state: domainState([DENTIST, VISA]),
        });

        expect(now().waiting.map((w) => w.task.id)).toEqual(['visa']);
        expect(waitingSummaryText()).toBe('Next Available tomorrow 09:00');

        await click(must(waitingHeader()));

        expect(
          must(waitingRows()[0]).querySelector('.asys-task-row__reason-text')?.textContent?.trim(),
        ).toBe('Available from tomorrow 09:00');
      });

      it('follows the clock and the time zone of the Settings, and goes with the section', async () => {
        const { clockNow, waitingSection, waitingSummaryText, settle } = await setup({
          state: domainState([DENTIST, VISA]),
        });

        expect(waitingSummaryText()).toBe('Next Available tomorrow 09:00');

        // Monday 5 October, 01:30 in Amsterdam, but still Sunday in UTC.
        clockNow.set(Date.parse('2026-10-04T23:30:00.000Z') as Instant);
        await settle();

        expect(waitingSummaryText()).toBe('Next Available today 09:00');

        // 09:30 in Amsterdam: the Task is Available and no longer waits.
        clockNow.set(Date.parse('2026-10-05T07:30:00.000Z') as Instant);
        await settle();

        expect(waitingSection()).toBeNull();
        expect(waitingSummaryText()).toBeUndefined();
      });

      it('shows no summary for a Waiting list that is only Blocked', async () => {
        const { waitingHeader, waitingSummaryText, now } = await setup({
          state: domainState([DENTIST, REPORT], {
            links: [{ id: 'l1', taskId: 'report', blockerId: 'dentist' }],
          }),
        });
        const text = must(waitingHeader()).querySelector('.asys-section-header__text');

        expect(now().waiting.map((w) => w.task.id)).toEqual(['report']);
        expect(waitingSummaryText()).toBeUndefined();
        expect(must(waitingHeader()).querySelector('.asys-section-header__summary')).toBeNull();
        expect(Array.from(must(text).children, (c) => c.className)).toEqual([
          'asys-section-header__title',
        ]);
        expect(
          must(waitingHeader()).querySelector('.asys-section-header__count')?.textContent?.trim(),
        ).toBe('1');
      });
    });
  });

  describe('Done', () => {
    it('hands the Task to UndoWindow as a Button Done and sends nothing itself', async () => {
      const { undoWindow, send, topButton, press } = await setup();

      await press(topButton('Done'));

      expect(undoWindow.complete).toHaveBeenCalledExactlyOnceWith(INVOICE, DoneOrigin.Button);
      expect(undoWindow.requestFocus).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('shows a check and Done in place of the actions while the exit is playing', async () => {
      const { undoWindow, motion, topPick, topTitle, topButton, press } = await setup({
        allowed: true,
        hold: true,
      });

      await press(topButton('Done'));

      expect(undoWindow.complete).toHaveBeenCalledTimes(1);
      expect(topPick()).not.toBeNull();
      expect(topTitle().textContent?.trim()).toBe('Pay the invoice');
      expect(must(topPick()).querySelector('.asys-top-pick__done')?.textContent?.trim()).toBe(
        'Done',
      );
      expect(topButton('Done')).toBeUndefined();
      expect(topButton('Log progress')).toBeUndefined();

      motion.release();
    });

    it('marks the leaving card inert and with data-leaving, and only while it leaves', async () => {
      const { motion, topPick, topButton, press, settle } = await setup({
        allowed: true,
        hold: true,
      });

      expect(must(topPick()).hasAttribute('inert')).toBe(false);
      expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);

      await press(topButton('Done'));

      expect(must(topPick()).hasAttribute('inert')).toBe(true);
      expect(must(topPick()).hasAttribute('data-leaving')).toBe(true);

      motion.release();
      await settle();

      expect(must(topPick()).hasAttribute('inert')).toBe(false);
      expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);
    });

    it('keeps the promoted Task as a row while the old card leaves, and shows it once only', async () => {
      const { motion, rows, topButton, press, settle } = await setup({
        allowed: true,
        hold: true,
      });

      await press(topButton('Done'));

      expect(rows().map((a) => a.getAttribute('href'))).toEqual([
        '/tasks/dentist',
        '/tasks/plants',
      ]);

      motion.release();
      await settle();

      expect(rows().map((a) => a.getAttribute('href'))).toEqual(['/tasks/plants']);
    });

    it('plays the exit on the card after 100 ms, then the rise on the new content', async () => {
      const { motion, article, topTitle, topButton, press } = await setup({ allowed: true });
      const card = article();

      await press(topButton('Done'));

      const [exit, rise] = motion.plays;

      expect(motion.plays).toHaveLength(2);
      expect(must(exit).el).toBe(card);
      expect(must(exit).keyframes).toEqual(EXIT_KEYFRAMES);
      expect(must(exit).options).toEqual({
        duration: MotionDuration.Quick,
        easing: MotionEasing.In,
        delay: 100,
      });
      expect(must(exit).title).toBe('Pay the invoice');
      expect(must(rise).el).toBe(card);
      expect(must(rise).keyframes).toEqual(RISE_KEYFRAMES);
      expect(must(rise).options).toEqual({
        duration: MotionDuration.Moderate,
        easing: MotionEasing.Out,
      });
      // The new content is rendered, and hidden until the rise starts.
      expect(must(rise).title).toBe('Call the dentist');
      expect(must(rise).opacity).toBe('0');
      expect(topTitle().textContent?.trim()).toBe('Call the dentist');
      expect(card.style.opacity).toBe('');
    });

    it('moves focus to the new top pick title once the exit is over, and clears the status line', async () => {
      const { statusLine, topTitle, topLink, topButton, press } = await setup({ allowed: true });

      await press(topButton('Done'));

      expect(statusLine().textContent?.trim()).toBe('');
      expect(topTitle().textContent?.trim()).toBe('Call the dentist');
      expect(document.activeElement).toBe(topLink());
    });

    it('still hands over to the next top pick when motion is not allowed', async () => {
      const { undoWindow, topTitle, topLink, topButton, press } = await setup({ allowed: false });

      await press(topButton('Done'));

      expect(undoWindow.complete).toHaveBeenCalledTimes(1);
      expect(topTitle().textContent?.trim()).toBe('Call the dentist');
      expect(document.activeElement).toBe(topLink());
    });

    it('leaves focus on the Undo bar for a keyboard Done and asks for it once', async () => {
      const { undoWindow, topTitle, topLink, topButton, settle } = await setup({ allowed: true });

      must(topButton('Done')).click();
      await settle();

      expect(undoWindow.complete).toHaveBeenCalledExactlyOnceWith(INVOICE, DoneOrigin.Button);
      expect(undoWindow.requestFocus).toHaveBeenCalledTimes(1);
      expect(topTitle().textContent?.trim()).toBe('Call the dentist');
      expect(document.activeElement).not.toBe(topLink());
    });

    describe('when the real Motion cannot animate the card', () => {
      afterEach(() => {
        vi.restoreAllMocks();
        Reflect.deleteProperty(Element.prototype, 'animate');
        document.documentElement.style.removeProperty('--duration-quick');
        document.documentElement.style.removeProperty('--ease-in');
      });

      it('still ends the exit, so the card shows the next top pick and is not inert', async () => {
        const failure = new TypeError('Keyframes are not loosely sorted by offset');
        const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const animate = vi.fn(() => {
          throw failure;
        });

        Object.defineProperty(Element.prototype, 'animate', {
          value: animate,
          configurable: true,
          writable: true,
        });
        // Without these tokens the real Motion resolves at once and never reaches `animate`.
        document.documentElement.style.setProperty('--duration-quick', '120ms');
        document.documentElement.style.setProperty('--ease-in', 'cubic-bezier(0.3, 0, 0.8, 0.15)');

        const { undoWindow, topPick, topTitle, topLink, topButton, press } = await setup({
          realMotion: true,
        });

        await press(topButton('Done'));

        expect(animate).toHaveBeenCalledTimes(1);
        expect(undoWindow.complete).toHaveBeenCalledTimes(1);
        expect(must(topPick()).hasAttribute('inert')).toBe(false);
        expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);
        expect(must(topPick()).querySelector('.asys-top-pick__done')).toBeNull();
        expect(topTitle().textContent?.trim()).toBe('Call the dentist');
        expect(document.activeElement).toBe(topLink());
        expect(report).toHaveBeenCalledExactlyOnceWith(failure);
      });
    });

    it('does nothing for a second Done of the Task that is leaving', async () => {
      const { undoWindow, motion, internals, topButton, press } = await setup({
        allowed: true,
        hold: true,
      });

      await press(topButton('Done'));
      await internals().done(INVOICE, DoneOrigin.Button, false);

      expect(undoWindow.complete).toHaveBeenCalledTimes(1);

      motion.release();
    });

    it('takes over from a running exit when a new Done arrives, and shows the next top pick', async () => {
      const { undoWindow, motion, internals, topPick, topTitle, topButton, press, settle } =
        await setup({ allowed: true, hold: true });

      await press(topButton('Done'));
      const second = internals().done(DENTIST, DoneOrigin.Button, false);
      motion.release();
      await second;
      await settle();

      expect(undoWindow.complete).toHaveBeenCalledTimes(2);
      expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);
      expect(must(topPick()).hasAttribute('inert')).toBe(false);
      expect(topTitle().textContent?.trim()).toBe('Send the report');
      expect(topPick()?.querySelector('.asys-top-pick__done')).toBeNull();
      expect(
        motion.plays.some((p) => JSON.stringify(p.keyframes) === JSON.stringify(RISE_KEYFRAMES)),
      ).toBe(true);
    });

    it('takes over from a running exit for a Swipe, rising the next content and moving focus', async () => {
      const { motion, internals, topPick, topTitle, topLink, topButton, press, settle } =
        await setup({
          allowed: true,
          hold: true,
        });

      await press(topButton('Done'));
      await internals().done(DENTIST, DoneOrigin.Swipe, false);
      motion.release();
      await settle();

      expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);
      expect(must(topPick()).hasAttribute('inert')).toBe(false);
      expect(topTitle().textContent?.trim()).toBe('Send the report');
      expect(
        motion.plays.some((p) => JSON.stringify(p.keyframes) === JSON.stringify(RISE_KEYFRAMES)),
      ).toBe(true);
      expect(document.activeElement).toBe(topLink());
    });

    it('shows the Task again, not leaving, when it is undone during its exit, and the exit then does nothing more', async () => {
      const { state, undoWindow, motion, topPick, topTitle, topButton, press, settle } =
        await setup({
          allowed: true,
          hold: true,
        });

      await press(topButton('Done'));
      state.set(FULL);
      undoWindow.undone.set({ taskId: 'invoice', kind: UndoKind.Done, seq: 1 });
      await settle();

      expect(topTitle().textContent?.trim()).toBe('Pay the invoice');
      expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);
      expect(topPick()?.querySelector('.asys-top-pick__done')).toBeNull();

      const played = motion.plays.length;

      motion.release();
      await settle();

      expect(motion.plays).toHaveLength(played);
      expect(topTitle().textContent?.trim()).toBe('Pay the invoice');
      expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);
      expect(must(topPick()).hasAttribute('inert')).toBe(false);
    });

    it('does nothing for a Done of the Task that UndoWindow already holds', async () => {
      const { undoWindow, internals, settle } = await setup();

      undoWindow.pending.set({
        taskId: 'invoice',
        title: 'Pay the invoice',
        kind: UndoKind.Done,
        status: 'Done',
        undoLabel: 'Undo Done: Pay the invoice',
        origin: DoneOrigin.Button,
        remainingMs: 5_000,
        windowKey: 'key-1',
      });
      await internals().done(INVOICE, DoneOrigin.Button, false);
      await settle();

      expect(undoWindow.complete).not.toHaveBeenCalled();
    });

    it('still holds a Done of a Task whose Triage UndoWindow holds', async () => {
      const { undoWindow, internals, settle } = await setup();

      undoWindow.pending.set({
        taskId: 'invoice',
        title: 'Pay the invoice',
        kind: UndoKind.Triage,
        status: 'Triaged as High',
        undoLabel: 'Undo Triage: Pay the invoice',
        origin: DoneOrigin.Button,
        remainingMs: 5_000,
        windowKey: 'key-1',
      });
      await internals().done(INVOICE, DoneOrigin.Button, false);
      await settle();

      expect(undoWindow.complete).toHaveBeenCalledExactlyOnceWith(INVOICE, DoneOrigin.Button);
    });

    it('does nothing when the screen is destroyed while the exit is playing', async () => {
      const { fixture, motion, handleError, undoWindow, topButton, press } = await setup({
        allowed: true,
        hold: true,
      });

      await press(topButton('Done'));
      fixture.destroy();
      motion.release();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(handleError).not.toHaveBeenCalled();
      expect(undoWindow.requestFocus).not.toHaveBeenCalled();
      // Only the exit was played: no rise starts on a destroyed screen.
      expect(motion.plays).toHaveLength(1);
    });

    it('keeps the card while the exit plays and moves focus to the heading when no Task is ranked any more', async () => {
      const { motion, root, heading, topPick, topButton, press, settle } = await setup({
        state: domainState([INVOICE]),
        allowed: true,
        hold: true,
      });

      await press(topButton('Done'));

      expect(topPick()).not.toBeNull();
      expect(root().querySelector('.asys-top-pick__done')).not.toBeNull();
      expect(root().textContent).not.toContain('Nothing to do right now.');

      motion.release();
      await settle();

      expect(topPick()).toBeNull();
      expect(root().querySelector('p.now__text')?.textContent?.trim()).toBe(
        'Nothing to do right now.',
      );
      expect(document.activeElement).toBe(heading());
      // There is no card to rise: only the exit was played.
      expect(motion.plays).toHaveLength(1);
    });

    it('clears an earlier Log progress message', async () => {
      const { sends, statusLine, topButton, press, click, typeIntoForm, formButton, settle } =
        await setup();

      await click(topButton('Log progress'));
      await typeIntoForm('15');
      await click(formButton('Save'));
      must(sends[0]).resolve(FAILED);
      await settle();

      expect(statusLine().textContent?.trim()).not.toBe('');

      await press(topButton('Done'));

      expect(statusLine().textContent?.trim()).toBe('');
    });

    it('shows a released Task as the top pick again, with Done enabled, and moves no focus', async () => {
      const { state, heading, topTitle, topButton, press, settle } = await setup({
        allowed: true,
      });

      await press(topButton('Done'));

      expect(topTitle().textContent?.trim()).toBe('Call the dentist');

      heading().focus();
      state.set(FULL);
      await settle();

      expect(topTitle().textContent?.trim()).toBe('Pay the invoice');
      expect(topButton('Done')?.disabled).toBe(false);
      expect(document.activeElement).toBe(heading());
    });

    describe('on a ranked row', () => {
      it('holds that Task and leaves the card, focus and motion alone', async () => {
        const { undoWindow, motion, internals, heading, topPick, topTitle, now, settle } =
          await setup({ allowed: true });
        const plants = must(now().ranked[2]).task;

        heading().focus();
        await internals().done(plants, DoneOrigin.Button, false);
        await settle();

        expect(undoWindow.complete).toHaveBeenCalledExactlyOnceWith(PLANTS, DoneOrigin.Button);
        expect(topTitle().textContent?.trim()).toBe('Pay the invoice');
        expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);
        expect(topPick()?.querySelector('.asys-top-pick__done')).toBeNull();
        expect(motion.plays).toEqual([]);
        expect(document.activeElement).toBe(heading());
      });
    });

    describe('as a Swipe', () => {
      it('skips the exit and rises the next content at once', async () => {
        const { undoWindow, motion, internals, article, root, topTitle, topLink, now, settle } =
          await setup({
            allowed: true,
            hold: true,
          });
        const card = article();
        const invoice = must(now().ranked[0]).task;

        await internals().done(invoice, DoneOrigin.Swipe, false);
        await settle();

        expect(undoWindow.complete).toHaveBeenCalledExactlyOnceWith(INVOICE, DoneOrigin.Swipe);
        expect(root().querySelector('.asys-top-pick__done')).toBeNull();
        expect(topTitle().textContent?.trim()).toBe('Call the dentist');
        expect(motion.plays).toHaveLength(1);
        expect(must(motion.plays[0]).el).toBe(card);
        expect(must(motion.plays[0]).keyframes).toEqual(RISE_KEYFRAMES);
        expect(card.style.opacity).toBe('');
        expect(document.activeElement).toBe(topLink());

        motion.release();
      });
    });

    describe('the row handlers', () => {
      it('collapse always plays the collapse and completes the animation', async () => {
        const { motion, internals } = await setup({ allowed: true });
        const { event, target, animationComplete } = fakeAnimationEvent(64);

        await internals().collapse(event);

        expect(motion.plays).toHaveLength(1);
        expect(must(motion.plays[0]).el).toBe(target);
        expect(must(motion.plays[0]).keyframes).toEqual([
          { height: '64px', overflow: 'clip' },
          { height: '0px', overflow: 'clip' },
        ]);
        expect(animationComplete).toHaveBeenCalledTimes(1);
      });

      it('expand plays nothing before any Undo', async () => {
        const { motion, internals } = await setup({ allowed: true });

        await internals().expand(fakeAnimationEvent().event, 'dentist');
        await internals().expand(fakeAnimationEvent().event, 'plants');

        expect(motion.plays).toEqual([]);
      });

      describe('collapse and focus', () => {
        const eventFor = (target: Element) => {
          const animationComplete = vi.fn();

          return {
            animationComplete,
            event: { target, animationComplete } as unknown as AnimationCallbackEvent,
          };
        };
        const rowOf = (link: HTMLAnchorElement | undefined): HTMLElement =>
          must(must(link).closest('li'));

        it('moves focus to the top pick title when the collapsing row holds focus', async () => {
          const { motion, internals, rows, topTitle, topLink, settle } = await setup({
            allowed: true,
          });
          const row = rowOf(rows()[0]);

          must(rows()[0]).focus();

          expect(document.activeElement).toBe(rows()[0]);

          const { event, animationComplete } = eventFor(row);

          await internals().collapse(event);
          await settle();

          expect(document.activeElement).toBe(topLink());
          expect(topTitle().textContent?.trim()).toBe('Pay the invoice');
          // The collapse itself still runs and still completes.
          expect(motion.plays).toHaveLength(1);
          expect(must(motion.plays[0]).el).toBe(row);
          expect(animationComplete).toHaveBeenCalledTimes(1);
        });

        it('moves focus to the top pick title when the focus is deeper inside the collapsing row', async () => {
          const { internals, topLink, settle } = await setup({ allowed: true });
          const row = document.createElement('li');
          const button = document.createElement('button');

          row.appendChild(button);
          document.body.appendChild(row);
          button.focus();

          await internals().collapse(eventFor(row).event);
          await settle();

          expect(document.activeElement).toBe(topLink());
        });

        it('moves focus to the h1 when the collapsing row holds focus and no card is displayed', async () => {
          const { internals, heading, topPick, settle } = await setup({
            allowed: true,
            state: domainState([]),
          });
          const row = document.createElement('li');
          const button = document.createElement('button');

          row.appendChild(button);
          document.body.appendChild(row);
          button.focus();

          expect(topPick()).toBeNull();

          await internals().collapse(eventFor(row).event);
          await settle();

          expect(document.activeElement).toBe(heading());
        });

        it('moves nothing when the focus is elsewhere in the page', async () => {
          const { internals, rows, heading, settle } = await setup({ allowed: true });

          heading().focus();
          await internals().collapse(eventFor(rowOf(rows()[0])).event);
          await settle();

          expect(document.activeElement).toBe(heading());
        });

        it('moves nothing when another row holds focus', async () => {
          const { internals, rows, settle } = await setup({ allowed: true });
          const other = must(rows()[1]);

          other.focus();
          await internals().collapse(eventFor(rowOf(rows()[0])).event);
          await settle();

          expect(document.activeElement).toBe(other);
        });

        it('moves nothing when nothing has focus', async () => {
          const { internals, rows, settle } = await setup({ allowed: true });

          await internals().collapse(eventFor(rowOf(rows()[0])).event);
          await settle();

          expect(document.activeElement).toBe(document.body);
        });
      });
    });
  });

  describe('Undo', () => {
    it('plays the rise on the card for the Task that comes back', async () => {
      const { state, undoWindow, motion, article, topButton, press, settle } = await setup({
        allowed: true,
      });
      const card = article();

      await press(topButton('Done'));
      motion.plays.length = 0;
      state.set(FULL);
      undoWindow.undone.set({ taskId: 'invoice', kind: UndoKind.Done, seq: 1 });
      await settle();

      expect(motion.plays).toHaveLength(1);
      expect(must(motion.plays[0]).el).toBe(card);
      expect(must(motion.plays[0]).keyframes).toEqual(RISE_KEYFRAMES);
      expect(must(motion.plays[0]).options).toEqual({
        duration: MotionDuration.Moderate,
        easing: MotionEasing.Out,
      });
      expect(must(motion.plays[0]).title).toBe('Pay the invoice');
    });

    it('ignores the Undo of a Triage or a Drop, even for the Task on the card', async () => {
      const { state, undoWindow, motion, settle } = await setup({ allowed: true });

      await settle();
      motion.plays.length = 0;
      state.set(FULL);
      undoWindow.undone.set({ taskId: 'invoice', kind: UndoKind.Triage, seq: 1 });
      await settle();
      undoWindow.undone.set({ taskId: 'invoice', kind: UndoKind.Drop, seq: 2 });
      await settle();

      expect(motion.plays).toEqual([]);
    });

    it('ignores an Undo from before Now was created, and reacts to a later one', async () => {
      const { undoWindow, motion, article, settle } = await setup({
        allowed: true,
        undone: { taskId: 'invoice', kind: UndoKind.Done, seq: 1 },
      });
      const card = article();

      await settle();

      expect(motion.plays).toEqual([]);

      undoWindow.undone.set({ taskId: 'invoice', kind: UndoKind.Done, seq: 2 });
      await settle();

      expect(motion.plays).toHaveLength(1);
      expect(must(motion.plays[0]).el).toBe(card);
      expect(must(motion.plays[0]).keyframes).toEqual(RISE_KEYFRAMES);
    });

    it('plays no rise when the restored Task is not the one on the card', async () => {
      const { undoWindow, motion, settle } = await setup({ allowed: true });

      undoWindow.undone.set({ taskId: 'plants', kind: UndoKind.Done, seq: 1 });
      await settle();

      expect(motion.plays).toEqual([]);
    });

    it('expands only the row of the Task that the Done promoted, and only once', async () => {
      const { state, undoWindow, motion, internals, topButton, press, settle } = await setup({
        allowed: true,
      });

      await press(topButton('Done'));
      motion.plays.length = 0;
      state.set(FULL);
      undoWindow.undone.set({ taskId: 'invoice', kind: UndoKind.Done, seq: 1 });
      await settle();
      motion.plays.length = 0;

      const plants = fakeAnimationEvent(40);
      const dentist = fakeAnimationEvent(56);
      const again = fakeAnimationEvent(56);

      await internals().expand(plants.event, 'plants');
      await internals().expand(dentist.event, 'dentist');
      await internals().expand(again.event, 'dentist');

      expect(motion.plays).toHaveLength(1);
      expect(must(motion.plays[0]).el).toBe(dentist.target);
      expect(must(motion.plays[0]).keyframes).toEqual([
        { height: '0px', overflow: 'clip' },
        { height: '56px', overflow: 'clip' },
      ]);
      expect(must(motion.plays[0]).options).toEqual({
        duration: MotionDuration.Moderate,
        easing: MotionEasing.Out,
      });
      expect(dentist.animationComplete).toHaveBeenCalledTimes(1);
    });

    it('expands the row of a ranked Task that was held and comes back, without a card rise', async () => {
      const { state, undoWindow, motion, internals, now, settle } = await setup({ allowed: true });
      const dentist = must(now().ranked[1]).task;

      await internals().done(dentist, DoneOrigin.Button, false);
      await settle();
      state.set(FULL);
      undoWindow.undone.set({ taskId: 'dentist', kind: UndoKind.Done, seq: 1 });
      await settle();

      expect(motion.plays).toEqual([]);

      const plants = fakeAnimationEvent();
      const row = fakeAnimationEvent(48);

      await internals().expand(plants.event, 'plants');
      await internals().expand(row.event, 'dentist');

      expect(motion.plays).toHaveLength(1);
      expect(must(motion.plays[0]).el).toBe(row.target);
    });
  });

  describe('Log progress', () => {
    const LOG_15: Command = {
      _tag: CommandTag.LogProgress,
      taskId: 'invoice',
      remainingMinutes: 15,
      expect: { status: TaskStatus.Open },
    };

    it('opens the form inside the top pick, with the hint for the stored Estimate, and focuses its input', async () => {
      const { topPick, topButton, click, formInput, root } = await setup();

      expect(root().querySelector('asys-log-progress-form')).toBeNull();

      await click(topButton('Log progress'));

      expect(must(topPick()).querySelector('asys-log-progress-form')).not.toBeNull();
      expect(must(topPick()).querySelector('.asys-field__hint')?.textContent?.trim()).toBe(
        'Whole minutes, less than 30 min.',
      );
      expect(document.activeElement).toBe(formInput());
    });

    it.each(['0', '30', 'abc'])('shows the error and sends nothing for %j', async (value) => {
      const { send, topButton, click, typeIntoForm, formButton, root } = await setup();

      await click(topButton('Log progress'));
      await typeIntoForm(value);
      await click(formButton('Save'));

      expect(send).not.toHaveBeenCalled();
      expect(
        root().querySelector('.asys-field__error')?.textContent?.replace(/\s+/g, ' ').trim(),
      ).toBe('Error: Use whole minutes from 1 to 29.');
    });

    it('sends the LogProgress command with the key from the attempts and marks the form busy', async () => {
      const { send, topButton, click, typeIntoForm, formButton } = await setup();

      await click(topButton('Log progress'));
      await typeIntoForm('15');
      await click(formButton('Save'));

      expect(send).toHaveBeenCalledExactlyOnceWith(LOG_15, 'key-1');
      expect(formButton('Save')?.disabled).toBe(true);
    });

    it('closes the form, announces the new Estimate and focuses the title when applied', async () => {
      const {
        state,
        sends,
        statusLine,
        topLink,
        topFacts,
        topButton,
        click,
        typeIntoForm,
        formButton,
        form,
        settle,
      } = await setup();

      await click(topButton('Log progress'));
      await typeIntoForm('15');
      await click(formButton('Save'));
      must(sends[0]).resolve(APPLIED);
      state.update((s) => ({
        ...must(s),
        tasks: must(s).tasks.map((t) => (t.id === 'invoice' ? { ...t, estimateMinutes: 15 } : t)),
      }));
      await settle();

      expect(form()).toBeNull();
      expect(statusLine().textContent?.trim()).toBe('Estimate is now 15 min.');
      expect(document.activeElement).toBe(topLink());
      expect(must(topFacts()[0]).querySelector('.asys-num')?.textContent?.trim()).toBe('15 min');
    });

    it('does nothing when the screen is destroyed while the send is pending', async () => {
      const {
        fixture,
        sends,
        statusLine,
        handleError,
        topButton,
        click,
        typeIntoForm,
        formButton,
      } = await setup();
      const line = statusLine();

      await click(topButton('Log progress'));
      await typeIntoForm('15');
      await click(formButton('Save'));
      fixture.destroy();
      must(sends[0]).resolve(APPLIED);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(handleError).not.toHaveBeenCalled();
      expect(line.textContent?.trim()).toBe('');
    });

    it('keeps the form open with its text and shows the message for another outcome', async () => {
      const {
        sends,
        statusLine,
        topButton,
        click,
        typeIntoForm,
        formButton,
        form,
        formInput,
        settle,
      } = await setup();
      const outcome: CommandOutcome = {
        _tag: CommandOutcomeTag.Rejected,
        reason: RejectedReason.InvalidRemaining,
      };

      await click(topButton('Log progress'));
      await typeIntoForm('15');
      await click(formButton('Save'));
      must(sends[0]).resolve(outcome);
      await settle();

      expect(form()).not.toBeNull();
      expect(must(formInput()).value).toBe('15');
      expect(statusLine().textContent?.trim()).toBe(outcomeMessage(outcome));
      expect(formButton('Save')?.disabled).toBe(false);
    });

    it('closes with Cancel and returns focus to the Log progress button', async () => {
      const { topButton, click, formButton, form } = await setup();

      await click(topButton('Log progress'));
      await click(formButton('Cancel'));

      expect(form()).toBeNull();
      expect(document.activeElement).toBe(topButton('Log progress'));
    });

    it('closes with Escape and returns focus to the Log progress button', async () => {
      const { topButton, click, formInput, form, settle } = await setup();

      await click(topButton('Log progress'));
      must(formInput()).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await settle();

      expect(form()).toBeNull();
      expect(document.activeElement).toBe(topButton('Log progress'));
    });

    it('closes the form when Done is pressed while it is open, and sends nothing', async () => {
      const { undoWindow, send, topButton, press, form, settle } = await setup();

      await press(topButton('Log progress'));

      expect(form()).not.toBeNull();

      await press(topButton('Done'));
      await settle();

      expect(undoWindow.complete).toHaveBeenCalledTimes(1);
      expect(form()).toBeNull();
      expect(send).not.toHaveBeenCalled();
    });

    it('sends nothing from the form while the Task awaits the server', async () => {
      const { send, topButton, click, typeIntoForm, form, formButton, awaitingSync, settle } =
        await setup();

      await click(topButton('Log progress'));
      await typeIntoForm('15');
      awaitingSync.set(new Set(['invoice']));
      await settle();

      expect(formButton('Save')?.disabled).toBe(true);

      must(form()).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await settle();

      expect(send).not.toHaveBeenCalled();
    });

    it('closes the form when the Estimate drops to 1 and the button goes', async () => {
      const { state, topButton, click, form, settle } = await setup();

      await click(topButton('Log progress'));
      state.update((s) => ({
        ...must(s),
        tasks: must(s).tasks.map((t) => (t.id === 'invoice' ? { ...t, estimateMinutes: 1 } : t)),
      }));
      await settle();

      expect(form()).toBeNull();
      expect(topButton('Log progress')).toBeUndefined();
    });
  });

  describe('when the top pick changes by itself', () => {
    const STEADY = task({
      id: 'steady',
      title: 'Steady one',
      due: { date: '2026-10-04', time: '18:00' },
      createdAt: 1,
    });

    // Becomes overdue 15 minutes into the test, so it takes over from Steady.
    const EARLY = task({
      id: 'early',
      title: 'Early bird',
      importance: Importance.Low,
      due: { date: '2026-10-04', time: '10:15' },
      estimateMinutes: 20,
      createdAt: 2,
    });

    const options = { state: domainState([STEADY, EARLY]) };

    it('closes the form and moves focus from inside it to the new top pick', async () => {
      const { clockNow, topButton, click, form, formInput, topTitle, topLink, settle } =
        await setup(options);

      await click(topButton('Log progress'));

      expect(document.activeElement).toBe(formInput());

      clockNow.set(T0 + 16 * MINUTE);
      await settle();

      expect(topTitle().textContent?.trim()).toBe('Early bird');
      expect(form()).toBeNull();
      expect(document.activeElement).toBe(topLink());
    });

    it('leaves focus alone when it was not inside the form', async () => {
      const { clockNow, topButton, click, form, heading, topTitle, settle } = await setup(options);

      await click(topButton('Log progress'));
      heading().focus();
      clockNow.set(T0 + 16 * MINUTE);
      await settle();

      expect(topTitle().textContent?.trim()).toBe('Early bird');
      expect(form()).toBeNull();
      expect(document.activeElement).toBe(heading());
    });

    it('does not reopen the form when the top pick changes back', async () => {
      const { clockNow, topButton, click, form, topTitle, settle } = await setup(options);

      await click(topButton('Log progress'));
      clockNow.set(T0 + 16 * MINUTE);
      await settle();
      clockNow.set(T0);
      await settle();

      expect(topTitle().textContent?.trim()).toBe('Steady one');
      expect(form()).toBeNull();
    });
  });

  describe('swipes', () => {
    const LOG_15: Command = {
      _tag: CommandTag.LogProgress,
      taskId: 'dentist',
      remainingMinutes: 15,
      expect: { status: TaskStatus.Open },
    };

    const inputsOf = (el: DebugElement) => ({
      taskId: swipeOf(el).taskId(),
      startEnabled: swipeOf(el).startEnabled(),
      disabled: swipeOf(el).disabled(),
    });

    const idsRanked = (now: () => { ranked: readonly { task: Task }[] }): string[] =>
      now().ranked.map((r) => r.task.id);

    it('wraps the top pick card and each ranked row in a swipe, and keeps the rows in rank order', async () => {
      const { root, rows, rankedList, topPick } = await setup();
      const top = must(root().querySelector('asys-swipe-actions.now__top-swipe'));
      const items = Array.from(root().querySelectorAll('ul.now__list > li'));

      expect(top.querySelector('article.asys-top-pick')).not.toBeNull();
      expect(top.contains(topPick())).toBe(true);
      expect(rankedList()).not.toBeNull();
      expect(items).toHaveLength(2);
      expect(items.map((li) => li.querySelectorAll('asys-swipe-actions').length)).toEqual([1, 1]);
      expect(
        items.map((li) => li.querySelectorAll('asys-swipe-actions a.asys-task-row').length),
      ).toEqual([1, 1]);
      expect(items.map((li) => li.querySelectorAll('a.asys-task-row').length)).toEqual([1, 1]);
      expect(root().querySelectorAll('asys-swipe-actions')).toHaveLength(3);
      expect(rows().map((a) => a.getAttribute('href'))).toEqual([
        '/tasks/dentist',
        '/tasks/plants',
      ]);
    });

    it('does not wrap the Waiting rows', async () => {
      const { root, waitingHeader, waitingList, waitingRows, click } = await setup();

      await click(must(waitingHeader()));

      expect(waitingRows()).toHaveLength(2);
      expect(must(waitingList()).querySelectorAll('asys-swipe-actions')).toHaveLength(0);
      expect(root().querySelectorAll('asys-swipe-actions')).toHaveLength(3);
    });

    it('gives each swipe its Task, enables Log progress only where the Estimate leaves room, and disables none', async () => {
      const { swipes } = await setup();

      expect(swipes().map(inputsOf)).toEqual([
        { taskId: 'invoice', startEnabled: true, disabled: false },
        { taskId: 'dentist', startEnabled: true, disabled: false },
        { taskId: 'plants', startEnabled: false, disabled: false },
      ]);
    });

    describe('toward the end', () => {
      it('hands the top pick to UndoWindow as a Swipe Done, and hands over to the next top pick', async () => {
        const { undoWindow, send, swipeEnd, topTitle, topLink } = await setup();

        await swipeEnd('invoice');

        expect(undoWindow.complete).toHaveBeenCalledExactlyOnceWith(INVOICE, DoneOrigin.Swipe);
        expect(send).not.toHaveBeenCalled();
        expect(topTitle().textContent?.trim()).toBe('Call the dentist');
        expect(document.activeElement).toBe(topLink());
      });

      it('hands a ranked row to UndoWindow as a Swipe Done, without the card leaving', async () => {
        const { undoWindow, send, swipeEnd, topPick } = await setup();

        // No assertion on which Task is the top pick afterwards: Report was blocked by Dentist.
        await swipeEnd('dentist');

        expect(undoWindow.complete).toHaveBeenCalledExactlyOnceWith(DENTIST, DoneOrigin.Swipe);
        expect(send).not.toHaveBeenCalled();
        expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);
      });

      it.each(['flights', 'nope'])('does nothing for %j, which is not ranked', async (id) => {
        const { undoWindow, send, swipeEnd } = await setup();

        await swipeEnd('dentist', id);

        expect(undoWindow.complete).not.toHaveBeenCalled();
        expect(undoWindow.requestFocus).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
      });
    });

    describe('toward the start', () => {
      it('opens the Log progress form inside the row, with the hint for its Estimate, and focuses its input', async () => {
        const { root, topPick, swipe, swipeStart, rowItem, formInput } = await setup();

        await swipeStart('dentist');

        const rowForm = must(rowItem('dentist').querySelector('.now__row-form'));
        const form = must(rowForm.querySelector('asys-log-progress-form'));

        expect(rowForm.querySelector('.asys-field__hint')?.textContent?.trim()).toBe(
          'Whole minutes, less than 20 min.',
        );
        expect(document.activeElement).toBe(formInput());
        expect(rowForm.contains(formInput())).toBe(true);
        // The form sits after the swipe, not inside it, so a press in the form never starts a swipe.
        expect(swipe('dentist').nativeElement.contains(form)).toBe(false);
        expect(
          swipe('dentist').nativeElement.compareDocumentPosition(form) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(must(topPick()).querySelector('asys-log-progress-form')).toBeNull();
        expect(root().querySelectorAll('asys-log-progress-form')).toHaveLength(1);
      });

      it('sends the LogProgress command for the row and, once applied, closes the form, announces the Estimate and focuses the row link', async () => {
        const {
          state,
          sends,
          send,
          statusLine,
          swipeStart,
          typeIntoForm,
          click,
          formButton,
          form,
          rowLink,
          settle,
        } = await setup();

        await swipeStart('dentist');
        await typeIntoForm('15');
        await click(formButton('Save'));

        expect(send).toHaveBeenCalledExactlyOnceWith(LOG_15, 'key-1');

        must(sends[0]).resolve(APPLIED);
        state.update((s) => ({
          ...must(s),
          tasks: must(s).tasks.map((t) => (t.id === 'dentist' ? { ...t, estimateMinutes: 15 } : t)),
        }));
        await settle();

        expect(form()).toBeNull();
        expect(statusLine().textContent?.trim()).toBe('Estimate is now 15 min.');
        expect(
          rowLink('dentist').querySelector('.asys-task-row__estimate')?.textContent?.trim(),
        ).toBe('15 min');
        expect(document.activeElement).toBe(rowLink('dentist'));
      });

      it('closes with Cancel and focuses the row link', async () => {
        const { swipeStart, click, formButton, form, rowLink } = await setup();

        await swipeStart('dentist');
        await click(formButton('Cancel'));

        expect(form()).toBeNull();
        expect(document.activeElement).toBe(rowLink('dentist'));
      });

      it('closes with Escape and focuses the row link', async () => {
        const { swipeStart, formInput, form, rowLink, settle } = await setup();

        await swipeStart('dentist');
        must(formInput()).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
        await settle();

        expect(form()).toBeNull();
        expect(document.activeElement).toBe(rowLink('dentist'));
      });

      it('moves the form from the top pick to the row', async () => {
        const { root, topPick, topButton, swipeStart, rowItem, formInput, click } = await setup();

        await click(topButton('Log progress'));

        expect(must(topPick()).querySelector('asys-log-progress-form')).not.toBeNull();

        await swipeStart('dentist');

        expect(must(topPick()).querySelector('asys-log-progress-form')).toBeNull();
        expect(
          rowItem('dentist').querySelector('.now__row-form asys-log-progress-form'),
        ).not.toBeNull();
        expect(root().querySelectorAll('asys-log-progress-form')).toHaveLength(1);
        expect(topButton('Log progress')).toBeDefined();
        expect(document.activeElement).toBe(formInput());
      });
    });

    describe('a row form', () => {
      it('stays open, with its text and focus, when the top pick changes by itself', async () => {
        const steady = task({
          id: 'steady',
          title: 'Steady one',
          due: { date: '2026-10-04', time: '18:00' },
          createdAt: 1,
        });
        const early = task({
          id: 'early',
          title: 'Early bird',
          importance: Importance.Low,
          due: { date: '2026-10-04', time: '10:15' },
          estimateMinutes: 20,
          createdAt: 2,
        });
        const calm = task({
          id: 'calm',
          title: 'Calm one',
          importance: Importance.Low,
          estimateMinutes: 20,
          createdAt: 3,
        });
        const state = domainState([steady, early, calm]);
        const later = T0 + 16 * MINUTE;
        const rankedAt = (at: Instant): string[] =>
          pick(state.tasks, state.links, state.areas, state.settings, at).ranked.map(
            (r) => r.task.id,
          );

        // A ranking change would show up here, as a failure of the setup and not of Now.
        expect(rankedAt(T0)[0]).toBe('steady');
        expect(rankedAt(T0).slice(1)).toContain('calm');
        expect(rankedAt(later)[0]).toBe('early');
        expect(rankedAt(later).slice(1)).toContain('calm');

        const {
          clockNow,
          topPick,
          topTitle,
          swipeStart,
          typeIntoForm,
          rowItem,
          form,
          formInput,
          settle,
        } = await setup({ state });

        await swipeStart('calm');
        await typeIntoForm('7');

        expect(topTitle().textContent?.trim()).toBe('Steady one');
        expect(document.activeElement).toBe(formInput());

        clockNow.set(later);
        await settle();

        expect(topTitle().textContent?.trim()).toBe('Early bird');
        expect(form()).not.toBeNull();
        expect(rowItem('calm').querySelector('.now__row-form')?.contains(form())).toBe(true);
        expect(must(formInput()).value).toBe('7');
        expect(document.activeElement).toBe(formInput());
        expect(must(topPick()).querySelector('asys-log-progress-form')).toBeNull();
      });

      it('closes when its Task leaves the ranking, and focus from inside it goes to the top pick title', async () => {
        const { state, now, root, topLink, swipeStart, formInput, settle } = await setup();

        await swipeStart('dentist');

        expect(document.activeElement).toBe(formInput());

        state.set(without(FULL, 'dentist'));
        await settle();

        expect(idsRanked(now)).not.toContain('dentist');
        expect(root().querySelector('asys-log-progress-form')).toBeNull();
        expect(topLink().getAttribute('href')).toBe(`/tasks/${idsRanked(now)[0]}`);
        expect(document.activeElement).toBe(topLink());
      });

      it('closes when its Task becomes the top pick, and focus from inside it goes to the new top pick title', async () => {
        const { state, root, topButton, topLink, swipeStart, formInput, settle } = await setup();

        await swipeStart('dentist');

        expect(document.activeElement).toBe(formInput());

        state.set(without(FULL, 'invoice'));
        await settle();

        expect(topLink().getAttribute('href')).toBe('/tasks/dentist');
        expect(root().querySelector('asys-log-progress-form')).toBeNull();
        expect(topButton('Log progress')).toBeDefined();
        expect(document.activeElement).toBe(topLink());
      });
    });

    describe('the disabled input', () => {
      it('is true for a row while its LogProgress send is pending and while it awaits the server, and false otherwise', async () => {
        const {
          sends,
          awaitingSync,
          swipes,
          swipe,
          swipeStart,
          typeIntoForm,
          click,
          formButton,
          settle,
        } = await setup();
        const disabled = (id: string): boolean => swipeOf(swipe(id)).disabled();

        expect(swipes().map((s) => swipeOf(s).disabled())).toEqual([false, false, false]);

        await swipeStart('dentist');
        await typeIntoForm('15');
        await click(formButton('Save'));

        expect(disabled('dentist')).toBe(true);
        expect(disabled('invoice')).toBe(false);
        expect(disabled('plants')).toBe(false);

        must(sends[0]).resolve(FAILED);
        await settle();

        expect(disabled('dentist')).toBe(false);

        awaitingSync.set(new Set(['dentist']));
        await settle();

        expect(disabled('dentist')).toBe(true);
        expect(disabled('invoice')).toBe(false);
        expect(disabled('plants')).toBe(false);

        awaitingSync.set(new Set());
        await settle();

        expect(disabled('dentist')).toBe(false);
      });

      it('is true for the top pick while the leaving card is displayed after a Done press, and false again once it has gone', async () => {
        const { motion, topPick, topSwipe, topButton, press, settle } = await setup({
          allowed: true,
          hold: true,
        });
        const disabled = (): boolean => swipeOf(topSwipe()).disabled();

        expect(disabled()).toBe(false);

        await press(topButton('Done'));

        expect(must(topPick()).hasAttribute('data-leaving')).toBe(true);
        expect(swipeOf(topSwipe()).taskId()).toBe('invoice');
        expect(disabled()).toBe(true);

        motion.release();
        await settle();

        expect(must(topPick()).hasAttribute('data-leaving')).toBe(false);
        expect(swipeOf(topSwipe()).taskId()).toBe('dentist');
        expect(disabled()).toBe(false);
      });
    });

    describe('focus after Done toward the end on a row', () => {
      it('goes to the next row when focus was on the row', async () => {
        const { swipeEnd, rowLink } = await setup();

        rowLink('dentist').focus();
        await swipeEnd('dentist');

        expect(document.activeElement).toBe(rowLink('plants'));
      });

      it('goes to the previous row when focus was on the last row', async () => {
        const { swipeEnd, rowLink } = await setup();

        rowLink('plants').focus();
        await swipeEnd('plants');

        expect(document.activeElement).toBe(rowLink('dentist'));
      });

      it('goes to the top pick title when focus was on the only row', async () => {
        const { swipeEnd, rowLink, topLink } = await setup({
          state: domainState([INVOICE, DENTIST]),
        });

        rowLink('dentist').focus();
        await swipeEnd('dentist');

        expect(topLink().getAttribute('href')).toBe('/tasks/invoice');
        expect(document.activeElement).toBe(topLink());
      });

      it('does not move when focus was elsewhere', async () => {
        const { undoWindow, swipeEnd, heading } = await setup();

        heading().focus();
        await swipeEnd('dentist');

        expect(undoWindow.complete).toHaveBeenCalledExactlyOnceWith(DENTIST, DoneOrigin.Swipe);
        expect(document.activeElement).toBe(heading());
      });

      it('does nothing for a row whose Done is refused, and leaves focus on its link', async () => {
        const { undoWindow, awaitingSync, swipe, swipeEnd, rowLink, settle } = await setup();

        awaitingSync.set(new Set(['dentist']));
        await settle();
        rowLink('dentist').focus();

        // The swipe is disabled, but the output is fired directly, as a late commit could.
        expect(swipeOf(swipe('dentist')).disabled()).toBe(true);

        await swipeEnd('dentist');

        expect(undoWindow.complete).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(rowLink('dentist'));
      });
    });
  });

  describe('the task title hooks', () => {
    const titleIdOf = (row: Element): string | null | undefined =>
      row.querySelector('.asys-task-row__title')?.getAttribute('data-task-id');
    const marked = (root: () => HTMLElement): Element[] =>
      Array.from(root().querySelectorAll('[data-morph]'));

    it('gives the top pick title and each ranked row title their own Task id', async () => {
      const { root, topTitle, rows, now } = await setup();

      expect(now().ranked.map((r) => r.task.id)).toEqual(['invoice', 'dentist', 'plants']);
      expect(topTitle().getAttribute('data-task-id')).toBe('invoice');
      expect(rows().map(titleIdOf)).toEqual(['dentist', 'plants']);
      expect(
        Array.from(root().querySelectorAll('[data-task-id]')).map((el) =>
          el.getAttribute('data-task-id'),
        ),
      ).toEqual(['invoice', 'dentist', 'plants']);
    });

    it('gives each Waiting row title its own Task id once Waiting is expanded', async () => {
      const { root, waitingHeader, click, rows, waitingRows } = await setup();

      expect(root().querySelector('[data-task-id="flights"]')).toBeNull();
      expect(root().querySelector('[data-task-id="report"]')).toBeNull();

      await click(must(waitingHeader()));

      expect(waitingRows().map(titleIdOf)).toEqual(['flights', 'report']);
      expect(rows().map(titleIdOf)).toEqual(['dentist', 'plants']);
    });

    it('marks only the second ranked row title while TaskMorph holds its id', async () => {
      const { root, now, settle } = await setup();
      const secondId = must(now().ranked[1]).task.id;

      TestBed.inject(TaskMorph).set(secondId);
      await settle();

      const elements = marked(root);

      expect(secondId).toBe('dentist');
      expect(elements).toHaveLength(1);
      expect(elements[0]).toBe(root().querySelector('.asys-task-row__title'));
      expect(elements[0]?.getAttribute('data-task-id')).toBe(secondId);
      expect(elements[0]?.getAttribute('data-morph')).toBe('');
    });

    it('marks only the top pick title while TaskMorph holds the top id', async () => {
      const { root, topTitle, now, settle } = await setup();
      const topId = must(now().ranked[0]).task.id;

      TestBed.inject(TaskMorph).set(topId);
      await settle();

      const elements = marked(root);

      expect(topId).toBe('invoice');
      expect(elements).toHaveLength(1);
      expect(elements[0]).toBe(topTitle());
      expect(elements[0]?.getAttribute('data-task-id')).toBe(topId);
      expect(elements[0]?.getAttribute('data-morph')).toBe('');
    });

    it('marks nothing for an id that is not listed, nor for a Waiting id while Waiting is collapsed', async () => {
      const { root, settle } = await setup();

      TestBed.inject(TaskMorph).set('not-a-task');
      await settle();

      expect(marked(root)).toEqual([]);

      TestBed.inject(TaskMorph).set('flights');
      await settle();

      expect(marked(root)).toEqual([]);
    });

    it('marks nothing for null, also after an id was set', async () => {
      const { root, settle } = await setup();

      expect(marked(root)).toEqual([]);

      TestBed.inject(TaskMorph).set('dentist');
      await settle();

      expect(marked(root)).toHaveLength(1);

      TestBed.inject(TaskMorph).set(null);
      await settle();

      expect(marked(root)).toEqual([]);
    });

    it('marks only a Waiting row title while TaskMorph holds its id', async () => {
      const { root, waitingHeader, click, waitingRows, settle } = await setup();

      await click(must(waitingHeader()));
      TestBed.inject(TaskMorph).set('report');
      await settle();

      const elements = marked(root);

      expect(elements).toHaveLength(1);
      expect(elements[0]).toBe(must(waitingRows()[1]).querySelector('.asys-task-row__title'));
      expect(elements[0]?.getAttribute('data-task-id')).toBe('report');
    });
  });

  describe('the Current Area', () => {
    // Saturday 10 October 2026, 14:00 in Amsterdam.
    const SATURDAY = Date.parse('2026-10-10T12:00:00.000Z') as Instant;

    // Monday 12 October 2026, 10:00 in Amsterdam.
    const MONDAY = Date.parse('2026-10-12T08:00:00.000Z') as Instant;

    // Sunday 00:00 in Amsterdam, where a pick made on Saturday ends.
    const SATURDAY_MIDNIGHT = Date.parse('2026-10-10T22:00:00.000Z') as Instant;

    const WEEKDAY_HOURS = (intervals: [number, number][]): ActiveHours => ({
      [IsoWeekday.Monday]: intervals,
      [IsoWeekday.Tuesday]: intervals,
      [IsoWeekday.Wednesday]: intervals,
      [IsoWeekday.Thursday]: intervals,
      [IsoWeekday.Friday]: intervals,
      [IsoWeekday.Saturday]: [],
      [IsoWeekday.Sunday]: [],
    });

    // Work: Monday to Friday 08:00 to 18:00.
    const WORK: Area = {
      id: 'w',
      name: 'Work',
      activeHours: WEEKDAY_HOURS([[480, 1080]]),
      defaultPrivacy: null,
      palette: null,
      version: 1,
    };

    // Personal: Monday to Friday 00:00 to 08:00 and 18:00 to 24:00, Saturday and Sunday all day.
    const PERSONAL: Area = {
      id: 'p',
      name: 'Personal',
      activeHours: {
        ...WEEKDAY_HOURS([
          [0, 480],
          [1080, 1440],
        ]),
        [IsoWeekday.Saturday]: [[0, 1440]],
        [IsoWeekday.Sunday]: [[0, 1440]],
      },
      defaultPrivacy: null,
      palette: null,
      version: 1,
    };

    const ERRANDS: Area = { ...WORK, id: 'e', name: 'Errands' };

    const P = task({ id: 'p-task', title: 'Walk the dog', areaId: 'p', createdAt: 1 });

    const W = task({ id: 'w-task', title: 'Write the plan', areaId: 'w', createdAt: 2 });

    const stateOf = (tasks: readonly Task[], areas: readonly Area[] = [WORK, PERSONAL]) =>
      domainState(tasks, { areas });

    const view = async (options: SetupOptions) => {
      const base = await setup(options);
      const { root, text, settle } = base;
      const control = (): HTMLElement | null => root().querySelector('asys-area-pick');
      const select = (): HTMLSelectElement =>
        must(root().querySelector<HTMLSelectElement>('select[aria-label="Current Area"]'));
      const group = (): HTMLElement | null => root().querySelector('div.now__other-areas');
      const buttons = (): HTMLButtonElement[] =>
        Array.from(group()?.querySelectorAll<HTMLButtonElement>('button.now__other-area') ?? []);
      const buttonTexts = (): string[] => buttons().map((b) => text(b));
      const optionTexts = (): string[] => Array.from(select().options).map((o) => text(o));
      const chipLabel = (): string =>
        text(must(control()?.querySelector('.asys-area-pick__label')));
      const chipState = (): string =>
        text(must(control()?.querySelector('.asys-area-pick__state')));
      const choose = async (value: string): Promise<void> => {
        select().value = value;
        select().dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
      };
      const tap = async (label: string): Promise<void> => {
        const button = buttons().find((b) => text(b) === label);

        must(button).click();
        await settle();
      };
      const topText = (): string | null => {
        const top = base.topPick();

        return top === null ? null : text(base.topTitle());
      };

      return {
        ...base,
        control,
        select,
        group,
        buttons,
        buttonTexts,
        optionTexts,
        chipLabel,
        chipState,
        choose,
        tap,
        topText,
      };
    };

    describe('on Saturday afternoon without a pick', () => {
      it('ranks the Personal Task and shows the Work Task nowhere', async () => {
        const { topText, text } = await view({ state: stateOf([P, W]), now: SATURDAY });

        expect(topText()).toBe('Walk the dog');
        expect(text()).not.toContain('Write the plan');
      });

      it('shows the control as Personal and Automatic, with Automatic: Personal first', async () => {
        const { chipLabel, chipState, optionTexts, select, control } = await view({
          state: stateOf([P, W]),
          now: SATURDAY,
        });

        expect(chipLabel()).toBe('Personal');
        expect(chipState()).toBe('Automatic');
        expect(optionTexts()).toEqual(['Automatic: Personal', 'Personal', 'Work']);
        expect(select().value).toBe('');
        expect(select().selectedIndex).toBe(0);
        expect(control()?.classList.contains('asys-area-pick--picked')).toBe(false);
      });

      it('puts the control in the header, before the More link', async () => {
        const { screenHeader, control, moreLink } = await view({
          state: stateOf([P, W]),
          now: SATURDAY,
        });

        const actions = must(control()?.parentElement);

        expect(actions.classList.contains('now__header-actions')).toBe(true);
        expect(actions.parentElement).toBe(
          screenHeader().querySelector('.asys-screen-header__top'),
        );
        expect(control()?.nextElementSibling).toBe(moreLink());
      });

      it('shows the Other Areas group with one Work button', async () => {
        const { group, buttonTexts, text } = await view({
          state: stateOf([P, W]),
          now: SATURDAY,
        });
        const el = must(group());
        const label = must(el.querySelector('.now__other-areas-label'));

        expect(el.getAttribute('role')).toBe('group');
        expect(el.getAttribute('aria-label')).toBe('Other Areas');
        expect(label.getAttribute('aria-hidden')).toBe('true');
        expect(text(label)).toBe('Other Areas:');
        expect(buttonTexts()).toEqual(['Work 1']);
        expect(el.firstElementChild).toBe(label);
      });

      it('makes each button a plain button whose name is its visible text', async () => {
        const { buttons } = await view({ state: stateOf([P, W]), now: SATURDAY });
        const [button] = buttons();

        expect(button?.getAttribute('type')).toBe('button');
        expect(button?.hasAttribute('aria-label')).toBe(false);
      });

      it('adds the Overdue count to the button when a counted Task is Overdue', async () => {
        const overdue = task({
          id: 'w-late',
          title: 'Send the plan',
          areaId: 'w',
          due: { date: '2026-10-09' },
        });
        const { buttonTexts } = await view({ state: stateOf([P, overdue]), now: SATURDAY });

        expect(buttonTexts()).toEqual(['Work 1 (1 Overdue)']);
      });

      it('orders the buttons by Area name', async () => {
        const errand = task({ id: 'e-task', title: 'Post the parcel', areaId: 'e', createdAt: 3 });
        const second = task({ id: 'w-two', title: 'Plan the week', areaId: 'w', createdAt: 4 });
        const { buttonTexts } = await view({
          state: stateOf([P, W, second, errand], [WORK, PERSONAL, ERRANDS]),
          now: SATURDAY,
        });

        expect(buttonTexts()).toEqual(['Errands 1', 'Work 2']);
      });

      it('shows no group when no Task is counted in another Area', async () => {
        const { group, root } = await view({ state: stateOf([P]), now: SATURDAY });

        expect(group()).toBeNull();
        expect(root().querySelector('.now__other-areas')).toBeNull();
      });

      it('shows the group even when nothing is ranked', async () => {
        const { group, buttonTexts, topPick, text } = await view({
          state: stateOf([W]),
          now: SATURDAY,
        });

        expect(topPick()).toBeNull();
        expect(text()).toContain('Nothing to do right now.');
        expect(group()).not.toBeNull();
        expect(buttonTexts()).toEqual(['Work 1']);
      });

      it('puts the group after the ranked list', async () => {
        const second = task({ id: 'p-two', title: 'Water the herbs', areaId: 'p', createdAt: 3 });
        const { rankedList, group } = await view({
          state: stateOf([P, second, W]),
          now: SATURDAY,
        });

        expect(
          must(rankedList()).compareDocumentPosition(must(group())) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });
    });

    describe('choosing an Area in the control', () => {
      it('shows the status line, ranks the Work Task and flips the group', async () => {
        const {
          choose,
          statusLine,
          topText,
          text,
          buttonTexts,
          chipLabel,
          chipState,
          areaPickStore,
        } = await view({ state: stateOf([P, W]), now: SATURDAY });

        await choose('w');

        expect(text(statusLine())).toBe('Work picked until midnight');
        expect(areaPickStore.pick).toHaveBeenCalledTimes(1);
        expect(areaPickStore.pick).toHaveBeenCalledWith({
          areaId: 'w',
          endsAt: SATURDAY_MIDNIGHT,
        });
        expect(topText()).toBe('Write the plan');
        expect(text()).not.toContain('Walk the dog');
        expect(buttonTexts()).toEqual(['Personal 1']);
        expect(chipLabel()).toBe('Work');
        expect(chipState()).toBe('Picked');
      });

      it('selects the picked Area and keeps Automatic: Personal as the first option', async () => {
        const { choose, select, optionTexts, control } = await view({
          state: stateOf([P, W]),
          now: SATURDAY,
        });

        await choose('w');

        expect(select().value).toBe('w');
        expect(optionTexts()).toEqual(['Automatic: Personal', 'Personal', 'Work']);
        expect(control()?.classList.contains('asys-area-pick--picked')).toBe(true);
      });

      it('reads Picked when the pick was made elsewhere', async () => {
        const { pickSignal, settle, chipLabel, chipState, topText } = await view({
          state: stateOf([P, W]),
          now: SATURDAY,
        });

        pickSignal.set({ areaId: 'w', endsAt: SATURDAY_MIDNIGHT });
        await settle();

        expect(chipLabel()).toBe('Work');
        expect(chipState()).toBe('Picked');
        expect(topText()).toBe('Write the plan');
      });

      it('goes back to Automatic, with its status line and the Saturday ranking', async () => {
        const { choose, statusLine, topText, text, buttonTexts, chipState, areaPickStore } =
          await view({ state: stateOf([P, W]), now: SATURDAY });

        await choose('w');
        await choose('');

        expect(areaPickStore.clear).toHaveBeenCalledTimes(1);
        expect(text(statusLine())).toBe('Back to Automatic');
        expect(topText()).toBe('Walk the dog');
        expect(buttonTexts()).toEqual(['Work 1']);
        expect(chipState()).toBe('Automatic');
      });

      it('names the picked Area and its end by clock time on a weekday', async () => {
        const { choose, statusLine, text, areaPickStore } = await view({
          state: stateOf([P, W]),
          now: MONDAY,
        });

        await choose('p');

        expect(text(statusLine())).toBe('Personal picked until 18:00');
        expect(areaPickStore.pick).toHaveBeenCalledWith({
          areaId: 'p',
          endsAt: Date.parse('2026-10-12T16:00:00.000Z'),
        });
      });
    });

    describe('tapping an Other Areas button', () => {
      it('picks the Area as the control does and moves focus to the select', async () => {
        const { tap, statusLine, topText, text, buttonTexts, chipLabel, chipState, select } =
          await view({ state: stateOf([P, W]), now: SATURDAY });

        await tap('Work 1');

        expect(text(statusLine())).toBe('Work picked until midnight');
        expect(topText()).toBe('Write the plan');
        expect(buttonTexts()).toEqual(['Personal 1']);
        expect(chipLabel()).toBe('Work');
        expect(chipState()).toBe('Picked');
        expect(document.activeElement).toBe(select());
        expect(select().getAttribute('aria-label')).toBe('Current Area');
      });

      it('picks Personal until 18:00 on a weekday morning', async () => {
        const { tap, statusLine, topText, text, select } = await view({
          state: stateOf([P, W]),
          now: MONDAY,
        });

        await tap('Personal 1');

        expect(text(statusLine())).toBe('Personal picked until 18:00');
        expect(topText()).toBe('Walk the dog');
        expect(document.activeElement).toBe(select());
      });
    });

    describe('on a weekday morning without a pick', () => {
      it('ranks the Work Task and counts the Personal Task', async () => {
        const { topText, text, buttonTexts, chipLabel, chipState, optionTexts } = await view({
          state: stateOf([P, W]),
          now: MONDAY,
        });

        expect(topText()).toBe('Write the plan');
        expect(text()).not.toContain('Walk the dog');
        expect(buttonTexts()).toEqual(['Personal 1']);
        expect(chipLabel()).toBe('Work');
        expect(chipState()).toBe('Automatic');
        expect(optionTexts()[0]).toBe('Automatic: Work');
      });

      it('names the Automatic choice for the new Area at 18:00 when the Clock moves', async () => {
        const { clockNow, settle, optionTexts, chipLabel, topText } = await view({
          state: stateOf([P, W]),
          now: Date.parse('2026-10-12T15:59:00.000Z') as Instant,
        });

        expect(optionTexts()[0]).toBe('Automatic: Work');

        clockNow.set(Date.parse('2026-10-12T16:00:00.000Z') as Instant);
        await settle();

        expect(optionTexts()[0]).toBe('Automatic: Personal');
        expect(chipLabel()).toBe('Personal');
        expect(topText()).toBe('Walk the dog');
      });
    });

    describe('around the control and the group', () => {
      it('shows no control while there is no state', async () => {
        const { control, group } = await view({ state: null, status: SyncStatus.Loading });

        expect(control()).toBeNull();
        expect(group()).toBeNull();
      });

      it('keeps the control and the group out of the status line and any live region', async () => {
        const { statusLine, control, group, root } = await view({
          state: stateOf([P, W]),
          now: SATURDAY,
        });

        expect(statusLine().getAttribute('role')).toBe('status');
        expect(statusLine().querySelector('asys-area-pick, .now__other-areas')).toBeNull();

        for (const el of [control(), group()]) {
          expect(must(el).closest('[role="status"], [aria-live]')).toBeNull();
        }

        // The status line, and the finish of a Day plan for screen readers.
        expect(root().querySelectorAll('[role="status"]')).toHaveLength(2);
      });
    });
  });

  describe('with a Day plan', () => {
    const TODAY = '2026-10-04';

    const NEVER: ActiveHours = {
      [IsoWeekday.Monday]: [],
      [IsoWeekday.Tuesday]: [],
      [IsoWeekday.Wednesday]: [],
      [IsoWeekday.Thursday]: [],
      [IsoWeekday.Friday]: [],
      [IsoWeekday.Saturday]: [],
      [IsoWeekday.Sunday]: [],
    };

    const planOf = (taskIds: readonly string[], minutes = 120, date = TODAY): DayPlan => ({
      date,
      minutes,
      items: taskIds.map((taskId) => ({ taskId, loggedMinutes: 0 })),
    });

    const planState = (
      tasks: readonly Task[],
      plan: DayPlan,
      extra: Partial<DomainState> = {},
    ): DomainState =>
      domainState(tasks, {
        settings: { timeZone: ZONE, urgencyWindowDays: 2, dayPlan: plan },
        ...extra,
      });

    const done = (open: Task): Task => ({
      ...open,
      status: TaskStatus.Done,
      closedAt: T0 - MINUTE,
    });

    const SWIM = task({ id: 'swim', title: 'Go for a swim', estimateMinutes: 30, createdAt: 12 });

    const MAIL = task({ id: 'mail', title: 'Answer the mail', estimateMinutes: 15, createdAt: 13 });

    // Four Tasks of 1 h 35 together.
    const FINISH_PLAN = planOf(['invoice', 'dentist', 'swim', 'mail']);

    // Only the mail is still Open.
    const LAST_ONE = planState([done(INVOICE), done(DENTIST), done(SWIM), MAIL], FINISH_PLAN);

    const ALL_DONE = planState([done(INVOICE), done(DENTIST), done(SWIM), done(MAIL)], FINISH_PLAN);

    const BIG = { heading: 'Today is done', tally: '4 Tasks, 1 h 35', small: false };

    const WORK_FILE = task({
      id: 'work-file',
      title: 'File the claim',
      areaId: 'work',
      estimateMinutes: 25,
      createdAt: 1,
    });

    const WORK_REPLY = task({
      id: 'work-reply',
      title: 'Reply to Sam',
      areaId: 'work',
      estimateMinutes: 15,
      createdAt: 2,
    });

    const TAP = task({
      id: 'tap',
      title: 'Fix the tap',
      areaId: 'home',
      estimateMinutes: 20,
      createdAt: 3,
    });

    const BOTH_AREAS = [area('work', 'Work'), HOME];

    const HOME_NEVER = [area('work', 'Work'), { ...HOME, activeHours: NEVER }];

    // Work has one Task left, which is the card; the tap is the row under it.
    const AREA_LAST = planState(
      [done(WORK_FILE), WORK_REPLY, TAP],
      planOf(['work-file', 'work-reply', 'tap']),
      { areas: BOTH_AREAS },
    );

    const SMALL = { heading: 'Work is done for today', tally: '2 Tasks, 40 min', small: true };

    const AREA_ANNOUNCEMENT = 'Work is done for today: 2 Tasks, 40 min.';

    const DAY_ANNOUNCEMENT = 'Today is done: 4 Tasks, 1 h 35.';

    const PLUMBER = task({
      id: 'plumber',
      title: 'Phone the plumber',
      availableFrom: { date: TODAY, time: '18:00' },
      estimateMinutes: 10,
      createdAt: 14,
    });

    const UNTRIAGED = task({ id: 'x', title: 'X', importance: null, createdAt: 20 });

    describe('B1 without a current Day plan', () => {
      it("links to Today under the status line with Pick today's Tasks", async () => {
        const { todayLinks, statusLine, topPick } = await setup();

        expect(todayLinks().map((a) => visibleText(a))).toEqual(["Pick today's Tasks"]);

        const link = must(todayLinks()[0]);

        expect(
          statusLine().compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(
          link.compareDocumentPosition(must(topPick())) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });

      it.each<[string, DomainState]>([
        ['is Available later today', domainState([PLUMBER])],
        ['is in an Area that is not current', domainState([TAP], { areas: HOME_NEVER })],
      ])('shows the line when the only Task that can be planned %s', async (_, state) => {
        const { todayLinks, topPick } = await setup({ state });

        expect(topPick()).toBeNull();
        expect(todayLinks().map((a) => visibleText(a))).toEqual(["Pick today's Tasks"]);
      });

      it.each<[string, DomainState]>([
        ['there is no Task', domainState([])],
        ['the only Task waits for Triage', domainState([UNTRIAGED])],
        ['the only Task is Available from another day', domainState([FLIGHTS])],
      ])('shows no line when %s', async (_, state) => {
        const { todayLinks, text } = await setup({ state });

        expect(todayLinks()).toEqual([]);
        expect(text()).not.toContain("Pick today's Tasks");
      });

      it('shows no line without state', async () => {
        const { todayLinks } = await setup({ state: null, status: SyncStatus.Loading });

        expect(todayLinks()).toEqual([]);
      });

      it('treats the Day plan of another day as none', async () => {
        const stale = planState([DENTIST, MAIL], planOf(['mail'], 60, '2026-10-03'));
        const { todayLinks, sectionNamed, topTitle, text } = await setup({ state: stale });

        expect(todayLinks().map((a) => visibleText(a))).toEqual(["Pick today's Tasks"]);
        expect(topTitle().textContent?.trim()).toBe('Call the dentist');
        expect(sectionNamed("Not in today's plan")).toBeNull();
        expect(text()).not.toContain('Today:');
      });

      it('has no plan texts anywhere, also after a Done', async () => {
        const {
          topButton,
          press,
          finishes,
          sectionNamed,
          text,
          haptics,
          statusLine,
          pending,
          settle,
        } = await setup({ state: domainState([MAIL]) });

        await press(topButton('Done'));
        pending.set(pendingDone(MAIL));
        await settle();

        expect(finishes()).toEqual([]);
        expect(sectionNamed("Not in today's plan")).toBeNull();
        expect(text()).not.toContain('Today:');
        expect(text()).not.toContain('is done');
        expect(text()).not.toContain("today's plan");
        expect(statusLine().textContent?.trim()).toBe('');
        expect(haptics.celebrate).not.toHaveBeenCalled();
      });
    });

    describe('B2 the plan line', () => {
      const tens = [0, 1, 2, 3].map((n) =>
        task({ id: `t${n}`, title: `Task ${n}`, estimateMinutes: 10, createdAt: 30 + n }),
      );
      const [first, ...others] = tens;
      const tasks = [done(MAIL), done(must(first)), ...others];
      const ids = tasks.map((t) => t.id);

      it('reads the Done count, the count and the total against the time, and links to Today', async () => {
        const { todayLinks, statusLine, topPick } = await setup({
          state: planState(tasks, planOf(ids, 60)),
        });

        expect(todayLinks().map((a) => visibleText(a))).toEqual([
          'Today: 2 of 5 Tasks Done, 55 min of 1 h',
        ]);

        const link = must(todayLinks()[0]);

        expect(
          statusLine().compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(
          link.compareDocumentPosition(must(topPick())) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });

      it('says how far the total is over the time', async () => {
        const long = task({ id: 'long', title: 'Long one', estimateMinutes: 50, createdAt: 40 });
        const short = task({ id: 'short', title: 'Short one', estimateMinutes: 20, createdAt: 41 });
        const { todayLinks } = await setup({
          state: planState([long, short], planOf(['long', 'short'], 60)),
        });

        expect(todayLinks().map((a) => visibleText(a))).toEqual([
          'Today: 0 of 2 Tasks Done, 1 h 10 of 1 h, 10 min over',
        ]);
      });

      it('reads no Tasks picked for an empty plan', async () => {
        const { todayLinks } = await setup({ state: planState([DENTIST], planOf([], 60)) });

        expect(todayLinks().map((a) => visibleText(a))).toEqual(['Today: no Tasks picked']);
      });
    });

    describe('B3 what Now holds', () => {
      const state = planState(
        [INVOICE, DENTIST, PLANTS, FLIGHTS, REPORT],
        planOf(['dentist', 'invoice', 'report']),
        { links: [{ id: 'l1', taskId: 'report', blockerId: 'dentist' }] },
      );

      it('has only planned Tasks in the card and the rows, in the order of the plan', async () => {
        const { topTitle, rankedHrefs } = await setup({ state });

        expect(topTitle().textContent?.trim()).toBe('Call the dentist');
        expect(rankedHrefs()).toEqual(['/tasks/invoice']);
      });

      it('has only planned Tasks in Waiting', async () => {
        const { sectionNamed, click } = await setup({ state });
        const waiting = must(sectionNamed('Waiting'));

        await click(must(waiting.querySelector<HTMLButtonElement>('button.asys-section-header')));

        expect(
          Array.from(waiting.querySelectorAll('a.asys-task-row'), (a) => a.getAttribute('href')),
        ).toEqual(['/tasks/report']);
      });

      it('counts only planned Tasks in Other Areas', async () => {
        const unplanned = task({ id: 'attic', title: 'Clear the attic', areaId: 'home' });
        const { root, text } = await setup({
          state: planState([WORK_REPLY, TAP, unplanned], planOf(['work-reply', 'tap']), {
            areas: HOME_NEVER,
          }),
        });

        expect(
          Array.from(root().querySelectorAll('button.now__other-area'), (b) => text(b)),
        ).toEqual(['Home 1']);
      });
    });

    describe("B4 Not in today's plan", () => {
      const NAME = "Not in today's plan";

      const summaryOf = (section: HTMLElement): string | null =>
        section.querySelector('.asys-section-header__summary')?.textContent?.trim() ?? null;

      const headerOf = (section: HTMLElement): HTMLButtonElement =>
        must(section.querySelector<HTMLButtonElement>(':scope > button.asys-section-header'));

      const linesOf = (section: HTMLElement) =>
        Array.from(section.querySelectorAll<HTMLAnchorElement>('a.asys-task-row'), (a) => ({
          href: a.getAttribute('href'),
          waitingVariant: a.classList.contains('asys-task-row--waiting'),
          reason: a.querySelector('.asys-task-row__reason-text')?.textContent?.trim(),
          importance: a
            .querySelector('asys-importance-label')
            ?.textContent?.replace(/\s+/g, ' ')
            .trim(),
          estimate: a.querySelector('.asys-task-row__estimate')?.textContent?.trim(),
          badge: a.querySelector('asys-status-badge')?.textContent?.trim() ?? null,
        }));

      it('comes after Waiting, closed, with its count', async () => {
        const { sectionNamed } = await setup({
          state: planState([DENTIST, PLUMBER, PLANTS, FLIGHTS], planOf(['dentist', 'plumber'])),
        });
        const outside = must(sectionNamed(NAME));

        expect(
          must(sectionNamed('Waiting')).compareDocumentPosition(outside) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(headerOf(outside).getAttribute('aria-expanded')).toBe('false');
        expect(outside.querySelector('.asys-section-header__count')?.textContent?.trim()).toBe('2');
        expect(
          must(outside.querySelector<HTMLElement>('.asys-collapsible-section__body')).hidden,
        ).toBe(true);
      });

      it('summarises one Overdue Task', async () => {
        const { sectionNamed } = await setup({
          state: planState([INVOICE, DENTIST, PLANTS], planOf(['dentist'])),
        });

        expect(summaryOf(must(sectionNamed(NAME)))).toBe('1 Overdue');
      });

      it('counts every Overdue Task outside the plan, a Blocked one included', async () => {
        const { sectionNamed } = await setup({
          state: planState([INVOICE, DENTIST, PLANTS, REPORT], planOf(['dentist']), {
            links: [{ id: 'l1', taskId: 'report', blockerId: 'dentist' }],
          }),
        });

        expect(summaryOf(must(sectionNamed(NAME)))).toBe('2 Overdue');
      });

      it('has no summary when none is Overdue, although a planned one is', async () => {
        const { sectionNamed } = await setup({
          state: planState([INVOICE, DENTIST, PLANTS], planOf(['invoice'])),
        });
        const outside = must(sectionNamed(NAME));

        expect(summaryOf(outside)).toBeNull();
      });

      it('lists each Task as a Waiting row to the editor, its reason prefixed by its Area', async () => {
        const late = task({
          id: 'late',
          title: 'Send the offer',
          areaId: 'work',
          due: { date: '2026-10-01' },
          importance: Importance.High,
          estimateMinutes: 45,
          createdAt: 1,
        });
        const calm = task({
          id: 'calm',
          title: 'Sort the files',
          areaId: 'work',
          importance: Importance.Low,
          estimateMinutes: 5,
          createdAt: 2,
        });
        const { sectionNamed, click } = await setup({
          state: planState([DENTIST, late, calm, PLANTS, FLIGHTS], planOf(['dentist']), {
            areas: BOTH_AREAS,
          }),
        });
        const outside = must(sectionNamed(NAME));

        await click(headerOf(outside));

        const lines = linesOf(outside);
        const byHref = new Map(lines.map((line) => [line.href, line]));

        expect(lines).toHaveLength(4);
        expect(lines.every((line) => line.waitingVariant)).toBe(true);
        expect(byHref.get('/tasks/late')).toEqual({
          href: '/tasks/late',
          waitingVariant: true,
          reason: 'Work · Due Thu 1 Oct',
          importance: expect.stringContaining('Importance: High'),
          estimate: '45 min',
          badge: 'Overdue',
        });
        expect(byHref.get('/tasks/calm')).toEqual({
          href: '/tasks/calm',
          waitingVariant: true,
          reason: 'Work · No Due',
          importance: expect.stringContaining('Importance: Low'),
          estimate: '5 min',
          badge: null,
        });
        expect(byHref.get('/tasks/plants')?.reason).toBe('No Due');
        expect(byHref.get('/tasks/flights')?.reason).toBe('Available from Sat 10 Oct');
      });

      it('is absent when every Task is in the plan', async () => {
        const { sectionNamed } = await setup({
          state: planState([DENTIST, PLANTS, UNTRIAGED], planOf(['dentist', 'plants'])),
        });

        expect(sectionNamed(NAME)).toBeNull();
      });
    });

    describe('B5 with nothing from the plan to show', () => {
      it("says Nothing from today's plan right now and keeps the Inbox line", async () => {
        const { messages, topPick, finishes, root } = await setup({
          state: planState([PLUMBER, DENTIST, UNTRIAGED], planOf(['plumber'])),
        });

        expect(topPick()).toBeNull();
        expect(finishes()).toEqual([]);
        expect(messages()).toContain("Nothing from today's plan right now.");
        expect(messages()).not.toContain('Nothing to do right now.');
        expect(root().querySelector('p.now__text a[href="/inbox"]')?.textContent?.trim()).toBe(
          '1 Task waits for Triage.',
        );
      });

      it("says Today's plan is empty for an empty plan", async () => {
        const { messages, finishes, root } = await setup({
          state: planState([DENTIST, UNTRIAGED], planOf([])),
        });

        expect(finishes()).toEqual([]);
        expect(messages()).toContain("Today's plan is empty.");
        expect(messages()).not.toContain('Nothing to do right now.');
        expect(messages()).not.toContain("Nothing from today's plan right now.");
        expect(root().querySelector('p.now__text a[href="/inbox"]')?.textContent?.trim()).toBe(
          '1 Task waits for Triage.',
        );
      });
    });

    describe('B6 the finished plan', () => {
      it('shows the finish of the whole plan in place of the card, without animating', async () => {
        const { finishes, finishValues, topPick, messages, haptics, text } = await setup({
          state: ALL_DONE,
        });

        expect(topPick()).toBeNull();
        expect(finishValues()).toEqual([{ ...BIG, celebrate: false }]);
        expect(text(must(finishes()[0]))).toContain('Today is done');
        expect(text(must(finishes()[0]))).toContain('4 Tasks, 1 h 35');
        expect(messages()).not.toContain("Nothing from today's plan right now.");
        expect(messages()).not.toContain('Nothing to do right now.');
        expect(haptics.celebrate).not.toHaveBeenCalled();
        expect(haptics.tick).not.toHaveBeenCalled();
      });

      it('links to Today with Pick more Tasks as a Secondary Button, and hides the plan line', async () => {
        const { finishes, todayLinks, text } = await setup({ state: ALL_DONE });
        const link = must(todayLinks()[0]);

        expect(todayLinks()).toHaveLength(1);
        expect(visibleText(link)).toBe('Pick more Tasks');
        expect(link.classList.contains('asys-button')).toBe(true);
        expect(link.classList.contains('asys-button--secondary')).toBe(true);
        expect(
          must(finishes()[0]).compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(text()).not.toContain('Today:');
      });

      it('does not depend on the Current Area', async () => {
        const { finishValues } = await setup({
          state: planState(
            [done(WORK_FILE), done(WORK_REPLY), DENTIST],
            planOf(['work-file', 'work-reply']),
            { areas: [{ ...area('work', 'Work'), activeHours: NEVER }, HOME] },
          ),
        });

        expect(finishValues()).toEqual([
          { heading: 'Today is done', tally: '2 Tasks, 40 min', small: false, celebrate: false },
        ]);
      });

      it('stays for the rest of the day', async () => {
        const { finishValues, clockNow, settle, haptics } = await setup({ state: ALL_DONE });

        // 23:59 in Amsterdam on the same day.
        clockNow.set(Date.parse('2026-10-04T21:59:00.000Z') as Instant);
        await settle();

        expect(finishValues()).toEqual([{ ...BIG, celebrate: false }]);
        expect(haptics.celebrate).not.toHaveBeenCalled();
      });

      it.each<[string, DomainState]>([
        ['is on the card', LAST_ONE],
        ['waits', planState([done(DENTIST), PLUMBER], planOf(['dentist', 'plumber']))],
        [
          'is in an Area that is not current',
          planState([done(WORK_FILE), TAP], planOf(['work-file', 'tap']), { areas: HOME_NEVER }),
        ],
      ])('does not say the day is done while an Open Task %s', async (_, state) => {
        const { finishes, text } = await setup({ state });

        expect(finishes()).toEqual([]);
        expect(text()).not.toContain('Today is done');
        expect(text()).not.toContain('Pick more Tasks');
      });
    });

    describe('B7 the Done that finishes the day', () => {
      it('celebrates once, vibrates once and announces it', async () => {
        const { topButton, press, finishValues, haptics, announcement, text, topPick, settle } =
          await setup({ state: LAST_ONE });

        await press(topButton('Done'));
        await settle();

        expect(topPick()).toBeNull();
        expect(finishValues()).toEqual([{ ...BIG, celebrate: true }]);
        expect(haptics.celebrate).toHaveBeenCalledTimes(1);
        expect(text(announcement())).toBe(DAY_ANNOUNCEMENT);
      });

      it('appears after the exit of the card', async () => {
        const { topButton, press, finishes, finishValues, motion, topPick, settle, haptics } =
          await setup({ state: LAST_ONE, allowed: true, hold: true });

        await press(topButton('Done'));

        expect(topPick()).not.toBeNull();
        expect(finishes()).toEqual([]);
        expect(must(motion.plays[0]).keyframes).toEqual(EXIT_KEYFRAMES);

        motion.release();
        await settle();

        expect(topPick()).toBeNull();
        expect(finishValues()).toEqual([{ ...BIG, celebrate: true }]);
        expect(haptics.celebrate).toHaveBeenCalledTimes(1);
      });

      it('shows it without celebrating when that window was claimed already', async () => {
        const { finishValues, haptics } = await setup({
          state: ALL_DONE,
          pending: pendingDone(MAIL),
          claimed: ['window-mail'],
        });

        expect(finishValues()).toEqual([{ ...BIG, celebrate: false }]);
        expect(haptics.celebrate).not.toHaveBeenCalled();
      });

      it.each<[string, PendingUndo]>([
        ['a Drop', { ...pendingDone(PLANTS), kind: UndoKind.Drop }],
        ['a Triage', { ...pendingDone(PLANTS), kind: UndoKind.Triage }],
        ['the Done of a Task outside the plan', pendingDone(PLANTS)],
      ])('does not celebrate while the Undo window holds %s', async (_, pending) => {
        const { finishValues, haptics } = await setup({ state: ALL_DONE, pending });

        expect(finishValues()).toEqual([{ ...BIG, celebrate: false }]);
        expect(haptics.celebrate).not.toHaveBeenCalled();
      });
    });

    describe('B8 the Done that finishes one Area', () => {
      it('shows a small finish above the next card, ticks and announces it', async () => {
        const { topButton, press, finishes, finishValues, haptics, announcement, text, topTitle } =
          await setup({ state: AREA_LAST });

        expect(finishes()).toEqual([]);

        await press(topButton('Done'));

        expect(topTitle().textContent?.trim()).toBe('Fix the tap');
        expect(finishValues()).toEqual([{ ...SMALL, celebrate: true }]);
        expect(
          must(finishes()[0]).compareDocumentPosition(topTitle()) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(must(finishes()[0]).contains(topTitle())).toBe(false);
        expect(haptics.tick).toHaveBeenCalledTimes(1);
        expect(haptics.celebrate).not.toHaveBeenCalled();
        expect(text(announcement())).toBe(AREA_ANNOUNCEMENT);
      });

      it('keeps the plan line and Today is not done', async () => {
        const { topButton, press, todayLinks, text } = await setup({ state: AREA_LAST });

        await press(topButton('Done'));

        expect(todayLinks().map((a) => visibleText(a))).toEqual([
          'Today: 2 of 3 Tasks Done, 1 h of 2 h',
        ]);
        expect(text()).not.toContain('Today is done');
      });

      it('shows it above the text when no card follows', async () => {
        const { topButton, press, finishes, finishValues, topPick, root, messages } = await setup({
          state: planState(
            [done(WORK_FILE), WORK_REPLY, TAP],
            planOf(['work-file', 'work-reply', 'tap']),
            { areas: HOME_NEVER },
          ),
        });

        await press(topButton('Done'));

        expect(topPick()).toBeNull();
        expect(finishValues()).toEqual([{ ...SMALL, celebrate: true }]);
        expect(messages()).toContain("Nothing from today's plan right now.");
        expect(
          must(finishes()[0]).compareDocumentPosition(must(root().querySelector('p.now__text'))) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });

      it('shows it without celebrating when that window was claimed already', async () => {
        const { finishValues, haptics } = await setup({
          state: planState(
            [done(WORK_FILE), done(WORK_REPLY), TAP],
            planOf(['work-file', 'work-reply', 'tap']),
            { areas: BOTH_AREAS },
          ),
          pending: pendingDone(WORK_REPLY),
          claimed: ['window-work-reply'],
        });

        expect(finishValues()).toEqual([{ ...SMALL, celebrate: false }]);
        expect(haptics.tick).not.toHaveBeenCalled();
      });

      it('goes when the Undo window ends', async () => {
        const { topButton, press, finishes, pending, settle, topTitle } = await setup({
          state: AREA_LAST,
        });

        await press(topButton('Done'));
        pending.set(null);
        await settle();

        expect(finishes()).toEqual([]);
        expect(topTitle().textContent?.trim()).toBe('Fix the tap');
      });

      it.each([UndoKind.Triage, UndoKind.Drop])(
        'goes when a %s takes the place of its Done',
        async (kind) => {
          const { topButton, press, finishes, pending, settle } = await setup({
            state: AREA_LAST,
          });

          await press(topButton('Done'));

          expect(finishes()).toHaveLength(1);

          pending.set({ ...pendingDone(PLANTS), kind });
          await settle();

          expect(finishes()).toEqual([]);
        },
      );

      it('makes way for the finish of the day at the next Done', async () => {
        const { topButton, press, finishValues, haptics, settle } = await setup({
          state: AREA_LAST,
        });

        await press(topButton('Done'));
        await press(topButton('Done'));
        await settle();

        expect(finishValues()).toEqual([
          { heading: 'Today is done', tally: '3 Tasks, 1 h', small: false, celebrate: true },
        ]);
        expect(haptics.celebrate).toHaveBeenCalledTimes(1);
      });

      it('is not shown once the window is over', async () => {
        const { finishes } = await setup({
          state: planState(
            [done(WORK_FILE), done(WORK_REPLY), TAP],
            planOf(['work-file', 'work-reply', 'tap']),
            { areas: BOTH_AREAS },
          ),
        });

        expect(finishes()).toEqual([]);
      });
    });

    describe('B9 a Done made in the Task editor', () => {
      it('celebrates the finished day on arrival', async () => {
        const { finishValues, haptics, announcement, text } = await setup({
          state: ALL_DONE,
          pending: pendingDone(MAIL),
        });

        expect(finishValues()).toEqual([{ ...BIG, celebrate: true }]);
        expect(haptics.celebrate).toHaveBeenCalledTimes(1);
        expect(text(announcement())).toBe(DAY_ANNOUNCEMENT);
      });

      it('celebrates a finished Area on arrival', async () => {
        const { finishValues, haptics, announcement, text } = await setup({
          state: planState(
            [done(WORK_FILE), done(WORK_REPLY), TAP],
            planOf(['work-file', 'work-reply', 'tap']),
            { areas: BOTH_AREAS },
          ),
          pending: pendingDone(WORK_REPLY),
        });

        expect(finishValues()).toEqual([{ ...SMALL, celebrate: true }]);
        expect(haptics.tick).toHaveBeenCalledTimes(1);
        expect(haptics.celebrate).not.toHaveBeenCalled();
        expect(text(announcement())).toBe(AREA_ANNOUNCEMENT);
      });
    });

    describe('B10 Undo', () => {
      it('removes the finish of the day and brings back the card', async () => {
        const { topButton, press, undo, finishes, topTitle, todayLinks, announcement, text } =
          await setup({ state: LAST_ONE });

        await press(topButton('Done'));
        await undo(LAST_ONE, 'mail');

        expect(finishes()).toEqual([]);
        expect(text(announcement())).toBe('');
        expect(topTitle().textContent?.trim()).toBe('Answer the mail');
        expect(todayLinks().map((a) => visibleText(a))).toEqual([
          'Today: 3 of 4 Tasks Done, 1 h 35 of 2 h',
        ]);
      });

      it('celebrates again when the Task is Done again', async () => {
        const { topButton, press, undo, finishValues, haptics, announcement, text, settle } =
          await setup({ state: LAST_ONE });

        await press(topButton('Done'));
        await undo(LAST_ONE, 'mail');
        await press(topButton('Done'));
        await settle();

        expect(finishValues()).toEqual([{ ...BIG, celebrate: true }]);
        expect(haptics.celebrate).toHaveBeenCalledTimes(2);
        expect(text(announcement())).toBe(DAY_ANNOUNCEMENT);
      });

      it('takes the announcement back when the Done was not applied', async () => {
        const { topButton, press, refuse, finishes, announcement, text } = await setup({
          state: LAST_ONE,
        });

        await press(topButton('Done'));
        await refuse(LAST_ONE, 'mail');

        expect(finishes()).toEqual([]);
        expect(text(announcement())).toBe('');
      });

      it('removes the small finish, and celebrates again when Done again', async () => {
        const {
          topButton,
          press,
          undo,
          finishes,
          finishValues,
          topTitle,
          haptics,
          announcement,
          text,
        } = await setup({ state: AREA_LAST });

        await press(topButton('Done'));
        await undo(AREA_LAST, 'work-reply');

        expect(finishes()).toEqual([]);
        expect(topTitle().textContent?.trim()).toBe('Reply to Sam');
        expect(text(announcement())).toBe('');

        await press(topButton('Done'));

        expect(finishValues()).toEqual([{ ...SMALL, celebrate: true }]);
        expect(haptics.tick).toHaveBeenCalledTimes(2);
        expect(text(announcement())).toBe(AREA_ANNOUNCEMENT);
      });

      it('keeps what was celebrated when a Triage is undone', async () => {
        const { undo, dayFinishes } = await setup({ state: LAST_ONE });

        dayFinishes.claim('window-mail');
        await undo(LAST_ONE, 'plants', UndoKind.Triage);

        expect(dayFinishes.claim('window-mail')).toBe(false);
      });
    });

    describe('B11 leaving Now and coming back within the window', () => {
      it('shows the finish of the day without animating or vibrating again', async () => {
        const { topButton, press, comeBack, finishValues, haptics, settle } = await setup({
          state: LAST_ONE,
        });

        await press(topButton('Done'));
        await settle();
        await comeBack();

        expect(finishValues()).toEqual([{ ...BIG, celebrate: false }]);
        expect(haptics.celebrate).toHaveBeenCalledTimes(1);
      });

      it('shows the small finish without animating or vibrating again', async () => {
        const { topButton, press, comeBack, finishValues, haptics } = await setup({
          state: AREA_LAST,
        });

        await press(topButton('Done'));
        await comeBack();

        expect(finishValues()).toEqual([{ ...SMALL, celebrate: false }]);
        expect(haptics.tick).toHaveBeenCalledTimes(1);
      });

      it('does not celebrate again for an Undo that came before the last Done', async () => {
        const { topButton, press, undo, comeBack, finishValues, haptics, settle } = await setup({
          state: LAST_ONE,
        });

        await press(topButton('Done'));
        await undo(LAST_ONE, 'mail');
        await press(topButton('Done'));
        await settle();
        await comeBack();

        expect(finishValues()).toEqual([{ ...BIG, celebrate: false }]);
        expect(haptics.celebrate).toHaveBeenCalledTimes(2);
      });
    });

    describe('B12 focus after Done on the last Task', () => {
      it('goes to Undo for a keyboard Done', async () => {
        const { topButton, undoWindow, heading, finishes, settle } = await setup({
          state: LAST_ONE,
          allowed: true,
        });

        must(topButton('Done')).click();
        await settle();

        expect(finishes()).toHaveLength(1);
        expect(undoWindow.requestFocus).toHaveBeenCalledTimes(1);
        expect(document.activeElement).not.toBe(heading());
      });

      it('goes to the heading for a pointer Done', async () => {
        const { topButton, press, undoWindow, heading, settle } = await setup({
          state: LAST_ONE,
          allowed: true,
        });

        await press(topButton('Done'));
        await settle();

        expect(undoWindow.requestFocus).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(heading());
      });

      it('goes to the heading for a swipe Done', async () => {
        const { swipeEnd, heading, settle } = await setup({ state: LAST_ONE, allowed: true });

        await swipeEnd('mail');
        await settle();

        expect(document.activeElement).toBe(heading());
      });
    });

    describe('B13 a Day plan that was not saved', () => {
      it("shows the saver's message in the status line, until it is empty again", async () => {
        const { saverMessage, statusLine, text, settle } = await setup({ state: LAST_ONE });

        saverMessage.set('The Day plan was not saved.');
        await settle();

        expect(text(statusLine())).toBe('The Day plan was not saved.');

        saverMessage.set('');
        await settle();

        expect(text(statusLine())).toBe('');
      });

      it('gives way to the next Done, so it hides nothing that comes later', async () => {
        const { saverMessage, statusLine, text, settle, topButton, press } = await setup({
          state: LAST_ONE,
        });

        saverMessage.set('The Day plan was not saved.');
        await settle();
        await press(topButton('Done'));

        expect(text(statusLine())).toBe('');
      });
    });

    describe('B14 a swipe Done', () => {
      it('that finishes the plan celebrates like the button', async () => {
        const { swipeEnd, finishValues, haptics, announcement, text, settle } = await setup({
          state: LAST_ONE,
        });

        await swipeEnd('mail');
        await settle();

        expect(finishValues()).toEqual([{ ...BIG, celebrate: true }]);
        expect(haptics.celebrate).toHaveBeenCalledTimes(1);
        expect(text(announcement())).toBe(DAY_ANNOUNCEMENT);
      });

      it('on a row that finishes an Area celebrates like the button', async () => {
        const state = planState(
          [done(WORK_FILE), TAP, WORK_REPLY],
          planOf(['work-file', 'tap', 'work-reply']),
          { areas: BOTH_AREAS },
        );
        const { swipeEnd, finishValues, haptics, announcement, text, topTitle, settle } =
          await setup({ state });

        expect(topTitle().textContent?.trim()).toBe('Fix the tap');

        await swipeEnd('work-reply');
        await settle();

        expect(finishValues()).toEqual([{ ...SMALL, celebrate: true }]);
        expect(haptics.tick).toHaveBeenCalledTimes(1);
        expect(haptics.celebrate).not.toHaveBeenCalled();
        expect(text(announcement())).toBe(AREA_ANNOUNCEMENT);
      });
    });
  });
});
