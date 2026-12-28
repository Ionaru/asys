// SPDX-License-Identifier: EUPL-1.2
import { Component, computed, ErrorHandler, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import {
  CommandTag,
  currentDayPlan,
  currentPlannedTasks,
  explainTask,
  Importance,
  type Instant,
  RejectedReason,
  summariseDayPlan,
  TaskExplanationTag,
  TaskKind,
  TaskStatus,
  WORK_ACTIVE_HOURS,
  type Area,
  type Command,
  type CurrentArea,
  type DayPlanItem,
  type DomainState,
  type ReviewItem,
  type Task,
  type TriageTask,
} from '@asys/domain';

import { CommandOutcomeTag, type CommandOutcome } from '../../core/api/data-api';
import { DataStore, SyncStatus } from '../../core/data/data-store';
import { outcomeMessage } from '../../core/data/outcome-message';
import { type PendingUndo, type Undone, UndoWindow } from '../../core/data/undo-window';
import { Clock } from '../../core/platform/clock';
import { Ids } from '../../core/platform/ids';
import { InboxTemplate } from '../../components/templates/inbox-template/inbox-template';
import { Inbox } from './inbox';

const APPLIED: CommandOutcome = { _tag: CommandOutcomeTag.Applied, seq: 1 };

const FAILED: CommandOutcome = { _tag: CommandOutcomeTag.Failed, status: 0 };

/** 10:00 in Amsterdam on 2026-10-04. */
const T0 = Date.parse('2026-10-04T08:00:00.000Z') as Instant;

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

const area = (id: string, name: string): Area => ({
  id,
  name,
  activeHours: WORK_ACTIVE_HOURS,
  defaultPrivacy: null,
  palette: null,
  version: 1,
});

const reviewItem = (id: string, taskId: string, createdAt: number): ReviewItem => ({
  id,
  kind: 'command_not_applicable',
  subjects: [],
  payload: {
    command: {
      _tag: CommandTag.CompleteTask,
      taskId,
      expect: { status: 'open' },
      idempotencyKey: '00000000-0000-4000-8000-000000000001',
    },
    reason: 'expectation_failed',
  },
  dedupeKey: null,
  createdAt,
  resolvedAt: null,
});

const domainState = (tasks: readonly Task[], extra: Partial<DomainState> = {}): DomainState => ({
  tasks,
  links: [],
  areas: [],
  reviewItems: [],
  settings: { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan: null },
  ...extra,
});

// Inbox Tasks, oldest first: the Importance is missing on A, the Estimate on B, both on C.
const A = task({
  id: 'a',
  title: 'Alpha',
  importance: null,
  estimateMinutes: 25,
  captureText: 'alpha raw text',
  createdAt: 1,
});

const B = task({
  id: 'b',
  title: 'Bravo',
  importance: Importance.Normal,
  estimateMinutes: null,
  createdAt: 2,
});

const C = task({
  id: 'c',
  title: 'Charlie',
  importance: null,
  estimateMinutes: null,
  createdAt: 3,
});

// Not in the Inbox: open, with both fields set.
const CALL = task({ id: 't1', title: 'Call Marit', createdAt: 10 });

const THREE = domainState([A, B, C, CALL]);

const TRIAGE_A: TriageTask = {
  _tag: CommandTag.TriageTask,
  taskId: 'a',
  importance: Importance.Normal,
  estimateMinutes: 25,
  expect: { status: TaskStatus.Open, version: 1 },
};

const must = <T>(value: T | null | undefined, what = 'value'): T => {
  if (value === null || value === undefined) {
    throw new Error(`Missing ${what}`);
  }

  return value;
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });

  return { promise, resolve };
};

const without = (state: DomainState, id: string): DomainState => ({
  ...state,
  tasks: state.tasks.filter((t) => t.id !== id),
});

@Component({ template: '' })
class Stub {}

interface SetupOptions {
  readonly state?: DomainState | null;
  readonly status?: SyncStatus;
  readonly currentArea?: CurrentArea | null;
}

