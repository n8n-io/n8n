import type { StoredRecord } from '../../core/store';
import { type Calendar, EMAIL, KIND } from './model';

/**
 * The primary calendar of the account of the tenant. Its ID is the email address, as for Google.
 * The reference Gym makes it when it mints a credential or seeds its default world.
 */
export const PRIMARY: Calendar = {
	id: EMAIL,
	summary: EMAIL,
	timeZone: 'UTC',
	owner: EMAIL,
	primary: true,
};

export function* calendarSeedRecords(): Iterable<[string, string, StoredRecord]> {
	yield [KIND.calendar, PRIMARY.id, PRIMARY];
}
