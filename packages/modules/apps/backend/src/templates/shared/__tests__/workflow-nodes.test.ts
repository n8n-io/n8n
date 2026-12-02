import {
	expr,
	input,
	insertRow,
	trigger,
	TRIGGER_NAME,
	updateRows,
	workflow,
} from '../workflow-nodes';

describe('workflow nodes', () => {
	it('writes an expression and an input reference', () => {
		expect(expr('$json.id')).toBe('={{ $json.id }}');
		expect(input('title')).toBe(`$('${TRIGGER_NAME}').first().json.title`);
	});

	it('puts a table placeholder into an insert node', () => {
		const node = insertRow('Add', 'requests', { status: 'pending' });
		expect(node.parameters).toMatchObject({
			operation: 'insert',
			dataTableId: { value: '{{table:requests}}', mode: 'id' },
			columns: { value: { status: 'pending' } },
		});
	});

	it('filters an update node on every condition', () => {
		const node = updateRows(
			'Change',
			'requests',
			[
				{ column: 'id', value: expr('$json.id') },
				{ column: 'status', value: 'pending' },
			],
			{ status: 'approved' },
		);
		expect(node.parameters).toMatchObject({
			operation: 'update',
			matchType: 'allConditions',
			filters: {
				conditions: [
					{ keyName: 'id', condition: 'eq', keyValue: '={{ $json.id }}' },
					{ keyName: 'status', condition: 'eq', keyValue: 'pending' },
				],
			},
		});
	});

	it('connects the nodes one after the other and spaces them out', () => {
		const result = workflow('Flow', [
			trigger([{ name: 'title', type: 'string' }]),
			insertRow('First', 'requests', {}),
			insertRow('Second', 'requests', {}),
		]);

		expect(result.connections).toEqual({
			[TRIGGER_NAME]: { main: [[{ node: 'First', type: 'main', index: 0 }]] },
			First: { main: [[{ node: 'Second', type: 'main', index: 0 }]] },
		});
		expect(result.nodes.map(({ position }) => position)).toEqual([
			[0, 0],
			[260, 0],
			[520, 0],
		]);
		expect(new Set(result.nodes.map(({ id }) => id)).size).toBe(3);
	});
});
