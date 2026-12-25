import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { resolveDataTableId } from '../../common/utils';

const mockNode: INode = {
	id: 'test-node',
	name: 'Test Node',
	type: 'n8n-nodes-base.dataTable',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

describe('resolveDataTableId', () => {
	describe('list mode', () => {
		it('should return the value directly when mode is list', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const resourceLocator = {
				mode: 'list' as const,
				value: 'table-id-123',
			};

			const result = await resolveDataTableId(ctx, resourceLocator);

			expect(result).toBe('table-id-123');
		});

		it('should handle UUIDs in list mode', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const resourceLocator = {
				mode: 'list' as const,
				value: '550e8400-e29b-41d4-a716-446655440000',
			};

			const result = await resolveDataTableId(ctx, resourceLocator);

			expect(result).toBe('550e8400-e29b-41d4-a716-446655440000');
		});
	});

	describe('id mode', () => {
		it('should return the value directly when mode is id', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const resourceLocator = {
				mode: 'id' as const,
				value: 'custom-table-id',
			};

			const result = await resolveDataTableId(ctx, resourceLocator);

			expect(result).toBe('custom-table-id');
		});

		it('should handle numeric IDs in id mode', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const resourceLocator = {
				mode: 'id' as const,
				value: '12345',
			};

			const result = await resolveDataTableId(ctx, resourceLocator);

			expect(result).toBe('12345');
		});
	});

	describe('name mode', () => {
		it('should look up table by name and return its ID', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const mockAggregateProxy = {
				getManyAndCount: vi.fn().mockResolvedValue({
					data: [{ id: 'resolved-table-id', name: 'my table' }],
					count: 1,
				}),
			};

			ctx.helpers = {
				getDataTableAggregateProxy: vi.fn().mockResolvedValue(mockAggregateProxy),
			} as any;

			const resourceLocator = {
				mode: 'name' as const,
				value: 'My Table',
			};

			const result = await resolveDataTableId(ctx, resourceLocator);

			expect(result).toBe('resolved-table-id');
			expect(mockAggregateProxy.getManyAndCount).toHaveBeenCalledWith({
				filter: { name: 'my table' },
				take: 100,
				skip: 0,
			});
		});

		it('should convert table name to lowercase for lookup', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const mockAggregateProxy = {
				getManyAndCount: vi.fn().mockResolvedValue({
					data: [{ id: 'table-id', name: 'customers' }],
					count: 1,
				}),
			};

			ctx.helpers = {
				getDataTableAggregateProxy: vi.fn().mockResolvedValue(mockAggregateProxy),
			} as any;

			const resourceLocator = {
				mode: 'name' as const,
				value: 'CUSTOMERS',
			};

			await resolveDataTableId(ctx, resourceLocator);

			expect(mockAggregateProxy.getManyAndCount).toHaveBeenCalledWith({
				filter: { name: 'customers' },
				take: 100,
				skip: 0,
			});
		});

		it('should throw error when table name is not found', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const mockAggregateProxy = {
				getManyAndCount: vi.fn().mockResolvedValue({
					data: [],
					count: 0,
				}),
			};

			ctx.helpers = {
				getDataTableAggregateProxy: vi.fn().mockResolvedValue(mockAggregateProxy),
			} as any;

			const resourceLocator = {
				mode: 'name' as const,
				value: 'NonExistentTable',
			};

			await expect(resolveDataTableId(ctx, resourceLocator)).rejects.toThrow(NodeOperationError);
			await expect(resolveDataTableId(ctx, resourceLocator)).rejects.toThrow(
				'Data table with name "NonExistentTable" not found',
			);
		});

		it('should ignore a substring match that is not the exact name', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const mockAggregateProxy = {
				getManyAndCount: vi.fn().mockResolvedValue({
					data: [
						{ id: 'wrong-id', name: 'Customers Archive' },
						{ id: 'right-id', name: 'Customers' },
					],
					count: 2,
				}),
			};

			ctx.helpers = {
				getDataTableAggregateProxy: vi.fn().mockResolvedValue(mockAggregateProxy),
			} as any;

			const result = await resolveDataTableId(ctx, { mode: 'name', value: 'Customers' });

			expect(result).toBe('right-id');
		});

		it('should paginate while searching for the exact name', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const firstPage = Array.from({ length: 100 }, (_, index) => ({
				id: `other-${index}`,
				name: `Other ${index}`,
			}));
			const mockAggregateProxy = {
				getManyAndCount: vi
					.fn()
					.mockResolvedValueOnce({ data: firstPage, count: 101 })
					.mockResolvedValueOnce({
						data: [{ id: 'right-id', name: 'Customers' }],
						count: 101,
					}),
			};

			ctx.helpers = {
				getDataTableAggregateProxy: vi.fn().mockResolvedValue(mockAggregateProxy),
			} as any;

			const result = await resolveDataTableId(ctx, { mode: 'name', value: 'Customers' });

			expect(result).toBe('right-id');
			expect(mockAggregateProxy.getManyAndCount).toHaveBeenNthCalledWith(2, {
				filter: { name: 'customers' },
				take: 100,
				skip: 100,
			});
		});

		it('should prefer an exact case-sensitive name', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const mockAggregateProxy = {
				getManyAndCount: vi.fn().mockResolvedValue({
					data: [
						{ id: 'upper-id', name: 'DEMO' },
						{ id: 'lower-id', name: 'demo' },
					],
					count: 2,
				}),
			};

			ctx.helpers = {
				getDataTableAggregateProxy: vi.fn().mockResolvedValue(mockAggregateProxy),
			} as any;

			await expect(resolveDataTableId(ctx, { mode: 'name', value: 'demo' })).resolves.toBe(
				'lower-id',
			);
		});

		it('should reject ambiguous case-insensitive matches', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const mockAggregateProxy = {
				getManyAndCount: vi.fn().mockResolvedValue({
					data: [
						{ id: 'upper-id', name: 'DEMO' },
						{ id: 'lower-id', name: 'demo' },
					],
					count: 2,
				}),
			};

			ctx.helpers = {
				getDataTableAggregateProxy: vi.fn().mockResolvedValue(mockAggregateProxy),
			} as any;

			await expect(resolveDataTableId(ctx, { mode: 'name', value: 'Demo' })).rejects.toThrow(
				'Data table name "Demo" is ambiguous: "DEMO", "demo"',
			);
		});

		it('should handle special characters in table names', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getNode.mockReturnValue(mockNode);

			const mockAggregateProxy = {
				getManyAndCount: vi.fn().mockResolvedValue({
					data: [{ id: 'table-id', name: 'users & customers' }],
					count: 1,
				}),
			};

			ctx.helpers = {
				getDataTableAggregateProxy: vi.fn().mockResolvedValue(mockAggregateProxy),
			} as any;

			const resourceLocator = {
				mode: 'name' as const,
				value: 'Users & Customers',
			};

			const result = await resolveDataTableId(ctx, resourceLocator);

			expect(result).toBe('table-id');
			expect(mockAggregateProxy.getManyAndCount).toHaveBeenCalledWith({
				filter: { name: 'users & customers' },
				take: 100,
				skip: 0,
			});
		});
	});
});
