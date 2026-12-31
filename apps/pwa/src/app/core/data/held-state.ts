// SPDX-License-Identifier: EUPL-1.2
import {
  applyChanges,
  type Change,
  ChangeEntity,
  CommandTag,
  completeTask,
  type CompleteTask,
  type DomainState,
  dropTask,
  type DropTask,
  type Instant,
  isInInbox,
  type SetDayPlan,
  setDayPlan,
  triageTask,
  type TriageTask,
  type TransitionResult,
  TransitionResultTag,
} from '@asys/domain';

import { withReadableZone } from './readable-zone';

/** A command the DataStore can hold: a Done, a Triage or a Drop of the Undo window, or a Day plan. */
export type HeldCommand = CompleteTask | TriageTask | DropTask | SetDayPlan;

/** A held command, applied locally until the server has it or it is let go. */
export interface Hold {
  readonly key: string;
  readonly command: HeldCommand;
  readonly at: Instant;
}

/** The held command's own transition over the state. */
const transition = (state: DomainState, hold: Hold): TransitionResult => {
  const command = hold.command;

  switch (command._tag) {
    case CommandTag.CompleteTask:
      return completeTask(state, command, hold.at);
    case CommandTag.TriageTask:
      return triageTask(state, command, hold.at);
    case CommandTag.DropTask:
      return dropTask(state, command, hold.at);
    case CommandTag.SetDayPlan:
      return setDayPlan(state, command, hold.at);
  }
};

/**
 * The changes the hold makes in this state, or null when it has no work to do. A Triage also needs its Task
 * in the Inbox and, when the command expects a version, at that version: another device may have triaged it
 * already, and applying the hold again would overwrite that; and once any change has reached the Task, this
 * Triage among them, a Task back in the Inbox was sent there after it, so the hold must not hide that either.
 */
const changesOf = (state: DomainState, hold: Hold): readonly Change[] | null => {
  const command = hold.command;

  if (command._tag === CommandTag.TriageTask) {
    const task = state.tasks.find((candidate) => candidate.id === command.taskId);

    if (
      task === undefined ||
      !isInInbox(task) ||
      (command.expect?.version !== undefined && task.version !== command.expect.version)
    ) {
      return null;
    }
  }

  const result = transition(withReadableZone(state), hold);

  if (result._tag !== TransitionResultTag.Applied || result.changes.length === 0) {
    return null;
  }

  // The rules read a time zone this device does not know as UTC, as the screens do; the stored one stays.
  const { timeZone } = state.settings;

  return result.changes.map((change) =>
    change.entity === ChangeEntity.Settings
      ? { ...change, after: { ...change.after, timeZone } }
      : change,
  );
};

/** The synced state with every hold applied in the order held; a hold that no longer applies is skipped. Returns `synced` itself when none applies. */
export const applyHolds = (synced: DomainState, holds: readonly Hold[]): DomainState => {
  let acc = synced;

  for (const hold of holds) {
    const changes = changesOf(acc, hold);

    if (changes !== null) {
      acc = applyChanges(acc, changes);
    }
  }

  return acc;
};

/** Whether the hold still has work to do on the synced state: the held Task is as the hold expects it (open, and for a Triage in the Inbox at the version it expects, if any), or the synced Day plan differs from the held one. */
export const isStillHeld = (synced: DomainState, hold: Hold): boolean =>
  changesOf(synced, hold) !== null;
