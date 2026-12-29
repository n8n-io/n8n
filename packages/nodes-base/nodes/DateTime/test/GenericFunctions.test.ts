import type { IExecuteFunctions, INode } from 'n8n-workflow';

import { parseDate } from '../V2/GenericFunctions';

const mockExecuteFunctions = {
	getNode: () => ({ name: 'Date & Time' }) as INode,
} as unknown as IExecuteFunctions;

describe('DateTime V2 GenericFunctions -> parseDate', () => {
	it.each([
		['2024-01-01T10:00:00-05:00', '2024-01-01 10:00', -300],
		['2024-01-01T10:00:00+05:30', '2024-01-01 10:00', 330],
		['2024-01-01T10:00:00-03:30', '2024-01-01 10:00', -210],
		['2024-01-01T10:00:00+05:45', '2024-01-01 10:00', 345],
		['2024-01-01T10:00:00+05:00', '2024-01-01 10:00', 300],
		['2024-01-01T10:00:00-0500', '2024-01-01 10:00', -300],
		['2024-01-01T10:00:00+0530', '2024-01-01 10:00', 330],
		['2024-01-01T10:00:00-05', '2024-01-01 10:00', -300],
		['2024-01-01T10:00:00+00:00', '2024-01-01 10:00', 0],
		['2024-01-01T10:00:00-00:00', '2024-01-01 10:00', 0],
		['Mon, 01 Jan 2024 10:00:00 -0500', '2024-01-01 10:00', -300],
	])(
		'preserves input UTC offset for %s when no timezone option is supplied',
		(input, expectedFormatted, expectedOffset) => {
			const parsed = parseDate.call(mockExecuteFunctions, input);

			expect(parsed.toFormat('yyyy-MM-dd HH:mm')).toBe(expectedFormatted);
			expect(parsed.offset).toBe(expectedOffset);
		},
	);

	it('falls back to Etc/UTC for date-only strings without misreading hyphens as offsets', () => {
		const parsed = parseDate.call(mockExecuteFunctions, '2024-01-01');

		expect(parsed.toFormat('yyyy-MM-dd HH:mm')).toBe('2024-01-01 00:00');
		expect(parsed.offset).toBe(0);
	});

	it('converts to the explicit timezone when timezone option is provided', () => {
		const parsed = parseDate.call(mockExecuteFunctions, '2024-01-01T10:00:00-05:00', {
			timezone: 'UTC',
		});

		expect(parsed.toFormat('yyyy-MM-dd HH:mm')).toBe('2024-01-01 15:00');
		expect(parsed.offset).toBe(0);

		const parsedHalfHour = parseDate.call(mockExecuteFunctions, '2024-01-01T10:00:00+05:30', {
			timezone: 'America/New_York',
		});

		expect(parsedHalfHour.toFormat('yyyy-MM-dd HH:mm')).toBe('2023-12-31 23:30');
		expect(parsedHalfHour.offset).toBe(-300);
	});

	it('preserves parsed offset when fromFormat includes a zone token and no timezone is supplied', () => {
		const parsed = parseDate.call(mockExecuteFunctions, '2024-01-01 10:00 -05:00', {
			fromFormat: 'yyyy-MM-dd HH:mm ZZ',
		});

		expect(parsed.toFormat('yyyy-MM-dd HH:mm')).toBe('2024-01-01 10:00');
		expect(parsed.offset).toBe(-300);

		const parsedMeridiem = parseDate.call(mockExecuteFunctions, '2024-01-01 10:00 AM +05:00', {
			fromFormat: 'yyyy-MM-dd hh:mm a ZZ',
		});

		expect(parsedMeridiem.toFormat('HH:mm')).toBe('10:00');
		expect(parsedMeridiem.offset).toBe(300);
	});
});