const setup = async (options: SetupOptions = {}) => {
  const state = signal<DomainState | null>(options.state === undefined ? THREE : options.state);
  const status = signal<SyncStatus>(options.status ?? SyncStatus.Ready);
  const awaitingSync = signal<ReadonlySet<string>>(new Set());
  const currentArea = signal<CurrentArea | null>(options.currentArea ?? null);
  const sends: ReturnType<typeof deferred<CommandOutcome>>[] = [];
  const send = vi.fn<(command: Command, key?: string) => Promise<CommandOutcome>>(() => {
    const d = deferred<CommandOutcome>();

    sends.push(d);

    return d.promise;
  });
  const refresh = vi.fn<() => void>();
  const now = signal<Instant>(T0);
  // As the store does, with the domain's own rules.
  const dayPlan = computed(() => {
    const s = state();

    return s === null ? null : currentDayPlan(s.settings, now());
  });
  const planned = computed(() => {
    const s = state();

    return s === null ? [] : currentPlannedTasks(s, now());
  });
  const planSummary = computed(() => {
    const s = state();

    return s === null || dayPlan() === null ? null : summariseDayPlan(planned(), s.areas);
  });
  let counter = 0;
  const next = vi.fn<() => string>(() => `key-${++counter}`);
  const handleError = vi.fn<(error: unknown) => void>();
  // As a hold would: the Task leaves the state at once, and an Undo puts the stored Task back.
  const held: Task[] = [];
  const hide = (heldTask: Task): void => {
    const stored = state()?.tasks.find((t) => t.id === heldTask.id);

    if (stored !== undefined) {
      held.push(stored);
    }

    state.update((current) => (current === null ? current : without(current, heldTask.id)));
  };
  const triage = vi.fn<(task: Task, command: TriageTask, importanceWord: string) => void>(hide);
  const drop = vi.fn<(task: Task) => void>(hide);
  const undoWindow = {
    triage,
    drop,
    pending: signal<PendingUndo | null>(null),
    undone: signal<Undone | null>(null),
  };

  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: 'tasks/:id', component: Stub }]),
      {
        provide: DataStore,
        useValue: {
          state,
          status,
          awaitingSync,
          currentArea,
          dayPlan,
          planned,
          planSummary,
          send,
          refresh,
        },
      },
      { provide: UndoWindow, useValue: undoWindow },
      { provide: Clock, useValue: { now } },
      { provide: Ids, useValue: { next } },
      { provide: ErrorHandler, useValue: { handleError } },
    ],
  });

  const fixture = TestBed.createComponent(Inbox);
  const router = TestBed.inject(Router);

  document.body.appendChild(fixture.nativeElement);
  await fixture.whenStable();

  const root = (): HTMLElement => fixture.nativeElement;
  const text = (el: Element | null | undefined = root()): string =>
    (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const heading = (): HTMLElement => must(root().querySelector('h1.inbox__title'));
  const statusLine = (): HTMLElement => must(root().querySelector('p.inbox__status'));
  const card = (): HTMLElement | null => root().querySelector('asys-triage-card');
  const section = (): HTMLElement | null => root().querySelector('section.asys-triage');
  const titleField = (): HTMLTextAreaElement =>
    must(root().querySelector<HTMLTextAreaElement>('textarea.asys-triage__title'));
  const progress = (): string => text(root().querySelector('.asys-triage__progress'));
  const hint = (): HTMLElement | null => root().querySelector('p.asys-triage__hint');
  const buttonIn = (scope: ParentNode, name: string): HTMLButtonElement | undefined =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => text(b) === name);
  const barButton = (name: string): HTMLButtonElement | undefined =>
    buttonIn(must(root().querySelector('footer.inbox__actions'), 'the action bar'), name);
  const triageButton = (): HTMLButtonElement =>
    must(root().querySelector<HTMLButtonElement>('button.inbox__triage'));
  const reviews = (): HTMLElement[] =>
    Array.from(root().querySelectorAll<HTMLElement>('ul.inbox__reviews > li'));
  const dismissButton = (index = 0): HTMLButtonElement | undefined =>
    buttonIn(must(reviews()[index]), 'Dismiss');
  const click = async (el: HTMLElement | undefined): Promise<void> => {
    must(el).click();
    await settle();
  };
  const setImportance = async (label: 'High' | 'Normal' | 'Low'): Promise<void> => {
    await click(buttonIn(must(card()), label));
  };
  const estimate = async (label: string): Promise<void> => {
    await click(
      must(
        root().querySelector<HTMLElement>(
          `asys-estimate-picker .asys-segment[aria-label="${label}"]`,
        ),
      ),
    );
  };
  const pressedEstimate = (): string | null =>
    root()
      .querySelector('asys-estimate-picker .asys-segment[aria-pressed="true"]')
      ?.getAttribute('aria-label') ?? null;
  const pressedImportance = (): string | null =>
    text(root().querySelector('asys-segmented-control .asys-segment[aria-pressed="true"]')) || null;
  const typeTitle = async (value: string): Promise<void> => {
    const field = titleField();

    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const shownArea = (): string => text(root().querySelector('asys-choice-row'));
  const chooseArea = async (name: string): Promise<void> => {
    await click(
      Array.from(root().querySelectorAll<HTMLButtonElement>('button.asys-choice-row__open')).find(
        (b) => text(b).startsWith('Area'),
      ),
    );
    await click(
      Array.from(
        root().querySelectorAll<HTMLButtonElement>('ul.asys-option-list button.asys-field-row'),
      ).find((b) => text(b) === name),
    );
  };
  const sheet = (heading: string): HTMLDialogElement =>
    must(
      Array.from(root().querySelectorAll<HTMLDialogElement>('dialog.asys-sheet')).find(
        (d) => text(d.querySelector('h2.asys-sheet__heading')) === heading,
      ),
      `the ${heading} sheet`,
    );
  const openMore = async (): Promise<HTMLDialogElement> => {
    await click(
      must(root().querySelector<HTMLButtonElement>('button[aria-label="More for this Task"]')),
    );

    return sheet('More');
  };
  /** The template's outputs, to emit one the way a sheet that stayed open for an older card would. */
  const template = (): InboxTemplate =>
    must(fixture.debugElement.query(By.directive(InboxTemplate))).componentInstance;
  const undo = async (): Promise<void> => {
    const back = must(held.pop(), 'a held Task');

    state.update((current) =>
      current === null ? current : { ...current, tasks: [...current.tasks, back] },
    );
    await settle();
  };
  // Resolves the n-th send; the state is updated first, as the store does after its follow-up sync.
  const finish = async (
    n: number,
    outcome: CommandOutcome,
    nextState?: DomainState,
  ): Promise<void> => {
    if (nextState !== undefined) {
      state.set(nextState);
    }

    must(sends[n]).resolve(outcome);
    await settle();
  };

  /** The "Add to today" checkbox while the card shows it, else null. */
  const addToToday = (): HTMLInputElement | null => {
    const box = root().querySelector<HTMLInputElement>('asys-triage-card input[type="checkbox"]');

    return box === null || box.closest('[hidden]') !== null ? null : box;
  };
  const setAvailableFrom = async (choice: 'Tomorrow' | 'Remove'): Promise<void> => {
    await click(
      Array.from(root().querySelectorAll<HTMLButtonElement>('button.asys-date-row__open')).find(
        (b) => text(b).startsWith('Available from'),
      ),
    );

    const dialog = sheet('Available from');

    await click(
      choice === 'Remove'
        ? must(dialog.querySelector<HTMLButtonElement>('button.asys-date-picker__remove'))
        : Array.from(
            dialog.querySelectorAll<HTMLButtonElement>('.asys-date-picker__chips > .asys-segment'),
          ).find((b) => text(b).startsWith(choice)),
    );
  };
  /** Whether the innermost element that shows this text is drawn in the danger colour. */
  const inDanger = (shown: string): boolean => {
    const scope = must(card());
    const holder = must(
      Array.from(scope.querySelectorAll<HTMLElement>('*'))
        .filter((el) => text(el).includes(shown))
        .at(-1),
      `the text ${shown}`,
    );
    const selectors = Array.from(document.styleSheets)
      .flatMap((styles) => Array.from(styles.cssRules))
      .flatMap((rule) =>
        rule instanceof CSSStyleRule && rule.style.getPropertyValue('color').includes('--danger')
          ? [rule.selectorText]
          : [],
      );

    for (let el: HTMLElement | null = holder; el !== null && el !== scope; el = el.parentElement) {
      const current = el;

      if (
        current.style.color.includes('--danger') ||
        selectors.some((selector) => current.matches(selector))
      ) {
        return true;
      }
    }

    return false;
  };

  return {
    now,
    addToToday,
    setAvailableFrom,
    inDanger,
    fixture,
    router,
    state,
    awaitingSync,
    currentArea,
    send,
    sends,
    refresh,
    handleError,
    triage,
    drop,
    root,
    text,
    settle,
    heading,
    statusLine,
    card,
    section,
    titleField,
    progress,
    hint,
    barButton,
    triageButton,
    reviews,
    dismissButton,
    click,
    setImportance,
    estimate,
    pressedEstimate,
    pressedImportance,
    typeTitle,
    shownArea,
    chooseArea,
    sheet,
    openMore,
    template,
    undo,
    finish,
  };
};

