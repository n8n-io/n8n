import type { IExecuteFunctions } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { parseDate } from '../GenericFunctions';

describe('DateTime V2 parseDate', () => {
	const context = mock<IExecuteFunctions>({
		getNode: () => ({ name: 'Date & Time' }) as any,
	});

	it('parses a date string without an offset in the target workflow timezone rather than server timezone', () => {
		const nyDate = parseDate.call(context, '2026-04-11 14:30:00', {
			timezone: 'America/New_York',
		});
		expect(nyDate.zoneName).toBe('America/New_York');
		expect(nyDate.hour).toBe(14);
		expect(nyDate.minute).toBe(30);

		const berlinDate = parseDate.call(context, '2026-04-11 14:30:00', {
			timezone: 'Europe/Berlin',
		});
		expect(berlinDate.zoneName).toBe('Europe/Berlin');
		expect(berlinDate.hour).toBe(14);
		expect(berlinDate.minute).toBe(30);
	});

	it('parses custom fromFormat strings without an offset in the target workflow timezone', () => {
		const nyDate = parseDate.call(context, '11/04/2026 14:30', {
			fromFormat: 'dd/MM/yyyy HH:mm',
			timezone: 'America/New_York',
		});
		expect(nyDate.zoneName).toBe('America/New_York');
		expect(nyDate.hour).toBe(14);
		expect(nyDate.minute).toBe(30);
	});

	it('converts dates that include an explicit offset into the target timezone', () => {
		const converted = parseDate.call(context, '2026-04-11T14:30:00Z', {
			timezone: 'America/New_York',
		});
		expect(converted.zoneName).toBe('America/New_York');
		expect(converted.hour).toBe(10);
		expect(converted.minute).toBe(30);
	});

	it('throws NodeOperationError on invalid date strings', () => {
		expect(() =>
			parseDate.call(context, 'not-a-valid-date', { timezone: 'America/New_York' }),
		).toThrow('Invalid date format');
	});
});
