import { convertToDisplayDate, formatTimeAgo } from './dateFormatter';

describe('formatTimeAgo', () => {
	const now = new Date('2023-07-15T12:00:00Z');

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test('should return "Today" for today', () => {
		const today = new Date('2023-07-15T08:00:00Z');
		expect(formatTimeAgo(today)).toBe('Today');
	});

	test('should return "Yesterday" for 1 day ago', () => {
		const yesterday = new Date('2023-07-14T12:00:00Z');
		expect(formatTimeAgo(yesterday)).toBe('Yesterday');
	});

	test('should return weekday name for 2-6 days ago', () => {
		const threeDaysAgo = new Date('2023-07-12T12:00:00Z'); // Wednesday
		expect(formatTimeAgo(threeDaysAgo)).toBe('Wednesday');

		const sixDaysAgo = new Date('2023-07-09T12:00:00Z'); // Sunday
		expect(formatTimeAgo(sixDaysAgo)).toBe('Sunday');
	});

	test('should return "Last [Weekday]" for 7-13 days ago', () => {
		const sevenDaysAgo = new Date('2023-07-08T12:00:00Z'); // Saturday
		expect(formatTimeAgo(sevenDaysAgo)).toBe('Last Saturday');

		const thirteenDaysAgo = new Date('2023-07-02T12:00:00Z'); // Sunday
		expect(formatTimeAgo(thirteenDaysAgo)).toBe('Last Sunday');
	});

	test('should return "[n] days ago" for 14-30 days ago', () => {
		const fourteenDaysAgo = new Date('2023-07-01T12:00:00Z');
		expect(formatTimeAgo(fourteenDaysAgo)).toBe('14 days ago');

		const thirtyDaysAgo = new Date('2023-06-15T12:00:00Z');
		expect(formatTimeAgo(thirtyDaysAgo)).toBe('30 days ago');
	});

	test('should return "[Month] [Day], [Year]" for 31+ days ago', () => {
		const thirtyOneDaysAgo = new Date('2023-06-14T12:00:00Z');
		expect(formatTimeAgo(thirtyOneDaysAgo)).toBe('June 14, 2023');

		const oneYearAgo = new Date('2022-07-15T12:00:00Z');
		expect(formatTimeAgo(oneYearAgo)).toBe('July 15, 2022');
	});

	test('should handle string input', () => {
		const yesterday = '2023-07-14T12:00:00Z';
		expect(formatTimeAgo(yesterday)).toBe('Yesterday');
	});

	test('should count calendar days, not 24 hour windows', () => {
		// 23 hours ago, but on the previous calendar day
		expect(formatTimeAgo(new Date('2023-07-14T13:00:00Z'))).toBe('Yesterday');
		// 47 hours ago, two calendar days back (Thursday)
		expect(formatTimeAgo(new Date('2023-07-13T13:00:00Z'))).toBe('Thursday');
	});

	test('should handle edge cases at boundaries', () => {
		// Exactly 7 days ago
		const exactlySevenDaysAgo = new Date('2023-07-08T12:00:00Z');
		expect(formatTimeAgo(exactlySevenDaysAgo)).toBe('Last Saturday');

		// Exactly 14 days ago
		const exactlyFourteenDaysAgo = new Date('2023-07-01T12:00:00Z');
		expect(formatTimeAgo(exactlyFourteenDaysAgo)).toBe('14 days ago');

		// Exactly 31 days ago
		const exactlyThirtyOneDaysAgo = new Date('2023-06-14T12:00:00Z');
		expect(formatTimeAgo(exactlyThirtyOneDaysAgo)).toBe('June 14, 2023');
	});
});

describe('convertToDisplayDate', () => {
	let originalTz: string | undefined;

	beforeEach(() => {
		originalTz = process.env.TZ;
		vi.useFakeTimers({
			now: new Date('2026-10-27T12:00:00.000Z'),
			toFake: ['Date'],
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		if (originalTz === undefined) {
			delete process.env.TZ;
		} else {
			process.env.TZ = originalTz;
		}
	});

	test('formats local date and time without a time zone label by default', () => {
		process.env.TZ = 'Europe/Berlin';

		expect(convertToDisplayDate('2026-10-27T10:20:28.000Z')).toEqual({
			date: 'Oct 27',
			time: '11:20:28',
		});
	});

	test.each([
		['Europe/Berlin', '2026-10-27T10:20:28.000Z', 'Oct 27', '11:20:28 GMT+1'],
		['Europe/Berlin', '2026-07-15T10:20:28.000Z', 'Jul 15', '12:20:28 GMT+2'],
		['UTC', '2026-10-27T10:20:28.000Z', 'Oct 27', '10:20:28 UTC'],
		['America/New_York', '2026-10-27T10:20:28.000Z', 'Oct 27', '06:20:28 EDT'],
		['Asia/Kolkata', '2026-10-27T10:20:28.000Z', 'Oct 27', '15:50:28 GMT+5:30'],
	])(
		'includes the short time zone label for %s at %s when includeTimeZone is true',
		(tz, isoDate, expectedDate, expectedTime) => {
			process.env.TZ = tz;

			expect(convertToDisplayDate(isoDate, { includeTimeZone: true })).toEqual({
				date: expectedDate,
				time: expectedTime,
			});
		},
	);

	test('includes the year for dates outside the current year and handles epoch 0', () => {
		process.env.TZ = 'UTC';

		expect(convertToDisplayDate('2025-01-01T00:00:00.000Z', { includeTimeZone: true })).toEqual({
			date: 'Jan 1, 2025',
			time: '00:00:00 UTC',
		});
		expect(convertToDisplayDate(0, { includeTimeZone: true })).toEqual({
			date: 'Jan 1, 1970',
			time: '00:00:00 UTC',
		});
	});
});
