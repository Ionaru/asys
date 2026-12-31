// SPDX-License-Identifier: EUPL-1.2
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
  ChangeEntity,
  ChangeOp,
  CommandTag,
  NotApplicableReason,
  RejectedReason,
  type Command,
} from '@asys/domain';

import { provideApiConfiguration } from '../../../generated/api/api-configuration';
import { CommandOutcomeTag, DataApi } from './data-api';
import { HttpOutcomeTag } from './http-outcome';
import { IGNORE_UNAUTHORIZED } from './ignore-unauthorized';
import { KEEPALIVE } from './keepalive';

const task = {
  id: 't1',
  kind: 'task',
  status: 'open',
  title: 'Write tests',
  notes: '',
  captureText: 'write tests',
  areaId: null,
  availableFrom: null,
  due: null,
  estimateMinutes: null,
  importance: null,
  voice: null,
  privacy: null,
  dueMoveCount: 0,
  version: 1,
  createdAt: 100,
  closedAt: null,
};

// As an older server sends a Task: `important` and no importance key.
const { importance: _importance, ...taskWithoutImportance } = task;

const olderTasks = [
  { ...taskWithoutImportance, id: 't2', important: true },
  { ...taskWithoutImportance, id: 't3', important: false },
  { ...taskWithoutImportance, id: 't4', important: null },
];

const area = {
  id: 'a1',
  name: 'Work',
  activeHours: { '1': [[540, 1020]], '2': [], '3': [], '4': [], '5': [], '6': [], '7': [] },
  defaultPrivacy: null,
  palette: null,
  version: 1,
};

const link = { id: 'l1', taskId: 't1', blockerId: 't0' };

const reviewItem = {
  id: 'r1',
  kind: 'k',
  subjects: [{ type: 'task', id: 't1' }],
  payload: { anything: true },
  dedupeKey: null,
  createdAt: 100,
  resolvedAt: null,
};

const settings = { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan: null };

const capture: Command = {
  _tag: CommandTag.CaptureTask,
  taskId: 't1',
  title: 'Write tests',
  captureText: 'write tests',
};

