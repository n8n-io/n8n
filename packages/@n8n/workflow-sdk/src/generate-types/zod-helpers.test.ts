import { assignmentSchema, filterConditionSchema } from './zod-helpers';

describe('zod helpers', () => {
	it('accepts an assignment without a value', () => {
		expect(assignmentSchema.safeParse({ id: '1', name: 'field' }).success).toBe(true);
	});

	it('accepts a filter condition without a left value', () => {
		const condition = { operator: { type: 'string', operation: 'equals' }, rightValue: 'x' };

		expect(filterConditionSchema.safeParse(condition).success).toBe(true);
	});
});
