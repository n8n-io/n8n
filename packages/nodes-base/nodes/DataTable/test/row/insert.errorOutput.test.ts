import { WorkflowExecute, type ExecutionLifecycleHooks } from 'n8n-core';
import {
	ExpressionError,
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	Workflow,
} from 'n8n-workflow';
import type {
	DataTableProxyProvider,
	IDataTableProjectService,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeTypes,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { ManualTrigger } from '../../../ManualTrigger/ManualTrigger.node';
import { router } from '../../actions/router';
import { DataTable } from '../../DataTable.node';
import { DATA_TABLE_ID_FIELD } from '../../common/fields';

const node: INode = {
	id: 'test',
	name: 'Data table',
	type: 'n8n-nodes-base.dataTable',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: {},
};

const validItems: INodeExecutionData[] = [
	{ json: { answers_received: 1 } },
	{ json: { answers_received: 2 } },
];
const invalidItems: INodeExecutionData[] = [
	validItems[0],
	{ json: { answers_received: 'TEST_ERROR' } },
	validItems[1],
];
const insertedRows = [
	{ id: 1, answers_received: 1 },
	{ id: 2, answers_received: 2 },
];
const tableIdExpression = '={{ "table123" }}';
const getRows = insertedRows.map((row) => ({
	...row,
	createdAt: new Date('2026-01-01T00:00:00Z'),
	updatedAt: new Date('2026-01-01T00:00:00Z'),
}));
const expectedGetRows = getRows.map((row) => ({
	...row,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
}));

function makeCtx(items: INodeExecutionData[], rawTableId = 'table123', continueOnFail = true) {
	const validationError = new ExpressionError("Invalid input for 'answers_received' [item 1]", {
		description: "'answers_received' expects a number but we got 'TEST_ERROR'",
		runIndex: 0,
		itemIndex: 1,
		nodeCause: node.name,
	});
	const ctx = mockDeep<IExecuteFunctions>();
	const proxy = mockDeep<IDataTableProjectService>();
	ctx.getNode.mockReturnValue(node);
	// ExecuteContext takes an input index, not an item index. Data table has one input.
	ctx.getInputData.mockImplementation((inputIndex = 0) => (inputIndex === 0 ? items : []));
	ctx.continueOnFail.mockReturnValue(continueOnFail);
	ctx.getNodeParameter.mockImplementation((name, itemIndex, fallback, options) => {
		if (name === 'resource') return 'row';
		if (name === 'operation') return 'insert';
		if (name === DATA_TABLE_ID_FIELD) return { mode: 'id', value: 'table123' };
		if (name === `${DATA_TABLE_ID_FIELD}.value` && options?.rawExpressions) return rawTableId;
		if (name === 'columns.mappingMode') return 'defineBelow';
		if (name === 'columns.value') {
			const value = { ...items[itemIndex].json };
			if (value.answers_received === 'TEST_ERROR') throw validationError;
			return value;
		}
		return fallback;
	});
	ctx.helpers.getDataTableProxy = vi.fn().mockResolvedValue(proxy);
	ctx.helpers.constructExecutionMetaData.mockImplementation((data, { itemData }) =>
		data.map(({ json }) => ({ json, pairedItem: itemData })),
	);
	return { ctx, insertRows: proxy.insertRows, validationError };
}

async function runRowWorkflow(
	tableId: string,
	proxy: IDataTableProjectService,
	items = invalidItems,
	operation: 'insert' | 'get' = 'insert',
	onError: 'continueErrorOutput' | 'continueRegularOutput' = 'continueErrorOutput',
) {
	const trigger: INode = {
		...node,
		id: 'trigger',
		name: 'Manual Trigger',
		type: 'n8n-nodes-base.manualTrigger',
		typeVersion: 1,
	};
	const rowNode: INode = {
		...node,
		onError,
		parameters: {
			resource: 'row',
			operation,
			[DATA_TABLE_ID_FIELD]: {
				__rl: true,
				mode: tableId.startsWith('=') ? 'id' : 'list',
				value: tableId,
			},
			columns: {
				mappingMode: 'defineBelow',
				value: { answers_received: '={{ $json.answers_received }}' },
				schema: [{ id: 'answers_received', displayName: 'answers_received', type: 'number' }],
			},
		},
	};
	const workflow = new Workflow({
		id: 'test',
		nodes: [trigger, rowNode],
		connections: {
			[trigger.name]: {
				main: [[{ node: rowNode.name, type: NodeConnectionTypes.Main, index: 0 }]],
			},
		},
		active: false,
		nodeTypes: mock<INodeTypes>({
			getByNameAndVersion: (type) =>
				type === trigger.type ? new ManualTrigger() : new DataTable(),
		}),
	});
	// NodeTestHarness cannot inject a table proxy and its assertions discard pairedItem.
	// Use the real executor so these tests can inspect both outputs and item links.
	const additionalData = mock<IWorkflowExecuteAdditionalData>({
		hooks: mock<ExecutionLifecycleHooks>({ runHook: async () => {} }),
		currentNodeExecutionIndex: 0,
		currentNodeParameters: undefined,
		encryptedRunnerIdentity: undefined,
		evalNodeMockHandler: undefined,
		formWaitingBaseUrl: 'http://localhost/form-waiting',
		parentCallbackManager: undefined,
		restartExecutionId: undefined,
		ssrfBridge: undefined,
		webhookWaitingBaseUrl: 'http://localhost/webhook-waiting',
		'data-table': {
			dataTableProxyProvider: mock<DataTableProxyProvider>({
				getDataTableProxy: async () => proxy,
			}),
		},
	});
	const executor = new WorkflowExecute(additionalData, 'manual');
	return await executor.run({ workflow, startNode: trigger, pinData: { [trigger.name]: items } });
}

function expectValidationError(item: INodeExecutionData) {
	const message = "Invalid input for 'answers_received' [item 1]";
	expect(item.json).toEqual({ error: message });
	expect(item.error).toBeInstanceOf(NodeOperationError);
	expect(item.error?.cause).toMatchObject({ name: 'ExpressionError', message });
	expect(item.error?.message).toBe(message);
	expect(item.error?.description).toContain('TEST_ERROR');
}

describe('Data table row errors', () => {
	describe('per-item get errors', () => {
		it.each([0, 1, 2])(
			'pairs a later failure to its input after %i earlier result rows',
			async (count) => {
				const proxy = mockDeep<IDataTableProjectService>();
				const data = getRows.slice(0, count);
				proxy.getManyRowsAndCount
					.mockResolvedValueOnce({ data, count })
					.mockRejectedValueOnce(new Error('Get failed'));
				const result = await runRowWorkflow('table123', proxy, validItems, 'get');
				expect(result.data.resultData.error).toBeUndefined();
				const [success, failed] = result.data.resultData.runData[node.name][0].data!.main;
				expect(success?.map((item) => item.json)).toEqual(expectedGetRows.slice(0, count));
				expect(success?.map((item) => item.pairedItem)).toEqual(data.map(() => ({ item: 0 })));
				expect(failed).toHaveLength(1);
				expect(failed?.[0].pairedItem).toEqual({ item: 1 });
				expect(failed?.[0].json.error).toBe('Get failed');
			},
		);

		it('preserves the failed input pairing when continuing on the regular output', async () => {
			const proxy = mockDeep<IDataTableProjectService>();
			proxy.getManyRowsAndCount
				.mockResolvedValueOnce({ data: getRows, count: 2 })
				.mockRejectedValueOnce(new Error('Get failed'));
			const result = await runRowWorkflow(
				'table123',
				proxy,
				validItems,
				'get',
				'continueRegularOutput',
			);
			expect(result.data.resultData.error).toBeUndefined();
			const outputs = result.data.resultData.runData[node.name][0].data!.main;
			expect(outputs).toHaveLength(1);
			expect(outputs[0]?.map((item) => item.pairedItem)).toEqual([
				{ item: 0 },
				{ item: 0 },
				{ item: 1 },
			]);
			expect(outputs[0]?.map((item) => item.json)).toEqual([
				...expectedGetRows,
				{ error: 'Get failed' },
			]);
		});
	});

	describe('bulk insert', () => {
		it('inserts valid inputs in one batch and leaves the error output empty', async () => {
			const proxy = mockDeep<IDataTableProjectService>();
			proxy.insertRows.mockResolvedValueOnce(insertedRows);

			const result = await runRowWorkflow('table123', proxy, validItems);

			expect(result.data.resultData.error).toBeUndefined();
			expect(proxy.insertRows).toHaveBeenCalledExactlyOnceWith(
				validItems.map((item) => item.json),
				'all',
			);
			const [success, failed] = result.data.resultData.runData[node.name][0].data!.main;
			expect(success?.map((item) => item.json)).toEqual(insertedRows);
			expect(failed).toEqual([]);
		});

		it('marks every input item as failed when a mapped value is invalid', async () => {
			const proxy = mockDeep<IDataTableProjectService>();
			const result = await runRowWorkflow('table123', proxy);

			expect(proxy.insertRows).not.toHaveBeenCalled();
			expect(result.data.resultData.error).toBeUndefined();
			expect(result.status).toBe('success');
			const [success, failed] = result.data.resultData.runData[node.name][0].data!.main;
			expect(success).toEqual([]);
			expect(failed?.map((item) => item.pairedItem)).toEqual([
				{ item: 0 },
				{ item: 1 },
				{ item: 2 },
			]);
			for (const item of failed ?? []) expectValidationError(item);

			proxy.insertRows.mockRejectedValueOnce(undefined);
			const nonErrorRun = await runRowWorkflow('table123', proxy, validItems);
			expect(proxy.insertRows).toHaveBeenCalledExactlyOnceWith(
				validItems.map((item) => item.json),
				'all',
			);
			expect(nonErrorRun.data.resultData.error).toBeUndefined();
			const [inserted, rejected] = nonErrorRun.data.resultData.runData[node.name][0].data!.main;
			expect(inserted).toEqual([]);
			expect(rejected).toHaveLength(2);
			for (const item of rejected ?? []) expect(item.error).toBeInstanceOf(NodeOperationError);
		});

		it('attaches the original typed error to every input item', async () => {
			const { ctx, insertRows } = makeCtx(validItems);
			const apiError = new NodeApiError(node, { message: 'Insert failed' });
			insertRows.mockRejectedValue(apiError);

			const [result] = await router.call(ctx);

			expect(insertRows).toHaveBeenCalledExactlyOnceWith(
				validItems.map((item) => item.json),
				'all',
			);
			expect(result.map((item) => item.json)).toEqual(validItems);
			for (const item of result) expect(item.error).toBe(apiError);
		});

		it('rethrows the original validation error in Stop Workflow mode', async () => {
			const { ctx, insertRows, validationError } = makeCtx(invalidItems, 'table123', false);

			await expect(router.call(ctx)).rejects.toBe(validationError);
			expect(insertRows).not.toHaveBeenCalled();
		});
	});

	describe('per-item insert', () => {
		it('marks a later invalid item as failed and inserts valid items on either side', async () => {
			const proxy = mockDeep<IDataTableProjectService>();
			proxy.insertRows.mockResolvedValueOnce([insertedRows[0]]);
			proxy.insertRows.mockResolvedValueOnce([insertedRows[1]]);

			const result = await runRowWorkflow(tableIdExpression, proxy);

			expect(result.data.resultData.error).toBeUndefined();
			expect(proxy.insertRows.mock.calls).toEqual([
				[[validItems[0].json], 'all'],
				[[validItems[1].json], 'all'],
			]);
			const [success, failed] = result.data.resultData.runData[node.name][0].data!.main;
			expect(success?.map((item) => item.json)).toEqual(insertedRows);
			expect(failed).toHaveLength(1);
			expect(failed?.[0].pairedItem).toEqual({ item: 1 });
			expectValidationError(failed![0]);

			const { ctx, insertRows } = makeCtx(validItems, tableIdExpression);
			insertRows.mockRejectedValueOnce(null).mockResolvedValueOnce([insertedRows[1]]);
			const [output] = await router.call(ctx);
			expect(output).toEqual([
				{
					json: validItems[0].json,
					pairedItem: { item: 0 },
					error: expect.any(NodeOperationError),
				},
				{ json: insertedRows[1], pairedItem: { item: 1 } },
			]);
		});

		it('attaches the original typed error when the first item fails', async () => {
			const { ctx, insertRows } = makeCtx(validItems, tableIdExpression);
			const operationError = new NodeOperationError(node, 'Insert failed');
			insertRows.mockRejectedValueOnce(operationError).mockResolvedValueOnce([insertedRows[1]]);

			const [result] = await router.call(ctx);

			expect(result).toHaveLength(2);
			expect(result[0].json).toEqual(validItems[0].json);
			expect(result[0].error).toBe(operationError);
			expect(result[1].json).toEqual(insertedRows[1]);
			expect(result[1].error).toBeUndefined();
		});

		it('keeps the existing failure when a typed error occurs on a later item', async () => {
			const { ctx, insertRows } = makeCtx(validItems, tableIdExpression);
			const operationError = new NodeOperationError(node, 'Insert failed');
			insertRows.mockResolvedValueOnce([insertedRows[0]]).mockRejectedValueOnce(operationError);

			await expect(router.call(ctx)).rejects.toThrow(TypeError);
			expect(insertRows).toHaveBeenCalledTimes(2);
		});

		it('rethrows the original validation error in Stop Workflow mode', async () => {
			const { ctx, insertRows, validationError } = makeCtx(invalidItems, tableIdExpression, false);
			insertRows.mockResolvedValueOnce([insertedRows[0]]);

			await expect(router.call(ctx)).rejects.toBe(validationError);
			expect(insertRows).toHaveBeenCalledExactlyOnceWith([validItems[0].json], 'all');
		});
	});
});
