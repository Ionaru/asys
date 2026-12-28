// SPDX-License-Identifier: MPL-2.0

import { Schema } from 'effect';
import {
  CommandTag,
  Importance,
  Palette,
  Privacy,
  TaskStatus,
  WORK_ACTIVE_HOURS,
} from '@asys/domain';
import { describe, expect, it } from 'vitest';
import { CommandSchema, commandMeta, toDomainCommand, type CommandRequest } from './commands';

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const json = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

const key = uuid(100);

const requests: readonly CommandRequest[] = [
  {
    _tag: CommandTag.CaptureTask,
    idempotencyKey: key,
    taskId: uuid(1),
    title: 'Title',
    captureText: 'capture',
    areaId: null,
  },
  {
    _tag: CommandTag.TriageTask,
    idempotencyKey: key,
    taskId: uuid(1),
    importance: Importance.Normal,
    estimateMinutes: 30,
    areaId: uuid(2),
    expect: { status: TaskStatus.Open, version: 1 },
  },
  {
    _tag: CommandTag.EditTask,
    idempotencyKey: key,
    taskId: uuid(1),
    patch: {
      title: 'New',
      notes: 'n',
      areaId: null,
      availableFrom: { date: '2026-12-14' },
      due: { date: '2026-12-15', time: '10:00' },
      estimateMinutes: null,
      importance: Importance.Low,
    },
    expect: { version: 3 },
  },
  {
    _tag: CommandTag.LogProgress,
    idempotencyKey: key,
    taskId: uuid(1),
    remainingMinutes: 10,
    expect: { status: TaskStatus.Open },
  },
  { _tag: CommandTag.CompleteTask, idempotencyKey: key, taskId: uuid(1), expect: { version: 1 } },
  { _tag: CommandTag.DropTask, idempotencyKey: key, taskId: uuid(1) },
  {
    _tag: CommandTag.AddBlocker,
    idempotencyKey: key,
    linkId: uuid(3),
    taskId: uuid(1),
    blockerId: uuid(4),
  },
  { _tag: CommandTag.RemoveBlocker, idempotencyKey: key, linkId: uuid(3) },
  {
    _tag: CommandTag.CreateArea,
    idempotencyKey: key,
    areaId: uuid(2),
    name: 'Work',
    activeHours: WORK_ACTIVE_HOURS,
    defaultPrivacy: Privacy.Private,
    palette: Palette.Moss,
  },
  {
    _tag: CommandTag.UpdateArea,
    idempotencyKey: key,
    areaId: uuid(2),
    patch: { name: 'Renamed', activeHours: WORK_ACTIVE_HOURS, defaultPrivacy: null, palette: null },
    expect: { version: 2 },
  },
  { _tag: CommandTag.SetTimeZone, idempotencyKey: key, timeZone: 'Europe/Amsterdam' },
  { _tag: CommandTag.SetUrgencyWindow, idempotencyKey: key, days: 3 },
  { _tag: CommandTag.ResolveReviewItem, idempotencyKey: key, reviewItemId: uuid(5) },
  {
    _tag: CommandTag.SetDayPlan,
    idempotencyKey: key,
    date: '2026-12-14',
    minutes: 60,
    taskIds: [uuid(1), uuid(4)],
  },
];

const triageEdits = {
  title: 'New title',
  notes: 'Some notes',
  availableFrom: { date: '2026-12-14' },
  due: { date: '2026-12-15', time: '10:00' },
} as const;

const triageWithEdits = { ...requests[1], ...triageEdits } as CommandRequest;

const capture = requests[0];

const complete = requests[4];

