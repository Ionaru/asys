// SPDX-License-Identifier: EUPL-1.2
/*
 * A PWA from before rules 0.9.0 stays in use after a deploy until someone taps Reload. It sends
 * `important` in Triage and edit Commands, and needs `important` on every Task it reads. This file
 * can be deleted once no such PWA is left: see Later work in docs/known-limits.md.
 */
import type { ChangesSchema, SnapshotSchema } from '@asys/contract';
import { ChangeEntity, ChangeOp, CommandTag, type Importance } from '@asys/domain';
import { importanceOf, importantOf } from '../db/importance-columns';

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const upgradeFields = (fields: unknown): unknown => {
  if (!isRecord(fields) || Object.hasOwn(fields, 'importance')) return fields;

  const { important, ...rest } = fields;

  if (typeof important !== 'boolean' && important !== null) return fields;

  return { ...rest, importance: importanceOf(important, null) };
};

/** An old Command body in today's shape. Any other body comes back as it is, to be decoded. */
export const upgradeCommandBody = (body: unknown): unknown => {
  if (!isRecord(body)) return body;
  if (body['_tag'] === CommandTag.TriageTask) return upgradeFields(body);
  if (body['_tag'] === CommandTag.EditTask) {
    const patch = upgradeFields(body['patch']);

    return patch === body['patch'] ? body : { ...body, patch };
  }

  return body;
};

const withImportant = <Task extends { readonly importance: Importance | null }>(task: Task) => ({
  ...task,
  important: importantOf(task.importance),
});

export const snapshotWithImportant = (snapshot: typeof SnapshotSchema.Encoded) => ({
  ...snapshot,
  tasks: snapshot.tasks.map(withImportant),
});

export const changesWithImportant = (changes: typeof ChangesSchema.Encoded) => ({
  ...changes,
  entries: changes.entries.map((entry) =>
    entry.entity === ChangeEntity.Task && entry.op === ChangeOp.Put
      ? { ...entry, after: withImportant(entry.after) }
      : entry,
  ),
});
