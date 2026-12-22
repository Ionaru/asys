// SPDX-License-Identifier: EUPL-1.2
import {
  API_VERSION,
  Api,
  ChangesExpired,
  ChangesSchema,
  CommandSchema,
  CommandRejected,
  CurrentOwner,
  IdempotencyKeyReused,
  SnapshotSchema,
} from '@asys/contract';
import { RULES_VERSION } from '@asys/domain';
import { Effect, Option, Schema } from 'effect';
import { HttpServerResponse } from 'effect/http';
import { HttpApiBuilder } from 'effect/http-api';
import { changesSince } from '../changes/change-log';
import { readSnapshot } from '../changes/snapshot';
import { runCommand } from '../commands/run-command';
import { Db } from '../db/database';
import { rowToSettings } from '../db/mappers';
import { settings } from '../db/schema';
import { withOwner } from '../db/with-owner';
import {
  changesWithImportant,
  snapshotWithImportant,
  upgradeCommandBody,
} from './legacy-importance';

const readMeta = (ownerId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* withOwner(ownerId, db.select().from(settings)).pipe(Effect.orDie);
    if (rows.length !== 1) {
      return yield* Effect.die(`Expected one settings row, found ${rows.length}`);
    }
    return {
      rulesVersion: RULES_VERSION,
      apiVersion: API_VERSION,
      settings: rowToSettings(rows[0]),
    };
  });

/*
 * These stand in for the decoding and encoding of the framework, so that old PWAs can be served
 * (legacy-importance.ts). A schema error holds what the User wrote, so it is dropped here: a bad
 * body is None, and a failed encoding is a defect with a fixed message.
 */
const decodeCommandBody = (text: string) =>
  Effect.try({
    try: () => upgradeCommandBody(JSON.parse(text)),
    catch: () => undefined,
  }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(CommandSchema)), Effect.option);

const encodeSnapshot = Schema.encodeEffect(Schema.toCodecJson(SnapshotSchema));

const encodeChanges = Schema.encodeEffect(Schema.toCodecJson(ChangesSchema));

/** The `data` group: commands, snapshot, changes and meta of the signed-in Owner. */
export const DataLive = HttpApiBuilder.group(Api, 'data', (handlers) =>
  handlers
    .handleRaw('runCommand', ({ request }) =>
      Effect.gen(function* () {
        const { ownerId } = yield* CurrentOwner;
        const text = yield* request.text.pipe(Effect.orDie);
        const payload = yield* decodeCommandBody(text);
        if (Option.isNone(payload)) {
          return HttpServerResponse.empty({ status: 400 });
        }
        return yield* runCommand(ownerId, payload.value).pipe(
          Effect.catch((error): Effect.Effect<never, CommandRejected | IdempotencyKeyReused> =>
            error instanceof CommandRejected || error instanceof IdempotencyKeyReused
              ? Effect.fail(error)
              : Effect.die(error),
          ),
        );
      }),
    )
    .handle('snapshot', () =>
      Effect.gen(function* () {
        const { ownerId } = yield* CurrentOwner;
        const snapshot = yield* readSnapshot(ownerId).pipe(Effect.orDie);
        const encoded = yield* encodeSnapshot(snapshot).pipe(
          Effect.catch(() => Effect.die('The Snapshot does not fit its schema')),
        );
        return HttpServerResponse.jsonUnsafe(
          snapshotWithImportant(encoded as typeof SnapshotSchema.Encoded),
        );
      }),
    )
    .handle('changes', ({ query }) =>
      Effect.gen(function* () {
        const { ownerId } = yield* CurrentOwner;
        const changes = yield* changesSince(ownerId, query.after).pipe(
          Effect.catch((error): Effect.Effect<never, ChangesExpired> =>
            error instanceof ChangesExpired ? Effect.fail(error) : Effect.die(error),
          ),
        );
        const encoded = yield* encodeChanges(changes).pipe(
          Effect.catch(() => Effect.die('The Changes do not fit their schema')),
        );
        return HttpServerResponse.jsonUnsafe(
          changesWithImportant(encoded as typeof ChangesSchema.Encoded),
        );
      }),
    )
    .handle('meta', () =>
      Effect.gen(function* () {
        const { ownerId } = yield* CurrentOwner;
        return yield* readMeta(ownerId);
      }),
    ),
);
