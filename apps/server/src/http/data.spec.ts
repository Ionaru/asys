// SPDX-License-Identifier: EUPL-1.2
import { randomUUID } from 'node:crypto';
import { API_VERSION } from '@asys/contract';
import {
  ChangeEntity,
  Importance,
  RULES_VERSION,
  TaskStatus,
  toLocalDateTime,
  TransitionResultTag,
} from '@asys/domain';
import { assert, layer } from '@effect/vitest';
import { Effect } from 'effect';
import { appDatabase } from '../db/database';
import { type Http, makeHttp, signUpOverHttp, toReply } from '../test/http';

// These tests run against the real database (docker compose) through the web handler, on the
// real clock. Tests never print the session cookie.

const TIMEOUT = 30_000;

const capture = (overrides: Record<string, unknown> = {}) => ({
  _tag: 'CaptureTask',
  idempotencyKey: randomUUID(),
  taskId: randomUUID(),
  title: 'Buy milk',
  captureText: 'buy milk',
  ...overrides,
});

const triage = (taskId: string, fields: Record<string, unknown>) => ({
  _tag: 'TriageTask',
  idempotencyKey: randomUUID(),
  taskId,
  estimateMinutes: 15,
  ...fields,
});

const edit = (taskId: string, patch: Record<string, unknown>) => ({
  _tag: 'EditTask',
  idempotencyKey: randomUUID(),
  taskId,
  patch,
});

interface TaskBody {
  readonly id: string;
  readonly title: string;
  readonly importance?: Importance | null;
  readonly important?: boolean | null;
}

interface SnapshotBody {
  readonly tasks: ReadonlyArray<TaskBody>;
  readonly blockers: ReadonlyArray<object>;
  readonly areas: ReadonlyArray<{ readonly activeHours: unknown }>;
  readonly reviewItems: ReadonlyArray<object>;
  readonly settings: object;
}

interface EntryBody {
  readonly entity: ChangeEntity;
  readonly id?: string;
  readonly after?: object;
}

const signedUp = Effect.gen(function* () {
  const http = yield* makeHttp();
  const { cookie } = yield* signUpOverHttp(http);

  return { http, cookie };
});

const command = (http: Http, cookie: string, body: unknown) =>
  Effect.gen(function* () {
    const reply = yield* http.send('/v1/commands', { cookie, body });
    assert.strictEqual(reply.status, 200);
    assert.strictEqual(
      (reply.json as { _tag?: string } | undefined)?._tag,
      TransitionResultTag.Applied,
    );

    return reply;
  });

const captured = (http: Http, cookie: string) =>
  Effect.gen(function* () {
    const taskId = randomUUID();
    yield* command(http, cookie, capture({ taskId }));

    return taskId;
  });

const snapshotOf = (http: Http, cookie: string) =>
  Effect.gen(function* () {
    const reply = yield* http.send('/v1/snapshot', { cookie });
    assert.strictEqual(reply.status, 200);

    return reply.json as SnapshotBody;
  });

const taskOf = (http: Http, cookie: string, taskId: string) =>
  Effect.gen(function* () {
    const snapshot = yield* snapshotOf(http, cookie);
    const task = snapshot.tasks.find((candidate) => candidate.id === taskId);
    assert.isDefined(task);

    return task as TaskBody;
  });

const assertLevel = (
  task: TaskBody,
  importance: Importance | null,
  important: boolean | null,
): void => {
  assert.strictEqual(task.importance, importance);
  assert.strictEqual(task.important, important);
};

// Sends the body as written, so that it can be empty or not JSON.
const sendRaw = (http: Http, cookie: string, body: string) =>
  Effect.gen(function* () {
    const response = yield* http.fetch('/v1/commands', {
      method: 'POST',
      headers: { cookie },
      body,
    });

    return yield* Effect.promise(() => toReply(response));
  });

