// SPDX-License-Identifier: EUPL-1.2
import { CdkDrag, type CdkDragDrop, CdkDropList, CdkDropListGroup } from '@angular/cdk/drag-drop';
import { Component, input, output, signal, viewChildren } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Button, ButtonSize, ButtonVariant } from '../../atoms/button/button';
import { IconName } from '../../atoms/icon/icon';
import { Link } from '../../atoms/link/link';
import { Text, TextStyle } from '../../atoms/text/text';
import { LoadState } from '../../molecules/load-state/load-state';
import { PlanLine } from '../../molecules/plan-line/plan-line';
import { type SetAsideItem, SetAsideList } from '../../molecules/set-aside-list/set-aside-list';
import { CollapsibleSection } from '../../organisms/collapsible-section/collapsible-section';
import { EstimateLayout, EstimatePicker } from '../../organisms/estimate-picker/estimate-picker';
import { PlanRow, type PlanRowData } from '../../organisms/plan-row/plan-row';

/** A Task moved one place with the keyboard. */
export interface TodayStep {
  readonly taskId: string;
  readonly step: -1 | 1;
}

/** A Task moved across the line with its button. */
export interface TodayMove {
  readonly taskId: string;
  /** Whether it was above the line. */
  readonly above: boolean;
}

/** A Task dropped after a drag. */
export interface TodayDrop {
  readonly taskId: string;
  readonly fromAbove: boolean;
  readonly toAbove: boolean;
  /** Its place in the list it was dropped in. */
  readonly index: number;
}

/** The times for Tasks the picker offers, in minutes. */
const TIME_CHOICES: readonly number[] = [30, 60, 120, 240];

/** Lays out Today: the time, the Tasks above and below the line, the summary and what is not possible. */
@Component({
  selector: 'asys-today-template',
  imports: [
    Button,
    CdkDrag,
    CdkDropList,
    CdkDropListGroup,
    CollapsibleSection,
    EstimatePicker,
    Link,
    LoadState,
    PlanLine,
    PlanRow,
    RouterLink,
    SetAsideList,
    Text,
  ],
  templateUrl: './today-template.component.html',
  styleUrl: './today-template.css',
})
export class TodayTemplate {
  protected readonly TextStyle = TextStyle;

  protected readonly Variants = ButtonVariant;

  protected readonly Sizes = ButtonSize;

  protected readonly Icons = IconName;

  protected readonly Layouts = EstimateLayout;

  protected readonly timeChoices = TIME_CHOICES;

  /** Today's date as text. */
  readonly date = input.required<string>();

  /** Whether today has a Day plan. */
  readonly started = input.required<boolean>();

  /** The status line under the heading. */
  readonly statusLine = input.required<string>();

  /** What only a screen reader needs to hear, because the rows show it. */
  readonly announcement = input.required<string>();

  /** Whether the state has loaded. */
  readonly loaded = input.required<boolean>();

  /** Whether loading the state failed. */
  readonly loadFailed = input.required<boolean>();

  /** Whether there is no Task to plan and no Day plan. */
  readonly empty = input.required<boolean>();

  /** How many Tasks wait for Triage. */
  readonly inboxTaskCount = input.required<number>();

  /** The time for Tasks in minutes, or null while Other is empty. */
  readonly minutes = input.required<number | null>();

  /** The Tasks for today. */
  readonly above = input.required<readonly PlanRowData[]>();

  /** The other Tasks that can be done today. */
  readonly below = input.required<readonly PlanRowData[]>();

  /** The text of the line. */
  readonly total = input.required<string>();

  /** Whether the Tasks for today take more than the time. */
  readonly over = input.required<boolean>();

  /** Whether the day can be started. */
  readonly canStart = input.required<boolean>();

  /** The Tasks for today in numbers. */
  readonly summary = input.required<string>();

  /** The Tasks that cannot be done today, each with why. */
  readonly notPossible = input.required<readonly SetAsideItem[]>();

  /** Asks to load the state again. */
  readonly retry = output();

  /** The time for Tasks was changed. */
  readonly minutesPicked = output<number | null>();

  readonly moved = output<TodayMove>();

  readonly stepped = output<TodayStep>();

  readonly droppedTask = output<TodayDrop>();

  /** Asks to start the day. */
  readonly start = output();

  protected readonly notPossibleExpanded = signal(false);

  private readonly planRows = viewChildren(PlanRow);

  /** Moves focus to the grip of the Task's row. */
  focusHandle(taskId: string): void {
    this.#rowOf(taskId)?.focusHandle();
  }

  /** Moves focus to the button that moves the Task across the line. */
  focusMove(taskId: string): void {
    this.#rowOf(taskId)?.focusMove();
  }

  protected drop(event: CdkDragDrop<unknown>, toAbove: boolean): void {
    this.droppedTask.emit({
      taskId: event.item.data as string,
      fromAbove: event.previousContainer === event.container ? toAbove : !toAbove,
      toAbove,
      index: event.currentIndex,
    });
  }

  #rowOf(taskId: string): PlanRow | undefined {
    return this.planRows().find((planRow) => planRow.row().id === taskId);
  }
}
