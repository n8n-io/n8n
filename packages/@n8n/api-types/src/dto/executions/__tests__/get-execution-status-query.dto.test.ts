import { GetExecutionStatusQueryDto } from '../get-execution-status-query.dto';

describe('GetExecutionStatusQueryDto', () => {
	it.each([
		['no node', {}, []],
		['one node', { dataFor: 'node-1' }, ['node-1']],
		['several nodes', { dataFor: ['node-1', 'a,b'] }, ['node-1', 'a,b']],
	])('reads %s as a list of node ids', (_case, query, expected) => {
		const result = GetExecutionStatusQueryDto.safeParse(query);

		expect(result.success).toBe(true);
		expect(result.data?.dataFor).toEqual(expected);
	});

	it.each([
		['an empty node id', { dataFor: '' }],
		['an empty node id in a list', { dataFor: ['node-1', ''] }],
		['more than 100 nodes', { dataFor: Array.from({ length: 101 }, (_, i) => `node-${i}`) }],
	])('rejects %s', (_case, query) => {
		expect(GetExecutionStatusQueryDto.safeParse(query).success).toBe(false);
	});

	it('accepts 100 nodes', () => {
		const dataFor = Array.from({ length: 100 }, (_, i) => `node-${i}`);

		expect(GetExecutionStatusQueryDto.safeParse({ dataFor }).data?.dataFor).toHaveLength(100);
	});
});
