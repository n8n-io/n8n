import moment from 'moment-timezone';

import { recurrenceCheck } from '../GenericFunctions';

// This file uses the real time zone data of moment-timezone.
// GenericFunctions.test.ts mocks the module.
describe('recurrenceCheck with real time zone data', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	// These zones keep their summer UTC offset from 2026-11-01.
	it.each([
		['America/Vancouver', '-07:00'],
		['America/Edmonton', '-06:00'],
		['America/Inuvik', '-06:00'],
		['America/Winnipeg', '-05:00'],
	])('should resolve %s to UTC%s after 2026-11-01', (timezone, offset) => {
		expect(moment.tz('2026-12-01T12:00:00Z', timezone).format('Z')).toBe(offset);
	});

	it('should keep a 2-day interval across 2026-11-01 in America/Vancouver', () => {
		vi.useFakeTimers();
		const recurrenceRules: Array<number | undefined> = [];
		// Midnight in America/Vancouver is 07:00 UTC on each day from 2026-10-27 to 2026-11-06.
		const midnights = Array.from({ length: 11 }, (_, i) => new Date(Date.UTC(2026, 9, 27 + i, 7)));

		const firedOn = midnights
			.filter((midnight) => {
				vi.setSystemTime(midnight);
				return recurrenceCheck(
					{ activated: true, index: 0, intervalSize: 2, typeInterval: 'days' },
					recurrenceRules,
					'America/Vancouver',
				);
			})
			.map((midnight) => midnight.toISOString().slice(0, 10));

		expect(firedOn).toEqual([
			'2026-10-27',
			'2026-10-29',
			'2026-10-31',
			'2026-11-02',
			'2026-11-04',
			'2026-11-06',
		]);
	});

	it('should keep the 04:00 run of an every-2-hours interval across spring-forward in America/New_York', () => {
		vi.useFakeTimers();
		const recurrenceRules: Array<number | undefined> = [];
		// 2027-03-14 in America/New_York: 02:00 springs forward to 03:00 EDT.
		const ticks = [
			'2027-03-14T05:00:00Z', // 00:00 EST
			'2027-03-14T07:00:00Z', // 03:00 EDT (shifted 02:00)
			'2027-03-14T08:00:00Z', // 04:00 EDT
			'2027-03-14T10:00:00Z', // 06:00 EDT
		];

		const firedHours = ticks
			.filter((iso) => {
				vi.setSystemTime(new Date(iso));
				return recurrenceCheck(
					{ activated: true, index: 0, intervalSize: 2, typeInterval: 'hours' },
					recurrenceRules,
					'America/New_York',
				);
			})
			.map((iso) => moment.tz(iso, 'America/New_York').format('HH:mm'));

		expect(firedHours).toEqual(['00:00', '03:00', '04:00', '06:00']);
	});
});