describe('DataApi', () => {
  let api: DataApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(DataApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  describe('snapshot', () => {
    it('requests GET /v1/snapshot and renames blockers to links', async () => {
      const result = api.snapshot();

      const req = http.expectOne({ method: 'GET', url: '/v1/snapshot' });
      req.flush({
        seq: 12,
        tasks: [task],
        blockers: [link],
        areas: [area],
        reviewItems: [reviewItem],
        settings,
      } as object | null);

      expect(await result).toEqual({
        _tag: HttpOutcomeTag.Ok,
        value: {
          seq: 12,
          state: {
            tasks: [task],
            links: [link],
            areas: [area],
            reviewItems: [reviewItem],
            settings,
          },
        },
      });
    });

    it('reads an Area without palette as null, for an older server', async () => {
      const { palette: _palette, ...older } = area;
      const result = api.snapshot();

      http.expectOne('/v1/snapshot').flush({
        seq: 1,
        tasks: [],
        blockers: [],
        areas: [older],
        reviewItems: [],
        settings,
      } as object | null);

      expect(await result).toEqual({
        _tag: HttpOutcomeTag.Ok,
        value: {
          seq: 1,
          state: { tasks: [], links: [], areas: [area], reviewItems: [], settings },
        },
      });
    });

    it('keeps the palette of an Area that has one', async () => {
      const result = api.snapshot();

      http.expectOne('/v1/snapshot').flush({
        seq: 1,
        tasks: [],
        blockers: [],
        areas: [
          { ...area, palette: 'moss' },
          { ...area, id: 'a2', palette: null },
        ],
        reviewItems: [],
        settings,
      } as object | null);

      const outcome = await result;

      expect(outcome._tag).toBe(HttpOutcomeTag.Ok);
      if (outcome._tag === HttpOutcomeTag.Ok) {
        expect(outcome.value.state.areas.map((a) => a.palette)).toEqual(['moss', null]);
      }
    });

    it('reads the importance of a Task without one from its important', async () => {
      const high = { ...task, id: 't5', importance: 'high' };
      const result = api.snapshot();

      http.expectOne('/v1/snapshot').flush({
        seq: 1,
        tasks: [...olderTasks, high],
        blockers: [link],
        areas: [area],
        reviewItems: [reviewItem],
        settings,
      } as object | null);

      const outcome = await result;

      expect(outcome._tag).toBe(HttpOutcomeTag.Ok);
      if (outcome._tag === HttpOutcomeTag.Ok) {
        const { state } = outcome.value;
        expect(state.tasks).toMatchObject([
          { ...task, id: 't2', importance: 'normal' },
          { ...task, id: 't3', importance: 'low' },
          { ...task, id: 't4', importance: null },
          high,
        ]);
        expect(state.tasks[3]).toEqual(high);
        expect(state.links).toEqual([link]);
        expect(state.areas).toEqual([area]);
        expect(state.reviewItems).toEqual([reviewItem]);
        expect(state.settings).toEqual(settings);
      }
    });

    it('does not leak the blockers key into the state', async () => {
      const result = api.snapshot();

      http.expectOne('/v1/snapshot').flush({
        seq: 0,
        tasks: [],
        blockers: [],
        areas: [],
        reviewItems: [],
        settings,
      } as object | null);

      const outcome = await result;

      expect(outcome._tag).toBe(HttpOutcomeTag.Ok);
      if (outcome._tag === HttpOutcomeTag.Ok) {
        expect(Object.keys(outcome.value.state).sort()).toEqual([
          'areas',
          'links',
          'reviewItems',
          'settings',
          'tasks',
        ]);
      }
    });

    it.each([
      [401, { _tag: 'Unauthorized' }, 'Unauthorized'],
      [503, null, null],
    ])('turns a %i answer into Failed', async (status, body, errorTag) => {
      const result = api.snapshot();

      http.expectOne('/v1/snapshot').flush(body as object | null, { status, statusText: 'Error' });

      expect(await result).toEqual({ _tag: HttpOutcomeTag.Failed, status, errorTag });
    });

    it('turns a network failure into Failed with status 0', async () => {
      const result = api.snapshot();

      http.expectOne('/v1/snapshot').error(new ProgressEvent('error'), { status: 0 });

      expect(await result).toEqual({ _tag: HttpOutcomeTag.Failed, status: 0, errorTag: null });
    });

    it.each([
      ['no options', undefined, false],
      ['empty options', {}, false],
      ['ignoreUnauthorized false', { ignoreUnauthorized: false }, false],
      ['ignoreUnauthorized true', { ignoreUnauthorized: true }, true],
    ])(
      'marks the request IGNORE_UNAUTHORIZED as asked, with %s',
      async (_name, options, marked) => {
        const result = api.snapshot(options);

        const req = http.expectOne({ method: 'GET', url: '/v1/snapshot' });
        expect(req.request.context.get(IGNORE_UNAUTHORIZED)).toBe(marked);
        req.flush({ _tag: 'Unauthorized' } as object | null, { status: 401, statusText: 'Error' });

        expect(await result).toEqual({
          _tag: HttpOutcomeTag.Failed,
          status: 401,
          errorTag: 'Unauthorized',
        });
      },
    );
  });

  describe('changes', () => {
    it('requests GET /v1/changes?after=12 and returns the entries in order', async () => {
      const entries = [
        { entity: 'task', op: 'put', id: 't1', seq: 13, after: task },
        { entity: 'blocker', op: 'remove', id: 'l1', seq: 14 },
        { entity: 'settings', op: 'put', seq: 15, after: settings },
      ];

      const result = api.changes(12);

      const req = http.expectOne({ method: 'GET', url: '/v1/changes?after=12' });
      req.flush({ seq: 15, entries } as object | null);

      const outcome = await result;

      expect(outcome).toEqual({ _tag: HttpOutcomeTag.Ok, value: { seq: 15, entries } });
      if (outcome._tag === HttpOutcomeTag.Ok) {
        expect(outcome.value.entries.map((entry) => entry.seq)).toEqual([13, 14, 15]);
        expect(outcome.value.entries[1]).toMatchObject({
          entity: ChangeEntity.Blocker,
          op: ChangeOp.Remove,
        });
      }
    });

    it('reads the after of an Area entry without palette as null', async () => {
      const { palette: _palette, ...older } = area;
      const entries = [
        { entity: 'area', op: 'put', id: 'a1', seq: 13, after: older },
        { entity: 'area', op: 'put', id: 'a1', seq: 14, after: { ...area, palette: 'harbour' } },
        { entity: 'task', op: 'put', id: 't1', seq: 15, after: task },
      ];

      const result = api.changes(12);

      http.expectOne('/v1/changes?after=12').flush({ seq: 15, entries } as object | null);

      expect(await result).toEqual({
        _tag: HttpOutcomeTag.Ok,
        value: {
          seq: 15,
          entries: [
            { entity: 'area', op: 'put', id: 'a1', seq: 13, after: area },
            {
              entity: 'area',
              op: 'put',
              id: 'a1',
              seq: 14,
              after: { ...area, palette: 'harbour' },
            },
            { entity: 'task', op: 'put', id: 't1', seq: 15, after: task },
          ],
        },
      });
    });

    it('reads the importance of a Task put without one from its important', async () => {
      const others = [
        { entity: 'task', op: 'put', id: 't5', seq: 16, after: { ...task, importance: 'high' } },
        { entity: 'area', op: 'put', id: 'a1', seq: 17, after: area },
        { entity: 'blocker', op: 'remove', id: 'l1', seq: 18 },
        { entity: 'settings', op: 'put', seq: 19, after: settings },
      ];
      const older = olderTasks.map((after, index) => ({
        entity: 'task',
        op: 'put',
        id: after.id,
        seq: 13 + index,
        after,
      }));

      const result = api.changes(12);

      http
        .expectOne('/v1/changes?after=12')
        .flush({ seq: 19, entries: [...older, ...others] } as object | null);

      const outcome = await result;

      expect(outcome._tag).toBe(HttpOutcomeTag.Ok);
      if (outcome._tag === HttpOutcomeTag.Ok) {
        const { entries } = outcome.value;
        expect(entries.slice(0, 3)).toMatchObject([
          { entity: 'task', op: 'put', id: 't2', seq: 13, after: { importance: 'normal' } },
          { entity: 'task', op: 'put', id: 't3', seq: 14, after: { importance: 'low' } },
          { entity: 'task', op: 'put', id: 't4', seq: 15, after: { importance: null } },
        ]);
        expect(entries.slice(3)).toEqual(others);
      }
    });

    it('sends after=0 for an empty cursor', async () => {
      const result = api.changes(0);

      http.expectOne('/v1/changes?after=0').flush({ seq: 0, entries: [] } as object | null);

      expect(await result).toEqual({
        _tag: HttpOutcomeTag.Ok,
        value: { seq: 0, entries: [] },
      });
    });

    it('turns 410 ChangesExpired into Failed with the tag', async () => {
      const result = api.changes(3);

      http.expectOne('/v1/changes?after=3').flush({ _tag: 'ChangesExpired' } as object | null, {
        status: 410,
        statusText: 'Gone',
      });

      expect(await result).toEqual({
        _tag: HttpOutcomeTag.Failed,
        status: 410,
        errorTag: 'ChangesExpired',
      });
    });

    it('turns a network failure into Failed with status 0', async () => {
      const result = api.changes(3);

      http.expectOne('/v1/changes?after=3').error(new ProgressEvent('error'), { status: 0 });

      expect(await result).toEqual({ _tag: HttpOutcomeTag.Failed, status: 0, errorTag: null });
    });

    it('turns a 401 into Failed with the Unauthorized tag', async () => {
      const result = api.changes(3);

      http.expectOne('/v1/changes?after=3').flush({ _tag: 'Unauthorized' } as object | null, {
        status: 401,
        statusText: 'Unauthorized',
      });

      expect(await result).toEqual({
        _tag: HttpOutcomeTag.Failed,
        status: 401,
        errorTag: 'Unauthorized',
      });
    });
  });

  describe('the Day plan of the Settings', () => {
    // As an older server sends the Settings: no dayPlan key.
    const { dayPlan: _dayPlan, ...olderSettings } = settings;

    const planned = {
      ...settings,
      dayPlan: { date: '2026-10-14', minutes: 60, items: [{ taskId: 't1', loggedMinutes: 5 }] },
    };

    it.each([
      ['reads Settings without dayPlan in a snapshot as null', olderSettings, settings],
      ['keeps the Day plan of a snapshot', planned, planned],
    ])('%s', async (_name, sent, expected) => {
      const result = api.snapshot();

      http.expectOne('/v1/snapshot').flush({
        seq: 1,
        tasks: [],
        blockers: [],
        areas: [],
        reviewItems: [],
        settings: sent,
      } as object | null);

      const outcome = await result;

      expect(outcome._tag).toBe(HttpOutcomeTag.Ok);
      if (outcome._tag === HttpOutcomeTag.Ok) {
        expect(outcome.value.state.settings).toStrictEqual(expected);
      }
    });

    it('reads a Settings change without dayPlan as null and keeps a Day plan', async () => {
      const result = api.changes(12);

      http.expectOne('/v1/changes?after=12').flush({
        seq: 14,
        entries: [
          { entity: 'settings', op: 'put', seq: 13, after: olderSettings },
          { entity: 'settings', op: 'put', seq: 14, after: planned },
        ],
      } as object | null);

      expect(await result).toEqual({
        _tag: HttpOutcomeTag.Ok,
        value: {
          seq: 14,
          entries: [
            { entity: 'settings', op: 'put', seq: 13, after: settings },
            { entity: 'settings', op: 'put', seq: 14, after: planned },
          ],
        },
      });
    });
  });

  describe('runCommand', () => {
    it('posts the command with the idempotency key merged into the body', async () => {
      const result = api.runCommand(capture, 'key-1');

      const req = http.expectOne({ method: 'POST', url: '/v1/commands' });
      expect(req.request.body).toEqual({ ...capture, idempotencyKey: 'key-1' });
      req.flush({ _tag: 'Applied', seq: 7 } as object | null);

      await result;
    });

    it('maps 200 Applied', async () => {
      const result = api.runCommand(capture, 'key-1');

      http.expectOne('/v1/commands').flush({ _tag: 'Applied', seq: 7 } as object | null);

      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 7 });
    });

    it('maps 200 NotApplicable to the domain reason', async () => {
      const result = api.runCommand(capture, 'key-1');

      http.expectOne('/v1/commands').flush({
        _tag: 'NotApplicable',
        reason: 'expectation_failed',
        reviewItemId: 'r9',
      } as object | null);

      expect(await result).toEqual({
        _tag: CommandOutcomeTag.NotApplicable,
        reason: NotApplicableReason.ExpectationFailed,
        reviewItemId: 'r9',
      });
    });

    it('maps 422 CommandRejected to the domain reason', async () => {
      const result = api.runCommand(capture, 'key-1');

      http
        .expectOne('/v1/commands')
        .flush({ _tag: 'CommandRejected', reason: 'invalid_title' } as object | null, {
          status: 422,
          statusText: 'Unprocessable Entity',
        });

      expect(await result).toEqual({
        _tag: CommandOutcomeTag.Rejected,
        reason: RejectedReason.InvalidTitle,
      });
    });

    it('maps 409 IdempotencyKeyReused to KeyReused', async () => {
      const result = api.runCommand(capture, 'key-1');

      http.expectOne('/v1/commands').flush({ _tag: 'IdempotencyKeyReused' } as object | null, {
        status: 409,
        statusText: 'Conflict',
      });

      expect(await result).toEqual({ _tag: CommandOutcomeTag.KeyReused });
    });

    it('maps 401 Unauthorized to SignedOut', async () => {
      const result = api.runCommand(capture, 'key-1');

      http.expectOne('/v1/commands').flush({ _tag: 'Unauthorized' } as object | null, {
        status: 401,
        statusText: 'Unauthorized',
      });

      expect(await result).toEqual({ _tag: CommandOutcomeTag.SignedOut });
    });

    it('maps a network failure to Failed with status 0', async () => {
      const result = api.runCommand(capture, 'key-1');

      http.expectOne('/v1/commands').error(new ProgressEvent('error'), { status: 0 });

      expect(await result).toEqual({ _tag: CommandOutcomeTag.Failed, status: 0 });
    });

    it.each([400, 403, 404, 413, 429, 500, 503])(
      'maps a body-less %i to Failed with that status',
      async (status) => {
        const result = api.runCommand(capture, 'key-1');

        http.expectOne('/v1/commands').flush(null, { status, statusText: 'Error' });

        expect(await result).toEqual({ _tag: CommandOutcomeTag.Failed, status });
      },
    );

    it.each([
      [422, { _tag: 'SomethingElse' }],
      [422, null],
      [409, { _tag: 'SomethingElse' }],
      [409, null],
      [401, { _tag: 'SomethingElse' }],
      [401, null],
    ])('maps a %i with body %j and no known tag to Failed', async (status, body) => {
      const result = api.runCommand(capture, 'key-1');

      http.expectOne('/v1/commands').flush(body as object | null, { status, statusText: 'Error' });

      expect(await result).toEqual({ _tag: CommandOutcomeTag.Failed, status });
    });

    it('marks the request KEEPALIVE when asked for keepalive, keeping the key in the body', async () => {
      const result = api.runCommand(capture, 'k', { keepalive: true });

      const req = http.expectOne({ method: 'POST', url: '/v1/commands' });
      expect(req.request.context.get(KEEPALIVE)).toBe(true);
      expect(req.request.body).toEqual({ ...capture, idempotencyKey: 'k' });
      req.flush({ _tag: 'Applied', seq: 7 } as object | null);

      expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 7 });
    });

    it.each([
      ['no options', undefined],
      ['keepalive false', { keepalive: false }],
      ['empty options', {}],
    ])('does not mark the request KEEPALIVE with %s', async (_name, options) => {
      const result = api.runCommand(capture, 'k', options);

      const req = http.expectOne({ method: 'POST', url: '/v1/commands' });
      expect(req.request.context.get(KEEPALIVE)).toBe(false);
      expect(req.request.body).toEqual({ ...capture, idempotencyKey: 'k' });
      req.flush({ _tag: 'Applied', seq: 7 } as object | null);

      await result;
    });

    it('still maps outcomes of a keepalive send and never rejects', async () => {
      const result = api.runCommand(capture, 'k', { keepalive: true });

      http.expectOne('/v1/commands').error(new ProgressEvent('error'), { status: 0 });

      expect(await result).toEqual({ _tag: CommandOutcomeTag.Failed, status: 0 });
    });

    it('never rejects', async () => {
      const result = api.runCommand(capture, 'key-1');

      http.expectOne('/v1/commands').error(new ProgressEvent('error'), { status: 0 });

      await expect(result).resolves.toBeDefined();
    });
  });

  it('keeps no state between calls', async () => {
    const first = api.snapshot();
    http.expectOne('/v1/snapshot').flush(null, { status: 503, statusText: 'Unavailable' });
    await first;

    const second = api.snapshot();
    http.expectOne('/v1/snapshot').flush({
      seq: 1,
      tasks: [],
      blockers: [],
      areas: [],
      reviewItems: [],
      settings,
    } as object | null);

    expect((await second)._tag).toBe(HttpOutcomeTag.Ok);
  });
});

describe('DataApi with a root URL', () => {
  let api: DataApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideApiConfiguration('https://api.example.test'),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    api = TestBed.inject(DataApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  it('snapshot gets the URL under the configured root', async () => {
    const result = api.snapshot();

    http.expectOne({ method: 'GET', url: 'https://api.example.test/v1/snapshot' }).flush({
      seq: 1,
      tasks: [],
      blockers: [],
      areas: [],
      reviewItems: [],
      settings,
    } as object | null);

    expect((await result)._tag).toBe(HttpOutcomeTag.Ok);
  });

  it('runCommand posts under the configured root', async () => {
    const result = api.runCommand(capture, 'k1');

    http
      .expectOne({ method: 'POST', url: 'https://api.example.test/v1/commands' })
      .flush({ _tag: 'Applied', seq: 7 } as object | null);

    expect(await result).toEqual({ _tag: CommandOutcomeTag.Applied, seq: 7 });
  });
});
