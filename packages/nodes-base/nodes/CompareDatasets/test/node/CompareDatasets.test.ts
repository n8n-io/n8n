import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import type { IExecuteFunctions, INode, INodeExecutionData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { CompareDatasets } from '../../CompareDatasets.node';

describe('Test Compare Datasets Node', () => {
	new NodeTestHarness().setupTests();

	it('should exclude nested skipped path without skipping literal dotted sibling keys in v2.3 execute', async () => {
		const inputA: INodeExecutionData[] = [
			{
				json: {
					id: 1,
					meta: {
						stats: { at: 1 },
						'stats.at': 'paid',
					},
				},
			},
		];
		const inputB: INodeExecutionData[] = [{ json: { id: 1 } }];

		const executeFns = mock<IExecuteFunctions>({
			getNode: () => mock<INode>({ typeVersion: 2.3 }),
			getInputData: (inputIndex?: number) => (inputIndex === 0 ? inputA : inputB),
		});
		executeFns.getNodeParameter.mockImplementation((parameterName: string) => {
			switch (parameterName) {
				case 'mergeByFields.values':
					return [{ field1: 'id', field2: 'id' }];
				case 'options':
					return {
						disableDotNotation: false,
						skipFields: 'meta.stats.at',
					};
				case 'fuzzyCompare':
					return true;
				case 'resolve':
					return 'includeBoth';
				default:
					return undefined;
			}
		});

		const [inAOnly, same, different, inBOnly] = await new CompareDatasets().execute.call(
			executeFns,
		);

		expect(inAOnly).toHaveLength(0);
		expect(same).toHaveLength(0);
		expect(different).toHaveLength(1);
		expect(inBOnly).toHaveLength(0);
		expect(different[0].json.different).toEqual({
			meta: {
				inputA: {
					stats: {},
					'stats.at': 'paid',
				},
				inputB: null,
			},
		});
		expect(different[0].json.skipped).toEqual(
			expect.objectContaining({
				meta: expect.objectContaining({
					inputA: {
						stats: { at: 1 },
					},
				}),
			}),
		);
	});
});
