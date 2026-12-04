import { richCardComponentSchema } from '../rich-card.schema';

describe('table component', () => {
	it('accepts rows that match the headers', () => {
		const result = richCardComponentSchema.safeParse({
			type: 'table',
			headers: ['Flag', 'Rollout'],
			rows: [
				['agent_cards', '10%'],
				['teams_streaming', '0%'],
			],
		});

		expect(result.success).toBe(true);
	});

	it('rejects a row with a different number of cells than headers', () => {
		const result = richCardComponentSchema.safeParse({
			type: 'table',
			headers: ['Flag', 'Rollout'],
			rows: [['agent_cards']],
		});

		expect(result.success).toBe(false);
	});

	it.each([
		['no headers', { headers: [], rows: [['a']] }],
		['no rows', { headers: ['A'], rows: [] }],
		['a non-string cell', { headers: ['A'], rows: [[1]] }],
	])('rejects a table with %s', (_name, table) => {
		expect(richCardComponentSchema.safeParse({ type: 'table', ...table }).success).toBe(false);
	});
});
