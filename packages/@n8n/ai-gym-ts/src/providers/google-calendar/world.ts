import type { SeedOptions } from '../../core/service';
import type { StoredRecord } from '../../core/store';
import { type Calendar, EMAIL, KIND } from './model';

/**
 * The primary calendar of the account of the tenant. Its ID is the email address, as for Google.
 * The reference Gym makes it when it mints a credential or seeds its default world, in UTC. In this
 * Gym it is in the time zone of the Gym.
 */
export const PRIMARY: Calendar = {
	id: EMAIL,
	summary: EMAIL,
	timeZone: 'UTC',
	owner: EMAIL,
	primary: true,
};

export function* calendarSeedRecords({
	timeZone,
}: SeedOptions): Iterable<[string, string, StoredRecord]> {
	yield [KIND.calendar, PRIMARY.id, { ...PRIMARY, timeZone }];
}