describe('CommandSchema', () => {
  const decode = Schema.decodeUnknownSync(CommandSchema);

  it('covers all 14 commands in the fixtures', () => {
    expect(requests.map((r) => r._tag).sort()).toStrictEqual(Object.values(CommandTag).sort());
  });

  it.each(requests.map((r) => [r._tag, r] as const))('decodes %s from JSON', (_tag, request) => {
    expect(decode(json(request))).toStrictEqual(request);
  });

  it('decodes a CaptureTask without the optional areaId', () => {
    const request = {
      _tag: CommandTag.CaptureTask,
      idempotencyKey: key,
      taskId: uuid(1),
      title: 'Title',
      captureText: 'capture',
    };

    expect(decode(json(request))).toStrictEqual(request);
  });

  describe('TriageTask with the edits made while triaging', () => {
    const triage = requests[1] as Extract<CommandRequest, { _tag: CommandTag.TriageTask }>;

    it('decodes a title, notes, Available from and Due', () => {
      const request = { ...triage, ...triageEdits };

      expect(decode(json(request))).toStrictEqual(request);
    });

    it('decodes a null Available from and a null Due', () => {
      const request = { ...triage, availableFrom: null, due: null };

      expect(decode(json(request))).toStrictEqual(request);
    });

    it('decodes a TriageTask without the edits to one with no such keys', () => {
      const decoded = decode(json(triage));

      expect(['title', 'notes', 'availableFrom', 'due'].filter((k) => k in decoded)).toStrictEqual(
        [],
      );
    });

    it.each([
      ['an impossible Available from date', { availableFrom: { date: '2026-02-30' } }],
      ['an impossible Due date', { due: { date: '2026-02-30' } }],
      ['an invalid Due time', { due: { date: '2026-12-15', time: '25:00' } }],
      ['a null title', { title: null }],
      ['a null notes value', { notes: null }],
      ['an explicit undefined title', { title: undefined }],
    ])('rejects %s', (_name, extra) => {
      expect(() => decode({ ...(json(triage) as object), ...extra })).toThrow(Schema.SchemaError);
    });
  });

  it('decodes a fractional estimate so the domain can reject it later', () => {
    const request = { ...requests[1], estimateMinutes: 2.5 };

    expect(decode(json(request))).toStrictEqual(request);
  });

  describe('TriageTask with addToDayPlan', () => {
    const triage = requests[1] as Extract<CommandRequest, { _tag: CommandTag.TriageTask }>;

    it('decodes the date', () => {
      const request = { ...triage, addToDayPlan: '2026-12-14' };

      expect(decode(json(request))).toStrictEqual(request);
    });

    it('decodes a TriageTask without it to one with no such key', () => {
      expect('addToDayPlan' in decode(json(triage))).toBe(false);
    });

    it.each([
      ['an impossible date', '2026-02-30'],
      ['text that is not a date', 'today'],
      ['null', null],
      ['an explicit undefined', undefined],
    ])('rejects %s', (_name, addToDayPlan) => {
      expect(() => decode({ ...(json(triage) as object), addToDayPlan })).toThrow(
        Schema.SchemaError,
      );
    });
  });

  describe('SetDayPlan', () => {
    const setDayPlan = requests[13] as Extract<CommandRequest, { _tag: CommandTag.SetDayPlan }>;

    it('decodes an empty list of Tasks', () => {
      const request = { ...setDayPlan, taskIds: [] };

      expect(decode(json(request))).toStrictEqual(request);
    });

    it.each([0, -1, 2.5, 100_001])(
      'decodes %s minutes so the domain can reject them later',
      (minutes) => {
        const request = { ...setDayPlan, minutes };

        expect(decode(json(request))).toStrictEqual(request);
      },
    );

    it.each([
      ['minutes that are not a number', { minutes: 'sixty' }],
      ['infinite minutes', { minutes: Number.POSITIVE_INFINITY }],
      ['an impossible date', { date: '2026-02-30' }],
      ['text that is not a date', { date: 'today' }],
    ])('rejects %s', (_name, extra) => {
      expect(() => decode({ ...setDayPlan, ...extra })).toThrow(Schema.SchemaError);
    });

    it.each(['date', 'minutes', 'taskIds'])('rejects a command without %s', (field) => {
      const request = Object.fromEntries(
        Object.entries(setDayPlan).filter(([name]) => name !== field),
      );

      expect(() => decode(request)).toThrow(Schema.SchemaError);
    });
  });

  describe('palette', () => {
    const createArea = requests[8] as Extract<CommandRequest, { _tag: CommandTag.CreateArea }>;

    const updateArea = requests[9] as Extract<CommandRequest, { _tag: CommandTag.UpdateArea }>;

    it('decodes a CreateArea without a palette to one with no palette key', () => {
      const { palette: _palette, ...request } = createArea;

      const decoded = decode(json(request));

      expect('palette' in decoded).toBe(false);
      expect(decoded).toStrictEqual(request);
    });

    it('decodes a CreateArea with palette moss to Palette.Moss', () => {
      const decoded = decode(json({ ...createArea, palette: 'moss' }));

      expect(decoded).toMatchObject({ palette: Palette.Moss });
    });

    it('decodes a CreateArea with a null palette', () => {
      expect(decode(json({ ...createArea, palette: null }))).toMatchObject({ palette: null });
    });

    it('rejects a CreateArea with an unknown palette', () => {
      expect(() => decode(json({ ...createArea, palette: 'pink' }))).toThrow(Schema.SchemaError);
    });

    it('decodes an UpdateArea patch with only a palette', () => {
      const request = { ...updateArea, patch: { palette: Palette.Graphite } };

      expect(decode(json(request))).toStrictEqual(request);
    });

    it('decodes an UpdateArea patch with a null palette', () => {
      const request = { ...updateArea, patch: { palette: null } };

      expect(decode(json(request))).toStrictEqual(request);
    });

    it('decodes an UpdateArea patch without a palette to one with no palette key', () => {
      const request = { ...updateArea, patch: { name: 'Home' } };

      const decoded = decode(json(request)) as typeof updateArea;

      expect('palette' in decoded.patch).toBe(false);
      expect(decoded).toStrictEqual(request);
    });

    it('rejects an UpdateArea patch with an unknown palette', () => {
      expect(() => decode(json({ ...updateArea, patch: { palette: 'pink' } }))).toThrow(
        Schema.SchemaError,
      );
    });
  });

  it('rejects a CaptureTask without an idempotency key', () => {
    const { idempotencyKey: _key, ...request } = capture;

    expect(() => decode(json(request))).toThrow(Schema.SchemaError);
  });

  it('rejects an uppercase idempotency key', () => {
    expect(() =>
      decode({ ...capture, idempotencyKey: '00000000-0000-4000-8000-00000000000A' }),
    ).toThrow(Schema.SchemaError);
  });

  it('rejects an uppercase task id', () => {
    expect(() => decode({ ...complete, taskId: '00000000-0000-4000-8000-00000000000A' })).toThrow(
      /\S/,
    );
  });

  it('rejects an unknown tag', () => {
    expect(() => decode({ ...complete, _tag: 'ArchiveTask' })).toThrow(Schema.SchemaError);
  });

  it('rejects an explicit undefined for an optional key', () => {
    expect(() => decode({ ...capture, areaId: undefined })).toThrow(Schema.SchemaError);
  });
});

