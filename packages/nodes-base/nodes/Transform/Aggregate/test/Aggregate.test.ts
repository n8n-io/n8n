import { NodeTestHarness } from '@nodes-testing/node-test-harness';

describe('Test Aggregate Node', () => {
	const testHarness = new NodeTestHarness();
	testHarness.setupTests();

	const workflow = (fieldToAggregate: string, options = {}) => ({
		nodes: [
			{
				id: 'aggregate',
				name: 'Aggregate',
				type: 'n8n-nodes-base.aggregate',
				typeVersion: 1,
				position: [0, 0] as [number, number],
				parameters: {
					fieldsToAggregate: {
						fieldToAggregate: [{ fieldToAggregate, renameField: true, outputFieldName: 'out' }],
					},
					options,
				},
			},
		],
		connections: {},
	});

	for (const [field, options] of [
		['constructor.prototype', {}],
		['a.toString', {}],
		['constructor', { disableDotNotation: true }],
		['__proto__', { disableDotNotation: true }],
	] as const) {
		testHarness.setupTest({
			description: `should only aggregate own properties of the item (${field})`,
			input: { workflowData: workflow(field, options) },
			trigger: { mode: 'manual', input: { json: { a: 1 } } },
			output: { nodeData: { Aggregate: [[{ json: { out: [] } }]] } },
		});
	}
});
