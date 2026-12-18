import { executionLimitMaxExecutionsSchema } from '../execution-limit-settings.schema';

describe('executionLimitMaxExecutionsSchema', () => {
	test('rejects null, because a project limit always has a value', () => {
		expect(executionLimitMaxExecutionsSchema.safeParse(null).success).toBe(false);
	});
});