describe('commandMeta', () => {
  const offline = [
    CommandTag.CaptureTask,
    CommandTag.TriageTask,
    CommandTag.EditTask,
    CommandTag.LogProgress,
    CommandTag.CompleteTask,
    CommandTag.DropTask,
    CommandTag.SetDayPlan,
  ];

  it('has exactly the 14 command tags as keys', () => {
    expect(Object.keys(commandMeta).sort()).toStrictEqual(Object.values(CommandTag).sort());
  });

  it.each(Object.values(CommandTag).map((tag) => [tag, offline.includes(tag)] as const))(
    'marks %s as offline: %s',
    (tag, expected) => {
      expect(commandMeta[tag].offline).toBe(expected);
    },
  );
});

describe('toDomainCommand', () => {
  it.each(requests.map((r) => [r._tag, r] as const))(
    'drops the idempotency key of %s and keeps the rest',
    (_tag, request) => {
      const { idempotencyKey: _key, ...rest } = request;

      const result = toDomainCommand(request);

      expect('idempotencyKey' in result).toBe(false);
      expect(result).toStrictEqual(rest);
    },
  );

  it('does not mutate the request', () => {
    const request = { ...capture };

    toDomainCommand(request);

    expect(request).toStrictEqual(capture);
    expect(request.idempotencyKey).toBe(key);
  });
});

