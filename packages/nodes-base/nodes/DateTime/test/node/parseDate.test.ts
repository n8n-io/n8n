import type { IExecuteFunctions } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { parseDate } from '../../V2/GenericFunctions';

describe('parseDate', () => {
	const context = mock<IExecuteFunctions>();
	const format = 'yyyy-MM-dd HH:mm ZZ';

	it.each([
		['2026-03-10T10:00:00+05:30', '2026-03-10 10:00 +05:30'],
		['2026-03-10T00:15:00+05:30', '2026-03-10 00:15 +05:30'],
		['2026-03-10T10:00:00+05:45', '2026-03-10 10:00 +05:45'],
		['2026-03-10T10:00:00.000+0930', '2026-03-10 10:00 +09:30'],
		['2026-03-10T10:00:00+01:00', '2026-03-10 10:00 +01:00'],
		['2026-03-10T10:00:00+01', '2026-03-10 10:00 +01:00'],
		['2026-03-10T10:00:00-05:00', '2026-03-10 10:00 -05:00'],
		['2026-03-10T10:00:00-03:30', '2026-03-10 10:00 -03:30'],
		['Tue, 10 Mar 2026 10:00:00 +0530', '2026-03-10 10:00 +05:30'],
	])('keeps the time and offset of %s', (date, expected) => {
		expect(parseDate.call(context, date).toFormat(format)).toBe(expected);
	});

	it('returns a UTC date in UTC', () => {
		const result = parseDate.call(context, '2026-03-10T10:00:00Z');

		expect(result.toFormat(format)).toBe('2026-03-10 10:00 +00:00');
	});

	it('keeps the offset of a date that is parsed with a custom format', () => {
		const options = { fromFormat: 'dd/MM/yyyy HH:mm ZZ' };

		const result = parseDate.call(context, '10/03/2026 10:00 +05:30', options);

		expect(result.toFormat(format)).toBe('2026-03-10 10:00 +05:30');
	});

	it('converts to the timezone option when it is set', () => {
		const options = { timezone: 'Europe/London' };

		const result = parseDate.call(context, '2026-03-10T10:00:00+05:30', options);

		expect(result.toFormat(format)).toBe('2026-03-10 04:30 +00:00');
	});
});
