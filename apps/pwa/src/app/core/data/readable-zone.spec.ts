// SPDX-License-Identifier: EUPL-1.2
import type { DomainState } from '@asys/domain';

import { withReadableZone, zoneOrUtc } from './readable-zone';

const stateIn = (timeZone: string): DomainState => ({
  tasks: [],
  links: [],
  areas: [],
  reviewItems: [],
  settings: { timeZone, urgencyWindowDays: 2, dayPlan: null },
});

describe('zoneOrUtc', () => {
  it.each([
    ['Europe/Amsterdam', 'Europe/Amsterdam'],
    ['Mars/Olympus', 'UTC'],
    [undefined, 'UTC'],
  ])('reads %s as %s', (zone, expected) => {
    expect(zoneOrUtc(zone)).toBe(expected);
  });
});

describe('withReadableZone', () => {
  it('returns the state itself while its time zone is known', () => {
    const state = stateIn('Europe/Amsterdam');

    expect(withReadableZone(state)).toBe(state);
  });

  it('puts UTC in place of an unknown time zone and keeps the rest', () => {
    expect(withReadableZone(stateIn('Mars/Olympus'))).toEqual(stateIn('UTC'));
  });
});
