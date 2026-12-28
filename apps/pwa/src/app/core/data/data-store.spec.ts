// SPDX-License-Identifier: EUPL-1.2
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  type TestRequest,
} from '@angular/common/http/testing';
import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  CommandTag,
  Importance,
  pick,
  seedAreas,
  type AreaPick,
  type Command,
  type CompleteTask,
  type Instant,
} from '@asys/domain';

import { CommandOutcomeTag, type CommandOutcome } from '../api/data-api';
import { IGNORE_UNAUTHORIZED } from '../api/ignore-unauthorized';
import { KEEPALIVE } from '../api/keepalive';
import { Clock } from '../platform/clock';
import { AreaPickStore } from './area-pick-store';
import { DataStore, POLL_INTERVAL_MS, SyncStatus } from './data-store';

const T0 = Date.UTC(2026, 9, 3, 10, 0, 0);

const AMSTERDAM = 'Europe/Amsterdam';

const aTask = (id: string, overrides: object = {}): object => ({
  id,
  kind: 'task',
  status: 'open',
  title: `Task ${id}`,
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
  createdAt: 100,
  closedAt: null,
  ...overrides,
});

const aReviewItem = (id: string, resolvedAt: number | null = null): object => ({
  id,
  kind: 'expectation_failed',
  subjects: [{ type: 'task', id: 't1' }],
  payload: { note: 'x' },
  dedupeKey: null,
  createdAt: 100,
  resolvedAt,
});

const settingsOf = (timeZone: string): object => ({
  timeZone,
  urgencyWindowDays: 2,
  dayPlan: null,
});

const snapshotBody = (seq: number, overrides: object = {}): object | null => ({
  seq,
  tasks: [],
  blockers: [],
  areas: [],
  reviewItems: [],
  settings: settingsOf(AMSTERDAM),
  ...overrides,
});

const putTask = (seq: number, id: string, overrides: object = {}): object => ({
  entity: 'task',
  op: 'put',
  id,
  seq,
  after: aTask(id, overrides),
});

const putSettings = (seq: number, timeZone: string): object => ({
  entity: 'settings',
  op: 'put',
  seq,
  after: settingsOf(timeZone),
});

const changesBody = (seq: number, entries: readonly object[] = []): object | null => ({
  seq,
  entries,
});

const capture: Command = {
  _tag: CommandTag.CaptureTask,
  taskId: 't1',
  title: 'Write tests',
  captureText: 'write tests',
};

const respond = async (req: TestRequest, body: object | null, status = 200): Promise<void> => {
  if (status === 200) {
    req.flush(body);
  } else {
    req.flush(body, { status, statusText: 'Error' });
  }

  await vi.advanceTimersByTimeAsync(0);
};

const networkError = async (req: TestRequest): Promise<void> => {
  req.error(new ProgressEvent('error'), { status: 0 });
  await vi.advanceTimersByTimeAsync(0);
};

const expired = (after: number): object | null => ({ _tag: 'ChangesExpired', after });

const unauthorized: object | null = { _tag: 'Unauthorized' };

const setVisibility = (value: 'visible' | 'hidden', dispatch = true): void => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });

  if (dispatch) {
    document.dispatchEvent(new Event('visibilitychange'));
  }
};

const advance = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

const track = (promise: Promise<unknown>): { done: boolean } => {
  const flag = { done: false };

  void promise.then(() => {
    flag.done = true;
  });

  return flag;
};

const applied = (seq: number): object => ({ _tag: 'Applied', seq });

const completeTask: Command = { _tag: CommandTag.CompleteTask, taskId: 't1' };

const holdA: CompleteTask = { _tag: CommandTag.CompleteTask, taskId: 'A' };

const holdB: CompleteTask = { _tag: CommandTag.CompleteTask, taskId: 'B' };

