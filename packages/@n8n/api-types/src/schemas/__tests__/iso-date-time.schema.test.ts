import { z as z3 } from 'zod/v3';

import { isoDateTime } from '../iso-date-time.schema';

const inputs = [
	'2024-01-01T00:00:00Z',
	'2024-01-01T00:00:00.123Z',
	'2024-01-01T10:30Z',
	'2024-01-01T00:00:00+02:00',
	'2024-01-01T00:00:00+0200',
	'2024-01-01T00:00:00-05:30',
	'2024-01-01T00:00:00',
	'2024-01-01',
	'2024-13-01T00:00:00Z',
	'not a date',
];

describe('isoDateTime', () => {
	it.each(inputs)('accepts %s exactly when the zod 3 check does', (value) => {
		expect(isoDateTime().safeParse(value).success).toBe(
			z3.string().datetime().safeParse(value).success,
		);
	});

	it.each(inputs)('accepts %s with offsets exactly when the zod 3 check does', (value) => {
		expect(isoDateTime({ offset: true }).safeParse(value).success).toBe(
			z3.string().datetime({ offset: true }).safeParse(value).success,
		);
	});

	it('accepts an offset without a colon and a time without seconds', () => {
		expect(isoDateTime({ offset: true }).safeParse('2024-01-01T00:00:00+0200').success).toBe(true);
		expect(isoDateTime().safeParse('2024-01-01T10:30Z').success).toBe(true);
	});
});
