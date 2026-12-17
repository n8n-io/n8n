import '../openapi-extend';

import { z } from 'zod';
import { datetimeRegex } from 'zod/v3';

/**
 * An ISO 8601 date-time string, checked with the zod 3 rules so that existing clients keep working:
 * seconds are optional and an offset can omit the colon (`+0200`). `z.iso.datetime()` requires both.
 */
export const isoDateTime = ({ offset = false }: { offset?: boolean } = {}) => {
	const pattern = datetimeRegex({ offset });
	return z
		.string()
		.refine((value) => pattern.test(value), { message: 'Invalid datetime' })
		.openapi({ format: 'date-time' });
};