layer(appDatabase(), { excludeTestServices: true })('data endpoints', (it) => {
  it.effect(
    'refuses a command from a foreign origin, without an origin and with a trailing slash',
    () =>
      Effect.gen(function* () {
        const http = yield* makeHttp();
        const { cookie } = yield* signUpOverHttp(http);

        for (const origin of ['https://evil.example', null, 'http://localhost:4200/']) {
          const reply = yield* http.send('/v1/commands', { cookie, body: capture(), origin });
          assert.strictEqual(reply.status, 403);
          assert.strictEqual(reply.text, '');
        }

        const changes = yield* http.send('/v1/changes?after=0', { cookie });
        assert.strictEqual(changes.status, 200);
        assert.deepStrictEqual(changes.json, { seq: 0, entries: [] });
      }),
    TIMEOUT,
  );

  it.effect(
    'answers 401 Unauthorized for a snapshot without cookie and origin',
    () =>
      Effect.gen(function* () {
        const http = yield* makeHttp();

        const reply = yield* http.send('/v1/snapshot', { origin: null });

        assert.strictEqual(reply.status, 401);
        assert.deepStrictEqual(reply.json, { _tag: 'Unauthorized' });
      }),
    TIMEOUT,
  );

  it.effect(
    'serves a fresh snapshot with seq 0, two areas and no tasks',
    () =>
      Effect.gen(function* () {
        const http = yield* makeHttp();
        const { cookie } = yield* signUpOverHttp(http);

        const reply = yield* http.send('/v1/snapshot', { cookie });
        const body = reply.json as {
          seq: number;
          areas: ReadonlyArray<unknown>;
          tasks: ReadonlyArray<unknown>;
        };

        assert.strictEqual(reply.status, 200);
        assert.strictEqual(body.seq, 0);
        assert.strictEqual(body.areas.length, 2);
        assert.strictEqual(body.tasks.length, 0);
      }),
    TIMEOUT,
  );

  it.effect(
    'applies a command once, replays it identically and rejects a reused key',
    () =>
      Effect.gen(function* () {
        const http = yield* makeHttp();
        const { cookie } = yield* signUpOverHttp(http);
        const command = capture();

        const first = yield* http.send('/v1/commands', { cookie, body: command });
        assert.strictEqual(first.status, 200);
        assert.deepStrictEqual(first.json, { _tag: 'Applied', seq: 1 });

        const again = yield* http.send('/v1/commands', { cookie, body: command });
        assert.strictEqual(again.status, 200);
        assert.strictEqual(again.text, first.text);

        const reused = yield* http.send('/v1/commands', {
          cookie,
          body: { ...command, title: 'Something else' },
        });
        assert.strictEqual(reused.status, 409);
        assert.deepStrictEqual(reused.json, { _tag: 'IdempotencyKeyReused' });
      }),
    TIMEOUT,
  );

  it.effect(
    'rejects a fractional estimate with 422 CommandRejected',
    () =>
      Effect.gen(function* () {
        const http = yield* makeHttp();
        const { cookie } = yield* signUpOverHttp(http);
        const taskId = randomUUID();
        yield* http.send('/v1/commands', { cookie, body: capture({ taskId }) });

        const reply = yield* http.send('/v1/commands', {
          cookie,
          body: {
            _tag: 'TriageTask',
            idempotencyKey: randomUUID(),
            taskId,
            importance: Importance.Normal,
            estimateMinutes: 2.5,
          },
        });

        assert.strictEqual(reply.status, 422);
        assert.strictEqual((reply.json as { _tag?: string } | undefined)?._tag, 'CommandRejected');
      }),
    TIMEOUT,
  );

  it.effect(
    'answers 400 for a body that is not a command',
    () =>
      Effect.gen(function* () {
        const http = yield* makeHttp();
        const { cookie } = yield* signUpOverHttp(http);

        const empty = yield* http.send('/v1/commands', { cookie, body: {} });
        assert.strictEqual(empty.status, 400);
        assert.strictEqual(empty.text, '');

        const unknownTag = yield* http.send('/v1/commands', { cookie, body: { _tag: 'Nope' } });
        assert.strictEqual(unknownTag.status, 400);
        assert.strictEqual(unknownTag.text, '');

        for (const body of ['', 'not json', '{"_tag":']) {
          const reply = yield* sendRaw(http, cookie, body);
          assert.strictEqual(reply.status, 400);
          assert.strictEqual(reply.text, '');
        }
      }),
    TIMEOUT,
  );

  it.effect(
    'applies an old TriageTask with important as Normal or Low',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;

        for (const [important, importance] of [
          [true, Importance.Normal],
          [false, Importance.Low],
        ] as const) {
          const taskId = yield* captured(http, cookie);
          yield* command(http, cookie, triage(taskId, { important }));

          assertLevel(yield* taskOf(http, cookie, taskId), importance, important);
        }
      }),
    TIMEOUT,
  );

  it.effect(
    'applies the important of an old EditTask patch',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const taskId = yield* captured(http, cookie);
        yield* command(http, cookie, triage(taskId, { importance: Importance.High }));

        yield* command(http, cookie, edit(taskId, { important: false }));
        assertLevel(yield* taskOf(http, cookie, taskId), Importance.Low, false);

        yield* command(http, cookie, edit(taskId, { important: true }));
        assertLevel(yield* taskOf(http, cookie, taskId), Importance.Normal, true);

        yield* command(http, cookie, edit(taskId, { important: null }));
        assertLevel(yield* taskOf(http, cookie, taskId), null, null);
      }),
    TIMEOUT,
  );

  it.effect(
    'changes both the title and the Importance of an old EditTask patch',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const taskId = yield* captured(http, cookie);
        yield* command(http, cookie, triage(taskId, { importance: Importance.High }));

        yield* command(http, cookie, edit(taskId, { title: 'Buy oat milk', important: false }));

        const task = yield* taskOf(http, cookie, taskId);
        assert.strictEqual(task.title, 'Buy oat milk');
        assertLevel(task, Importance.Low, false);
      }),
    TIMEOUT,
  );

  it.effect(
    'follows importance when a body has both keys',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const taskId = yield* captured(http, cookie);
        const both = { importance: Importance.High, important: false };

        yield* command(http, cookie, triage(taskId, both));
        assertLevel(yield* taskOf(http, cookie, taskId), Importance.High, true);

        yield* command(http, cookie, edit(taskId, { importance: Importance.Low }));
        yield* command(http, cookie, edit(taskId, both));
        assertLevel(yield* taskOf(http, cookie, taskId), Importance.High, true);
      }),
    TIMEOUT,
  );

  it.effect(
    'answers 400 with an empty body for a TriageTask without a usable Importance',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const taskId = yield* captured(http, cookie);

        for (const fields of [{}, { important: 'yes' }]) {
          const reply = yield* http.send('/v1/commands', {
            cookie,
            body: triage(taskId, fields),
          });
          assert.strictEqual(reply.status, 400);
          assert.strictEqual(reply.text, '');
        }

        assertLevel(yield* taskOf(http, cookie, taskId), null, null);
      }),
    TIMEOUT,
  );

  it.effect(
    'serves importance and important on every Task in the snapshot',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const expected = [
          [Importance.High, true],
          [Importance.Normal, true],
          [Importance.Low, false],
          [null, null],
        ] as const;
        const taskIds: Array<string> = [];
        for (const [importance] of expected) {
          const taskId = yield* captured(http, cookie);
          taskIds.push(taskId);
          if (importance !== null) {
            yield* command(http, cookie, triage(taskId, { importance }));
          }
        }

        const { tasks } = yield* snapshotOf(http, cookie);

        assert.strictEqual(tasks.length, expected.length);
        for (const [index, [importance, important]] of expected.entries()) {
          const task = tasks.find((candidate) => candidate.id === taskIds[index]);
          assert.isDefined(task);
          assert.include(task, { importance, important });
        }
      }),
    TIMEOUT,
  );

  it.effect(
    'serves important on every Task put in the changes and on no other entry',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const first = yield* captured(http, cookie);
        const second = yield* captured(http, cookie);
        for (const importance of [Importance.High, Importance.Normal, Importance.Low]) {
          yield* command(
            http,
            cookie,
            importance === Importance.High
              ? triage(first, { importance })
              : edit(first, { importance }),
          );
        }
        const linkId = randomUUID();
        yield* command(http, cookie, {
          _tag: 'AddBlocker',
          idempotencyKey: randomUUID(),
          linkId,
          taskId: first,
          blockerId: second,
        });
        yield* command(http, cookie, {
          _tag: 'RemoveBlocker',
          idempotencyKey: randomUUID(),
          linkId,
        });
        const { areas } = yield* snapshotOf(http, cookie);
        yield* command(http, cookie, {
          _tag: 'CreateArea',
          idempotencyKey: randomUUID(),
          areaId: randomUUID(),
          name: 'Garden',
          activeHours: areas[0].activeHours,
          defaultPrivacy: null,
        });
        yield* command(http, cookie, {
          _tag: 'SetUrgencyWindow',
          idempotencyKey: randomUUID(),
          days: 3,
        });
        yield* command(http, cookie, {
          _tag: 'CompleteTask',
          idempotencyKey: randomUUID(),
          taskId: second,
        });
        const dropped = yield* http.send('/v1/commands', {
          cookie,
          body: {
            _tag: 'DropTask',
            idempotencyKey: randomUUID(),
            taskId: second,
            expect: { status: TaskStatus.Open },
          },
        });
        assert.strictEqual(
          (dropped.json as { _tag?: string } | undefined)?._tag,
          TransitionResultTag.NotApplicable,
        );

        const reply = yield* http.send('/v1/changes?after=0', { cookie });
        assert.strictEqual(reply.status, 200);
        const { entries } = reply.json as { entries: ReadonlyArray<EntryBody> };

        const taskPuts = entries.filter((entry) => entry.entity === ChangeEntity.Task);
        const levelsOf = (taskId: string) =>
          taskPuts
            .filter((entry) => entry.id === taskId)
            .map((entry) => {
              const { importance, important } = entry.after as TaskBody;

              return [importance, important];
            });
        assert.deepStrictEqual(levelsOf(first), [
          [null, null],
          [Importance.High, true],
          [Importance.Normal, true],
          [Importance.Low, false],
        ]);
        assert.deepStrictEqual(levelsOf(second), [
          [null, null],
          [null, null],
        ]);

        const others = entries.filter((entry) => entry.entity !== ChangeEntity.Task);
        for (const entity of [
          ChangeEntity.Blocker,
          ChangeEntity.Area,
          ChangeEntity.Settings,
          ChangeEntity.ReviewItem,
        ]) {
          assert.isTrue(others.some((entry) => entry.entity === entity));
        }
        for (const entry of others) {
          assert.notProperty(entry, 'important');
          if (entry.after !== undefined) assert.notProperty(entry.after, 'important');
        }

        const snapshot = yield* snapshotOf(http, cookie);
        for (const item of [...snapshot.areas, ...snapshot.reviewItems, snapshot.settings]) {
          assert.notProperty(item, 'important');
        }
      }),
    TIMEOUT,
  );

  it.effect(
    'applies an old TriageTask sent twice once, also as the same body in the new form',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const taskId = yield* captured(http, cookie);
        const old = triage(taskId, { important: true });

        const first = yield* command(http, cookie, old);
        const again = yield* command(http, cookie, old);
        assert.strictEqual(again.text, first.text);

        // The key is compared on what was applied, so the reloaded PWA may replay it.
        const reloaded = yield* command(
          http,
          cookie,
          triage(taskId, {
            idempotencyKey: old.idempotencyKey,
            importance: Importance.Normal,
          }),
        );
        assert.strictEqual(reloaded.text, first.text);

        const changes = yield* http.send('/v1/changes?after=0', { cookie });
        assert.strictEqual((changes.json as { seq: number }).seq, 2);
      }),
    TIMEOUT,
  );

  it.effect(
    'stores a Review item for an old EditTask without important',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const taskId = yield* captured(http, cookie);

        const reply = yield* http.send('/v1/commands', {
          cookie,
          body: { ...edit(taskId, { important: true }), expect: { version: 99 } },
        });
        assert.strictEqual(reply.status, 200);
        assert.strictEqual(
          (reply.json as { _tag?: string } | undefined)?._tag,
          TransitionResultTag.NotApplicable,
        );

        const { reviewItems } = yield* snapshotOf(http, cookie);
        const stored = JSON.stringify(reviewItems);
        assert.strictEqual(reviewItems.length, 1);
        assert.include(stored, '"importance":"normal"');
        assert.notInclude(stored, '"important"');
      }),
    TIMEOUT,
  );

  it.effect(
    'stores a new TriageTask without important as sent',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const taskId = yield* captured(http, cookie);

        yield* command(http, cookie, triage(taskId, { importance: Importance.High }));

        assertLevel(yield* taskOf(http, cookie, taskId), Importance.High, true);
      }),
    TIMEOUT,
  );

  it.effect(
    'rejects an old TriageTask with a fractional estimate with 422 CommandRejected',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const taskId = yield* captured(http, cookie);

        const reply = yield* http.send('/v1/commands', {
          cookie,
          body: triage(taskId, { important: true, estimateMinutes: 2.5 }),
        });

        assert.strictEqual(reply.status, 422);
        assert.strictEqual((reply.json as { _tag?: string } | undefined)?._tag, 'CommandRejected');
      }),
    TIMEOUT,
  );

  it.effect(
    'lists changes after a sequence number and handles bad and expired cursors',
    () =>
      Effect.gen(function* () {
        const http = yield* makeHttp();
        const { cookie } = yield* signUpOverHttp(http);
        yield* http.send('/v1/commands', { cookie, body: capture() });

        const all = yield* http.send('/v1/changes?after=0', { cookie });
        const body = all.json as { seq: number; entries: ReadonlyArray<unknown> };
        assert.strictEqual(all.status, 200);
        assert.strictEqual(body.seq, 1);
        assert.strictEqual(body.entries.length, 1);

        const malformed = yield* http.send('/v1/changes?after=abc', { cookie });
        assert.strictEqual(malformed.status, 400);

        const expired = yield* http.send('/v1/changes?after=99', { cookie });
        assert.strictEqual(expired.status, 410);
        assert.deepStrictEqual(expired.json, { _tag: 'ChangesExpired', after: 99 });
      }),
    TIMEOUT,
  );

  it.effect(
    'stores a Day plan that the snapshot and the changes hold, without the Task of another owner',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const other = yield* signedUp;
        const foreign = yield* captured(other.http, other.cookie);
        const taskId = yield* captured(http, cookie);
        // The owner signed up in Europe/Amsterdam, and the server runs on the real clock.
        const date = toLocalDateTime(Date.now(), 'Europe/Amsterdam').date;

        yield* command(http, cookie, {
          _tag: 'SetDayPlan',
          idempotencyKey: randomUUID(),
          date,
          minutes: 60,
          taskIds: [foreign, taskId],
        });

        const dayPlan = { date, minutes: 60, items: [{ taskId, loggedMinutes: 0 }] };
        const snapshot = yield* snapshotOf(http, cookie);
        assert.deepStrictEqual(snapshot.settings, {
          timeZone: 'Europe/Amsterdam',
          urgencyWindowDays: 2,
          dayPlan,
        });
        const reply = yield* http.send('/v1/changes?after=1', { cookie });
        assert.strictEqual(reply.status, 200);
        const { entries } = reply.json as { entries: ReadonlyArray<unknown> };
        assert.deepStrictEqual(entries, [
          {
            seq: 2,
            entity: ChangeEntity.Settings,
            op: 'put',
            after: { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan },
          },
        ]);
      }),
    TIMEOUT,
  );

  it.effect(
    'answers 422 invalid_day_plan for 0 minutes and 400 for a malformed date',
    () =>
      Effect.gen(function* () {
        const { http, cookie } = yield* signedUp;
        const setDayPlan = (date: string, minutes: number) => ({
          _tag: 'SetDayPlan',
          idempotencyKey: randomUUID(),
          date,
          minutes,
          taskIds: [],
        });
        const today = toLocalDateTime(Date.now(), 'Europe/Amsterdam').date;

        const noTime = yield* http.send('/v1/commands', { cookie, body: setDayPlan(today, 0) });
        assert.strictEqual(noTime.status, 422);
        assert.deepStrictEqual(noTime.json, {
          _tag: 'CommandRejected',
          reason: 'invalid_day_plan',
        });

        const malformed = yield* http.send('/v1/commands', {
          cookie,
          body: setDayPlan('2026-02-30', 60),
        });
        assert.strictEqual(malformed.status, 400);
      }),
    TIMEOUT,
  );

  it.effect(
    'serves the meta document with the rules version and the settings',
    () =>
      Effect.gen(function* () {
        const http = yield* makeHttp();
        const { cookie } = yield* signUpOverHttp(http);

        const reply = yield* http.send('/v1/meta', { cookie });

        assert.strictEqual(reply.status, 200);
        assert.deepStrictEqual(reply.json, {
          rulesVersion: RULES_VERSION,
          apiVersion: API_VERSION,
          settings: { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan: null },
        });
        assert.strictEqual(API_VERSION, 1);
      }),
    TIMEOUT,
  );
});
