// SPDX-License-Identifier: EUPL-1.2
import { TestBed } from '@angular/core/testing';

import { DayFinishes } from './day-finish';

describe('DayFinishes', () => {
  it('lets each Undo window claim its finish once', () => {
    const finishes = TestBed.inject(DayFinishes);

    expect(finishes.claim('a')).toBe(true);
    expect(finishes.claim('a')).toBe(false);
    expect(finishes.claim('b')).toBe(true);
    expect(finishes.claim('a')).toBe(false);
    expect(finishes.claim('b')).toBe(false);
  });

  it('lets a window claim its finish again after a reset', () => {
    const finishes = TestBed.inject(DayFinishes);

    finishes.claim('a');
    finishes.reset();

    expect(finishes.claim('a')).toBe(true);
  });
});
