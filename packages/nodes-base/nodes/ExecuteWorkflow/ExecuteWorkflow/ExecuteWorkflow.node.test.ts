import { mock } from 'vitest-mock-extended';
import type { IExecuteFunctions, IWorkflowDataProxyData, INode } from 'n8n-workflow';

import { ExecuteWorkflow } from './ExecuteWorkflow.node';
import { getWorkflowInfo } from './GenericFunctions';
import type { Mock } from 'vitest';

vi.mock('./GenericFunctions');
vi.mock('../../../utils/utilities');

describe('ExecuteWorkflow', () => {
	const executeWorkflow = new ExecuteWorkflow();
	const executeFunctions = mock<IExecuteFunctions>({
		getNodeParameter: vi.fn(),
		getExecutionCancelSignal: vi.fn(),
		getInputData: vi.fn(),
		getWorkflowDataProxy: vi.fn(),
		executeWorkflow: vi.fn(),
		continueOnFail: vi.fn(),
		setMetadata: vi.fn(),
		getNode: vi.fn(),
	});

	beforeEach(() => {
		vi.clearAllMocks();
		executeFunctions.getInputData.mockReturnValue([{ json: { key: 'value' } }]);
		executeFunctions.getWorkflowDataProxy.mockReturnValue({
			$workflow: { id: 'workflowId' },
			$execution: { id: 'executionId' },
		} as unknown as IWorkflowDataProxyData);
	});

	test('should document pass-through and declared workflow input mappings for the builder', () => {
		const workflowInputs = executeWorkflow.description.properties.find(
			(property) => property.name === 'workflowInputs',
		);
		const propertyHint = workflowInputs?.builderHint?.propertyHint;
		const mappingPatterns = executeWorkflow.description.builderHint?.extraTypeDefContent
			?.map(({ content }) => content)
			.join('\n');

		expect(propertyHint).toContain('temporary UI initialization state');
		expect(propertyHint).toContain('must never be emitted');
		expect(propertyHint).toContain("trigger is set to 'Accept all data'");
		expect(propertyHint).toContain('Omit workflowInputs');
		expect(propertyHint).toContain('value and schema fields exactly match');
		expect(mappingPatterns).toContain('Omit workflowInputs from parameters');
		expect(mappingPatterns).toContain("orderId: expr('{{ $json.id }}')");
		expect(mappingPatterns).toContain("amount: expr('{{ $json.total }}')");
		expect(mappingPatterns).toContain("id: 'orderId'");
		expect(mappingPatterns).toContain("type: 'string'");
		expect(mappingPatterns).toContain("id: 'amount'");
		expect(mappingPatterns).toContain("type: 'number'");
		expect(mappingPatterns).toContain('matchingColumns: []');
		expect(mappingPatterns).toContain('attemptToConvertTypes: false');
		expect(mappingPatterns).not.toContain('convertFieldsToString');
	});

	test('should execute workflow in "each" mode and wait for sub-workflow completion', async () => {
		executeFunctions.getNodeParameter
			.mockReturnValueOnce('database') // source
			.mockReturnValueOnce('each') // mode
			.mockReturnValueOnce({}) // workflowInputs.value
			.mockReturnValueOnce([]) // workflowInputs.schema
			.mockReturnValueOnce(true); // waitForSubWorkflow

		executeFunctions.getInputData.mockReturnValue([{ json: { key: 'value' } }]);
		executeFunctions.getWorkflowDataProxy.mockReturnValue({
			$workflow: { id: 'workflowId' },
			$execution: { id: 'executionId' },
		} as unknown as IWorkflowDataProxyData);
		(getWorkflowInfo as Mock).mockResolvedValue({ id: 'subWorkflowId' });
		(executeFunctions.executeWorkflow as Mock).mockResolvedValue({
			executionId: 'subExecutionId',
			data: [[{ json: { key: 'subValue' } }]],
		});

		const result = await executeWorkflow.execute.call(executeFunctions);

		expect(result).toEqual([
			[
				{
					json: { key: 'subValue' },
					pairedItem: { item: 0 },
					metadata: {
						subExecution: { workflowId: 'subWorkflowId', executionId: 'subExecutionId' },
					},
				},
			],
		]);

		// Verify shouldResume is set correctly
		expect(executeFunctions.executeWorkflow).toHaveBeenCalledWith(
			{ id: 'subWorkflowId' },
			[{ json: { key: 'value' }, index: 0, pairedItem: { item: 0 }, binary: undefined }],
			undefined,
			{
				parentExecution: {
					executionId: 'executionId',
					workflowId: 'workflowId',
					shouldResume: true,
				},
			},
		);
	});

	describe('cancellation in each mode', () => {
		let parent: AbortController;

		beforeEach(() => {
			parent = new AbortController();
			executeFunctions.getExecutionCancelSignal.mockReturnValue(parent.signal);
			executeFunctions.continueOnFail.mockReturnValue(true);
			executeFunctions.getNode.mockReturnValue(mock<INode>({ typeVersion: 1.3 }));
			executeFunctions.getInputData.mockReturnValue([{ json: {} }, { json: {} }]);
			executeFunctions.getNodeParameter
				.mockReturnValueOnce('database')
				.mockReturnValueOnce('each')
				.mockReturnValueOnce({})
				.mockReturnValueOnce({})
				.mockReturnValueOnce([])
				.mockReturnValueOnce(true);
			vi.mocked(getWorkflowInfo).mockResolvedValue({ id: 'child' });
		});

		afterEach(() => {
			executeFunctions.getExecutionCancelSignal.mockReset();
		});

		test('does not start the next item after the parent stops', async () => {
			executeFunctions.executeWorkflow.mockImplementationOnce(async () => {
				parent.abort();
				return await Promise.resolve({ executionId: 'child-1', data: [[]] });
			});

			await expect(executeWorkflow.execute.call(executeFunctions)).rejects.toThrow(
				'The execution was canceled',
			);
			expect(executeFunctions.executeWorkflow).toHaveBeenCalledTimes(1);
		});

		test('continues on failure for child errors when the parent is not canceled', async () => {
			executeFunctions.getNodeParameter.mockReturnValueOnce(true);
			executeFunctions.executeWorkflow
				.mockRejectedValueOnce(new Error('Child timed out'))
				.mockResolvedValueOnce({ executionId: 'child-2', data: [[{ json: { ok: true } }]] });

			const result = await executeWorkflow.execute.call(executeFunctions);

			expect(executeFunctions.executeWorkflow).toHaveBeenCalledTimes(2);
			expect(result[0][0]).toMatchObject({ json: { error: 'Child timed out' } });
			expect(result[0][1]).toMatchObject({ json: { ok: true } });
		});

		test('propagates a wrapped child error when the parent stops', async () => {
			const error = new Error('Child stopped');
			executeFunctions.executeWorkflow.mockImplementationOnce(async () => {
				parent.abort();
				return await Promise.reject(error);
			});

			await expect(executeWorkflow.execute.call(executeFunctions)).rejects.toBe(error);
			expect(executeFunctions.executeWorkflow).toHaveBeenCalledTimes(1);
		});
	});

	test('should execute workflow in "once" mode and not wait for sub-workflow completion', async () => {
		executeFunctions.getNodeParameter
			.mockReturnValueOnce('database') // source
			.mockReturnValueOnce('once') // mode
			.mockReturnValueOnce({}) // workflowInputs.value
			.mockReturnValueOnce([]) // workflowInputs.schema
			.mockReturnValueOnce(false); // waitForSubWorkflow

		executeFunctions.getInputData.mockReturnValue([{ json: { key: 'value' } }]);
		(getWorkflowInfo as Mock).mockResolvedValue({ id: 'subWorkflowId' });

		executeFunctions.executeWorkflow.mockResolvedValue({
			executionId: 'subExecutionId',
			data: [[{ json: { key: 'subValue' } }]],
		});

		const result = await executeWorkflow.execute.call(executeFunctions);

		expect(result).toEqual([
			[{ json: { key: 'value' }, index: 0, pairedItem: { item: 0 }, binary: undefined }],
		]);

		// Verify shouldResume is set to false
		expect(executeFunctions.executeWorkflow).toHaveBeenCalledWith(
			{ id: 'subWorkflowId' },
			[{ json: { key: 'value' }, index: 0, pairedItem: { item: 0 }, binary: undefined }],
			undefined,
			{
				doNotWaitToFinish: true,
				parentExecution: {
					executionId: 'executionId',
					workflowId: 'workflowId',
					shouldResume: false,
				},
			},
		);
	});

	test('should handle errors and continue on fail, no items, < 1.3 version', async () => {
		executeFunctions.getNodeParameter
			.mockReturnValueOnce('database') // source
			.mockReturnValueOnce('each') // mode
			.mockReturnValueOnce({}) // workflowInputs.value
			.mockReturnValueOnce([]) // workflowInputs.schema
			.mockReturnValueOnce(true); // waitForSubWorkflow

		executeFunctions.getNode.mockReturnValue({ typeVersion: 1.2 } as INode);

		(getWorkflowInfo as Mock).mockRejectedValue(new Error('Test error'));
		(executeFunctions.continueOnFail as Mock).mockReturnValue(true);

		const result = await executeWorkflow.execute.call(executeFunctions);

		expect(result).toEqual([[{ json: { error: 'Test error' }, pairedItem: { item: 0 } }]]);
	});

	test('should handle errors and continue on fail, multiple items, < 1.3 version', async () => {
		executeFunctions.getNodeParameter
			.mockReturnValueOnce('database') // source
			.mockReturnValueOnce('each') // mode
			.mockReturnValueOnce({}) // workflowInputs.value (item 0)
			.mockReturnValueOnce({}) // workflowInputs.value (item 1)
			.mockReturnValueOnce({}) // workflowInputs.value (item 2)
			.mockReturnValueOnce([]) // workflowInputs.schema
			.mockReturnValueOnce(true) // waitForSubWorkflow (item 0)
			.mockReturnValueOnce(true) // waitForSubWorkflow (item 1)
			.mockReturnValueOnce(true); // waitForSubWorkflow (item 2)

		executeFunctions.getNode.mockReturnValue({ typeVersion: 1.2 } as INode);
		executeFunctions.getInputData.mockReturnValueOnce([
			{ json: { key: '1' } },
			{ json: { key: '2' } },
			{ json: { key: '3' } },
		]);

		(getWorkflowInfo as Mock).mockRejectedValue(new Error('Test error'));
		(executeFunctions.continueOnFail as Mock).mockReturnValue(true);

		const result = await executeWorkflow.execute.call(executeFunctions);

		expect(result).toEqual([
			[{ json: { error: 'Test error' }, pairedItem: { item: 0 }, metadata: undefined }],
			[{ json: { error: 'Test error' }, pairedItem: { item: 1 }, metadata: undefined }],
			[{ json: { error: 'Test error' }, pairedItem: { item: 2 }, metadata: undefined }],
		]);
	});

	test('should handle errors and continue on fail, no items, >= 1.3 version', async () => {
		executeFunctions.getNodeParameter
			.mockReturnValueOnce('database') // source
			.mockReturnValueOnce('each') // mode
			.mockReturnValueOnce({}) // workflowInputs.value
			.mockReturnValueOnce([]) // workflowInputs.schema
			.mockReturnValueOnce(true); // waitForSubWorkflow

		executeFunctions.getNode.mockReturnValue({ typeVersion: 1.3 } as INode);

		(getWorkflowInfo as Mock).mockRejectedValue(new Error('Test error'));
		(executeFunctions.continueOnFail as Mock).mockReturnValue(true);

		const result = await executeWorkflow.execute.call(executeFunctions);

		expect(result).toEqual([[{ json: { error: 'Test error' }, pairedItem: { item: 0 } }]]);
	});

	test('should handle errors and continue on fail, multiple items, >= 1.3 version', async () => {
		executeFunctions.getNodeParameter
			.mockReturnValueOnce('database') // source
			.mockReturnValueOnce('each') // mode
			.mockReturnValueOnce({}) // workflowInputs.value (item 0)
			.mockReturnValueOnce({}) // workflowInputs.value (item 1)
			.mockReturnValueOnce({}) // workflowInputs.value (item 2)
			.mockReturnValueOnce([]) // workflowInputs.schema
			.mockReturnValueOnce(true) // waitForSubWorkflow (item 0)
			.mockReturnValueOnce(true) // waitForSubWorkflow (item 1)
			.mockReturnValueOnce(true); // waitForSubWorkflow (item 2)

		executeFunctions.getNode.mockReturnValue({ typeVersion: 1.3 } as INode);
		executeFunctions.getInputData.mockReturnValueOnce([
			{ json: { key: '1' } },
			{ json: { key: '2' } },
			{ json: { key: '3' } },
		]);

		(getWorkflowInfo as Mock).mockRejectedValue(new Error('Test error'));
		(executeFunctions.continueOnFail as Mock).mockReturnValue(true);

		const result = await executeWorkflow.execute.call(executeFunctions);

		expect(result).toEqual([
			[
				{ json: { error: 'Test error' }, pairedItem: { item: 0 }, metadata: undefined },
				{ json: { error: 'Test error' }, pairedItem: { item: 1 }, metadata: undefined },
				{ json: { error: 'Test error' }, pairedItem: { item: 2 }, metadata: undefined },
			],
		]);
	});

	test('should throw error if not continuing on fail', async () => {
		executeFunctions.getNodeParameter
			.mockReturnValueOnce('database') // source
			.mockReturnValueOnce('each') // mode
			.mockReturnValueOnce({}) // workflowInputs.value
			.mockReturnValueOnce([]) // workflowInputs.schema
			.mockReturnValueOnce(true); // waitForSubWorkflow

		(getWorkflowInfo as Mock).mockRejectedValue(new Error('Test error'));
		(executeFunctions.continueOnFail as Mock).mockReturnValue(false);

		await expect(executeWorkflow.execute.call(executeFunctions)).rejects.toThrow(
			'Error executing workflow with item at index 0',
		);
	});
});
