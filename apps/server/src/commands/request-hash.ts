// SPDX-License-Identifier: EUPL-1.2
import { CommandSchema, type CommandRequest } from '@asys/contract';
import { CommandTag, Importance } from '@asys/domain';
import { Schema } from 'effect';
import { createHash } from 'node:crypto';
import { importantOf } from '../db/importance-columns';

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortKeys(record[key]);
    }
    return sorted;
  }
  return value;
};

/** `JSON.stringify` without whitespace, with every object's keys sorted; array order is kept. */
export const canonicalJson = (value: unknown): string => JSON.stringify(sortKeys(value));

const withImportant = <Fields extends { readonly importance?: Importance | null }>(
  fields: Fields,
) => {
  const { importance, ...rest } = fields;

  // The previous release has no form for High, so there is no older hash to match.
  if (importance === undefined || importance === Importance.High) return fields;

  return { ...rest, important: importantOf(importance) };
};

/**
 * The request as the release before rules 0.9.0 wrote it. A Command that is retried across a deploy
 * or a rollback then keeps the hash of its first attempt, instead of failing as a reused key.
 */
const hashedForm = (request: typeof CommandSchema.Encoded): unknown => {
  switch (request._tag) {
    case CommandTag.TriageTask:
      return withImportant(request);
    case CommandTag.EditTask:
      return { ...request, patch: withImportant(request.patch) };
    default:
      return request;
  }
};

/** The lowercase hex SHA-256 of the request's canonical encoded JSON. */
export const requestHash = (request: CommandRequest): string =>
  createHash('sha256')
    .update(canonicalJson(hashedForm(Schema.encodeSync(CommandSchema)(request))))
    .digest('hex');