describe('DataStore', () => {
  let store: DataStore;
  let http: HttpTestingController;
  let clockNow: WritableSignal<Instant>;
  let storedPick: WritableSignal<AreaPick | null>;
  let pickArea: ReturnType<typeof vi.fn<(value: AreaPick) => void>>;
  let clearPick: ReturnType<typeof vi.fn<() => void>>;

  const noRequests = (): void => {
    http.expectNone(() => true);
  };

  const begin = async (seq = 12, overrides: object = {}): Promise<void> => {
    store.start();
    await respond(http.expectOne('/v1/snapshot'), snapshotBody(seq, overrides));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    clockNow = signal(T0 as Instant);
    storedPick = signal<AreaPick | null>(null);
    pickArea = vi.fn<(value: AreaPick) => void>();
    clearPick = vi.fn<() => void>();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: Clock, useValue: { now: clockNow } },
        {
          provide: AreaPickStore,
          useValue: { current: storedPick, pick: pickArea, clear: clearPick },
        },
      ],
    });
    store = TestBed.inject(DataStore);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    store.stop();
    Reflect.deleteProperty(document, 'visibilityState');
    http.match(() => true);
    http.verify();
    vi.useRealTimers();
  });

  describe('before start and after stop', () => {
    it('is Idle without state before start', () => {
      expect(store.status()).toBe(SyncStatus.Idle);
      expect(store.state()).toBeNull();
      expect(store.syncedAt()).toBeNull();
      expect(store.now()).toBeNull();
      expect(store.inboxCount()).toBe(0);
    });

    it('ignores every trigger and requests nothing', async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
      store.refresh();
      await advance(POLL_INTERVAL_MS * 2);

      noRequests();
      expect(store.status()).toBe(SyncStatus.Idle);
    });

    it('still runs a command before start, resolves its outcome and triggers no poll', async () => {
      const result = store.send(capture, 'key-1');

      const req = http.expectOne({ method: 'POST', url: '/v1/commands' });
      expect(req.request.body).toMatchObject({ ...capture, idempotencyKey: 'key-1' });
      await respond(req, { _tag: 'Applied', seq: 7 });

      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 7 });
      noRequests();
    });

    it('returns to Idle with no state after stop', async () => {
      await begin();

      store.stop();

      expect(store.status()).toBe(SyncStatus.Idle);
      expect(store.state()).toBeNull();
      expect(store.syncedAt()).toBeNull();
      expect(store.now()).toBeNull();
      expect(store.inboxCount()).toBe(0);
    });

    it('ignores triggers and the timer after stop, but a command still runs without a poll', async () => {
      await begin();
      store.stop();

      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
      store.refresh();
      await advance(POLL_INTERVAL_MS * 2);
      noRequests();

      const result = store.send(capture, 'key-2');
      await respond(http.expectOne('/v1/commands'), { _tag: 'Applied', seq: 13 });

      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
      noRequests();
    });

    it('resolves syncPast at once and requests nothing before start and after stop', async () => {
      const before = track(store.syncPast('t1'));
      await advance(0);

      expect(before.done).toBe(true);
      noRequests();
      expect(store.status()).toBe(SyncStatus.Idle);

      await begin();
      store.stop();
      const after = track(store.syncPast('t1'));
      await advance(0);

      expect(after.done).toBe(true);
      noRequests();
      expect(store.status()).toBe(SyncStatus.Idle);
    });
  });

  describe('start', () => {
    it('sets Loading and requests the snapshot', () => {
      store.start();

      expect(store.status()).toBe(SyncStatus.Loading);
      http.expectOne({ method: 'GET', url: '/v1/snapshot' });
    });

    it('does nothing on a second start while started', () => {
      store.start();
      store.start();

      expect(http.match('/v1/snapshot')).toHaveLength(1);
    });

    it('requests the snapshot while the document is hidden', () => {
      setVisibility('hidden', false);

      store.start();

      http.expectOne('/v1/snapshot');
    });

    it('takes the snapshot as state, sets Ready and syncedAt', async () => {
      store.start();
      await advance(250);

      await respond(
        http.expectOne('/v1/snapshot'),
        snapshotBody(12, { tasks: [aTask('t1')], reviewItems: [aReviewItem('r1')] }),
      );

      expect(store.status()).toBe(SyncStatus.Ready);
      expect(store.syncedAt()).toBe(T0 + 250);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t1']);
      expect(store.state()?.reviewItems.map((item) => item.id)).toEqual(['r1']);
      expect(store.state()?.settings.timeZone).toBe(AMSTERDAM);
    });

    it('adds the focus, online and visibilitychange listeners on start and removes them on stop', () => {
      const addWindow = vi.spyOn(window, 'addEventListener');
      const removeWindow = vi.spyOn(window, 'removeEventListener');
      const addDocument = vi.spyOn(document, 'addEventListener');
      const removeDocument = vi.spyOn(document, 'removeEventListener');

      store.start();

      expect(addWindow.mock.calls.map(([type]) => type)).toEqual(
        expect.arrayContaining(['focus', 'online']),
      );
      expect(addDocument.mock.calls.map(([type]) => type)).toContain('visibilitychange');

      store.stop();

      expect(removeWindow.mock.calls.map(([type]) => type)).toEqual(
        expect.arrayContaining(['focus', 'online']),
      );
      expect(removeDocument.mock.calls.map(([type]) => type)).toContain('visibilitychange');
    });

    it('preloads the snapshot marked IGNORE_UNAUTHORIZED, staying Idle without state', () => {
      store.preload();

      const req = http.expectOne({ method: 'GET', url: '/v1/snapshot' });
      expect(req.request.context.get(IGNORE_UNAUTHORIZED)).toBe(true);
      expect(store.status()).toBe(SyncStatus.Idle);
      expect(store.state()).toBeNull();
    });

    it('preloads once, and not at all while started', () => {
      store.preload();
      store.preload();
      expect(http.match('/v1/snapshot')).toHaveLength(1);

      store.start();
      store.preload();

      noRequests();
    });

    it('adopts a pending preload: sets Loading, sends no second request and takes its answer', async () => {
      store.preload();
      const preload = http.expectOne('/v1/snapshot');

      store.start();

      expect(store.status()).toBe(SyncStatus.Loading);
      noRequests();

      await respond(preload, snapshotBody(12, { tasks: [aTask('t1')] }));

      expect(store.status()).toBe(SyncStatus.Ready);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t1']);
      noRequests();
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=12');
    });

    it('adopts a preload that answered before start, and its answer waits for start', async () => {
      store.preload();
      await respond(http.expectOne('/v1/snapshot'), snapshotBody(12, { tasks: [aTask('t1')] }));

      expect(store.status()).toBe(SyncStatus.Idle);
      expect(store.state()).toBeNull();

      store.start();

      expect(store.status()).toBe(SyncStatus.Loading);
      await advance(0);
      expect(store.status()).toBe(SyncStatus.Ready);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t1']);
      noRequests();
    });

    it.each([
      { name: 'a 401 Unauthorized', fail: (req: TestRequest) => respond(req, unauthorized, 401) },
      { name: 'a 503', fail: (req: TestRequest) => respond(req, null, 503) },
      { name: 'a network failure', fail: networkError },
    ])('asks again, unmarked, when the adopted preload got $name', async ({ fail }) => {
      store.preload();
      const preload = http.expectOne('/v1/snapshot');
      store.start();

      await fail(preload);

      expect(store.status()).toBe(SyncStatus.Loading);
      const again = http.expectOne('/v1/snapshot');
      expect(again.request.context.get(IGNORE_UNAUTHORIZED)).toBe(false);

      await respond(again, snapshotBody(9, { tasks: [aTask('t1')] }));

      expect(store.status()).toBe(SyncStatus.Ready);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t1']);
    });

    it('asks again at once when the preload failed before start', async () => {
      store.preload();
      await respond(http.expectOne('/v1/snapshot'), unauthorized, 401);

      store.start();
      await advance(0);

      const again = http.expectOne('/v1/snapshot');
      expect(again.request.context.get(IGNORE_UNAUTHORIZED)).toBe(false);
      await respond(again, snapshotBody(9));
      expect(store.status()).toBe(SyncStatus.Ready);
    });

    it('becomes Failed as before when the request after a failed preload fails too', async () => {
      store.preload();
      const preload = http.expectOne('/v1/snapshot');
      store.start();
      await respond(preload, null, 503);

      await respond(http.expectOne('/v1/snapshot'), null, 503);

      expect(store.status()).toBe(SyncStatus.Failed);
      await advance(POLL_INTERVAL_MS * 4);
      noRequests();
    });

    it('requests afresh after discardPreload and ignores the discarded answer', async () => {
      store.preload();
      const discarded = http.expectOne('/v1/snapshot');

      store.discardPreload();
      store.start();

      const fresh = http.expectOne('/v1/snapshot');
      expect(fresh.request.context.get(IGNORE_UNAUTHORIZED)).toBe(false);

      await respond(discarded, snapshotBody(5, { tasks: [aTask('old')] }));

      expect(store.status()).toBe(SyncStatus.Loading);
      expect(store.state()).toBeNull();
      noRequests();

      await respond(fresh, snapshotBody(9));

      expect(store.status()).toBe(SyncStatus.Ready);
      expect(store.state()?.tasks).toEqual([]);
    });

    it('never adopts a preload issued before stop', async () => {
      store.preload();
      const stale = http.expectOne('/v1/snapshot');
      store.stop();

      store.start();

      const fresh = http.expectOne('/v1/snapshot');
      expect(fresh.request.context.get(IGNORE_UNAUTHORIZED)).toBe(false);

      await respond(stale, snapshotBody(5, { tasks: [aTask('old')] }));

      expect(store.status()).toBe(SyncStatus.Loading);
      expect(store.state()).toBeNull();

      await respond(fresh, snapshotBody(9));

      expect(store.state()?.tasks).toEqual([]);
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=9');
    });

    it('never adopts a preload that answered before stop', async () => {
      store.preload();
      await respond(http.expectOne('/v1/snapshot'), snapshotBody(5, { tasks: [aTask('old')] }));
      store.stop();

      store.start();
      await advance(0);

      expect(store.state()).toBeNull();
      await respond(http.expectOne('/v1/snapshot'), snapshotBody(9));
      expect(store.state()?.tasks).toEqual([]);
    });

    it('asks nothing again when an adopted preload fails after stop', async () => {
      store.preload();
      const preload = http.expectOne('/v1/snapshot');
      store.start();
      store.stop();

      await respond(preload, unauthorized, 401);

      noRequests();
      expect(store.status()).toBe(SyncStatus.Idle);
    });

    it('requests afresh on a start after stop, once the preload was adopted', async () => {
      store.preload();
      await respond(http.expectOne('/v1/snapshot'), snapshotBody(5));
      store.start();
      await advance(0);
      store.stop();

      store.start();

      http.expectOne('/v1/snapshot');
    });
  });

  describe('snapshot failure without state', () => {
    it('becomes Failed and sets no timer', async () => {
      store.start();

      await respond(http.expectOne('/v1/snapshot'), null, 503);

      expect(store.status()).toBe(SyncStatus.Failed);
      expect(store.state()).toBeNull();
      await advance(POLL_INTERVAL_MS * 4);
      noRequests();
    });

    it('retries the snapshot on a trigger, setting Loading', async () => {
      store.start();
      await networkError(http.expectOne('/v1/snapshot'));

      window.dispatchEvent(new Event('online'));

      expect(store.status()).toBe(SyncStatus.Loading);
      http.expectOne('/v1/snapshot');
    });

    it('requests the snapshot again at once with Loading when a trigger arrived during it', async () => {
      store.start();
      const snapshot = http.expectOne('/v1/snapshot');
      window.dispatchEvent(new Event('online'));
      noRequests();

      await networkError(snapshot);

      expect(store.status()).toBe(SyncStatus.Loading);
      http.expectOne('/v1/snapshot');
    });

    it('becomes Failed again and sets no timer when the retry fails', async () => {
      store.start();
      await respond(http.expectOne('/v1/snapshot'), null, 503);
      store.refresh();

      await respond(http.expectOne('/v1/snapshot'), null, 503);

      expect(store.status()).toBe(SyncStatus.Failed);
      await advance(POLL_INTERVAL_MS * 4);
      noRequests();
    });

    it('goes Ready and polls after=<seq> when the retry succeeds', async () => {
      store.start();
      await respond(http.expectOne('/v1/snapshot'), null, 503);
      window.dispatchEvent(new Event('focus'));

      await respond(http.expectOne('/v1/snapshot'), snapshotBody(21));

      expect(store.status()).toBe(SyncStatus.Ready);
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=21');
    });

    it('retries the snapshot on a trigger even while the document is hidden', async () => {
      store.start();
      await respond(http.expectOne('/v1/snapshot'), null, 503);
      setVisibility('hidden');

      window.dispatchEvent(new Event('online'));

      http.expectOne('/v1/snapshot');
    });
  });

  describe('stop and generations', () => {
    it('ignores the settle of a snapshot from an older generation', async () => {
      store.start();
      store.stop();
      store.start();

      const [a, b] = http.match('/v1/snapshot');
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      expect(http.match('/v1/snapshot')).toHaveLength(0);

      await respond(a, snapshotBody(5, { tasks: [aTask('old')] }));

      expect(store.status()).toBe(SyncStatus.Loading);
      expect(store.state()).toBeNull();
      noRequests();

      await respond(b, snapshotBody(9));

      expect(store.status()).toBe(SyncStatus.Ready);
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=9');
    });

    it('keeps the new generation untouched when an older snapshot settles later', async () => {
      store.start();
      store.stop();
      store.start();
      const [a, b] = http.match('/v1/snapshot');

      await respond(b, snapshotBody(9, { tasks: [aTask('new')] }));
      await respond(a, snapshotBody(5, { tasks: [aTask('old')] }));

      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['new']);
      expect(store.status()).toBe(SyncStatus.Ready);
      noRequests();
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=9');
    });

    it('lets an older failed snapshot touch nothing', async () => {
      store.start();
      store.stop();
      store.start();
      const [a, b] = http.match('/v1/snapshot');

      await respond(a, null, 503);

      expect(store.status()).toBe(SyncStatus.Loading);
      noRequests();

      await respond(b, snapshotBody(9));

      expect(store.status()).toBe(SyncStatus.Ready);
    });

    it('lets an older poll that settles touch nothing, not even a snapshot after a 410', async () => {
      await begin(12);
      window.dispatchEvent(new Event('focus'));
      const oldPoll = http.expectOne('/v1/changes?after=12');
      store.stop();
      store.start();

      await respond(oldPoll, expired(12), 410);

      expect(store.status()).toBe(SyncStatus.Loading);
      expect(http.match('/v1/snapshot')).toHaveLength(1);
    });

    it('cancels the timer on stop', async () => {
      await begin();

      store.stop();
      await advance(POLL_INTERVAL_MS * 2);

      noRequests();
    });

    it('forgets the needs-snapshot flag on stop', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      await respond(http.expectOne('/v1/changes?after=12'), expired(12), 410);
      await respond(http.expectOne('/v1/snapshot'), null, 503);
      expect(store.status()).toBe(SyncStatus.Stale);

      store.stop();
      await begin(3);
      await advance(POLL_INTERVAL_MS);

      http.expectOne('/v1/changes?after=3');
    });

    it('forgets the pending follow-up on stop', async () => {
      store.start();
      window.dispatchEvent(new Event('focus'));
      const a = http.expectOne('/v1/snapshot');
      store.stop();
      store.start();
      const b = http.expectOne('/v1/snapshot');

      await respond(a, snapshotBody(5));
      await respond(b, snapshotBody(9));

      noRequests();
    });
  });

  describe('settling and the timer', () => {
    it('polls 15 000 ms after the snapshot settled and then 15 000 ms after each poll', async () => {
      await begin(12);

      await advance(14_999);
      noRequests();
      await advance(1);
      await advance(0);
      const first = http.expectOne('/v1/changes?after=12');

      await advance(5_000);
      await respond(first, changesBody(12));

      await advance(14_999);
      noRequests();
      await advance(1);
      http.expectOne('/v1/changes?after=12');
    });

    it('runs exactly one follow-up and one timer for triggers during a poll', async () => {
      await begin(12);
      await advance(1_000);
      window.dispatchEvent(new Event('focus'));
      const first = http.expectOne('/v1/changes?after=12');
      store.refresh();
      noRequests();

      await respond(first, changesBody(12));
      const second = http.expectOne('/v1/changes?after=12');
      await advance(2_000);
      await respond(second, changesBody(12));

      await advance(13_000);
      noRequests();
      await advance(2_000);
      http.expectOne('/v1/changes?after=12');
      noRequests();
    });

    it('requests the snapshot at once after a 410 ChangesExpired poll, with no timer for the poll', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);

      await respond(http.expectOne('/v1/changes?after=12'), expired(12), 410);

      http.expectOne('/v1/snapshot');
    });

    it('drops the follow-up and sets no timer after a 401 Unauthorized', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      const poll = http.expectOne('/v1/changes?after=12');
      window.dispatchEvent(new Event('focus'));

      await respond(poll, unauthorized, 401);

      noRequests();
      await advance(POLL_INTERVAL_MS * 4);
      noRequests();
    });

    it('starts the pending follow-up at once when the snapshot of start settles', async () => {
      store.start();
      window.dispatchEvent(new Event('focus'));

      await respond(http.expectOne('/v1/snapshot'), snapshotBody(12));

      http.expectOne('/v1/changes?after=12');
    });

    it('sets no timer while the document is hidden', async () => {
      setVisibility('hidden', false);

      await begin(12);

      await advance(POLL_INTERVAL_MS * 4);
      noRequests();
    });
  });

  describe('polling', () => {
    it('applies the entries after the store seq in order and polls with the response seq', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);

      await respond(
        http.expectOne('/v1/changes?after=12'),
        changesBody(14, [putTask(13, 't13'), putTask(14, 't14')]),
      );

      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t13', 't14']);
      expect(store.status()).toBe(SyncStatus.Ready);
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=14');
    });

    it('applies entries in order so the last put wins', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);

      await respond(
        http.expectOne('/v1/changes?after=12'),
        changesBody(14, [
          putTask(13, 't1', { title: 'first' }),
          putTask(14, 't1', { title: 'second' }),
        ]),
      );

      expect(store.state()?.tasks.map((task) => task.title)).toEqual(['second']);
    });

    it('skips entries at or below the store seq', async () => {
      await begin(14);
      await advance(POLL_INTERVAL_MS);

      await respond(
        http.expectOne('/v1/changes?after=14'),
        changesBody(15, [putTask(14, 'skipped'), putTask(15, 'applied')]),
      );

      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['applied']);
    });

    it('keeps the very same state object for an empty entries list, and refreshes syncedAt', async () => {
      await begin(12);
      const before = store.state();
      await advance(POLL_INTERVAL_MS);

      await respond(http.expectOne('/v1/changes?after=12'), changesBody(12));

      expect(store.state()).toBe(before);
      expect(store.status()).toBe(SyncStatus.Ready);
      expect(store.syncedAt()).toBe(T0 + POLL_INTERVAL_MS);
    });
  });

  describe('410 ChangesExpired', () => {
    const expire = async (seq = 12): Promise<void> => {
      await begin(seq);
      await advance(POLL_INTERVAL_MS);
      await respond(http.expectOne(`/v1/changes?after=${seq}`), expired(seq), 410);
    };

    it('keeps the status and requests the snapshot at once', async () => {
      await expire();

      expect(store.status()).toBe(SyncStatus.Ready);
      http.expectOne('/v1/snapshot');
    });

    it('replaces state and seq when the snapshot succeeds', async () => {
      await expire(12);

      await respond(http.expectOne('/v1/snapshot'), snapshotBody(40, { tasks: [aTask('fresh')] }));

      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['fresh']);
      expect(store.status()).toBe(SyncStatus.Ready);
      noRequests();
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=40');
    });

    it('lets the snapshot replace a pending follow-up', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      const poll = http.expectOne('/v1/changes?after=12');
      window.dispatchEvent(new Event('focus'));
      await respond(poll, expired(12), 410);

      await respond(http.expectOne('/v1/snapshot'), snapshotBody(40));

      noRequests();
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=40');
    });

    it('runs exactly one follow-up poll with the new seq for triggers during the snapshot', async () => {
      await expire(12);
      const snapshot = http.expectOne('/v1/snapshot');
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      store.refresh();
      noRequests();

      await respond(snapshot, snapshotBody(40));

      http.expectOne('/v1/changes?after=40');
      noRequests();
    });

    it('becomes Stale keeping state and syncedAt when the snapshot fails, then asks for the snapshot, not the changes', async () => {
      await begin(12, { tasks: [aTask('kept')] });
      const syncedAt = store.syncedAt();
      await advance(POLL_INTERVAL_MS);
      await respond(http.expectOne('/v1/changes?after=12'), expired(12), 410);

      await respond(http.expectOne('/v1/snapshot'), null, 503);

      expect(store.status()).toBe(SyncStatus.Stale);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['kept']);
      expect(store.syncedAt()).toBe(syncedAt);
      await advance(POLL_INTERVAL_MS - 1);
      noRequests();
      await advance(1);
      http.expectOne('/v1/snapshot');
      noRequests();
    });

    it('keeps asking for the snapshot until one succeeds, then polls with its seq', async () => {
      await expire(12);
      await respond(http.expectOne('/v1/snapshot'), null, 503);
      await advance(POLL_INTERVAL_MS);
      await respond(http.expectOne('/v1/snapshot'), null, 503);
      await advance(POLL_INTERVAL_MS);

      await respond(http.expectOne('/v1/snapshot'), snapshotBody(50));

      expect(store.status()).toBe(SyncStatus.Ready);
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=50');
    });

    it('requests the snapshot, not a poll, for a trigger while it is needed', async () => {
      await expire(12);
      await respond(http.expectOne('/v1/snapshot'), null, 503);

      window.dispatchEvent(new Event('focus'));

      http.expectOne('/v1/snapshot');
      noRequests();
    });

    it('requests the snapshot again at once when a trigger arrived during the failing snapshot', async () => {
      await expire(12);
      const snapshot = http.expectOne('/v1/snapshot');
      window.dispatchEvent(new Event('focus'));

      await respond(snapshot, null, 503);

      expect(store.status()).toBe(SyncStatus.Stale);
      http.expectOne('/v1/snapshot');
    });

    it('does nothing when the snapshot gets a 401 Unauthorized', async () => {
      await expire(12);

      await respond(http.expectOne('/v1/snapshot'), unauthorized, 401);

      expect(store.status()).toBe(SyncStatus.Ready);
      noRequests();
      await advance(POLL_INTERVAL_MS * 4);
      noRequests();
    });

    it('treats a 410 with another tag as a plain failure', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);

      await respond(http.expectOne('/v1/changes?after=12'), { _tag: 'Other' }, 410);

      expect(store.status()).toBe(SyncStatus.Stale);
      noRequests();
    });
  });

  describe('401 Unauthorized', () => {
    it('changes no status and sets no timer for a poll', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);

      await respond(http.expectOne('/v1/changes?after=12'), unauthorized, 401);

      expect(store.status()).toBe(SyncStatus.Ready);
      await advance(POLL_INTERVAL_MS * 4);
      noRequests();
    });

    it('changes no status and sets no timer for the first snapshot', async () => {
      store.start();

      await respond(http.expectOne('/v1/snapshot'), unauthorized, 401);

      expect(store.status()).toBe(SyncStatus.Loading);
      await advance(POLL_INTERVAL_MS * 4);
      noRequests();
    });
  });

  describe('poll failures', () => {
    it.each([
      { name: 'a network failure', status: 0, body: null },
      { name: 'a 503', status: 503, body: null },
      { name: 'a 401 without a tag', status: 401, body: null },
      { name: 'a 401 with another tag', status: 401, body: { _tag: 'Other' } },
      { name: 'a 410 without a tag', status: 410, body: null },
    ])('becomes Stale, keeps state and polls again after $name', async ({ status, body }) => {
      await begin(12, { tasks: [aTask('kept')] });
      const syncedAt = store.syncedAt();
      await advance(POLL_INTERVAL_MS);
      const poll = http.expectOne('/v1/changes?after=12');

      if (status === 0) {
        await networkError(poll);
      } else {
        await respond(poll, body, status);
      }

      expect(store.status()).toBe(SyncStatus.Stale);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['kept']);
      expect(store.syncedAt()).toBe(syncedAt);
      await advance(POLL_INTERVAL_MS - 1);
      noRequests();
      await advance(1);
      http.expectOne('/v1/changes?after=12');
    });

    it('goes back to Ready on the next successful poll', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      await respond(http.expectOne('/v1/changes?after=12'), null, 503);
      await advance(POLL_INTERVAL_MS);

      await respond(http.expectOne('/v1/changes?after=12'), changesBody(12));

      expect(store.status()).toBe(SyncStatus.Ready);
      expect(store.syncedAt()).toBe(T0 + POLL_INTERVAL_MS * 2);
    });
  });

  describe('hidden document', () => {
    it('sets no timer after the start snapshot, drops triggers and polls on becoming visible', async () => {
      setVisibility('hidden', false);
      store.start();
      await respond(http.expectOne('/v1/snapshot'), snapshotBody(12));

      await advance(POLL_INTERVAL_MS * 2);
      window.dispatchEvent(new Event('online'));
      store.refresh();
      window.dispatchEvent(new Event('focus'));
      noRequests();

      setVisibility('visible');

      http.expectOne('/v1/changes?after=12');
    });

    it('lets a firing timer do nothing and not set it again', async () => {
      await begin(12);
      await advance(5_000);
      setVisibility('hidden');

      await advance(POLL_INTERVAL_MS * 3);
      noRequests();

      setVisibility('visible');
      const poll = http.expectOne('/v1/changes?after=12');
      await respond(poll, changesBody(12));
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=12');
    });

    it('drops a pending follow-up and sets no timer when the request settles while hidden', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      const poll = http.expectOne('/v1/changes?after=12');
      window.dispatchEvent(new Event('focus'));
      setVisibility('hidden');

      await respond(poll, changesBody(12));

      noRequests();
      await advance(POLL_INTERVAL_MS * 3);
      noRequests();
    });

    it('still requests the snapshot after a 410 while hidden, and sets no timer after it', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      const poll = http.expectOne('/v1/changes?after=12');
      setVisibility('hidden');

      await respond(poll, expired(12), 410);

      await respond(http.expectOne('/v1/snapshot'), snapshotBody(40));
      await advance(POLL_INTERVAL_MS * 3);
      noRequests();
    });

    it('runs the forced follow-up of an Applied outcome while hidden, resolves after it and sets no timer', async () => {
      await begin(12);
      setVisibility('hidden');

      const result = store.send(capture, 'k');
      const flag = track(result);
      await respond(http.expectOne('/v1/commands'), applied(13));
      const poll = http.expectOne('/v1/changes?after=12');
      expect(flag.done).toBe(false);

      await respond(poll, changesBody(13, [putTask(13, 't1')]));

      expect(flag.done).toBe(true);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t1']);
      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
      noRequests();
      await advance(POLL_INTERVAL_MS * 3);
      noRequests();
    });

    it('still drops a focus while hidden, before and after the forced follow-up', async () => {
      await begin(12);
      setVisibility('hidden');
      window.dispatchEvent(new Event('focus'));
      noRequests();

      const result = store.send(capture, 'k');
      await respond(http.expectOne('/v1/commands'), applied(13));
      await respond(http.expectOne('/v1/changes?after=12'), changesBody(13));
      await result;

      window.dispatchEvent(new Event('focus'));
      store.refresh();
      noRequests();
    });

    it('runs the forced follow-up recorded during a request that settles while hidden', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      const inFlight = http.expectOne('/v1/changes?after=12');
      const result = store.send(capture, 'k');
      const flag = track(result);
      await respond(http.expectOne('/v1/commands'), applied(13));
      setVisibility('hidden');

      await respond(inFlight, changesBody(12));

      expect(flag.done).toBe(false);
      await respond(http.expectOne('/v1/changes?after=12'), changesBody(13));
      expect(flag.done).toBe(true);
      await advance(POLL_INTERVAL_MS * 3);
      noRequests();
    });
  });

  describe('triggers', () => {
    it.each([
      {
        name: 'focus',
        fire: (): void => {
          window.dispatchEvent(new Event('focus'));
        },
      },
      {
        name: 'online',
        fire: (): void => {
          window.dispatchEvent(new Event('online'));
        },
      },
      {
        name: 'visibilitychange to visible',
        fire: (): void => {
          setVisibility('visible');
        },
      },
      {
        name: 'refresh()',
        fire: (): void => {
          store.refresh();
        },
      },
    ])('$name starts a poll at once and clears the timer', async ({ fire }) => {
      await begin(12);
      await advance(1_000);

      fire();

      const poll = http.expectOne('/v1/changes?after=12');
      await respond(poll, changesBody(12));
      await advance(POLL_INTERVAL_MS - 1);
      noRequests();
      await advance(1);
      http.expectOne('/v1/changes?after=12');
    });

    it('does not start a poll for visibilitychange to hidden', async () => {
      await begin(12);

      setVisibility('hidden');

      noRequests();
    });

    it('runs exactly one follow-up however many triggers arrived during a poll', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      const poll = http.expectOne('/v1/changes?after=12');

      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      store.refresh();
      store.refresh();
      setVisibility('visible');
      noRequests();
      await respond(poll, changesBody(12));

      expect(http.match('/v1/changes?after=12')).toHaveLength(1);
      noRequests();
    });

    describe('resume triggers', () => {
      const focus = (): void => {
        window.dispatchEvent(new Event('focus'));
      };

      const visible = (): void => {
        setVisibility('visible');
      };

      it.each([
        { name: 'visibilitychange then focus', first: visible, second: focus },
        { name: 'focus then visibilitychange', first: focus, second: visible },
      ])('sends one request in total for $name from idle', async ({ first, second }) => {
        await begin(12);
        await advance(1_000);

        first();
        const poll = http.expectOne('/v1/changes?after=12');
        second();
        noRequests();
        await respond(poll, changesBody(12));

        noRequests();
        await advance(POLL_INTERVAL_MS - 1);
        noRequests();
        await advance(1);
        http.expectOne('/v1/changes?after=12');
        noRequests();
      });

      it('sends one request in total for a resume that fires both listeners twice', async () => {
        await begin(12);
        await advance(1_000);
        visible();
        focus();
        await respond(http.expectOne('/v1/changes?after=12'), changesBody(12));
        noRequests();

        visible();
        const second = http.expectOne('/v1/changes?after=12');
        focus();
        visible();
        noRequests();
        await respond(second, changesBody(12));

        noRequests();
      });

      it('queues one follow-up for refresh() during a resume poll', async () => {
        await begin(12);
        await advance(1_000);
        visible();
        const poll = http.expectOne('/v1/changes?after=12');
        focus();
        store.refresh();
        noRequests();

        await respond(poll, changesBody(12));

        const followUp = http.expectOne('/v1/changes?after=12');
        noRequests();
        await respond(followUp, changesBody(12));
        noRequests();
      });

      it('queues one follow-up for online during a resume poll', async () => {
        await begin(12);
        await advance(1_000);
        visible();
        const poll = http.expectOne('/v1/changes?after=12');
        focus();
        window.dispatchEvent(new Event('online'));
        noRequests();

        await respond(poll, changesBody(12));

        const followUp = http.expectOne('/v1/changes?after=12');
        noRequests();
        await respond(followUp, changesBody(12));
        noRequests();
      });

      it('queues one follow-up for a focus and a visibilitychange during a refresh() poll', async () => {
        await begin(12);
        await advance(1_000);
        store.refresh();
        const poll = http.expectOne('/v1/changes?after=12');
        focus();
        visible();
        noRequests();

        await respond(poll, changesBody(12));

        const followUp = http.expectOne('/v1/changes?after=12');
        noRequests();
        await respond(followUp, changesBody(12));
        noRequests();
      });

      it('queues one follow-up for a focus during a timer poll, after a resume poll settled', async () => {
        await begin(12);
        await advance(1_000);
        visible();
        await respond(http.expectOne('/v1/changes?after=12'), changesBody(12));
        await advance(POLL_INTERVAL_MS);
        const timerPoll = http.expectOne('/v1/changes?after=12');

        focus();
        noRequests();
        await respond(timerPoll, changesBody(12));

        const followUp = http.expectOne('/v1/changes?after=12');
        noRequests();
        await respond(followUp, changesBody(12));
        noRequests();
      });

      it('queues one follow-up for a focus during the follow-up of a resume poll', async () => {
        await begin(12);
        await advance(1_000);
        visible();
        const poll = http.expectOne('/v1/changes?after=12');
        store.refresh();
        await respond(poll, changesBody(12));
        const followUp = http.expectOne('/v1/changes?after=12');

        focus();
        noRequests();
        await respond(followUp, changesBody(12));

        const last = http.expectOne('/v1/changes?after=12');
        noRequests();
        await respond(last, changesBody(12));
        noRequests();
      });

      it('runs the forced follow-up of an Applied send made during a resume poll', async () => {
        await begin(12);
        await advance(1_000);
        visible();
        const poll = http.expectOne('/v1/changes?after=12');
        focus();
        const result = store.send(capture, 'key-1');
        const flag = track(result);
        await respond(http.expectOne('/v1/commands'), applied(13));

        await respond(poll, changesBody(12));

        expect(flag.done).toBe(false);
        const followUp = http.expectOne('/v1/changes?after=12');
        await respond(followUp, changesBody(13));
        expect(flag.done).toBe(true);
        noRequests();
      });

      it('queues one follow-up for a focus during the snapshot of start', async () => {
        store.start();
        const snapshot = http.expectOne('/v1/snapshot');
        focus();
        visible();
        noRequests();

        await respond(snapshot, snapshotBody(12));

        http.expectOne('/v1/changes?after=12');
        noRequests();
      });

      it('retries a failed first snapshot once for a visibilitychange and a focus', async () => {
        store.start();
        await networkError(http.expectOne('/v1/snapshot'));

        visible();
        const retry = http.expectOne('/v1/snapshot');
        focus();
        noRequests();
        await networkError(retry);

        noRequests();
        expect(store.status()).toBe(SyncStatus.Failed);
      });

      it('sets no timer after a 401 Unauthorized on a resume poll', async () => {
        await begin(12);
        await advance(1_000);
        visible();
        const poll = http.expectOne('/v1/changes?after=12');
        focus();

        await respond(poll, unauthorized, 401);

        noRequests();
        await advance(POLL_INTERVAL_MS * 4);
        noRequests();
      });

      it('forgets that a resume poll is in flight on stop', async () => {
        await begin(12);
        await advance(1_000);
        visible();
        http.expectOne('/v1/changes?after=12');

        store.stop();
        store.start();
        const snapshot = http.expectOne('/v1/snapshot');
        focus();
        noRequests();
        await respond(snapshot, snapshotBody(20));

        http.expectOne('/v1/changes?after=20');
        noRequests();
      });
    });

    it('never overlaps a poll with the snapshot: a trigger during the snapshot waits for it', async () => {
      store.start();
      const snapshot = http.expectOne('/v1/snapshot');

      window.dispatchEvent(new Event('focus'));
      store.refresh();
      noRequests();
      await respond(snapshot, snapshotBody(12));

      http.expectOne('/v1/changes?after=12');
      noRequests();
    });

    it('does not start a second request while one is in flight', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      http.expectOne('/v1/changes?after=12');

      window.dispatchEvent(new Event('focus'));
      await advance(POLL_INTERVAL_MS * 2);

      noRequests();
    });
  });

  describe('send', () => {
    const submit = async (
      body: object | null,
      status = 200,
    ): Promise<{ result: Promise<CommandOutcome>; flag: { done: boolean } }> => {
      const result = store.send(capture, 'key-1');
      const flag = track(result);

      await respond(http.expectOne({ method: 'POST', url: '/v1/commands' }), body, status);

      return { result, flag };
    };

    it('posts the command with the key and resolves the outcome unchanged', async () => {
      await begin(12);

      const result = store.send(capture, 'key-1');

      const req = http.expectOne({ method: 'POST', url: '/v1/commands' });
      expect(req.request.body).toEqual({ ...capture, idempotencyKey: 'key-1' });
      await respond(req, applied(13));
      await respond(http.expectOne('/v1/changes?after=12'), changesBody(13));
      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
    });

    it('defaults the key to a fresh random UUID per call', async () => {
      await begin(12);

      const first = store.send(capture);
      const firstReq = http.expectOne('/v1/commands');
      await respond(firstReq, applied(13));
      await respond(http.expectOne('/v1/changes?after=12'), changesBody(13));
      await first;
      const second = store.send(capture);
      const secondReq = http.expectOne('/v1/commands');
      await respond(secondReq, applied(14));
      await respond(http.expectOne('/v1/changes?after=13'), changesBody(14));
      await second;

      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
      const firstKey = (firstReq.request.body as { idempotencyKey: string }).idempotencyKey;
      const secondKey = (secondReq.request.body as { idempotencyKey: string }).idempotencyKey;
      expect(firstKey).toMatch(uuid);
      expect(secondKey).toMatch(uuid);
      expect(firstKey).not.toBe(secondKey);
    });

    it('starts a poll at once for an Applied outcome and resolves after it', async () => {
      await begin(12);

      const { result, flag } = await submit(applied(13));

      const poll = http.expectOne('/v1/changes?after=12');
      expect(flag.done).toBe(false);
      await respond(poll, changesBody(13));
      expect(flag.done).toBe(true);
      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
    });

    it('starts a poll at once for a NotApplicable outcome and resolves after it', async () => {
      await begin(12);

      const { result, flag } = await submit({
        _tag: 'NotApplicable',
        reason: 'expectation_failed',
        reviewItemId: 'r9',
      });

      const poll = http.expectOne('/v1/changes?after=12');
      expect(flag.done).toBe(false);
      await respond(poll, changesBody(13));
      expect(flag.done).toBe(true);
      expect(await result).toMatchObject({
        _tag: CommandOutcomeTag.NotApplicable,
        reviewItemId: 'r9',
      });
    });

    it('resolves a Rejected outcome at once and triggers nothing', async () => {
      await begin(12);

      const { result, flag } = await submit(
        { _tag: 'CommandRejected', reason: 'invalid_date' },
        422,
      );

      expect(flag.done).toBe(true);
      expect(await result).toEqual({ _tag: CommandOutcomeTag.Rejected, reason: 'invalid_date' });
      noRequests();
    });

    it('resolves a KeyReused outcome at once and triggers nothing', async () => {
      await begin(12);

      const { result, flag } = await submit({ _tag: 'IdempotencyKeyReused' }, 409);

      expect(flag.done).toBe(true);
      expect(await result).toEqual({ _tag: CommandOutcomeTag.KeyReused });
      noRequests();
    });

    it('resolves a SignedOut outcome at once and triggers nothing', async () => {
      await begin(12);

      const { result, flag } = await submit(unauthorized, 401);

      expect(flag.done).toBe(true);
      expect(await result).toEqual({ _tag: CommandOutcomeTag.SignedOut });
      noRequests();
    });

    it('resolves a Failed outcome at once and triggers nothing', async () => {
      await begin(12);

      const { result, flag } = await submit(null, 503);

      expect(flag.done).toBe(true);
      expect(await result).toEqual({ _tag: CommandOutcomeTag.Failed, status: 503 });
      noRequests();
    });

    it('records an Applied outcome during a poll as a follow-up and resolves only after that follow-up', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      const poll = http.expectOne('/v1/changes?after=12');

      const result = store.send(capture, 'key-1');
      const flag = track(result);
      await respond(http.expectOne('/v1/commands'), applied(13));
      noRequests();
      await respond(poll, changesBody(13));

      expect(flag.done).toBe(false);
      const followUp = http.expectOne('/v1/changes?after=13');
      await respond(followUp, changesBody(13));
      expect(flag.done).toBe(true);
      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
    });
  });

  describe('reading its own writes', () => {
    const commandsOf: readonly {
      readonly name: string;
      readonly command: Command;
      readonly subject: string;
    }[] = [
      { name: 'CompleteTask', command: completeTask, subject: 't1' },
      {
        name: 'RemoveBlocker',
        command: { _tag: CommandTag.RemoveBlocker, linkId: 'l1' },
        subject: 'l1',
      },
      {
        name: 'UpdateArea',
        command: { _tag: CommandTag.UpdateArea, areaId: 'a1', patch: { name: 'Home' } },
        subject: 'a1',
      },
      {
        name: 'ResolveReviewItem',
        command: { _tag: CommandTag.ResolveReviewItem, reviewItemId: 'r1' },
        subject: 'r1',
      },
      {
        name: 'SetUrgencyWindow',
        command: { _tag: CommandTag.SetUrgencyWindow, days: 3 },
        subject: 'settings',
      },
    ];

    it('resolves only after the triggered poll applied its entries', async () => {
      await begin(12);

      const result = store.send(completeTask, 'k');
      const flag = track(result);
      await respond(http.expectOne('/v1/commands'), applied(13));
      const poll = http.expectOne('/v1/changes?after=12');
      await advance(1_000);
      expect(flag.done).toBe(false);

      await respond(poll, changesBody(13, [putTask(13, 't1', { title: 'Done soon' })]));

      expect(flag.done).toBe(true);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t1']);
      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
    });

    it('resolves with the command outcome, never the poll outcome', async () => {
      await begin(12);

      const result = store.send(completeTask, 'k');
      await respond(http.expectOne('/v1/commands'), applied(13));
      await respond(http.expectOne('/v1/changes?after=12'), changesBody(99));

      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
    });

    it('waits for the follow-up poll, not the poll that was already in flight', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      const inFlight = http.expectOne('/v1/changes?after=12');
      const result = store.send(completeTask, 'k');
      const flag = track(result);
      await respond(http.expectOne('/v1/commands'), applied(13));

      await respond(inFlight, changesBody(12));

      expect(flag.done).toBe(false);
      const followUp = http.expectOne('/v1/changes?after=12');
      noRequests();
      await respond(followUp, changesBody(13, [putTask(13, 't1')]));
      expect(flag.done).toBe(true);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t1']);
    });

    it('gives exactly one follow-up for several commands and triggers during one request', async () => {
      await begin(12);
      await advance(POLL_INTERVAL_MS);
      const inFlight = http.expectOne('/v1/changes?after=12');
      const first = store.send(completeTask, 'k1');
      const second = store.send({ _tag: CommandTag.RemoveBlocker, linkId: 'l1' }, 'k2');
      const firstFlag = track(first);
      const secondFlag = track(second);
      const [firstReq, secondReq] = http.match('/v1/commands');
      await respond(firstReq, applied(13));
      await respond(secondReq, applied(14));
      window.dispatchEvent(new Event('focus'));
      store.refresh();

      await respond(inFlight, changesBody(12));

      expect(firstFlag.done).toBe(false);
      expect(secondFlag.done).toBe(false);
      const followUp = http.match('/v1/changes?after=12');
      expect(followUp).toHaveLength(1);
      noRequests();
      await respond(followUp[0], changesBody(14));
      expect(firstFlag.done).toBe(true);
      expect(secondFlag.done).toBe(true);
      noRequests();
    });

    it('resolves a command whose response arrived during a poll after the next poll', async () => {
      await begin(12);
      const first = store.send(completeTask, 'k1');
      const firstFlag = track(first);
      await respond(http.expectOne('/v1/commands'), applied(13));
      const firstPoll = http.expectOne('/v1/changes?after=12');
      const second = store.send({ _tag: CommandTag.RemoveBlocker, linkId: 'l1' }, 'k2');
      const secondFlag = track(second);
      await respond(http.expectOne('/v1/commands'), applied(14));

      await respond(firstPoll, changesBody(13));

      expect(firstFlag.done).toBe(true);
      expect(secondFlag.done).toBe(false);
      await respond(http.expectOne('/v1/changes?after=13'), changesBody(14));
      expect(secondFlag.done).toBe(true);
    });

    it('requests the follow-up after the start snapshot when the command applied during it', async () => {
      store.start();
      const snapshot = http.expectOne('/v1/snapshot');
      const result = store.send(completeTask, 'k');
      const flag = track(result);
      await respond(http.expectOne('/v1/commands'), applied(13));

      await respond(snapshot, snapshotBody(12));

      expect(flag.done).toBe(false);
      await respond(http.expectOne('/v1/changes?after=12'), changesBody(13));
      expect(flag.done).toBe(true);
    });

    it('resolves a command that is Applied after a failed snapshot only after the next snapshot settles', async () => {
      store.start();
      await respond(http.expectOne('/v1/snapshot'), null, 503);
      const result = store.send(completeTask, 'k');
      const flag = track(result);
      await respond(http.expectOne('/v1/commands'), applied(13));

      expect(flag.done).toBe(false);
      await respond(http.expectOne('/v1/snapshot'), snapshotBody(13, { tasks: [aTask('t1')] }));
      expect(flag.done).toBe(true);
      expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t1']);
    });

    describe('410 ChangesExpired', () => {
      it('resolves only after the reloaded snapshot settled', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        const flag = track(result);
        await respond(http.expectOne('/v1/commands'), applied(13));

        await respond(http.expectOne('/v1/changes?after=12'), expired(12), 410);

        expect(flag.done).toBe(false);
        const snapshot = http.expectOne('/v1/snapshot');
        await respond(snapshot, snapshotBody(40, { tasks: [aTask('t1')] }));
        expect(flag.done).toBe(true);
        expect(store.state()?.tasks.map((task) => task.id)).toEqual(['t1']);
        expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
      });

      it('resolves when the reloaded snapshot fails too', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        const flag = track(result);
        await respond(http.expectOne('/v1/commands'), applied(13));
        await respond(http.expectOne('/v1/changes?after=12'), expired(12), 410);
        expect(flag.done).toBe(false);

        await respond(http.expectOne('/v1/snapshot'), null, 503);

        expect(flag.done).toBe(true);
        expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
        expect(store.awaitingSync()).toEqual(new Set(['t1']));
      });
    });

    describe('awaitingSync', () => {
      it('starts empty', () => {
        expect(store.awaitingSync().size).toBe(0);
      });

      it.each(commandsOf)(
        'holds the subject of a $name whose follow-up failed, until the next successful poll',
        async ({ command, subject }) => {
          await begin(12);
          const result = store.send(command, 'k');
          const flag = track(result);
          await respond(http.expectOne('/v1/commands'), applied(13));

          await respond(http.expectOne('/v1/changes?after=12'), null, 503);

          expect(flag.done).toBe(true);
          expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
          expect(store.awaitingSync()).toEqual(new Set([subject]));
          await advance(POLL_INTERVAL_MS);
          await respond(http.expectOne('/v1/changes?after=12'), changesBody(13));
          expect(store.awaitingSync().size).toBe(0);
        },
      );

      it('holds the subject when the follow-up failed with a network error', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        const flag = track(result);
        await respond(http.expectOne('/v1/commands'), applied(13));

        await networkError(http.expectOne('/v1/changes?after=12'));

        expect(flag.done).toBe(true);
        expect(store.awaitingSync()).toEqual(new Set(['t1']));
      });

      it('holds the subject of a NotApplicable outcome whose follow-up failed', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        await respond(http.expectOne('/v1/commands'), {
          _tag: 'NotApplicable',
          reason: 'expectation_failed',
          reviewItemId: 'r9',
        });

        await respond(http.expectOne('/v1/changes?after=12'), null, 503);

        expect(await result).toMatchObject({ _tag: CommandOutcomeTag.NotApplicable });
        expect(store.awaitingSync()).toEqual(new Set(['t1']));
      });

      it('holds a 410 with another tag as a failure', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        await respond(http.expectOne('/v1/commands'), applied(13));

        await respond(http.expectOne('/v1/changes?after=12'), { _tag: 'Other' }, 410);

        await result;
        expect(store.awaitingSync()).toEqual(new Set(['t1']));
      });

      it('holds every subject whose command waited for the same failing follow-up', async () => {
        await begin(12);
        await advance(POLL_INTERVAL_MS);
        const inFlight = http.expectOne('/v1/changes?after=12');
        const first = store.send(completeTask, 'k1');
        const second = store.send({ _tag: CommandTag.RemoveBlocker, linkId: 'l1' }, 'k2');
        const [firstReq, secondReq] = http.match('/v1/commands');
        await respond(firstReq, applied(13));
        await respond(secondReq, applied(14));
        await respond(inFlight, changesBody(12));

        await respond(http.expectOne('/v1/changes?after=12'), null, 503);

        await Promise.all([first, second]);
        expect(store.awaitingSync()).toEqual(new Set(['t1', 'l1']));
      });

      it('is a new object on every change and keeps the same one when nothing changes', async () => {
        await begin(12);
        const empty = store.awaitingSync();
        const result = store.send(completeTask, 'k');
        await respond(http.expectOne('/v1/commands'), applied(13));
        await respond(http.expectOne('/v1/changes?after=12'), null, 503);
        await result;
        const holding = store.awaitingSync();
        expect(holding).not.toBe(empty);

        await advance(POLL_INTERVAL_MS);
        await respond(http.expectOne('/v1/changes?after=12'), changesBody(12));
        const cleared = store.awaitingSync();
        expect(cleared).not.toBe(holding);
        expect(holding).toEqual(new Set(['t1']));

        await advance(POLL_INTERVAL_MS);
        await respond(http.expectOne('/v1/changes?after=12'), changesBody(12));
        expect(store.awaitingSync()).toBe(cleared);
      });

      it('is emptied by a successful snapshot', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        await respond(http.expectOne('/v1/commands'), applied(13));
        await respond(http.expectOne('/v1/changes?after=12'), null, 503);
        await result;
        expect(store.awaitingSync().size).toBe(1);
        await advance(POLL_INTERVAL_MS);
        await respond(http.expectOne('/v1/changes?after=12'), expired(12), 410);

        await respond(http.expectOne('/v1/snapshot'), snapshotBody(40));

        expect(store.awaitingSync().size).toBe(0);
      });

      it('is emptied before a waiter of the successful settle resolves', async () => {
        await begin(12);
        const first = store.send(completeTask, 'k1');
        await respond(http.expectOne('/v1/commands'), applied(13));
        await respond(http.expectOne('/v1/changes?after=12'), null, 503);
        await first;
        expect(store.awaitingSync().size).toBe(1);
        const second = store.send({ _tag: CommandTag.RemoveBlocker, linkId: 'l1' }, 'k2');
        let seen: ReadonlySet<string> | null = null;
        void second.then(() => {
          seen = store.awaitingSync();
        });
        await respond(http.expectOne('/v1/commands'), applied(14));

        await respond(http.expectOne('/v1/changes?after=12'), changesBody(14));

        expect(seen).toEqual(new Set());
      });

      it('is emptied by stop', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        await respond(http.expectOne('/v1/commands'), applied(13));
        await respond(http.expectOne('/v1/changes?after=12'), null, 503);
        await result;
        expect(store.awaitingSync().size).toBe(1);

        store.stop();

        expect(store.awaitingSync().size).toBe(0);
      });
    });

    describe('401 Unauthorized', () => {
      it('resolves a waiting send and holds its subject when the request already in flight is unauthorized', async () => {
        await begin(12);
        await advance(POLL_INTERVAL_MS);
        const inFlight = http.expectOne('/v1/changes?after=12');
        const result = store.send(completeTask, 'k');
        const flag = track(result);
        await respond(http.expectOne('/v1/commands'), applied(13));
        expect(flag.done).toBe(false);

        await respond(inFlight, unauthorized, 401);

        expect(flag.done).toBe(true);
        expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
        expect(store.awaitingSync()).toEqual(new Set(['t1']));
        noRequests();
        await advance(POLL_INTERVAL_MS * 4);
        noRequests();
      });

      it('resolves a waiting send and holds its subject when its own follow-up is unauthorized', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        const flag = track(result);
        await respond(http.expectOne('/v1/commands'), applied(13));

        await respond(http.expectOne('/v1/changes?after=12'), unauthorized, 401);

        expect(flag.done).toBe(true);
        expect(store.awaitingSync()).toEqual(new Set(['t1']));
      });
    });

    describe('stop while waiting', () => {
      it('resolves the waiting send at once with its outcome and holds nothing', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        const flag = track(result);
        await respond(http.expectOne('/v1/commands'), applied(13));
        const poll = http.expectOne('/v1/changes?after=12');
        expect(flag.done).toBe(false);

        store.stop();
        await advance(0);

        expect(flag.done).toBe(true);
        expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
        expect(store.awaitingSync().size).toBe(0);
        await respond(poll, changesBody(13));
        expect(store.awaitingSync().size).toBe(0);
        noRequests();
      });
    });

    describe('without a follow-up', () => {
      it('resolves at once, with no request, on a generation change between post and response', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        const flag = track(result);
        const req = http.expectOne('/v1/commands');
        store.stop();
        store.start();
        http.expectOne('/v1/snapshot');

        await respond(req, applied(13));

        expect(flag.done).toBe(true);
        expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
        noRequests();
      });

      it('resolves at once, with no request, when the store stopped between post and response', async () => {
        await begin(12);
        const result = store.send(completeTask, 'k');
        const flag = track(result);
        const req = http.expectOne('/v1/commands');
        store.stop();

        await respond(req, applied(13));

        expect(flag.done).toBe(true);
        noRequests();
        expect(store.awaitingSync().size).toBe(0);
      });

      it('resolves a NotApplicable outcome at once before start', async () => {
        const result = store.send(completeTask, 'k');
        const flag = track(result);

        await respond(http.expectOne('/v1/commands'), {
          _tag: 'NotApplicable',
          reason: 'expectation_failed',
          reviewItemId: 'r9',
        });

        expect(flag.done).toBe(true);
        noRequests();
      });
    });
  });

  describe('settings check', () => {
    let check: ReturnType<typeof vi.fn<() => void>>;

    beforeEach(() => {
      check = vi.fn<() => void>();
      store.onSettingsCheck(check);
    });

    it('fires after every successful snapshot, and not after a failed one', async () => {
      store.start();
      await respond(http.expectOne('/v1/snapshot'), null, 503);
      expect(check).not.toHaveBeenCalled();
      store.refresh();

      await respond(http.expectOne('/v1/snapshot'), snapshotBody(12));
      expect(check).toHaveBeenCalledTimes(1);
      await advance(POLL_INTERVAL_MS);
      await respond(http.expectOne('/v1/changes?after=12'), expired(12), 410);
      await respond(http.expectOne('/v1/snapshot'), snapshotBody(40));

      expect(check).toHaveBeenCalledTimes(2);
    });

    it('fires once after a poll whose fresh entries hold a Settings change, even one that changed nothing', async () => {
      await begin(12);
      check.mockClear();
      await advance(POLL_INTERVAL_MS);

      await respond(
        http.expectOne('/v1/changes?after=12'),
        changesBody(14, [putSettings(13, 'Europe/Paris'), putSettings(14, AMSTERDAM)]),
      );
      expect(check).toHaveBeenCalledTimes(1);
      await advance(POLL_INTERVAL_MS);
      await respond(
        http.expectOne('/v1/changes?after=14'),
        changesBody(15, [putSettings(15, AMSTERDAM)]),
      );

      expect(check).toHaveBeenCalledTimes(2);
    });

    it('does not fire for a poll with only older Settings entries, other entities or no entries', async () => {
      await begin(12);
      check.mockClear();
      await advance(POLL_INTERVAL_MS);

      await respond(
        http.expectOne('/v1/changes?after=12'),
        changesBody(13, [putSettings(12, 'Europe/Paris'), putTask(13, 't13')]),
      );
      await advance(POLL_INTERVAL_MS);
      await respond(http.expectOne('/v1/changes?after=13'), changesBody(13));

      expect(check).not.toHaveBeenCalled();
    });

    it('fires on focus while started, even without state, and not for online, refresh or visibilitychange', async () => {
      window.dispatchEvent(new Event('focus'));
      expect(check).not.toHaveBeenCalled();
      store.start();

      window.dispatchEvent(new Event('focus'));
      expect(check).toHaveBeenCalledTimes(1);
      await respond(http.expectOne('/v1/snapshot'), snapshotBody(12));
      await respond(http.expectOne('/v1/changes?after=12'), changesBody(12));
      check.mockClear();
      window.dispatchEvent(new Event('online'));
      store.refresh();
      setVisibility('visible');
      expect(check).not.toHaveBeenCalled();

      window.dispatchEvent(new Event('focus'));
      expect(check).toHaveBeenCalledTimes(1);
    });

    it('fires on a focus whose poll a resume poll in flight replaces', async () => {
      await begin(12);
      check.mockClear();
      setVisibility('visible');
      const poll = http.expectOne('/v1/changes?after=12');

      window.dispatchEvent(new Event('focus'));

      expect(check).toHaveBeenCalledTimes(1);
      noRequests();
      await respond(poll, changesBody(12));
    });

    it('does not fire for focus after stop or for a poll of an older generation', async () => {
      await begin(12);
      window.dispatchEvent(new Event('focus'));
      const oldPoll = http.expectOne('/v1/changes?after=12');
      store.stop();
      check.mockClear();

      window.dispatchEvent(new Event('focus'));
      store.start();
      await respond(oldPoll, changesBody(13, [putSettings(13, AMSTERDAM)]));

      expect(check).not.toHaveBeenCalled();
    });

    it('stops calling a listener once it is removed', async () => {
      const removed = vi.fn<() => void>();
      const remove = store.onSettingsCheck(removed);
      remove();

      await begin(12);

      expect(removed).not.toHaveBeenCalled();
      expect(check).toHaveBeenCalledTimes(1);
    });
  });

  describe('derived values', () => {
    it('counts Inbox tasks and unresolved review items', async () => {
      await begin(12, {
        tasks: [
          aTask('inbox', { importance: null }),
          aTask('triaged'),
          aTask('done', { importance: null, status: 'done', closedAt: 200 }),
        ],
        reviewItems: [aReviewItem('open'), aReviewItem('resolved', 300)],
      });

      expect(store.inboxCount()).toBe(2);
    });

    it('computes Now from the state and the clock', async () => {
      await begin(12, {
        tasks: [aTask('t1', { due: { date: '2026-10-10' } })],
      });

      expect(store.now()?.ranked.map((ranked) => ranked.task.id)).toEqual(['t1']);
    });

    it('does not throw for a time zone this browser does not know', async () => {
      await begin(12, {
        tasks: [aTask('t2', { due: { date: '2026-10-10' } })],
        settings: settingsOf('Mars/Olympus'),
      });

      expect(store.now()).not.toBeNull();
      expect(store.now()?.ranked.map((ranked) => ranked.task.id)).toEqual(['t2']);
    });
  });

  describe('current Area', () => {
    const MONDAY_10_00 = Date.parse('2026-10-12T08:00:00.000Z') as Instant;

    const PICK_ENDS = Date.parse('2026-10-12T16:00:00.000Z') as Instant;

    const areas = seedAreas({ workId: 'work', personalId: 'personal' });

    const withTasks = {
      areas,
      tasks: [aTask('W', { areaId: 'work' }), aTask('P', { areaId: 'personal' })],
    };

    const rankedIds = (): readonly string[] =>
      store.now()?.ranked.map((ranked) => ranked.task.id) ?? [];

    it('is the automatic set on a weekday at 10:00, ranking Work and counting Personal', async () => {
      clockNow.set(MONDAY_10_00);

      await begin(12, withTasks);

      expect(store.currentArea()).toEqual({ areaIds: ['work'], picked: false });
      expect(rankedIds()).toEqual(['W']);
      expect(store.now()?.otherAreas).toEqual([{ areaId: 'personal', count: 1, overdue: 0 }]);
    });

    it('is the stored pick, and the ranking flips', async () => {
      clockNow.set(MONDAY_10_00);
      storedPick.set({ areaId: 'personal', endsAt: PICK_ENDS });

      await begin(12, withTasks);

      expect(store.currentArea()).toEqual({ areaIds: ['personal'], picked: true });
      expect(rankedIds()).toEqual(['P']);
      expect(store.now()?.otherAreas).toEqual([{ areaId: 'work', count: 1, overdue: 0 }]);
    });

    it('follows a pick that arrives after the state', async () => {
      clockNow.set(MONDAY_10_00);
      await begin(12, withTasks);
      expect(rankedIds()).toEqual(['W']);

      storedPick.set({ areaId: 'personal', endsAt: PICK_ENDS });

      expect(store.currentArea()).toEqual({ areaIds: ['personal'], picked: true });
      expect(rankedIds()).toEqual(['P']);
    });

    it('is the automatic set again when the Clock reaches the end of the pick', async () => {
      clockNow.set(MONDAY_10_00);
      storedPick.set({ areaId: 'personal', endsAt: PICK_ENDS });
      await begin(12, withTasks);

      clockNow.set((PICK_ENDS - 1) as Instant);
      expect(store.currentArea()).toEqual({ areaIds: ['personal'], picked: true });

      clockNow.set(PICK_ENDS);

      expect(store.currentArea()).toEqual({ areaIds: ['personal'], picked: false });
      expect(rankedIds()).toEqual(['P']);
      expect(store.now()?.otherAreas).toEqual([{ areaId: 'work', count: 1, overdue: 0 }]);
    });

    it('is the automatic Work set again at the end of a pick made before work hours', async () => {
      const sevenLocal = Date.parse('2026-10-12T05:00:00.000Z') as Instant;
      const eightLocal = Date.parse('2026-10-12T06:00:00.000Z') as Instant;
      clockNow.set(sevenLocal);
      storedPick.set({ areaId: 'work', endsAt: eightLocal });
      await begin(12, withTasks);
      expect(store.currentArea()).toEqual({ areaIds: ['work'], picked: true });

      clockNow.set(eightLocal);

      expect(store.currentArea()).toEqual({ areaIds: ['work'], picked: false });
    });

    it('is null with no state, and so is Now', () => {
      storedPick.set({ areaId: 'personal', endsAt: PICK_ENDS });

      expect(store.state()).toBeNull();
      expect(store.currentArea()).toBeNull();
      expect(store.now()).toBeNull();
    });

    it('is null again after stop', async () => {
      await begin(12, withTasks);
      expect(store.currentArea()).not.toBeNull();

      store.stop();

      expect(store.currentArea()).toBeNull();
      expect(store.now()).toBeNull();
    });

    it('reads a time zone this browser does not know as UTC', async () => {
      clockNow.set(Date.parse('2026-10-12T07:00:00.000Z') as Instant);

      await begin(12, { ...withTasks, settings: settingsOf('Mars/Olympus') });

      // 07:00 UTC is before Work starts; in Amsterdam it would be 09:00, inside Work.
      expect(store.currentArea()).toEqual({ areaIds: ['personal'], picked: false });
    });

    it('never writes or clears the pick', async () => {
      clockNow.set(MONDAY_10_00);
      storedPick.set({ areaId: 'personal', endsAt: PICK_ENDS });
      await begin(12, withTasks);
      store.currentArea();
      store.now();

      clockNow.set(PICK_ENDS);
      store.currentArea();
      store.now();
      store.stop();

      expect(pickArea).not.toHaveBeenCalled();
      expect(clearPick).not.toHaveBeenCalled();
    });
  });

  describe('send after a held Triage', () => {
    const triageA = {
      _tag: CommandTag.TriageTask,
      taskId: 'A',
      importance: Importance.Normal,
      estimateMinutes: 15,
    } as const;

    const logA: Command = { _tag: CommandTag.LogProgress, taskId: 'A', remainingMinutes: 10 };

    const inboxA = { tasks: [aTask('A', { importance: null }), aTask('B')] };

    /** A sender for held Triages that the test lets go of by hand. */
    const gatedSender = () => {
      let open!: () => void;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const sender = vi.fn<(taskId: string, key: string) => Promise<void>>(() => gate);

      return { sender, open };
    };

    it('waits for the sender before it posts a command for a Task whose Triage is held under another key', async () => {
      await begin(12, inboxA);
      const { sender, open } = gatedSender();

      store.onHeldTriage(sender);
      store.hold(triageA, 'triage-a');

      const result = store.send(logA, 'log-1');
      const flag = track(result);
      await advance(0);

      expect(sender).toHaveBeenCalledTimes(1);
      expect(sender).toHaveBeenCalledWith('A', 'log-1');
      http.expectNone('/v1/commands');

      open();
      await advance(0);

      const req = http.expectOne({ method: 'POST', url: '/v1/commands' });
      expect(req.request.body).toEqual({ ...logA, idempotencyKey: 'log-1' });
      await respond(req, applied(13));
      expect(flag.done).toBe(false);
      await respond(http.expectOne('/v1/changes?after=12'), changesBody(13));
      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
    });

    it('still posts once the wait ends after a stop, and then waits for no poll', async () => {
      await begin(12, inboxA);
      const { sender, open } = gatedSender();

      store.onHeldTriage(sender);
      store.hold(triageA, 'triage-a');

      const result = store.send(logA, 'log-1');
      await advance(0);
      store.stop();
      open();
      await advance(0);

      await respond(http.expectOne('/v1/commands'), applied(13));
      http.expectNone('/v1/changes?after=12');
      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
    });

    it.each<[string, () => void]>([
      ['no Triage of the Task is held', () => undefined],
      ['the held Triage has the same key', () => store.hold(triageA, 'log-1')],
      ['only a Done of the Task is held', () => store.hold(holdA, 'done-a')],
      [
        'only a Triage of another Task is held',
        () => store.hold({ ...triageA, taskId: 'B' }, 't-b'),
      ],
    ])('posts at once without asking the sender when %s', async (_, arrange) => {
      await begin(12, inboxA);
      const { sender } = gatedSender();

      store.onHeldTriage(sender);
      arrange();

      void store.send(logA, 'log-1');

      expect(sender).not.toHaveBeenCalled();
      http.expectOne({ method: 'POST', url: '/v1/commands' });
    });

    it('posts at once with keepalive while the Triage of the Task is held', async () => {
      await begin(12, inboxA);
      const { sender } = gatedSender();

      store.onHeldTriage(sender);
      store.hold(triageA, 'triage-a');

      void store.send(logA, 'log-1', { keepalive: true });

      expect(sender).not.toHaveBeenCalled();
      const req = http.expectOne({ method: 'POST', url: '/v1/commands' });
      expect(req.request.context.get(KEEPALIVE)).toBe(true);
    });

    it('posts at once when no sender is registered, or it was unregistered', async () => {
      await begin(12, inboxA);
      store.hold(triageA, 'triage-a');

      void store.send(logA, 'log-1');
      http.expectOne({ method: 'POST', url: '/v1/commands' });

      const { sender } = gatedSender();
      const unregister = store.onHeldTriage(sender);

      unregister();
      void store.send(logA, 'log-2');

      expect(sender).not.toHaveBeenCalled();
      http.expectOne({ method: 'POST', url: '/v1/commands' });
    });

    it('treats a rejected wait as settled and posts anyway', async () => {
      await begin(12, inboxA);
      store.onHeldTriage(() => Promise.reject(new Error('gone')));
      store.hold(triageA, 'triage-a');

      void store.send(logA, 'log-1');
      await advance(0);

      http.expectOne({ method: 'POST', url: '/v1/commands' });
    });

    const setDayPlan: Command = {
      _tag: CommandTag.SetDayPlan,
      date: '2026-10-03',
      minutes: 60,
      taskIds: ['B'],
    };

    const addingToDayPlan = (taskId: string) => ({
      ...triageA,
      taskId,
      addToDayPlan: '2026-10-03',
    });

    it('lets every held Triage that adds to the Day plan go before a SetDayPlan, each by its own taskId', async () => {
      await begin(12, {
        tasks: [aTask('A', { importance: null }), aTask('B', { importance: null })],
      });
      const { sender, open } = gatedSender();

      store.onHeldTriage(sender);
      store.hold(addingToDayPlan('A'), 'triage-a');
      store.hold(addingToDayPlan('B'), 'triage-b');

      void store.send(setDayPlan, 'plan-1');
      await advance(0);

      expect(sender).toHaveBeenCalledWith('A', 'plan-1');
      expect(sender).toHaveBeenCalledWith('B', 'plan-1');
      expect(sender).toHaveBeenCalledTimes(2);
      http.expectNone('/v1/commands');

      open();
      await advance(0);

      const req = http.expectOne({ method: 'POST', url: '/v1/commands' });
      expect(req.request.body).toEqual({ ...setDayPlan, idempotencyKey: 'plan-1' });
    });

    it.each<[string, () => void]>([
      ['a Triage that adds nothing to the Day plan', () => store.hold(triageA, 'triage-a')],
      ['a Done', () => store.hold(holdA, 'done-a')],
      ['a Drop', () => store.hold({ _tag: CommandTag.DropTask, taskId: 'A' }, 'drop-a')],
    ])('posts a SetDayPlan at once when only %s is held', async (_, arrange) => {
      await begin(12, inboxA);
      const { sender } = gatedSender();

      store.onHeldTriage(sender);
      arrange();

      void store.send(setDayPlan, 'plan-1');
      await advance(0);

      expect(sender).not.toHaveBeenCalled();
      http.expectOne({ method: 'POST', url: '/v1/commands' });
    });
  });

  describe('hold and release', () => {
    const rankedIds = (): readonly string[] =>
      store.now()?.ranked.map((ranked) => ranked.task.id) ?? [];

    const stateIds = (): readonly string[] => store.state()?.tasks.map((t) => t.id) ?? [];

    const statusOf = (id: string): string | undefined =>
      store.state()?.tasks.find((t) => t.id === id)?.status;

    const withAB = { tasks: [aTask('A'), aTask('B')] };

    it('starts with no held keys', () => {
      expect(store.heldKeys().size).toBe(0);
    });

    it('hides the Task from state and Now, and release restores it', async () => {
      await begin(12, withAB);
      expect(stateIds()).toEqual(['A', 'B']);
      expect(rankedIds()).toContain('A');

      store.hold(holdA, 'hold-a');

      expect(stateIds()).toEqual(['B']);
      expect(rankedIds()).not.toContain('A');
      expect(rankedIds()).toContain('B');
      expect(store.heldKeys()).toEqual(new Set(['hold-a']));

      store.release('hold-a');

      expect(stateIds()).toEqual(['A', 'B']);
      expect(rankedIds()).toContain('A');
      expect(store.heldKeys().size).toBe(0);
    });

    it('drops an Inbox Task from the Inbox count while held', async () => {
      await begin(12, {
        tasks: [aTask('A', { importance: null }), aTask('B', { importance: null })],
      });
      expect(store.inboxCount()).toBe(2);

      store.hold(holdA, 'hold-a');

      expect(store.inboxCount()).toBe(1);
      store.release('hold-a');
      expect(store.inboxCount()).toBe(2);
    });

    it('drops the Inbox count at once for a held Triage, and again restores it on release', async () => {
      await begin(12, {
        tasks: [aTask('A', { importance: null }), aTask('B', { importance: null })],
      });

      store.hold(
        {
          _tag: CommandTag.TriageTask,
          taskId: 'A',
          importance: Importance.Normal,
          estimateMinutes: 15,
        },
        'triage-a',
      );

      expect(store.inboxCount()).toBe(1);
      expect(store.state()?.tasks.find((t) => t.id === 'A')).toMatchObject({
        importance: Importance.Normal,
        estimateMinutes: 15,
      });
      store.release('triage-a');
      expect(store.inboxCount()).toBe(2);
    });

    it('drops the Inbox count and hides the Task for a held Drop', async () => {
      await begin(12, {
        tasks: [aTask('A', { importance: null }), aTask('B', { importance: null })],
      });

      store.hold({ _tag: CommandTag.DropTask, taskId: 'A' }, 'drop-a');

      expect(store.inboxCount()).toBe(1);
      expect(stateIds()).toEqual(['B']);
      store.release('drop-a');
      expect(store.inboxCount()).toBe(2);
    });

    it('lets a second hold with the same key replace the first', async () => {
      await begin(12, withAB);

      store.hold(holdA, 'hold-a');
      store.hold(holdB, 'hold-a');

      expect(store.heldKeys()).toEqual(new Set(['hold-a']));
      expect(stateIds()).toEqual(['A']);
    });

    it('holds several keys at once', async () => {
      await begin(12, withAB);

      store.hold(holdA, 'hold-a');
      store.hold(holdB, 'hold-b');

      expect(store.heldKeys()).toEqual(new Set(['hold-a', 'hold-b']));
      expect(stateIds()).toEqual([]);
    });

    it('ignores release of an unknown key and keeps the same heldKeys object', async () => {
      await begin(12, withAB);
      store.hold(holdA, 'hold-a');
      const before = store.heldKeys();

      store.release('nope');

      expect(store.heldKeys()).toBe(before);
      expect(stateIds()).toEqual(['B']);
    });

    it('keeps a hold made before the first snapshot and applies it once state arrives', async () => {
      store.hold(holdA, 'hold-a');
      expect(store.state()).toBeNull();
      expect(store.heldKeys()).toEqual(new Set(['hold-a']));

      await begin(12, withAB);

      expect(stateIds()).toEqual(['B']);
      expect(store.heldKeys()).toEqual(new Set(['hold-a']));
    });

    it('prunes a hold made before the first snapshot when it no longer applies', async () => {
      store.hold(holdA, 'hold-a');

      await begin(12, { tasks: [aTask('A', { status: 'done', closedAt: T0 }), aTask('B')] });

      expect(store.heldKeys().size).toBe(0);
      expect(statusOf('A')).toBe('done');
    });

    describe('poll', () => {
      it('keeps a held Triage while a poll leaves its Task in the Inbox at the version held', async () => {
        await begin(12, { tasks: [aTask('A', { importance: null }), aTask('B')] });
        store.hold(
          {
            _tag: CommandTag.TriageTask,
            taskId: 'A',
            importance: Importance.Normal,
            estimateMinutes: 15,
            expect: { version: 1 },
          },
          'triage-a',
        );

        await advance(POLL_INTERVAL_MS);
        await respond(http.expectOne('/v1/changes?after=12'), changesBody(13, [putTask(13, 'B')]));

        expect(store.heldKeys()).toEqual(new Set(['triage-a']));
        expect(store.inboxCount()).toBe(0);
      });

      it('drops a held Triage once a poll brings its Task back to the Inbox at another version', async () => {
        await begin(12, { tasks: [aTask('A', { importance: null }), aTask('B')] });
        store.hold(
          {
            _tag: CommandTag.TriageTask,
            taskId: 'A',
            importance: Importance.Normal,
            estimateMinutes: 15,
            expect: { version: 1 },
          },
          'triage-a',
        );

        await advance(POLL_INTERVAL_MS);
        await respond(
          http.expectOne('/v1/changes?after=12'),
          changesBody(13, [
            putTask(13, 'A', { importance: Importance.Normal, estimateMinutes: null, version: 3 }),
          ]),
        );

        expect(store.heldKeys().size).toBe(0);
        expect(store.state()?.tasks.find((t) => t.id === 'A')).toMatchObject({
          estimateMinutes: null,
          version: 3,
        });
        expect(store.inboxCount()).toBe(1);
      });

      it('keeps the hold while a poll still has the Task Open', async () => {
        await begin(12, withAB);
        store.hold(holdA, 'hold-a');

        await advance(POLL_INTERVAL_MS);
        await respond(http.expectOne('/v1/changes?after=12'), changesBody(13, [putTask(13, 'B')]));

        expect(store.heldKeys()).toEqual(new Set(['hold-a']));
        expect(stateIds()).toEqual(['B']);
      });

      it('drops the hold when a poll brings the Done change, and the Task stays gone', async () => {
        await begin(12, withAB);
        store.hold(holdA, 'hold-a');

        await advance(POLL_INTERVAL_MS);
        await respond(
          http.expectOne('/v1/changes?after=12'),
          changesBody(13, [putTask(13, 'A', { status: 'done', closedAt: T0 })]),
        );

        expect(store.heldKeys().size).toBe(0);
        expect(stateIds()).toEqual(['B']);
      });

      it('drops only the hold that no longer applies', async () => {
        await begin(12, withAB);
        store.hold(holdA, 'hold-a');
        store.hold(holdB, 'hold-b');

        await advance(POLL_INTERVAL_MS);
        await respond(
          http.expectOne('/v1/changes?after=12'),
          changesBody(13, [putTask(13, 'A', { status: 'done', closedAt: T0 })]),
        );

        expect(store.heldKeys()).toEqual(new Set(['hold-b']));
        expect(stateIds()).toEqual([]);
      });

      it('keeps the hold after an Applied send whose follow-up poll failed', async () => {
        await begin(12, withAB);
        store.hold(holdA, 'hold-a');
        const result = store.send(holdA, 'hold-a');
        await respond(http.expectOne('/v1/commands'), applied(13));

        await networkError(http.expectOne('/v1/changes?after=12'));

        expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 13 });
        expect(store.awaitingSync()).toEqual(new Set(['A']));
        expect(store.heldKeys()).toEqual(new Set(['hold-a']));
        expect(stateIds()).toEqual(['B']);
        expect(rankedIds()).not.toContain('A');
      });

      it('drops the hold once the next poll after a failed follow-up brings the Done change', async () => {
        await begin(12, withAB);
        store.hold(holdA, 'hold-a');
        const result = store.send(holdA, 'hold-a');
        await respond(http.expectOne('/v1/commands'), applied(13));
        await networkError(http.expectOne('/v1/changes?after=12'));
        await result;

        await advance(POLL_INTERVAL_MS);
        await respond(
          http.expectOne('/v1/changes?after=12'),
          changesBody(13, [putTask(13, 'A', { status: 'done', closedAt: T0 })]),
        );

        expect(store.heldKeys().size).toBe(0);
        expect(store.awaitingSync().size).toBe(0);
        expect(stateIds()).toEqual(['B']);
      });
    });

    describe('snapshot', () => {
      const toSnapshot = async (): Promise<void> => {
        await advance(POLL_INTERVAL_MS);
        await respond(http.expectOne('/v1/changes?after=12'), expired(12), 410);
      };

      it('keeps the hold when the snapshot still has the Task Open', async () => {
        await begin(12, withAB);
        store.hold(holdA, 'hold-a');
        await toSnapshot();

        await respond(http.expectOne('/v1/snapshot'), snapshotBody(40, withAB));

        expect(store.heldKeys()).toEqual(new Set(['hold-a']));
        expect(stateIds()).toEqual(['B']);
      });

      it('drops the hold when the snapshot shows the Task Done', async () => {
        await begin(12, withAB);
        store.hold(holdA, 'hold-a');
        await toSnapshot();

        await respond(
          http.expectOne('/v1/snapshot'),
          snapshotBody(40, {
            tasks: [aTask('A', { status: 'done', closedAt: T0 }), aTask('B')],
          }),
        );

        expect(store.heldKeys().size).toBe(0);
        expect(statusOf('A')).toBe('done');
      });

      it('drops the hold when the snapshot no longer has the Task', async () => {
        await begin(12, withAB);
        store.hold(holdA, 'hold-a');
        await toSnapshot();

        await respond(http.expectOne('/v1/snapshot'), snapshotBody(40, { tasks: [aTask('B')] }));

        expect(store.heldKeys().size).toBe(0);
      });
    });

    describe('stop', () => {
      it('empties heldKeys and state', async () => {
        await begin(12, withAB);
        store.hold(holdA, 'hold-a');
        store.hold(holdB, 'hold-b');
        expect(store.heldKeys().size).toBe(2);

        store.stop();

        expect(store.heldKeys().size).toBe(0);
        expect(store.state()).toBeNull();
      });
    });
  });

  describe('the Day plan', () => {
    const TODAY = '2026-10-03';

    const planOf = (minutes: number, taskIds: readonly string[], date = TODAY) => ({
      date,
      minutes,
      items: taskIds.map((taskId) => ({ taskId, loggedMinutes: 0 })),
    });

    const settingsWith = (dayPlan: object | null, timeZone = AMSTERDAM): object => ({
      timeZone,
      urgencyWindowDays: 2,
      dayPlan,
    });

    const putDayPlan = (seq: number, dayPlan: object): object => ({
      entity: 'settings',
      op: 'put',
      seq,
      after: settingsWith(dayPlan),
    });

    const abc = [
      aTask('A', { importance: Importance.High }),
      aTask('B', { importance: Importance.Low, estimateMinutes: 15 }),
      aTask('C'),
    ];

    const setPlan = (minutes: number, taskIds: readonly string[]) =>
      ({ _tag: CommandTag.SetDayPlan, date: TODAY, minutes, taskIds }) as const;

    const plannedRows = (): readonly (readonly [string, number, boolean])[] =>
      store.planned().map(({ task, minutes, done }) => [task.id, minutes, done] as const);

    const rankedIds = (): readonly string[] =>
      store.now()?.ranked.map((ranked) => ranked.task.id) ?? [];

    const outsideIds = (): readonly string[] =>
      store.now()?.outside.map((outside) => outside.task.id) ?? [];

    const summaryOfBA = {
      count: 2,
      minutes: 45,
      doneCount: 0,
      areas: [{ areaId: null, count: 2, minutes: 45, finished: false }],
      finished: false,
    };

    const expectNoPlan = (): void => {
      expect(store.dayPlan()).toBeNull();
      expect(store.planned()).toEqual([]);
      expect(store.planSummary()).toBeNull();
    };

    it('has no Day plan, planned Tasks or summary without state', () => {
      expectNoPlan();
      expect(store.now()).toBeNull();
    });

    it('gives the stored plan of today, its Tasks in order and their summary', async () => {
      await begin(12, { tasks: abc, settings: settingsWith(planOf(60, ['B', 'A'])) });

      expect(store.dayPlan()).toEqual(planOf(60, ['B', 'A']));
      expect(plannedRows()).toEqual([
        ['B', 15, false],
        ['A', 30, false],
      ]);
      expect(store.planSummary()).toEqual(summaryOfBA);
    });

    it('gives nothing for a plan of another day', async () => {
      await begin(12, { tasks: abc, settings: settingsWith(planOf(60, ['A'], '2026-10-02')) });

      expectNoPlan();
    });

    it('drops the plan when the Clock passes midnight in the Settings time zone', async () => {
      // 23:59 and 00:00 in Amsterdam, both still 2026-10-03 in UTC.
      clockNow.set(Date.parse('2026-10-03T21:59:00.000Z') as Instant);
      await begin(12, { tasks: abc, settings: settingsWith(planOf(60, ['B', 'A'])) });
      expect(store.dayPlan()).not.toBeNull();
      expect(store.planned()).toHaveLength(2);
      expect(store.planSummary()).not.toBeNull();

      clockNow.set(Date.parse('2026-10-03T22:00:00.000Z') as Instant);

      expectNoPlan();
    });

    it('reads a time zone this browser does not know as UTC', async () => {
      clockNow.set(Date.parse('2026-10-03T23:00:00.000Z') as Instant);
      await begin(12, {
        tasks: abc,
        settings: settingsWith(planOf(60, ['B', 'A']), 'Mars/Olympus'),
      });

      expect(store.dayPlan()).toEqual(planOf(60, ['B', 'A']));
      expect(plannedRows().map(([id]) => id)).toEqual(['B', 'A']);
      expect(store.planSummary()).toEqual(summaryOfBA);

      clockNow.set(Date.parse('2026-10-04T00:00:00.000Z') as Instant);

      expectNoPlan();
    });

    it('ranks Now as the Picker does, with nothing outside, while there is no plan', async () => {
      await begin(12, { tasks: abc });
      const state = store.state();

      if (state === null) {
        throw new Error('No state');
      }

      expect(store.now()).toEqual({
        ...pick(
          state.tasks,
          state.links,
          state.areas,
          state.settings,
          clockNow(),
          store.currentArea()?.areaIds,
        ),
        outside: [],
      });
    });

    it("ranks Now in the plan's order, with the other Tasks outside", async () => {
      await begin(12, { tasks: abc, settings: settingsWith(planOf(60, ['B', 'A'])) });

      expect(rankedIds()).toEqual(['B', 'A']);
      expect(outsideIds()).toEqual(['C']);
    });

    it('still narrows a planned Now to the Current Area', async () => {
      storedPick.set({
        areaId: 'personal',
        endsAt: Date.parse('2026-10-03T16:00:00.000Z') as Instant,
      });
      await begin(12, {
        areas: seedAreas({ workId: 'work', personalId: 'personal' }),
        tasks: [aTask('W', { areaId: 'work' }), aTask('P', { areaId: 'personal' })],
        settings: settingsWith(planOf(60, ['W', 'P'])),
      });

      expect(rankedIds()).toEqual(['P']);
      expect(store.now()?.otherAreas).toEqual([{ areaId: 'work', count: 1, overdue: 0 }]);
    });

    it('shows a held SetDayPlan at once, and release takes it back', async () => {
      await begin(12, { tasks: abc });

      store.hold(setPlan(60, ['B', 'A']), 'plan-1');

      expect(store.dayPlan()).toEqual(planOf(60, ['B', 'A']));
      expect(plannedRows()).toEqual([
        ['B', 15, false],
        ['A', 30, false],
      ]);
      expect(store.planSummary()).toEqual(summaryOfBA);
      expect(rankedIds()).toEqual(['B', 'A']);

      store.release('plan-1');

      expectNoPlan();
      expect(outsideIds()).toEqual([]);
    });

    it('keeps a held SetDayPlan while a poll brings another plan', async () => {
      await begin(12, { tasks: abc });
      store.hold(setPlan(60, ['B', 'A']), 'plan-1');

      await advance(POLL_INTERVAL_MS);
      await respond(
        http.expectOne('/v1/changes?after=12'),
        changesBody(13, [putDayPlan(13, planOf(90, ['C']))]),
      );

      expect(store.heldKeys()).toEqual(new Set(['plan-1']));
      expect(store.dayPlan()).toEqual(planOf(60, ['B', 'A']));
    });

    it('keeps a held SetDayPlan until it is released, also once a poll brings an equal plan', async () => {
      await begin(12, { tasks: abc });
      store.hold(setPlan(60, ['B', 'A']), 'plan-1');

      await advance(POLL_INTERVAL_MS);
      await respond(
        http.expectOne('/v1/changes?after=12'),
        changesBody(13, [putDayPlan(13, planOf(60, ['B', 'A']))]),
      );

      expect(store.heldKeys()).toEqual(new Set(['plan-1']));
      expect(store.dayPlan()).toEqual(planOf(60, ['B', 'A']));
    });

    it('puts the Task of a held Triage in the plan, and release takes both back', async () => {
      await begin(12, {
        tasks: [aTask('A', { importance: null, estimateMinutes: null }), aTask('B')],
        settings: settingsWith(planOf(60, ['B'])),
      });
      expect(store.inboxCount()).toBe(1);

      store.hold(
        {
          _tag: CommandTag.TriageTask,
          taskId: 'A',
          importance: Importance.Normal,
          estimateMinutes: 15,
          addToDayPlan: TODAY,
        },
        'triage-a',
      );

      expect(plannedRows()).toEqual([
        ['B', 30, false],
        ['A', 15, false],
      ]);
      expect(store.inboxCount()).toBe(0);

      store.release('triage-a');

      expect(plannedRows()).toEqual([['B', 30, false]]);
      expect(store.inboxCount()).toBe(1);
    });

    it('keeps the Task of a held Done in the state and marks it done in the plan', async () => {
      await begin(12, { tasks: abc, settings: settingsWith(planOf(60, ['B', 'A'])) });
      const statusOfA = (): string | undefined =>
        store.state()?.tasks.find((task) => task.id === 'A')?.status;

      store.hold({ _tag: CommandTag.CompleteTask, taskId: 'A' }, 'done-a');

      expect(statusOfA()).toBe('done');
      expect(plannedRows()).toEqual([
        ['B', 15, false],
        ['A', 30, true],
      ]);
      expect(store.planSummary()).toMatchObject({ count: 2, doneCount: 1 });
      expect(rankedIds()).toEqual(['B']);

      store.release('done-a');

      expect(statusOfA()).toBe('open');
      expect(plannedRows()).toEqual([
        ['B', 15, false],
        ['A', 30, false],
      ]);
      expect(rankedIds()).toEqual(['B', 'A']);
    });
  });
});