const withField = (request: CommandRequest, path: string, value: unknown): unknown => {
  const copy = json(request) as Record<string, unknown>;
  const keys = path.split('.');
  const last = keys.pop() as string;
  const parent = keys.reduce((node, k) => node[k] as Record<string, unknown>, copy);

  parent[last] = value;

  return copy;
};

const at = (index: number): CommandRequest => requests[index] as CommandRequest;

const uuidFields: readonly (readonly [string, CommandRequest, string])[] = [
  ['CaptureTask.idempotencyKey', at(0), 'idempotencyKey'],
  ['CaptureTask.taskId', at(0), 'taskId'],
  ['CaptureTask.areaId', at(0), 'areaId'],
  ['TriageTask.taskId', at(1), 'taskId'],
  ['TriageTask.areaId', at(1), 'areaId'],
  ['EditTask.taskId', at(2), 'taskId'],
  ['EditTask.patch.areaId', at(2), 'patch.areaId'],
  ['LogProgress.taskId', at(3), 'taskId'],
  ['CompleteTask.taskId', at(4), 'taskId'],
  ['DropTask.taskId', at(5), 'taskId'],
  ['AddBlocker.linkId', at(6), 'linkId'],
  ['AddBlocker.taskId', at(6), 'taskId'],
  ['AddBlocker.blockerId', at(6), 'blockerId'],
  ['RemoveBlocker.linkId', at(7), 'linkId'],
  ['CreateArea.areaId', at(8), 'areaId'],
  ['UpdateArea.areaId', at(9), 'areaId'],
  ['ResolveReviewItem.reviewItemId', at(12), 'reviewItemId'],
  ['SetDayPlan.taskIds.0', at(13), 'taskIds.0'],
  ['SetDayPlan.taskIds.1', at(13), 'taskIds.1'],
];

const textFields: readonly (readonly [string, CommandRequest, string])[] = [
  ['CaptureTask.title', at(0), 'title'],
  ['CaptureTask.captureText', at(0), 'captureText'],
  ['TriageTask.title', triageWithEdits, 'title'],
  ['TriageTask.notes', triageWithEdits, 'notes'],
  ['EditTask.patch.title', at(2), 'patch.title'],
  ['EditTask.patch.notes', at(2), 'patch.notes'],
  ['CreateArea.name', at(8), 'name'],
  ['UpdateArea.patch.name', at(9), 'patch.name'],
  ['SetTimeZone.timeZone', at(10), 'timeZone'],
];

describe('CommandSchema field validation', () => {
  const decode = Schema.decodeUnknownSync(CommandSchema);

  it.each(
    uuidFields.flatMap(([name, request, path]) => [
      [`${name} uppercase`, request, path, '00000000-0000-4000-8000-00000000000A'] as const,
      [`${name} not a UUID`, request, path, 'x'] as const,
    ]),
  )('rejects %s', (_name, request, path, value) => {
    expect(() => decode(withField(request, path, value))).toThrow(Schema.SchemaError);
  });

  it.each(
    textFields.flatMap(([name, request, path]) => [
      [`${name} with NUL`, request, path, 'a\u0000b'] as const,
      [`${name} with a lone surrogate`, request, path, 'a\uD800b'] as const,
    ]),
  )('rejects %s', (_name, request, path, value) => {
    expect(() => decode(withField(request, path, value))).toThrow(Schema.SchemaError);
  });
});
