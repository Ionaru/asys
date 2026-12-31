// SPDX-License-Identifier: EUPL-1.2
import { type DomainState, isValidTimeZone } from '@asys/domain';

/** The account's time zone when it is one this device knows, else UTC. */
export const zoneOrUtc = (zone: string | undefined): string =>
  zone !== undefined && isValidTimeZone(zone) ? zone : 'UTC';

/** The state with its time zone as `zoneOrUtc` reads it, for the rules, which throw on an unknown one. */
export const withReadableZone = (state: DomainState): DomainState => {
  const { settings } = state;
  const timeZone = zoneOrUtc(settings.timeZone);

  return timeZone === settings.timeZone ? state : { ...state, settings: { ...settings, timeZone } };
};
