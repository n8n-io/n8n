import { formatTime, parseDate, parseTimestamp, text } from '../model';
import { calendarSeedRecords, PRIMARY } from '../world';

describe('Google Calendar world', () => {
	it('seeds the primary calendar of the account, under its email', () => {
		expect([...calendarSeedRecords()]).toEqual([['gcal.calendar', 'person@acme.test', PRIMARY]]);
		expect(PRIMARY).toEqual({
			id: 'person@acme.test',
			summary: 'person@acme.test',
			timeZone: 'UTC',
			owner: 'person@acme.test',
			primary: true,
		});
	});
});

describe('Google Calendar times', () => {
	it('reads dates, and refuses a day that the month does not have', () => {
		expect(parseDate('1970-01-02')).toBe(1);
		expect(parseDate('2028-02-29')).toBeDefined();
		expect(parseDate('2026-02-29')).toBeUndefined();
		expect(parseDate('2026-13-01')).toBeUndefined();
		expect(parseDate('2026-1-01')).toBeUndefined();
	});

	it('reads RFC 3339 times with an offset, a fraction or no offset (UTC)', () => {
		const utc = Date.UTC(2026, 11, 15, 9, 0, 0) / 1000;
		expect(parseTimestamp('2026-12-15T09:00:00Z')).toBe(utc);
		expect(parseTimestamp('2026-12-15T10:00:00+01:00')).toBe(utc);
		expect(parseTimestamp('2026-12-15T04:30:00-04:30')).toBe(utc);
		expect(parseTimestamp('2026-12-15T09:00:00.123Z')).toBe(utc);
		expect(parseTimestamp('2026-12-15 09:00')).toBe(utc);
		expect(parseTimestamp(' 2026-12-15T09:00:00 ')).toBe(utc);
		expect(parseTimestamp('2026-12-15')).toBe(Date.UTC(2026, 11, 15) / 1000);
	});

	it('refuses a time that is not RFC 3339', () => {
		for (const raw of [
			'yesterday',
			'2026-12-15T24:00:00Z',
			'2026-12-15T09:60:00Z',
			'2026-12-15T09:00:61Z',
			'2026-12-15T09',
			'2026-12-15T09:00:00+0100',
			'2026-12-15T09:00:00 Europe/Berlin',
		]) {
			expect(parseTimestamp(raw)).toBeUndefined();
		}
	});

	it('writes times in UTC, to the second', () => {
		expect(formatTime(Date.UTC(2026, 11, 15, 9, 0, 0) / 1000)).toBe('2026-12-15T09:00:00Z');
	});

	it('reads a text field as the reference Gym does, and cuts it to the limit', () => {
		expect(text('Team sync')).toBe('Team sync');
		expect(text(5)).toBe('5');
		expect(text(true)).toBe('true');
		expect(text(null)).toBeUndefined();
		expect(text({})).toBeUndefined();
		expect(text('x'.repeat(300))).toHaveLength(256);
		expect(text('abc', 2)).toBe('ab');
	});
});
