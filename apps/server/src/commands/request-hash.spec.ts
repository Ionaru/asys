// SPDX-License-Identifier: EUPL-1.2
import { createHash } from 'node:crypto';
import type { CommandRequest } from '@asys/contract';
import { CommandTag, Importance } from '@asys/domain';
import { assert, describe, it } from '@effect/vitest';
import { canonicalJson, requestHash } from './request-hash';

const key = '0a1b2c3d-0000-4000-8000-000000000001';
const taskId = '0a1b2c3d-0000-4000-8000-000000000002';
const otherTaskId = '0a1b2c3d-0000-4000-8000-000000000003';

const complete = (id: string): CommandRequest => ({
  _tag: CommandTag.CompleteTask,
  idempotencyKey: key,
  taskId: id,
});

describe('canonicalJson', () => {
  it('sorts object keys recursively, keeps array order and writes no whitespace', () => {
    assert.strictEqual(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), '{"a":[{"c":3,"d":2}],"b":1}');
  });
});

describe('requestHash', () => {
  it('is the lowercase hex SHA-256 of the canonical encoded request', () => {
    const expected = createHash('sha256')
      .update(`{"_tag":"CompleteTask","idempotencyKey":"${key}","taskId":"${taskId}"}`)
      .digest('hex');

    assert.strictEqual(requestHash(complete(taskId)), expected);
  });

  it('does not depend on the insertion order of the keys', () => {
    const reordered: CommandRequest = {
      taskId,
      idempotencyKey: key,
      _tag: CommandTag.CompleteTask,
    };

    assert.strictEqual(requestHash(reordered), requestHash(complete(taskId)));
  });

  it('differs when only the taskId differs', () => {
    assert.notStrictEqual(requestHash(complete(otherTaskId)), requestHash(complete(taskId)));
  });

  it('differs when only the patch title differs in an EditTask', () => {
    const edit = (title: string): CommandRequest => ({
      _tag: CommandTag.EditTask,
      idempotencyKey: key,
      taskId,
      patch: { title },
    });

    assert.notStrictEqual(requestHash(edit('a')), requestHash(edit('b')));
  });

  it('differs when only the expected version differs in an EditTask', () => {
    const edit = (version: number): CommandRequest => ({
      _tag: CommandTag.EditTask,
      idempotencyKey: key,
      taskId,
      patch: { title: 'a' },
      expect: { version },
    });

    assert.notStrictEqual(requestHash(edit(1)), requestHash(edit(2)));
  });

  describe('of a TriageTask and addToDayPlan', () => {
    const triage: CommandRequest = {
      _tag: CommandTag.TriageTask,
      idempotencyKey: key,
      taskId,
      importance: Importance.Normal,
      estimateMinutes: 15,
    };

    it('keeps the hash it had before for a TriageTask without it', () => {
      // SHA-256 of {"_tag":"TriageTask","estimateMinutes":15,"idempotencyKey":"0a1b...0001",
      // "important":true,"taskId":"0a1b...0002"}, the canonical JSON of this request.
      assert.strictEqual(
        requestHash(triage),
        'beb70e1f6c54fc11e61aadea701ef3a541c9e92454b28ba7c3f3a39d39e672a4',
      );
    });

    it('differs when the TriageTask has it', () => {
      assert.notStrictEqual(
        requestHash({ ...triage, addToDayPlan: '2026-10-14' }),
        requestHash(triage),
      );
    });
  });

  // The release before rules 0.9.0 hashed `important`, and either release may see the retry of a
  // Command that the other one applied.
  describe('of a Command with an Importance', () => {
    const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

    const triage = (importance: Importance): CommandRequest => ({
      _tag: CommandTag.TriageTask,
      idempotencyKey: key,
      taskId,
      importance,
      estimateMinutes: 15,
    });

    const edit = (importance: Importance | null): CommandRequest => ({
      _tag: CommandTag.EditTask,
      idempotencyKey: key,
      taskId,
      patch: { title: 'a', importance },
    });

    it.each([
      [Importance.Normal, true],
      [Importance.Low, false],
    ])('is the hash the previous release gave a TriageTask: %s as %s', (importance, important) => {
      assert.strictEqual(
        requestHash(triage(importance)),
        sha256(
          `{"_tag":"TriageTask","estimateMinutes":15,"idempotencyKey":"${key}","important":${important},"taskId":"${taskId}"}`,
        ),
      );
    });

    it.each([
      [Importance.Normal, true],
      [Importance.Low, false],
      [null, null],
    ])('is the hash the previous release gave an EditTask: %s as %s', (importance, important) => {
      assert.strictEqual(
        requestHash(edit(importance)),
        sha256(
          `{"_tag":"EditTask","idempotencyKey":"${key}","patch":{"important":${important},"title":"a"},"taskId":"${taskId}"}`,
        ),
      );
    });

    it('keeps High apart from Normal, because the previous release has no form for it', () => {
      assert.strictEqual(
        requestHash(triage(Importance.High)),
        sha256(
          `{"_tag":"TriageTask","estimateMinutes":15,"idempotencyKey":"${key}","importance":"high","taskId":"${taskId}"}`,
        ),
      );
      assert.notStrictEqual(
        requestHash(edit(Importance.High)),
        requestHash(edit(Importance.Normal)),
      );
    });
  });
});
