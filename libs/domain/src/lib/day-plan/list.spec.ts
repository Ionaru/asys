// SPDX-License-Identifier: MPL-2.0

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { aLink, aState, aTask } from '../../test/builders';
import { Importance, TaskStatus, type BlockerLink, type Task } from '../task';
import {
  cutDayPlan,
  dayPlanChoices,
  movePlannedTask,
  planTask,
  unplanTask,
  withBlockers,
} from './index';

// Wednesday 14 October 2026, 09:00 in Amsterdam.
const NOW = Date.parse('2026-10-14T07:00:00.000Z');

const THIS_EVENING = { date: '2026-10-14', time: '18:00' };

const TOMORROW = { date: '2026-10-15' };

const stateOf = (tasks: readonly Task[], links: readonly BlockerLink[] = []) =>
  aState({ tasks, links });

const plain = (...ids: readonly string[]) => ids.map((id) => aTask({ id }));

// C is Blocked by B, which is Blocked by A.
const CHAIN_LINKS = [aLink('C', 'B'), aLink('B', 'A')];

const chainState = (...others: readonly Task[]) =>
  stateOf([...plain('A', 'B', 'C'), ...others], CHAIN_LINKS);

describe('withBlockers', () => {
  it('drops an id that is not known, and keeps the first of a repeated one', () => {
    const state = stateOf(plain('a', 'b'));
    expect(withBlockers(state, NOW, ['b', 'gone', 'a', 'b'])).toEqual(['b', 'a']);
  });

  it.each([
    ['Dropped', { status: TaskStatus.Dropped }],
    ['Delegated', { status: TaskStatus.Delegated }],
    ['still in the Inbox', { importance: null }],
    ['Available from tomorrow', { availableFrom: TOMORROW }],
  ])('drops a Task that is %s', (_name, overrides) => {
    const state = stateOf([...plain('a', 'b'), aTask({ id: 'x', ...overrides })]);
    expect(withBlockers(state, NOW, ['a', 'x', 'b'])).toEqual(['a', 'b']);
  });

  it('drops a Task behind a chain that cannot be done today', () => {
    const state = stateOf(
      [aTask({ id: 'A', status: TaskStatus.Delegated }), ...plain('B', 'C', 'x')],
      CHAIN_LINKS,
    );
    expect(withBlockers(state, NOW, ['C', 'x', 'B'])).toEqual(['x']);
  });

  it('keeps a Done Task', () => {
    const state = stateOf([...plain('a'), aTask({ id: 'done', status: TaskStatus.Done })]);
    expect(withBlockers(state, NOW, ['done', 'a'])).toEqual(['done', 'a']);
  });

  it('inserts a chain of missing blockers, the deepest first', () => {
    expect(withBlockers(chainState(), NOW, ['C'])).toEqual(['A', 'B', 'C']);
  });

  it('inserts a missing blocker directly before the Task that needs it', () => {
    const state = stateOf(plain('x', 'blocker', 'task', 'y'), [aLink('task', 'blocker')]);
    expect(withBlockers(state, NOW, ['x', 'task', 'y'])).toEqual(['x', 'blocker', 'task', 'y']);
  });

  it('inserts a shared blocker once, before the first Task that needs it', () => {
    const state = stateOf(plain('q', 'X', 'Y', 'Z'), [aLink('X', 'Z'), aLink('Y', 'Z')]);
    expect(withBlockers(state, NOW, ['q', 'X', 'Y'])).toEqual(['q', 'Z', 'X', 'Y']);
  });

  it('inserts several blockers of one Task in code-unit order of id', () => {
    const state = stateOf(plain('x', 'a', 'B', 'T'), [aLink('T', 'a'), aLink('T', 'B')]);
    expect(withBlockers(state, NOW, ['x', 'T'])).toEqual(['x', 'B', 'a', 'T']);
  });

  it.each([
    ['after', ['C', 'x', 'A']],
    ['before', ['A', 'x', 'C']],
  ])('does not move a blocker already %s the Task it blocks', (_where, list) => {
    const state = stateOf(plain('A', 'C', 'x'), [aLink('C', 'A')]);
    expect(withBlockers(state, NOW, list)).toEqual(list);
  });

  it('inserts a blocker that is Available later today', () => {
    const state = stateOf(
      [aTask({ id: 'evening', availableFrom: THIS_EVENING }), ...plain('task')],
      [aLink('task', 'evening')],
    );
    expect(withBlockers(state, NOW, ['task'])).toEqual(['evening', 'task']);
  });

  it.each([
    ['Done', [aTask({ id: 'other', status: TaskStatus.Done })]],
    ['Dropped', [aTask({ id: 'other', status: TaskStatus.Dropped })]],
    ['not there', []],
  ])('inserts nothing for a blocker that is %s', (_name, others) => {
    const state = stateOf([...plain('task'), ...others], [aLink('task', 'other')]);
    expect(withBlockers(state, NOW, ['task'])).toEqual(['task']);
  });

  it('ends on a cycle of blockers, without repeats', () => {
    const state = stateOf(plain('a', 'b'), [aLink('a', 'b'), aLink('b', 'a')]);
    const result = withBlockers(state, NOW, ['a', 'b', 'a']);
    expect(new Set(result).size).toBe(result.length);
  });

  it('is idempotent, has no repeats and holds every Open blocker, for any acyclic links', () => {
    const variants: readonly Partial<Task>[] = [
      {},
      { availableFrom: THIS_EVENING },
      { availableFrom: TOMORROW },
      { status: TaskStatus.Done },
      { status: TaskStatus.Dropped },
      { status: TaskStatus.Delegated },
      { importance: null },
    ];
    const scenario = fc.record({
      specs: fc.array(
        fc.record({
          prefix: fc.constantFrom('a', 'A', 'b', 'B'),
          variant: fc.oneof(
            { weight: 6, arbitrary: fc.constant(0) },
            { weight: 4, arbitrary: fc.integer({ min: 1, max: variants.length - 1 }) },
          ),
        }),
        { minLength: 1, maxLength: 8 },
      ),
      // A link points from a later Task to an earlier one, which keeps the blockers acyclic.
      edges: fc.array(fc.tuple(fc.nat(7), fc.nat(7)), { maxLength: 10 }),
      picks: fc.array(fc.nat(8), { maxLength: 10 }),
    });
    fc.assert(
      fc.property(scenario, ({ specs, edges, picks }) => {
        const tasks = specs.map(({ prefix, variant }, i) =>
          aTask({ id: `${prefix}${i}`, ...variants[variant] }),
        );
        const links = edges.flatMap(([a, b]) => {
          const blocked = tasks[a];
          const blocker = tasks[b];
          return blocked !== undefined && blocker !== undefined && b < a
            ? [aLink(blocked.id, blocker.id)]
            : [];
        });
        const state = stateOf(tasks, links);
        const list = picks.map((i) => tasks[i]?.id ?? 'gone');

        const once = withBlockers(state, NOW, list);

        expect(withBlockers(state, NOW, once)).toEqual(once);
        expect(new Set(once).size).toBe(once.length);
        const open = new Set(
          tasks.filter((task) => task.status === TaskStatus.Open).map((task) => task.id),
        );
        const needed = links
          .filter(
            (link) =>
              once.includes(link.taskId) && open.has(link.taskId) && open.has(link.blockerId),
          )
          .map((link) => link.blockerId);
        expect(once).toEqual(expect.arrayContaining(needed));
        // Nothing already in the list is moved.
        const given = [...new Set(list)];
        expect(once.filter((id) => given.includes(id))).toEqual(
          given.filter((id) => once.includes(id)),
        );
      }),
      { numRuns: 300 },
    );
  });
});

