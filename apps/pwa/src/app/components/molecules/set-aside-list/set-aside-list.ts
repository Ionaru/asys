// SPDX-License-Identifier: EUPL-1.2
import { Component, input, ViewEncapsulation } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Importance } from '@asys/domain';

import { TaskRow, TaskRowVariant } from '../task-row/task-row';

/** One Task that is set aside, with why. */
export interface SetAsideItem {
  readonly id: string;
  readonly title: string;
  readonly reason: string;
  readonly importance?: Importance;
  readonly overdue: boolean;
  /** The Estimate as text, empty when there is none. */
  readonly estimate: string;
  /** Whether the Task's title morphs into the Task editor. */
  readonly morph: boolean;
}

/** The Tasks a screen sets aside from its own list, quieter than it, each linked to its editor. */
@Component({
  selector: 'ul[asys-set-aside-list]',
  imports: [RouterLink, TaskRow],
  template: `
    @for (item of items(); track item.id) {
      <li>
        <a
          asys-task-row
          [routerLink]="['/tasks', item.id]"
          [reason]="item.reason"
          [estimate]="item.estimate"
          [importance]="item.importance"
          [taskId]="item.id"
          [morph]="item.morph"
          [overdue]="item.overdue"
          [variant]="Rows.Waiting"
        >
          {{ item.title }}
        </a>
      </li>
    }
  `,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'asys-set-aside-list' },
  styles: `
    .asys-set-aside-list {
      margin: 0;
      padding: 0;
      list-style: none;
    }
  `,
})
export class SetAsideList {
  protected readonly Rows = TaskRowVariant;

  readonly items = input.required<readonly SetAsideItem[]>();
}