describe('Inbox', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  describe('without state', () => {
    it('shows Loading… and no card while there is no state', async () => {
      const { root, text, card } = await setup({ state: null, status: SyncStatus.Loading });

      expect(text()).toContain('Loading…');
      expect(root().querySelector('[role="alert"]')).toBeNull();
      expect(card()).toBeNull();
      expect(root().querySelector('footer.inbox__actions')).toBeNull();
    });

    it('shows an alert and Try again when loading failed, and Try again refreshes', async () => {
      const { root, refresh, click } = await setup({ state: null, status: SyncStatus.Failed });

      expect(root().querySelector('p[role="alert"]')?.textContent?.trim()).toBe(
        'ASYS could not load your Tasks.',
      );

      await click(
        Array.from(root().querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Try again',
        ),
      );

      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('always has the heading and an empty status line right after it', async () => {
      const { heading, statusLine } = await setup({ state: null });

      expect(heading().textContent?.trim()).toBe('Inbox');
      expect(heading().getAttribute('tabindex')).toBe('-1');
      expect(statusLine().getAttribute('role')).toBe('status');
      expect(statusLine().textContent?.trim()).toBe('');
      expect(heading().nextElementSibling).toBe(statusLine());
    });
  });

  describe('the layout', () => {
    it('shows the card before the Review items', async () => {
      const { reviews, card } = await setup({
        state: domainState([A, B, CALL], { reviewItems: [reviewItem('r1', 't1', 1)] }),
      });

      expect(reviews()).toHaveLength(1);
      expect(
        must(card()).compareDocumentPosition(must(reviews()[0])) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('shows the empty card, without progress, when there is no Review item and no Inbox Task', async () => {
      const { root, text, card } = await setup({ state: domainState([CALL]) });
      const empty = must(root().querySelector('section.inbox__empty'));

      expect(text(empty)).toBe('Inbox is empty New captures land here.');
      expect(card()).toBeNull();
      expect(root().querySelector('footer.inbox__actions')).toBeNull();
    });

    it('does not show the empty card while a Review item waits', async () => {
      const { root } = await setup({
        state: domainState([CALL], { reviewItems: [reviewItem('r1', 't1', 1)] }),
      });

      expect(root().querySelector('section.inbox__empty')).toBeNull();
    });
  });

  describe('the card', () => {
    it('shows the oldest Inbox Task with its progress and its capture text', async () => {
      const { root, titleField, progress, section } = await setup();

      expect(root().querySelectorAll('asys-triage-card')).toHaveLength(1);
      expect(titleField().value).toBe('Alpha');
      expect(section()?.getAttribute('data-focus-title')).toBe('a');
      expect(progress()).toBe('1 of 3');
      expect(root().querySelector('.asys-triage__captured-text')?.textContent?.trim()).toBe(
        'alpha raw text',
      );
    });

    it('hides the capture text when it is blank or the title', async () => {
      const { root, state, settle } = await setup({ state: domainState([B]) });

      expect(root().querySelector('.asys-triage__captured')).toBeNull();

      state.set(domainState([{ ...B, captureText: 'Bravo' }]));
      await settle();

      expect(root().querySelector('.asys-triage__captured')).toBeNull();
    });

    it('starts the draft from the stored Task', async () => {
      const { pressedImportance, pressedEstimate } = await setup({ state: domainState([B, C]) });

      expect(pressedImportance()).toBe('Normal');
      expect(pressedEstimate()).toBeNull();
    });

    it('lets fields the person did not change follow the store', async () => {
      const { state, settle, setImportance, titleField, pressedImportance, pressedEstimate } =
        await setup();

      await setImportance('Low');
      state.set(
        domainState([{ ...A, title: 'Alpha renamed', estimateMinutes: 45, version: 2 }, B]),
      );
      await settle();

      expect(titleField().value).toBe('Alpha renamed');
      expect(pressedEstimate()).toBe('45 min');
      expect(pressedImportance()).toBe('Low');
    });

    it('keeps a changed field over the store', async () => {
      const { state, settle, typeTitle, titleField } = await setup();

      await typeTitle('Alpha, mine');
      state.set(domainState([{ ...A, title: 'Alpha renamed', version: 2 }, B]));
      await settle();

      expect(titleField().value).toBe('Alpha, mine');
    });

    it('is disabled, with Drop and Triage, while the Task awaits the server', async () => {
      const { awaitingSync, settle, titleField, barButton, triageButton, root } = await setup();

      awaitingSync.set(new Set(['a']));
      await settle();

      expect(titleField().disabled).toBe(true);
      expect(barButton('Drop')?.disabled).toBe(true);
      expect(triageButton().disabled).toBe(true);
      expect(root().querySelector('p.inbox__sync')).not.toBeNull();
    });

    it('offers the Areas ordered by name', async () => {
      const { root, click, text } = await setup({
        state: domainState([A], {
          areas: [area('z1', 'beta'), area('a2', 'Work'), area('m1', 'Zed'), area('n1', 'Alpha')],
        }),
      });

      await click(must(root().querySelector<HTMLButtonElement>('button.asys-choice-row__open')));

      expect(
        Array.from(root().querySelectorAll('ul.asys-option-list button.asys-field-row')).map((b) =>
          text(b),
        ),
      ).toEqual(['No Area', 'Alpha', 'Work', 'Zed', 'beta']);
    });
  });

  describe('the reason preview', () => {
    it('asks for what is missing, then shows what Now would say', async () => {
      const { root, hint, setImportance, text, triageButton } = await setup();

      expect(text(hint())).toBe('Pick an Importance to triage.');
      expect(text(triageButton())).toBe('Triage');

      await setImportance('Normal');

      const preview = { ...A, importance: Importance.Normal };
      const explanation = explainTask(
        preview,
        [preview, B, C, CALL],
        [],
        { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan: null },
        T0,
      );

      expect(explanation._tag).toBe(TaskExplanationTag.Available);
      if (explanation._tag !== TaskExplanationTag.Available) return;

      const line = must(root().querySelector('p.asys-triage__reason'));

      expect(hint()).toBeNull();
      expect(explanation.reasonText).toBe('No Due');
      expect(text(line)).toContain('No Due');
      expect(text(line)).not.toContain('important');
      expect(text(line.querySelector('asys-importance-label'))).toBe('Importance: Normal');
      expect(text(triageButton())).toBe('Triage');
    });

    it.each(['High', 'Normal', 'Low'] as const)(
      'shows the strong %s label and keeps the button at Triage',
      async (word) => {
        const { root, hint, setImportance, pressedImportance, text, triageButton } = await setup();

        await setImportance(word);

        const label = must(root().querySelector('p.asys-triage__reason asys-importance-label'));

        expect(hint()).toBeNull();
        expect(pressedImportance()).toBe(word);
        expect(label.classList.contains('asys-importance--strong')).toBe(true);
        expect(text(label)).toBe(`Importance: ${word}`);
        expect(text(triageButton())).toBe('Triage');
      },
    );

    it('keeps the hint and Triage while the Estimate is missing', async () => {
      const { root, hint, setImportance, text, triageButton } = await setup({
        state: domainState([B]),
      });

      await setImportance('High');

      expect(text(hint())).toBe('Pick an Estimate to triage.');
      expect(root().querySelector('p.asys-triage__reason')).toBeNull();
      expect(text(triageButton())).toBe('Triage');
    });

    it('presses no level and asks for both on a Task without either', async () => {
      const { hint, pressedImportance, text, triageButton } = await setup({
        state: domainState([C]),
      });

      expect(pressedImportance()).toBeNull();
      expect(text(hint())).toBe('Pick an Importance and an Estimate to triage.');
      expect(text(triageButton())).toBe('Triage');
    });

    it('previews the dates on the card, which leave the level as it is', async () => {
      const { root, state, settle, setImportance, text } = await setup({
        state: domainState([A]),
      });
      const due = { date: '2026-10-05' };

      state.set(domainState([{ ...A, due }]));
      await settle();
      await setImportance('Normal');

      const preview = { ...A, due, importance: Importance.Normal };
      const explanation = explainTask(
        preview,
        [preview],
        [],
        { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan: null },
        T0,
      );

      expect(explanation._tag).toBe(TaskExplanationTag.Available);
      if (explanation._tag !== TaskExplanationTag.Available) return;

      const line = must(root().querySelector('p.asys-triage__reason'));

      // Due tomorrow without a time, so the end of that day, less the 25 minute Estimate.
      expect(explanation.reasonText).toBe('Latest start tomorrow 23:35');
      expect(text(line)).toContain('Latest start tomorrow 23:35');
      expect(text(line)).not.toContain('important');
      expect(text(line.querySelector('asys-importance-label'))).toBe('Importance: Normal');
    });
  });

  describe('Triage', () => {
    it('counts a refused Triage and sends nothing while Importance or an Estimate is missing', async () => {
      const { click, triageButton, triage, hint } = await setup();

      expect(hint()?.classList.contains('asys-triage__hint--missing')).toBe(false);

      await click(triageButton());

      expect(triage).not.toHaveBeenCalled();
      expect(hint()?.classList.contains('asys-triage__hint--missing')).toBe(true);
      expect(triageButton().disabled).toBe(false);
    });

    it('starts the attempts again for the next card', async () => {
      const { click, triageButton, barButton, hint, progress } = await setup();

      await click(triageButton());
      await click(barButton('Drop'));

      expect(progress()).toBe('2 of 3');
      expect(hint()?.classList.contains('asys-triage__hint--missing')).toBe(false);
    });

    it.each([
      ['High', Importance.High],
      ['Normal', Importance.Normal],
      ['Low', Importance.Low],
    ] as const)(
      'holds a TriageTask with %s through the Undo window with that word',
      async (label, level) => {
        const { click, triageButton, setImportance, triage, send } = await setup();

        await setImportance(label);
        await click(triageButton());

        expect(triage).toHaveBeenCalledOnce();

        const [heldTask, command, word] = must(triage.mock.calls[0]);

        expect(heldTask.id).toBe('a');
        expect(command).toEqual({ ...TRIAGE_A, importance: level });
        expect(word).toBe(label);
        expect(send).not.toHaveBeenCalled();
      },
    );

    it('carries the card’s edits, and names the Task by its new title', async () => {
      const { click, triageButton, setImportance, estimate, typeTitle, chooseArea, triage } =
        await setup({ state: domainState([A], { areas: [area('a1', 'Work')] }) });

      await typeTitle('  Alpha, sharper ');
      await setImportance('Low');
      await estimate('5 min');
      await chooseArea('Work');
      await click(triageButton());

      const [heldTask, command] = must(triage.mock.calls[0]);

      expect(command).toEqual({
        ...TRIAGE_A,
        importance: Importance.Low,
        estimateMinutes: 5,
        title: 'Alpha, sharper',
        areaId: 'a1',
      });
      expect(heldTask.title).toBe('Alpha, sharper');
    });

    it('moves on to the next card and focuses it, not its Title', async () => {
      const { click, triageButton, setImportance, section, progress, titleField } = await setup();

      await setImportance('Normal');
      await click(triageButton());

      expect(titleField().value).toBe('Bravo');
      expect(progress()).toBe('2 of 3');
      expect(document.activeElement).toBe(section());
      expect(section()?.getAttribute('data-focus-title')).toBe('b');
    });

    it('focuses the heading and shows the empty card once the last Task is triaged', async () => {
      const { click, triageButton, setImportance, heading, root, text } = await setup({
        state: domainState([A]),
      });

      await setImportance('Normal');
      await click(triageButton());

      expect(document.activeElement).toBe(heading());
      expect(text(root().querySelector('section.inbox__empty .inbox__progress'))).toBe(
        '1 of 1 triaged',
      );
    });

    it('ignores a Triage for a Task that is not the card’s', async () => {
      const { setImportance, template, settle, triage, send } = await setup();

      await setImportance('Normal');
      template().triage.emit('b');
      await settle();

      expect(triage).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('does nothing while the card is busy', async () => {
      const { awaitingSync, settle, setImportance, triageButton, triage } = await setup();

      await setImportance('Normal');
      awaitingSync.set(new Set(['a']));
      await settle();
      triageButton().click();
      await settle();

      expect(triage).not.toHaveBeenCalled();
    });
  });

  describe('Drop', () => {
    it('holds the stored Task through the Undo window, from the bar or the More sheet', async () => {
      const { click, barButton, drop, typeTitle, openMore, progress } = await setup();

      await typeTitle('Edited');
      await click(barButton('Drop'));

      expect(drop).toHaveBeenCalledOnce();
      expect(must(drop.mock.calls[0])[0]).toEqual(A);
      expect(progress()).toBe('2 of 3');

      const more = await openMore();

      await click(
        Array.from(more.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Drop'),
      );

      expect(drop).toHaveBeenCalledTimes(2);
      expect(must(drop.mock.calls[1])[0]).toEqual(B);
    });

    it('ignores a Drop for a Task that is not the card’s', async () => {
      const { template, settle, drop, progress } = await setup();

      template().dropTask.emit('b');
      await settle();

      expect(drop).not.toHaveBeenCalled();
      expect(progress()).toBe('1 of 3');
    });

    it('focuses the next card', async () => {
      const { click, barButton, section } = await setup();

      await click(barButton('Drop'));

      expect(document.activeElement).toBe(section());
      expect(section()?.getAttribute('data-focus-title')).toBe('b');
    });
  });

  describe('a visit', () => {
    it('counts handled Tasks until an Undo brings one back', async () => {
      const { click, barButton, triageButton, setImportance, progress, titleField, undo } =
        await setup();

      await setImportance('Normal');
      await click(triageButton());

      expect(progress()).toBe('2 of 3');

      await click(barButton('Drop'));

      expect(titleField().value).toBe('Charlie');
      expect(progress()).toBe('3 of 3');

      await undo();

      expect(titleField().value).toBe('Bravo');
      expect(progress()).toBe('2 of 3');
    });

    it('brings a Task back after an Undo as the person left it', async () => {
      const { click, triageButton, setImportance, typeTitle, titleField, undo, pressedImportance } =
        await setup();

      await typeTitle('Alpha, mine');
      await setImportance('Low');
      await click(triageButton());

      expect(titleField().value).toBe('Bravo');

      await undo();

      expect(titleField().value).toBe('Alpha, mine');
      expect(pressedImportance()).toBe('Low');
    });

    it('says how many were triaged once the Inbox is empty', async () => {
      const { click, barButton, root, text } = await setup();

      await click(barButton('Drop'));
      await click(barButton('Drop'));
      await click(barButton('Drop'));

      expect(text(root().querySelector('section.inbox__empty .inbox__progress'))).toBe(
        '3 of 3 triaged',
      );
    });

    it('does not count a Task that left the Inbox from elsewhere', async () => {
      const { state, settle, progress } = await setup();

      state.set(domainState([B, C]));
      await settle();

      expect(progress()).toBe('1 of 2');
    });
  });

  describe('Open in the editor', () => {
    const openEditor = async (s: Awaited<ReturnType<typeof setup>>): Promise<void> => {
      const more = await s.openMore();

      await s.click(
        Array.from(more.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Open in the editor',
        ),
      );
    };

    it('opens the Task at once when nothing changed', async () => {
      const s = await setup();

      await openEditor(s);

      expect(s.send).not.toHaveBeenCalled();
      expect(s.router.url).toBe('/tasks/a');
    });

    it('does not save the proposed Area the person never chose', async () => {
      const s = await setup({
        state: domainState([A], { areas: [area('a1', 'Work')] }),
        currentArea: { areaIds: ['a1'], picked: false },
      });

      await openEditor(s);

      expect(s.send).not.toHaveBeenCalled();
      expect(s.router.url).toBe('/tasks/a');
    });

    it('saves the changes first, busy meanwhile, then opens the Task', async () => {
      const s = await setup();

      await s.typeTitle('Alpha, mine');
      await s.setImportance('Normal');
      await openEditor(s);

      expect(s.send).toHaveBeenCalledExactlyOnceWith(
        {
          _tag: CommandTag.EditTask,
          taskId: 'a',
          patch: { title: 'Alpha, mine', importance: Importance.Normal },
          expect: { status: TaskStatus.Open },
        },
        'key-1',
      );
      expect(s.triageButton().disabled).toBe(true);
      expect(s.router.url).toBe('/');

      await s.finish(0, APPLIED);

      expect(s.router.url).toBe('/tasks/a');
    });

    it('leaves out a blank title', async () => {
      const s = await setup();

      await s.typeTitle('  ');
      await openEditor(s);

      expect(s.send).not.toHaveBeenCalled();
      expect(s.router.url).toBe('/tasks/a');
    });

    it('keeps the stored title and saves the rest when the title is blank', async () => {
      const s = await setup();

      await s.typeTitle('  ');
      await s.setImportance('Normal');
      await openEditor(s);

      expect(s.send).toHaveBeenCalledExactlyOnceWith(
        {
          _tag: CommandTag.EditTask,
          taskId: 'a',
          patch: { importance: Importance.Normal },
          expect: { status: TaskStatus.Open },
        },
        'key-1',
      );
    });

    it('ignores an Open in the editor for a Task that is not the card’s', async () => {
      const s = await setup();

      await s.typeTitle('Alpha, mine');
      s.template().openEditor.emit('b');
      await s.settle();

      expect(s.send).not.toHaveBeenCalled();
      expect(s.router.url).toBe('/');
    });

    it('stays with the message when the save fails', async () => {
      const s = await setup();

      await s.typeTitle('Alpha, mine');
      await openEditor(s);
      await s.finish(0, FAILED);

      expect(s.statusLine().textContent?.trim()).toBe(outcomeMessage(FAILED));
      expect(s.router.url).toBe('/');
      expect(s.triageButton().disabled).toBe(false);
    });

    it('does nothing when the screen is destroyed while the save runs', async () => {
      const s = await setup();
      const line = s.statusLine();

      await s.typeTitle('Alpha, mine');
      await openEditor(s);
      s.fixture.destroy();
      must(s.sends[0]).resolve(FAILED);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(s.handleError).not.toHaveBeenCalled();
      expect(line.textContent?.trim()).toBe('');
    });
  });

  describe('Blocked by', () => {
    it('acts on the card’s Task', async () => {
      const { openMore, click, sheet, root, send } = await setup();
      const more = await openMore();

      await click(
        Array.from(more.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Blocked by',
        ),
      );

      const dialog = sheet('Blocked by');
      const candidates = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>('.task-blockers__candidate'),
      );

      expect(dialog.open).toBe(true);
      expect(candidates.map((b) => b.textContent?.trim())).not.toContain('Alpha');

      await click(candidates.find((b) => b.textContent?.trim() === 'Call Marit'));

      expect(send).toHaveBeenCalledExactlyOnceWith(
        { _tag: CommandTag.AddBlocker, linkId: 'key-1', taskId: 'a', blockerId: 't1' },
        'key-2',
      );
      expect(root().querySelector('section.asys-triage')).not.toBeNull();
    });
  });

  describe('the Review items', () => {
    const WITH_REVIEWS = domainState([CALL], {
      reviewItems: [
        reviewItem('r1', 't1', 1),
        reviewItem('r2', 'gone', 2),
        reviewItem('r3', 't1', 3),
      ],
    });

    it('show the question and reason, oldest first, with Open Task for a known Task', async () => {
      const { reviews, text } = await setup({ state: WITH_REVIEWS });

      expect(reviews()).toHaveLength(3);
      expect(text(must(reviews()[0]))).toContain('Marking “Call Marit” Done no longer applies.');
      expect(must(reviews()[0]).querySelector('a')?.getAttribute('href')).toBe('/tasks/t1');
      expect(must(reviews()[1]).querySelector('a')).toBeNull();
    });

    it('send ResolveReviewItem on Dismiss, and are busy meanwhile', async () => {
      const { send, dismissButton, click } = await setup({ state: WITH_REVIEWS });

      await click(dismissButton(0));

      expect(send).toHaveBeenCalledExactlyOnceWith(
        { _tag: CommandTag.ResolveReviewItem, reviewItemId: 'r1' },
        'key-1',
      );
      expect(dismissButton(0)?.disabled).toBe(true);
      expect(dismissButton(1)?.disabled).toBe(false);
    });

    it('move focus to the next Review item when Dismiss is applied', async () => {
      const { finish, dismissButton, reviews, click } = await setup({ state: WITH_REVIEWS });

      await click(dismissButton(0));
      await finish(0, APPLIED, {
        ...WITH_REVIEWS,
        reviewItems: WITH_REVIEWS.reviewItems.filter((i) => i.id !== 'r1'),
      });

      expect(document.activeElement).toBe(
        must(reviews()[0]).querySelector('.asys-review__question'),
      );
    });

    it('show the outcome message when Dismiss is not applied, and leave focus alone', async () => {
      const { finish, statusLine, dismissButton, click } = await setup({ state: WITH_REVIEWS });
      const outcome: CommandOutcome = {
        _tag: CommandOutcomeTag.Rejected,
        reason: RejectedReason.NotFound,
      };

      must(dismissButton(0)).focus();
      await click(dismissButton(0));
      await finish(0, outcome);

      expect(statusLine().textContent?.trim()).toBe(outcomeMessage(outcome));
      expect(document.activeElement).toBe(dismissButton(0));
    });

    it('clear the status line when the next action starts', async () => {
      const { finish, statusLine, dismissButton, click, send } = await setup({
        state: WITH_REVIEWS,
      });

      await click(dismissButton(0));
      await finish(0, FAILED);

      expect(statusLine().textContent?.trim()).not.toBe('');

      await click(dismissButton(0));

      expect(send).toHaveBeenCalledTimes(2);
      expect(statusLine().textContent?.trim()).toBe('');
    });
  });

  describe('Add to today', () => {
    const TODAY = '2026-10-04';

    /** Midnight in Amsterdam at the end of TODAY. */
    const MIDNIGHT = Date.parse('2026-10-04T22:00:00.000Z') as Instant;

    const PLANNED = task({ id: 'p', title: 'Planned', estimateMinutes: 45, createdAt: 20 });

    const withPlan = (
      tasks: readonly Task[] = [A, B, C, PLANNED],
      minutes = 60,
      items: readonly DayPlanItem[] = [{ taskId: 'p', loggedMinutes: 0 }],
      date = TODAY,
    ): DomainState =>
      domainState(tasks, {
        settings: {
          timeZone: 'Europe/Amsterdam',
          urgencyWindowDays: 2,
          dayPlan: { date, minutes, items },
        },
      });

    type Screen = Awaited<ReturnType<typeof setup>>;

    const box = (s: Screen): HTMLInputElement => must(s.addToToday(), 'the Add to today checkbox');

    /** Makes card A complete and taps Triage; returns the command held. */
    const triageCard = async (s: Screen): Promise<TriageTask> => {
      await s.setImportance('Normal');
      await s.click(s.triageButton());

      return must(s.triage.mock.calls.at(-1))[1];
    };

    it('B1 shows an unticked checkbox labelled Add to today under Due', async () => {
      const s = await setup({ state: withPlan() });
      const checkbox = box(s);
      const label = must(checkbox.closest('label'), 'the label');
      const due = must(s.root().querySelectorAll('asys-date-field')[1], 'the Due row');

      expect(checkbox.checked).toBe(false);
      expect(checkbox.classList.contains('asys-checkbox')).toBe(true);
      expect(s.text(label)).toContain('Add to today');
      expect(due.compareDocumentPosition(checkbox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(
        checkbox.compareDocumentPosition(must(s.hint())) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('B1 shows it for a plan of today without Tasks', async () => {
      const s = await setup({ state: withPlan([A], 60, []) });

      expect(box(s).checked).toBe(false);
      expect(s.text(s.card())).toContain('25 min of 1 h');
    });

    it.each([
      ['without a plan', THREE],
      ['with the plan of yesterday', withPlan([A, B, C, PLANNED], 60, [], '2026-10-03')],
    ])('B1 is absent %s', async (_name, state) => {
      const s = await setup({ state });

      expect(s.root().querySelector('asys-triage-card input[type="checkbox"]')).toBeNull();
      expect(s.text(s.card())).not.toContain('Add to today');
    });

    it('B1 is unticked again for the next card', async () => {
      const s = await setup({ state: withPlan() });

      await s.click(box(s));
      await triageCard(s);

      expect(s.titleField().value).toBe('Bravo');
      expect(box(s).checked).toBe(false);
    });

    it('B2 shows what the plan would come to, in the danger colour when over', async () => {
      const s = await setup({ state: withPlan() });

      expect(s.text(s.card())).toContain('1 h 10 of 1 h, 10 min over');
      expect(s.inDanger('1 h 10 of 1 h, 10 min over')).toBe(true);
    });

    it('B2 follows the card’s Estimate', async () => {
      const s = await setup({ state: withPlan() });

      await s.estimate('5 min');

      expect(s.text(s.card())).toContain('50 min of 1 h');
      expect(s.text(s.card())).not.toContain('over');
      expect(s.inDanger('50 min of 1 h')).toBe(false);
    });

    it('B2 is not over when it comes to exactly the time', async () => {
      const s = await setup({ state: withPlan([A, PLANNED], 70) });

      expect(s.text(s.card())).toContain('1 h 10 of 1 h 10');
      expect(s.text(s.card())).not.toContain('over');
      expect(s.inDanger('1 h 10 of 1 h 10')).toBe(false);
    });

    it('B2 shows the current total while no Estimate is chosen', async () => {
      const s = await setup({ state: withPlan([B, PLANNED]) });

      expect(s.text(s.card())).toContain('45 min of 1 h');
      expect(s.text(s.card())).not.toContain('over');
    });

    it('B2 counts the Done Tasks of the plan and the progress logged today', async () => {
      const finished = task({
        id: 'p',
        title: 'Planned',
        estimateMinutes: 20,
        status: TaskStatus.Done,
        closedAt: T0,
        createdAt: 20,
      });
      const s = await setup({
        state: withPlan([A, finished], 60, [{ taskId: 'p', loggedMinutes: 40 }]),
      });

      expect(s.text(s.card())).toContain('1 h 25 of 1 h, 25 min over');
    });

    it('B2 counts the blockers that come along', async () => {
      const blocker = task({ id: 'w', title: 'Blocker', estimateMinutes: 60, createdAt: 30 });
      const s = await setup({
        state: {
          ...withPlan([A, PLANNED, blocker]),
          links: [{ id: 'l', taskId: A.id, blockerId: 'w' }],
        },
      });

      // 45 planned, 25 of the card and 60 of its blocker.
      expect(s.text(s.card())).toContain('2 h 10 of 1 h, 1 h 10 over');
    });

    it('B2 hides while the Task waits for one that cannot be done today', async () => {
      const s = await setup({
        state: {
          ...withPlan([A, B, PLANNED]),
          links: [{ id: 'l', taskId: A.id, blockerId: B.id }],
        },
      });

      expect(s.addToToday()).toBeNull();
    });

    it('B3 hides and does not count while Available from is after today', async () => {
      const s = await setup({ state: withPlan() });

      await s.click(box(s));
      await s.setAvailableFrom('Tomorrow');

      expect(s.addToToday()).toBeNull();
      expect(s.text(s.card())).not.toContain('of 1 h');
      expect(await triageCard(s)).not.toHaveProperty('addToDayPlan');
    });

    it('B3 shows it again, ticked as it was, once Available from is removed', async () => {
      const s = await setup({ state: withPlan() });

      await s.click(box(s));
      await s.setAvailableFrom('Tomorrow');
      await s.setAvailableFrom('Remove');

      expect(box(s).checked).toBe(true);
    });

    it('B3 hides it for a stored Available from on a later day', async () => {
      const later = { ...A, availableFrom: { date: '2026-10-05' } };
      const s = await setup({ state: withPlan([later, PLANNED]) });

      expect(s.addToToday()).toBeNull();
    });

    it('B3 keeps it for an Available from later today', async () => {
      const later = { ...A, availableFrom: { date: TODAY, time: '23:00' } };
      const s = await setup({ state: withPlan([later, PLANNED]) });

      expect(box(s).checked).toBe(false);
    });

    it('B4 sends today with a ticked Triage', async () => {
      const s = await setup({ state: withPlan() });

      await s.click(box(s));

      expect(await triageCard(s)).toEqual({ ...TRIAGE_A, addToDayPlan: TODAY });
      expect(s.send).not.toHaveBeenCalled();
    });

    it('B4 takes today in the Settings time zone', async () => {
      // 23:30 UTC on the 4th is 01:30 on the 5th in Amsterdam.
      const s = await setup({ state: withPlan(undefined, 60, undefined, '2026-10-05') });

      s.now.set(Date.parse('2026-10-04T23:30:00.000Z') as Instant);
      await s.settle();
      await s.click(box(s));

      expect((await triageCard(s)).addToDayPlan).toBe('2026-10-05');
    });

    it('B4 leaves the key out when unticked', async () => {
      const s = await setup({ state: withPlan() });

      await s.click(box(s));
      await s.click(box(s));
      const command = await triageCard(s);

      expect(command).toEqual(TRIAGE_A);
      expect(command).not.toHaveProperty('addToDayPlan');
    });

    it('B4 leaves the key out without a plan', async () => {
      const s = await setup();

      expect(await triageCard(s)).not.toHaveProperty('addToDayPlan');
    });

    it('B4 leaves the key out once a ticked plan has ended', async () => {
      const s = await setup({ state: withPlan() });

      await s.click(box(s));
      s.now.set(MIDNIGHT);
      await s.settle();

      expect(await triageCard(s)).not.toHaveProperty('addToDayPlan');
    });

    it('B5 keeps the tick with its Task for the visit', async () => {
      const s = await setup({ state: withPlan() });
      const older = task({ id: 'z', title: 'Zulu', importance: null, createdAt: 0 });

      await s.click(box(s));
      s.state.set(withPlan([older, A, B, C, PLANNED]));
      await s.settle();

      expect(s.titleField().value).toBe('Zulu');
      expect(box(s).checked).toBe(false);

      s.state.set(withPlan());
      await s.settle();

      expect(s.titleField().value).toBe('Alpha');
      expect(box(s).checked).toBe(true);
    });

    it('B5 is ignored by Open in the editor', async () => {
      const s = await setup({ state: withPlan() });
      const openEditor = async (): Promise<void> => {
        const more = await s.openMore();

        await s.click(
          Array.from(more.querySelectorAll('button')).find(
            (b) => b.textContent?.trim() === 'Open in the editor',
          ),
        );
      };

      await s.click(box(s));
      await openEditor();

      expect(s.send).not.toHaveBeenCalled();
      expect(s.router.url).toBe('/tasks/a');
    });

    it('B5 saves only the other edits on Open in the editor', async () => {
      const s = await setup({ state: withPlan() });

      await s.click(box(s));
      await s.typeTitle('Alpha, mine');
      const more = await s.openMore();

      await s.click(
        Array.from(more.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Open in the editor',
        ),
      );

      expect(s.send).toHaveBeenCalledExactlyOnceWith(
        {
          _tag: CommandTag.EditTask,
          taskId: 'a',
          patch: { title: 'Alpha, mine' },
          expect: { status: TaskStatus.Open },
        },
        'key-1',
      );
    });

    it('B6 shows the card with the tick as it was after an Undo', async () => {
      const s = await setup({ state: withPlan() });

      await s.click(box(s));
      await triageCard(s);
      await s.undo();

      expect(s.titleField().value).toBe('Alpha');
      expect(box(s).checked).toBe(true);
    });

    it('B7 is disabled while the card is busy', async () => {
      const s = await setup({ state: withPlan() });

      s.awaitingSync.set(new Set(['a']));
      await s.settle();

      expect(box(s).disabled).toBe(true);

      s.awaitingSync.set(new Set());
      await s.settle();

      expect(box(s).disabled).toBe(false);
    });

    it('B8 shows the row when a plan starts on another device, and hides it at midnight', async () => {
      const s = await setup({ state: domainState([A, B, C, PLANNED]) });

      expect(s.addToToday()).toBeNull();

      s.state.set(withPlan());
      await s.settle();

      expect(box(s).checked).toBe(false);
      expect(s.text(s.card())).toContain('1 h 10 of 1 h, 10 min over');

      s.now.set(MIDNIGHT);
      await s.settle();

      expect(s.addToToday()).toBeNull();
      expect(s.text(s.card())).not.toContain('of 1 h');
    });
  });

  describe('the Current Area proposal', () => {
    const WITH_AREAS = domainState([A, B], { areas: [area('a1', 'Work'), area('a2', 'Personal')] });

    it('proposes the one Current Area and sends it', async () => {
      const { shownArea, setImportance, click, triageButton, triage } = await setup({
        state: WITH_AREAS,
        currentArea: { areaIds: ['a1'], picked: false },
      });

      expect(shownArea()).toContain('Work');

      await setImportance('Normal');
      await click(triageButton());

      expect(must(triage.mock.calls[0])[1]).toEqual({ ...TRIAGE_A, areaId: 'a1' });
    });

    it.each([
      ['two Areas current', { areaIds: ['a1', 'a2'], picked: false }],
      ['no Current Area state', null],
    ] satisfies [string, CurrentArea | null][])(
      'proposes nothing with %s',
      async (_name, currentArea) => {
        const { shownArea, setImportance, click, triageButton, triage } = await setup({
          state: WITH_AREAS,
          currentArea,
        });

        expect(shownArea()).toContain('No Area');

        await setImportance('Normal');
        await click(triageButton());

        expect(must(triage.mock.calls[0])[1]).toEqual(TRIAGE_A);
      },
    );

    it('keeps the Area a Task already has over the proposal', async () => {
      const { shownArea } = await setup({
        state: domainState([{ ...A, areaId: 'a2' }], { areas: WITH_AREAS.areas }),
        currentArea: { areaIds: ['a1'], picked: false },
      });

      expect(shownArea()).toContain('Personal');
    });

    it('does not change the open card when the Current Area changes later', async () => {
      const { shownArea, currentArea, settle } = await setup({
        state: WITH_AREAS,
        currentArea: { areaIds: ['a1'], picked: false },
      });

      currentArea.set({ areaIds: ['a2'], picked: true });
      await settle();

      expect(shownArea()).toContain('Work');
    });

    it('sends no Area when the person chooses No Area', async () => {
      const { chooseArea, setImportance, click, triageButton, triage } = await setup({
        state: WITH_AREAS,
        currentArea: { areaIds: ['a1'], picked: false },
      });

      await setImportance('Normal');
      await chooseArea('No Area');
      await click(triageButton());

      expect(must(triage.mock.calls[0])[1]).toEqual(TRIAGE_A);
    });

    it('reads the proposal anew for the next card', async () => {
      const { currentArea, barButton, click, shownArea } = await setup({
        state: WITH_AREAS,
        currentArea: { areaIds: ['a1'], picked: false },
      });

      currentArea.set({ areaIds: ['a2'], picked: true });
      await click(barButton('Drop'));

      expect(shownArea()).toContain('Personal');
    });
  });
});
