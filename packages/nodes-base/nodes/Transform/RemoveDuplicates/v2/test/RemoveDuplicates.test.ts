import {
	NodeOperationError,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeTypeBaseDescription,
} from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { RemoveDuplicatesV2 } from '../RemoveDuplicatesV2.node';

describe('RemoveDuplicatesV2', () => {
	let node: RemoveDuplicatesV2;
	let executeFunctions: IExecuteFunctions;

	beforeEach(() => {
		const baseDescription: INodeTypeBaseDescription = {
			displayName: 'Remove Duplicates',
			name: 'removeDuplicates',
			icon: 'node:remove-duplicates',
			group: ['transform'],
			description: 'Delete items with matching field values',
		};
		node = new RemoveDuplicatesV2(baseDescription);
		executeFunctions = mock<IExecuteFunctions>();
		executeFunctions.helpers = {
			checkProcessedAndRecord: vi.fn(),
			clearAllProcessedItems: vi.fn(),
		} as any;
		executeFunctions.getInputData = vi.fn();
		executeFunctions.getNodeParameter = vi.fn();
	});

	it('should Remove items repeated within current input based on all fields', async () => {
		const items: INodeExecutionData[] = [
			{ json: { id: 1, name: 'John' } },
			{ json: { id: 2, name: 'Jane' } },
			{ json: { id: 1, name: 'John' } },
		];

		(executeFunctions.getInputData as Mock<any>).mockReturnValue(items);
		(executeFunctions.getNodeParameter as Mock).mockImplementation((paramName: string) => {
			if (paramName === 'operation') return 'removeDuplicateInputItems';
			if (paramName === 'compare') return 'allFields';
			return undefined;
		});

		const result = await node.execute.call(executeFunctions);
		expect(result).toHaveLength(1);
		expect(result[0]).toHaveLength(2);
		expect(result[0][0].json).toEqual({ id: 1, name: 'John' });
		expect(result[0][1].json).toEqual({ id: 2, name: 'Jane' });
	});

	it('should Remove items repeated within current input based on selected fields', async () => {
		const items: INodeExecutionData[] = [
			{ json: { id: 1, name: 'John' } },
			{ json: { id: 2, name: 'Jane' } },
			{ json: { id: 1, name: 'Doe' } },
		];

		(executeFunctions.getNode as Mock).mockReturnValue({ typeVersion: 2 });
		(executeFunctions.getInputData as Mock).mockReturnValue(items);
		(executeFunctions.getNodeParameter as Mock).mockImplementation((paramName: string) => {
			if (paramName === 'operation') return 'removeDuplicateInputItems';
			if (paramName === 'compare') return 'selectedFields';
			if (paramName === 'fieldsToCompare') return 'id';
			return undefined;
		});

		const result = await node.execute.call(executeFunctions);
		expect(result).toHaveLength(1);
		expect(result[0]).toHaveLength(2);
		expect(result[0][0].json).toEqual({ id: 1, name: 'John' });
		expect(result[0][1].json).toEqual({ id: 2, name: 'Jane' });
	});

	it('should remove items seen in previous executions', async () => {
		const items: INodeExecutionData[] = [
			{ json: { id: 1, name: 'John' } },
			{ json: { id: 2, name: 'Jane' } },
			{ json: { id: 3, name: 'Doe' } },
		];

		(executeFunctions.getNode as Mock).mockReturnValue({ typeVersion: 2 });
		(executeFunctions.getInputData as Mock).mockReturnValue(items);
		(executeFunctions.getNodeParameter as Mock).mockImplementation(
			(paramName: string, itemIndex: number) => {
				if (paramName === 'operation') return 'removeItemsSeenInPreviousExecutions';
				if (paramName === 'logic') return 'removeItemsWithAlreadySeenKeyValues';
				if (paramName === 'dedupeValue' && itemIndex === 0) return 1;
				if (paramName === 'dedupeValue' && itemIndex === 1) return 2;
				if (paramName === 'dedupeValue' && itemIndex === 2) return 3;
				if (paramName === 'options.scope') return 'node';
				if (paramName === 'options.historySize') return 10;
			},
		);
		executeFunctions.helpers.getProcessedDataCount = vi.fn().mockReturnValue(3);
		(executeFunctions.helpers.checkProcessedAndRecord as Mock).mockReturnValue({
			new: [1, 3],
			processed: [2],
		});

		const result = await node.execute.call(executeFunctions);
		expect(result).toHaveLength(2);
		expect(result[0]).toHaveLength(2);
		expect(result[1]).toHaveLength(1);
		expect(result[0][0].json).toEqual({ id: 1, name: 'John' });
		expect(result[0][1].json).toEqual({ id: 3, name: 'Doe' });
	});

	it('should continue processing when total processed data count reaches history size', async () => {
		const items: INodeExecutionData[] = [
			{ json: { id: 101, name: 'Item 1' } },
			{ json: { id: 102, name: 'Item 2' } },
		];

		(executeFunctions.getNode as Mock).mockReturnValue({ typeVersion: 2 });
		(executeFunctions.getInputData as Mock).mockReturnValue(items);
		(executeFunctions.getNodeParameter as Mock).mockImplementation(
			(paramName: string, itemIndex: number) => {
				if (paramName === 'operation') return 'removeItemsSeenInPreviousExecutions';
				if (paramName === 'logic') return 'removeItemsWithAlreadySeenKeyValues';
				if (paramName === 'dedupeValue' && itemIndex === 0) return 101;
				if (paramName === 'dedupeValue' && itemIndex === 1) return 102;
				if (paramName === 'options.scope') return 'node';
				if (paramName === 'options.historySize') return 10;
			},
		);
		// Simulate history already reaching capacity (10 items stored)
		executeFunctions.helpers.getProcessedDataCount = vi.fn().mockReturnValue(10);
		(executeFunctions.helpers.checkProcessedAndRecord as Mock).mockReturnValue({
			new: [101, 102],
			processed: [],
		});

		const result = await node.execute.call(executeFunctions);
		expect(result).toHaveLength(2);
		expect(result[0]).toHaveLength(2);
		expect(result[1]).toHaveLength(0);
		expect(result[0][0].json).toEqual({ id: 101, name: 'Item 1' });
		expect(result[0][1].json).toEqual({ id: 102, name: 'Item 2' });
	});

	it('should throw NodeOperationError if distinct dedupe keys in input exceed history size', async () => {
		const items: INodeExecutionData[] = [
			{ json: { id: 1 } },
			{ json: { id: 2 } },
			{ json: { id: 3 } },
		];

		(executeFunctions.getNode as Mock).mockReturnValue({ typeVersion: 2 });
		(executeFunctions.getInputData as Mock).mockReturnValue(items);
		(executeFunctions.getNodeParameter as Mock).mockImplementation(
			(paramName: string, itemIndex: number) => {
				if (paramName === 'operation') return 'removeItemsSeenInPreviousExecutions';
				if (paramName === 'logic') return 'removeItemsWithAlreadySeenKeyValues';
				if (paramName === 'dedupeValue') return items[itemIndex].json.id;
				if (paramName === 'options.scope') return 'node';
				if (paramName === 'options.historySize') return 2;
			},
		);

		await expect(node.execute.call(executeFunctions)).rejects.toThrow(NodeOperationError);
		await expect(node.execute.call(executeFunctions)).rejects.toThrow(
			'The number of items to be processed exceeds the maximum history size. Please increase the history size or reduce the number of items to be processed.',
		);
	});

	it('should process batch when total items exceed history size but distinct dedupe keys do not', async () => {
		const items: INodeExecutionData[] = [
			{ json: { id: 1, type: 'A' } },
			{ json: { id: 2, type: 'A' } },
			{ json: { id: 3, type: 'B' } },
			{ json: { id: 4, type: 'B' } },
		];

		(executeFunctions.getNode as Mock).mockReturnValue({ typeVersion: 2 });
		(executeFunctions.getInputData as Mock).mockReturnValue(items);
		(executeFunctions.getNodeParameter as Mock).mockImplementation(
			(paramName: string, itemIndex: number) => {
				if (paramName === 'operation') return 'removeItemsSeenInPreviousExecutions';
				if (paramName === 'logic') return 'removeItemsWithAlreadySeenKeyValues';
				if (paramName === 'dedupeValue') return items[itemIndex].json.type;
				if (paramName === 'options.scope') return 'node';
				if (paramName === 'options.historySize') return 2;
			},
		);
		executeFunctions.helpers.getProcessedDataCount = vi.fn().mockReturnValue(2);
		(executeFunctions.helpers.checkProcessedAndRecord as Mock).mockReturnValue({
			new: ['A', 'B'],
			processed: [],
		});

		const result = await node.execute.call(executeFunctions);
		expect(result).toHaveLength(2);
		expect(result[0]).toHaveLength(4);
		expect(result[1]).toHaveLength(0);
		expect(executeFunctions.helpers.checkProcessedAndRecord).toHaveBeenCalledWith(
			['A', 'B'],
			'node',
			{ mode: 'entries', maxEntries: 2 },
		);
	});

	it('should clean database when managing key values', async () => {
		const items: INodeExecutionData[] = [
			{ json: { id: 1, name: 'John' } },
			{ json: { id: 2, name: 'Jane' } },
		];

		(executeFunctions.getNode as Mock).mockReturnValue({ typeVersion: 2 });
		(executeFunctions.getInputData as Mock).mockReturnValue(items);
		(executeFunctions.getNodeParameter as Mock).mockImplementation((paramName: string) => {
			if (paramName === 'operation') return 'clearDeduplicationHistory';
			if (paramName === 'mode') return 'cleanDatabase';
			if (paramName === 'options.scope') return 'node';
			return undefined;
		});

		const result = await node.execute.call(executeFunctions);
		expect(result).toHaveLength(1);
		expect(result[0]).toHaveLength(2);
		expect(result[0][0].json).toEqual({ id: 1, name: 'John' });
		expect(result[0][1].json).toEqual({ id: 2, name: 'Jane' });
	});

	it('should remove duplicates when selected field contains null values', async () => {
		const items: INodeExecutionData[] = [
			{ json: { email: 'a@example.com' } },
			{ json: { email: null } },
			{ json: { email: 'b@example.com' } },
			{ json: { email: 'a@example.com' } },
			{ json: { email: null } },
			{ json: { email: 'c@example.com' } },
			{ json: { email: 'a@example.com' } },
			{ json: { email: 'b@example.com' } },
		];

		(executeFunctions.getNode as Mock).mockReturnValue({ typeVersion: 2 });
		(executeFunctions.getInputData as Mock).mockReturnValue(items);
		(executeFunctions.getNodeParameter as Mock).mockImplementation((paramName: string) => {
			if (paramName === 'operation') return 'removeDuplicateInputItems';
			if (paramName === 'compare') return 'selectedFields';
			if (paramName === 'fieldsToCompare') return 'email';
			return undefined;
		});

		const result = await node.execute.call(executeFunctions);
		expect(result).toHaveLength(1);
		expect(result[0].map((item) => item.json.email)).toEqual([
			'a@example.com',
			null,
			'b@example.com',
			'c@example.com',
		]);
	});

	it('should remove duplicates when selected field contains object values', async () => {
		const items: INodeExecutionData[] = [
			{ json: { location: { city: 'Pune' } } },
			{ json: { location: { city: 'Delhi' } } },
			{ json: { location: { city: 'Pune' } } },
			{ json: { location: { city: 'Mumbai' } } },
			{ json: { location: { city: 'Delhi' } } },
		];

		(executeFunctions.getNode as Mock).mockReturnValue({ typeVersion: 2 });
		(executeFunctions.getInputData as Mock).mockReturnValue(items);
		(executeFunctions.getNodeParameter as Mock).mockImplementation((paramName: string) => {
			if (paramName === 'operation') return 'removeDuplicateInputItems';
			if (paramName === 'compare') return 'selectedFields';
			if (paramName === 'fieldsToCompare') return 'location';
			return undefined;
		});

		const result = await node.execute.call(executeFunctions);
		expect(result).toHaveLength(1);
		expect(result[0].map((item) => item.json.location)).toEqual([
			{ city: 'Pune' },
			{ city: 'Delhi' },
			{ city: 'Mumbai' },
		]);
	});
});
