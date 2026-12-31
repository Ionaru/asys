// SPDX-License-Identifier: EUPL-1.2
import { CdkDragHandle } from '@angular/cdk/drag-drop';
import { Component, ElementRef, input, output, viewChild, ViewEncapsulation } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Importance } from '@asys/domain';

import { Button } from '../../atoms/button/button';
import { Icon, IconName } from '../../atoms/icon/icon';
import { ImportanceLabel } from '../../atoms/importance-label/importance-label';
import { StatusBadge, StatusBadgeStatus } from '../../atoms/status-badge/status-badge';

/** One Task on Today. */
export interface PlanRowData {
  readonly id: string;
  readonly title: string;
  /** The name of the Task's Area, or null. */
  readonly area: string | null;
  readonly importance: Importance;
  /** The Estimate as text, empty when there is none. */
  readonly estimate: string;
  readonly overdue: boolean;
  /** Why the Task is not Available yet, or null. */
  readonly note: string | null;
  readonly done: boolean;
  /** Whether the Task's title morphs into the Task editor. */
  readonly morph: boolean;
}

/**
 * One row of Today: the grip that moves the Task, its title and facts, its Estimate and the button that moves it
 * across the line. A Done Task has neither the grip nor the button. The drag itself belongs to the list around it.
 */
@Component({
  selector: 'asys-plan-row',
  imports: [Button, CdkDragHandle, Icon, ImportanceLabel, RouterLink, StatusBadge],
  encapsulation: ViewEncapsulation.None,
  host: {
    class: 'asys-plan-row',
    '[class.asys-plan-row--below]': '!above()',
  },
  templateUrl: './plan-row.component.html',
  styleUrl: './plan-row.css',
})
export class PlanRow {
  protected readonly Icons = IconName;

  protected readonly Levels = Importance;

  protected readonly Statuses = StatusBadgeStatus;

  readonly row = input.required<PlanRowData>();

  /** Whether the row is above the line, among the Tasks for today. */
  readonly above = input.required<boolean>();

  /** Asks to move the Task across the line. */
  readonly move = output();

  /** Asks to move the Task one place up (-1) or down (1). */
  readonly reorder = output<-1 | 1>();

  private readonly moveButton = viewChild('moveButton', { read: ElementRef<HTMLButtonElement> });

  private readonly handle = viewChild<ElementRef<HTMLButtonElement>>('handle');

  /** Moves focus to the button that moves the Task across the line. */
  focusMove(): void {
    this.moveButton()?.nativeElement.focus();
  }

  /** Moves focus to the grip. */
  focusHandle(): void {
    this.handle()?.nativeElement.focus();
  }

  protected keydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      this.reorder.emit(event.key === 'ArrowUp' ? -1 : 1);
    }
  }
}
