// SPDX-License-Identifier: EUPL-1.2
import { Component, input, ViewEncapsulation } from '@angular/core';

import { Icon, IconName } from '../../atoms/icon/icon';

/** The line under the Tasks for today: the total against the time, between two rules. */
@Component({
  selector: 'asys-plan-line',
  imports: [Icon],
  template: `
    <span class="asys-num asys-plan-line__total">
      @if (over()) {
        <asys-icon [name]="Icons.CircleExclamation" />
      }
      {{ text() }}
    </span>
  `,
  encapsulation: ViewEncapsulation.None,
  host: {
    class: 'asys-plan-line',
    '[class.asys-plan-line--over]': 'over()',
  },
  styles: `
    .asys-plan-line {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      color: var(--signal);

      &::before,
      &::after {
        content: '';
        flex: 1 1 var(--space-4);
        border-top: 2px solid currentcolor;
      }
    }

    .asys-plan-line--over {
      color: var(--danger);
    }

    .asys-plan-line__total {
      min-width: 0;
      text-align: center;
      font-size: var(--font-size-reason);
      line-height: var(--line-height-reason);
      font-weight: 700;
    }
  `,
})
export class PlanLine {
  protected readonly Icons = IconName;

  readonly text = input.required<string>();

  readonly over = input.required<boolean>();
}
