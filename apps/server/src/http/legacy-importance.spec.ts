// SPDX-License-Identifier: EUPL-1.2
import type { ChangesSchema, SnapshotSchema } from '@asys/contract';
import { ChangeEntity, ChangeOp, Importance, TaskKind, TaskStatus } from '@asys/domain';
import { describe, expect, it } from 'vitest';
import {
  changesWithImportant,
  snapshotWithImportant,
  upgradeCommandBody,
} from './legacy-importance';

type EncodedSnapshot = typeof SnapshotSchema.Encoded;

type EncodedChanges = typeof ChangesSchema.Encoded;

type EncodedTask = EncodedSnapshot['tasks'][number];

const triage = (fields: Record<string, unknown>) => ({
  _tag: 'TriageTask',
  idempotencyKey: 'key',
  taskId: 'task',
  estimateMinutes: 15,
  ...fields,
});

const edit = (patch: Record<string, unknown>) => ({
  _tag: 'EditTask',
  idempotencyKey: 'key',
  taskId: 'task',
  patch,
});

const upgrades = [
  [true, Importance.Normal],
  [false, Importance.Low],
  [null, null],
] as const;

describe('upgradeCommandBody', () => {
  it.each(upgrades)('turns important %s of a TriageTask into %s', (important, importance) => {
    const body = triage({ important });

    expect(upgradeCommandBody(body)).toStrictEqual(triage({ importance }));
    expect(body).toStrictEqual(triage({ important }));
  });

  it.each(upgrades)('turns important %s of an EditTask patch into %s', (important, importance) => {
    const body = edit({ title: 'New title', important });

    expect(upgradeCommandBody(body)).toStrictEqual(edit({ title: 'New title', importance }));
    expect(body).toStrictEqual(edit({ title: 'New title', important }));
  });

  it.each([
    ['a TriageTask with both keys', triage({ importance: Importance.High, important: false })],
    ['an EditTask patch with both keys', edit({ importance: Importance.High, important: false })],
    ['a TriageTask with neither key', triage({})],
    ['an EditTask patch with neither key', edit({ title: 'New title' })],
    ['a TriageTask with a text for important', triage({ important: 'yes' })],
    ['another Command', { _tag: 'CaptureTask', important: true }],
    ['an unknown Command', { _tag: 'Nope', important: true }],
    ['an empty object', {}],
    ['an EditTask without a patch', { _tag: 'EditTask' }],
    ['an EditTask with a null patch', { _tag: 'EditTask', patch: null }],
    ['null', null],
    ['undefined', undefined],
    ['a text', 'important'],
    ['a number', 1],
    ['an array', [{ _tag: 'TriageTask', important: true }]],
  ])('leaves %s unchanged', (_name, body) => {
    const before = structuredClone(body);

    expect(upgradeCommandBody(body)).toStrictEqual(before);
  });
});

const task = (id: string, importance: Importance | null): EncodedTask => ({
  id,
  kind: TaskKind.Task,
  status: TaskStatus.Open,
  title: 'Buy milk',
  notes: '',
  captureText: 'buy milk',
  areaId: null,
  availableFrom: null,
  due: null,
  estimateMinutes: null,
  importance,
  voice: null,
  privacy: null,
  dueMoveCount: 0,
  version: 1,
  createdAt: 0,
  closedAt: null,
});

const levels = [
  [Importance.High, true],
  [Importance.Normal, true],
  [Importance.Low, false],
  [null, null],
] as const;

const tasks = levels.map(([importance], index) => task(`task-${index}`, importance));

const withImportant = levels.map(([importance, important], index) => ({
  ...task(`task-${index}`, importance),
  important,
}));

const link = { id: 'link', taskId: 'task-0', blockerId: 'task-1' };

const settings = { timeZone: 'Europe/Amsterdam', urgencyWindowDays: 2, dayPlan: null };

const area = {
  id: 'area',
  name: 'Work',
  activeHours: { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] },
  defaultPrivacy: null,
  palette: null,
  version: 1,
};

const reviewItem = {
  id: 'item',
  kind: 'kind',
  subjects: [{ type: 'task', id: 'task-0' }],
  payload: {},
  dedupeKey: null,
  createdAt: 0,
  resolvedAt: null,
};

describe('snapshotWithImportant', () => {
  it('adds important to every Task and changes nothing else', () => {
    const snapshot: EncodedSnapshot = {
      seq: 4,
      tasks,
      blockers: [link],
      areas: [area],
      reviewItems: [reviewItem],
      settings,
    };

    expect(snapshotWithImportant(snapshot)).toStrictEqual({
      seq: 4,
      tasks: withImportant,
      blockers: [link],
      areas: [area],
      reviewItems: [reviewItem],
      settings,
    });
  });
});

describe('changesWithImportant', () => {
  it('adds important to the after of every Task put and to nothing else', () => {
    const others: EncodedChanges['entries'] = [
      { seq: 5, entity: ChangeEntity.Blocker, op: ChangeOp.Put, id: 'link', after: link },
      { seq: 6, entity: ChangeEntity.Blocker, op: ChangeOp.Remove, id: 'link' },
      { seq: 7, entity: ChangeEntity.Area, op: ChangeOp.Put, id: 'area', after: area },
      { seq: 8, entity: ChangeEntity.ReviewItem, op: ChangeOp.Put, id: 'item', after: reviewItem },
      { seq: 9, entity: ChangeEntity.Settings, op: ChangeOp.Put, after: settings },
    ];
    const puts = tasks.map((after, index) => ({
      seq: index + 1,
      entity: ChangeEntity.Task as const,
      op: ChangeOp.Put as const,
      id: after.id,
      after,
    }));

    expect(changesWithImportant({ seq: 9, entries: [...puts, ...others] })).toStrictEqual({
      seq: 9,
      entries: [...puts.map((put, index) => ({ ...put, after: withImportant[index] })), ...others],
    });
  });
});
