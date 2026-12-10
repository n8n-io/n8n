import { NodeTestHarness } from '@nodes-testing/node-test-harness';

describe('Test ItemLists Node', () => {
	const testHarness = new NodeTestHarness();
	testHarness.setupTests();

	const workflow = (
		typeVersion: number,
		operation: string,
		fieldToAggregate: string,
		options = {},
	) => ({
		nodes: [
			{
				id: 'itemLists',
				name: 'Item Lists',
				type: 'n8n-nodes-base.itemLists',
				typeVersion,
				position: [0, 0] as [number, number],
				parameters: {
					operation,
					fieldsToAggregate: {
						fieldToAggregate: [{ fieldToAggregate, renameField: true, outputFieldName: 'out' }],
					},
					options,
				},
			},
		],
		connections: {},
	});

	for (const [typeVersion, operation, field, options] of [
		[1, 'aggregateItems', 'constructor.prototype', {}],
		[2.2, 'aggregateItems', 'constructor.prototype', {}],
		[2.2, 'aggregateItems', '__proto__', { disableDotNotation: true }],
		[3.1, 'concatenateItems', 'constructor.prototype', {}],
		[3.1, 'concatenateItems', '__proto__', { disableDotNotation: true }],
	] as const) {
		testHarness.setupTest({
			description: `should only aggregate own properties of the item (v${typeVersion}, ${field})`,
			input: { workflowData: workflow(typeVersion, operation, field, options) },
			trigger: { mode: 'manual', input: { json: { a: 1 } } },
			output: { nodeData: { 'Item Lists': [[{ json: { out: [] } }]] } },
		});
	}
});
