// SPDX-License-Identifier: EUPL-1.2
import { Component, ViewEncapsulation } from '@angular/core';

/**
 * The design system checkbox: a native checkbox, so forced colours draw it. The consumer labels it and binds
 * `[checked]`, `[disabled]` and `(change)` natively.
 */
@Component({
  selector: 'input[type=checkbox][asys-checkbox]',
  encapsulation: ViewEncapsulation.None,
  host: { class: 'asys-checkbox' },
  template: '',
  styles: `
    .asys-checkbox {
      flex: none;
      inline-size: var(--space-5);
      block-size: var(--space-5);
      margin: 0;
      accent-color: var(--signal);
      cursor: pointer;

      &:focus-visible {
        outline: 2px solid var(--focus);
        outline-offset: 2px;
      }

      &:disabled {
        cursor: default;
      }
    }
  `,
})
export class Checkbox {}