describe('cutDayPlan', () => {
  const sized = (id: string, estimateMinutes: number) => aTask({ id, estimateMinutes });

  it('takes Tasks in order until the next one does not fit', () => {
    const state = stateOf([sized('a', 15), sized('b', 15), sized('c', 25), sized('d', 15)]);
    expect(cutDayPlan(state, NOW, ['a', 'b', 'c', 'd'], 60)).toEqual(['a', 'b', 'c']);
  });

  it('takes a Task that fills the time exactly', () => {
    const state = stateOf([sized('a', 30), sized('b', 30)]);
    expect(cutDayPlan(state, NOW, ['a', 'b'], 60)).toEqual(['a', 'b']);
  });

  it('stops at the first Task that does not fit, though a later one would', () => {
    const state = stateOf([sized('a', 15), sized('big', 120), sized('c', 15)]);
    expect(cutDayPlan(state, NOW, ['a', 'big', 'c'], 60)).toEqual(['a']);
  });

  it('takes nothing when the first Task does not fit', () => {
    const state = stateOf([sized('big', 120), sized('c', 15)]);
    expect(cutDayPlan(state, NOW, ['big', 'c'], 60)).toEqual([]);
  });

  it('skips an unknown id, a Task not possible today and a Done Task', () => {
    const state = stateOf([
      aTask({ id: 'later', estimateMinutes: 500, availableFrom: TOMORROW }),
      aTask({ id: 'done', estimateMinutes: 500, status: TaskStatus.Done }),
      sized('a', 60),
    ]);
    expect(cutDayPlan(state, NOW, ['gone', 'later', 'done', 'a'], 60)).toEqual(['a']);
  });

  it.each([
    [69, []],
    [70, ['blocker', 'task']],
  ])('counts the missing blocker of a Task, in %i minutes', (minutes, expected) => {
    const state = stateOf([sized('task', 30), sized('blocker', 40)], [aLink('task', 'blocker')]);
    expect(cutDayPlan(state, NOW, ['task'], minutes)).toEqual(expected);
  });

  it.each([
    ['the blocker comes first', ['blocker', 'task']],
    ['the blocker comes last', ['task', 'blocker']],
  ])('counts a blocker once when %s in the order', (_name, order) => {
    const state = stateOf([sized('task', 30), sized('blocker', 40)], [aLink('task', 'blocker')]);
    expect(cutDayPlan(state, NOW, order, 70)).toEqual(['blocker', 'task']);
  });

  it('is the proposal when given the order of the Picker', () => {
    const state = stateOf([
      aTask({ id: 'low', importance: Importance.Low, createdAt: 1 }),
      aTask({ id: 'high', importance: Importance.High, createdAt: 2 }),
      aTask({ id: 'normal', importance: Importance.Normal, createdAt: 3 }),
    ]);
    const order = dayPlanChoices(state, NOW).plannable.map((entry) => entry.task.id);
    expect(cutDayPlan(state, NOW, order, 60)).toEqual(['high', 'normal']);
  });
});

