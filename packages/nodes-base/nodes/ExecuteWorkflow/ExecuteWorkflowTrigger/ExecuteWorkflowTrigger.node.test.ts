import get from 'lodash/get';
import { EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, NodeHelpers, Workflow } from 'n8n-workflow';
import type { IExecuteFunctions, INode, INodeTypes } from 'n8n-workflow';
import { mock, type MockProxy } from 'vitest-mock-extended';

import { ExecuteWorkflowTrigger } from './ExecuteWorkflowTrigger.node';

describe('ExecuteWorkflowTrigger', () => {
	const trigger = new ExecuteWorkflowTrigger();
	const child: INode = {
		id: 'trigger',
		name: 'Child',
		type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
		typeVersion: 1.1,
		position: [0, 0],
		parameters: {},
	};
	const workflowOptions = {
		connections: {},
		active: false,
		nodeTypes: mock<INodeTypes>({ getByNameAndVersion: () => trigger }),
	};

	describe('parameter validation', () => {
		it('requires at least one field when v1.1 applies the default input mode', () => {
			const workflow = new Workflow({ ...workflowOptions, nodes: [{ ...child, parameters: {} }] });
			const { description } = trigger;

			const issues = NodeHelpers.getNodeParametersIssues(
				description.properties,
				workflow.nodes.Child,
				description,
			);

			expect(issues?.parameters?.workflowInputs).toEqual(['At least 1 field is required.']);
		});
	});

	describe('execute', () => {
		const input = [{ json: { item: 0, foo: 'bar' } }, { json: { item: 1, foo: 'quz' } }];
		let context: MockProxy<IExecuteFunctions>;

		beforeEach(() => {
			context = mock<IExecuteFunctions>();
			context.getInputData.mockReturnValue(structuredClone(input));
			context.getWorkflow.mockReturnValue({ id: 'child', active: true });
			context.getNodeParameter.mockImplementation((name: string, _index: number, fallback) =>
				get(context.getNode().parameters, name, fallback),
			);
		});

		it.each([
			{ typeVersion: 1, parameters: {} },
			{ typeVersion: 1.1, parameters: { inputSource: 'passthrough' } },
		])('passes all parent data through on v$typeVersion', async ({ typeVersion, parameters }) => {
			const workflow = new Workflow({
				...workflowOptions,
				nodes: [{ ...child, typeVersion, parameters }],
			});
			context.getNode.mockReturnValue(workflow.nodes.Child);

			const result = await trigger.execute.call(context);

			expect(result).toEqual([input]);
		});

		it('keeps only declared fields and sets missing values to null', async () => {
			context.getNode.mockReturnValue({
				...child,
				parameters: {
					inputSource: 'workflowInputs',
					workflowInputs: {
						values: [
							{ name: 'foo', type: 'string' },
							{ name: 'count', type: 'number' },
						],
					},
				},
			});

			const [items] = await trigger.execute.call(context);

			expect(items.map((item) => item.json)).toEqual([
				{ foo: 'bar', count: null },
				{ foo: 'quz', count: null },
			]);
		});

		it('returns no parent JSON fields for an empty JSON example', async () => {
			context.getNode.mockReturnValue({
				...child,
				parameters: { inputSource: 'jsonExample', jsonExample: '{}' },
			});

			const [items] = await trigger.execute.call(context);

			expect(items.map((item) => item.json)).toEqual([{}, {}]);
		});

		it('respects declared fields when the saved trigger omits inputSource', async () => {
			const parameters = { workflowInputs: { values: [{ name: 'item', type: 'number' }] } };
			const workflow = new Workflow({ ...workflowOptions, nodes: [{ ...child, parameters }] });
			context.getNode.mockReturnValue(workflow.nodes.Child);

			const [items] = await trigger.execute.call(context);

			expect(items.map((item) => item.json)).toEqual([{ item: 0 }, { item: 1 }]);
		});
	});
});
