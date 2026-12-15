import { z } from 'zod';

import { parseRequestInput } from '../parse-request-input';

describe('parseRequestInput', () => {
	const schema = z.object({
		items: z.array(z.object({ tags: z.array(z.object({ id: z.string() })) })),
	});

	it('returns the parsed data for valid input', () => {
		const input = { items: [{ tags: [{ id: 'a' }] }] };

		expect(parseRequestInput(schema, input)).toEqual({ success: true, data: input });
	});

	it('stops at the first issue of a large invalid body', () => {
		const input = {
			items: Array.from({ length: 200 }, () => ({ tags: Array.from({ length: 500 }, () => ({})) })),
		};

		const result = parseRequestInput(schema, input);

		expect(result.success).toBe(false);
		expect(result.error?.issues).toHaveLength(1);
		expect(result.error?.issues[0]).toEqual(schema.safeParse(input).error?.issues[0]);
	});
});