describe('planTask', () => {
  const state = stateOf(plain('a', 'b', 'c'));

  it('puts a Task at the end without an index', () => {
    expect(planTask(state, NOW, ['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
  });

  it.each([
    [0, ['c', 'a', 'b']],
    [1, ['a', 'c', 'b']],
    [2, ['a', 'b', 'c']],
    [99, ['a', 'b', 'c']],
  ])('puts a Task at index %i', (index, expected) => {
    expect(planTask(state, NOW, ['a', 'b'], 'c', index)).toEqual(expected);
  });

  it.each([
    ['a', 2, ['b', 'c', 'a']],
    ['c', 0, ['c', 'a', 'b']],
  ])('moves a Task %s already in the list to index %i', (taskId, index, expected) => {
    expect(planTask(state, NOW, ['a', 'b', 'c'], taskId, index)).toEqual(expected);
  });

  it('moves a Task already in the list to the end without an index', () => {
    expect(planTask(state, NOW, ['a', 'b', 'c'], 'a')).toEqual(['b', 'c', 'a']);
  });

  it('brings the missing blockers of the Task with it', () => {
    expect(planTask(chainState(...plain('x')), NOW, ['x'], 'C')).toEqual(['x', 'A', 'B', 'C']);
  });

  it('brings the blockers to the index of the Task', () => {
    expect(planTask(chainState(...plain('x')), NOW, ['x'], 'C', 0)).toEqual(['A', 'B', 'C', 'x']);
  });

  it.each([
    ['is Available from tomorrow', 'later'],
    ['is not known', 'gone'],
  ])('leaves the list as withBlockers gives it when the Task %s', (_name, taskId) => {
    const later = aTask({ id: 'later', availableFrom: TOMORROW });
    expect(planTask(chainState(later), NOW, ['C'], taskId, 0)).toEqual(['A', 'B', 'C']);
  });
});

describe('unplanTask', () => {
  const state = chainState(...plain('x', 'y'));

  it.each([
    ['A', ['x', 'y']],
    ['B', ['x', 'A', 'y']],
    ['C', ['x', 'A', 'B', 'y']],
  ])('takes %s off with every Task that waits for it', (taskId, expected) => {
    expect(unplanTask(state, ['x', 'A', 'B', 'C', 'y'], taskId)).toEqual(expected);
  });

  it('takes off a waiting Task that stands before its blocker', () => {
    expect(unplanTask(state, ['B', 'x', 'A'], 'A')).toEqual(['x']);
  });

  it('follows a chain through an Open Task that is not in the list', () => {
    expect(unplanTask(state, ['A', 'C'], 'A')).toEqual([]);
  });

  it('does not follow a chain through a Done Task', () => {
    const through = stateOf(
      [...plain('A', 'C'), aTask({ id: 'B', status: TaskStatus.Done })],
      CHAIN_LINKS,
    );
    expect(unplanTask(through, ['A', 'C'], 'A')).toEqual(['C']);
  });

  it('does not take a Done Task off', () => {
    const done = stateOf([...plain('a'), aTask({ id: 'done', status: TaskStatus.Done })]);
    expect(unplanTask(done, ['a', 'done'], 'done')).toEqual(['a', 'done']);
  });

  it('keeps a Done Task that was Blocked by the one taken off', () => {
    const done = stateOf(
      [...plain('a'), aTask({ id: 'done', status: TaskStatus.Done })],
      [aLink('done', 'a')],
    );
    expect(unplanTask(done, ['a', 'done'], 'a')).toEqual(['done']);
  });

  it('ends on a cycle of blockers, taking both off', () => {
    const cycle = stateOf(plain('a', 'b'), [aLink('a', 'b'), aLink('b', 'a')]);
    expect(unplanTask(cycle, ['a', 'b'], 'a')).toEqual([]);
  });
});

describe('movePlannedTask', () => {
  const list = ['a', 'b', 'c', 'd'];

  it.each([
    ['a', 2, ['b', 'c', 'a', 'd']],
    ['d', 0, ['d', 'a', 'b', 'c']],
    ['c', 1, ['a', 'c', 'b', 'd']],
    ['b', 1, ['a', 'b', 'c', 'd']],
    ['a', 99, ['b', 'c', 'd', 'a']],
    ['c', -1, ['c', 'a', 'b', 'd']],
  ])('moves %s so that it ends at index %i', (taskId, index, expected) => {
    expect(movePlannedTask(list, taskId, index)).toEqual(expected);
  });

  it('changes nothing for an id that is not in the list', () => {
    expect(movePlannedTask(list, 'gone', 0)).toEqual(list);
  });
});
