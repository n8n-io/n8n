import type { IDataObject } from 'n8n-workflow';
import type { IPaginationResult } from '../transport/PaginationHandler';
import {
	extractItemsFromResponse,
	extractNextLink,
	fetchAllItems,
	MAX_PAGES,
} from '../transport/PaginationHandler';

describe('PaginationHandler', () => {
	describe('extractItemsFromResponse', () => {
		it('should extract items from OData V2 d.results', () => {
			const response = { d: { results: [{ ID: '1' }, { ID: '2' }] } };
			expect(extractItemsFromResponse(response)).toEqual([{ ID: '1' }, { ID: '2' }]);
		});

		it('should extract items from OData V4 value', () => {
			const response = { value: [{ ID: '1' }, { ID: '2' }] };
			expect(extractItemsFromResponse(response)).toEqual([{ ID: '1' }, { ID: '2' }]);
		});

		it('should extract items from an OData V1 d array without results', () => {
			const response = { d: [{ ID: '1' }, { ID: '2' }] };
			expect(extractItemsFromResponse(response)).toEqual([{ ID: '1' }, { ID: '2' }]);
		});

		it('should extract no items from an empty d array', () => {
			expect(extractItemsFromResponse({ d: [] })).toEqual([]);
		});

		it('should extract single V2 entity from d', () => {
			const response = { d: { ID: '1', Name: 'Test' } };
			expect(extractItemsFromResponse(response)).toEqual([{ ID: '1', Name: 'Test' }]);
		});

		// The HTTP helper hands back a 200 with an empty body as ''
		it.each([
			['an empty body', ''],
			['an empty object', {}],
			['an object without d or value', { ID: '1', Name: 'Test' }],
		])('should throw for %s', (_label, response) => {
			expect(() =>
				extractItemsFromResponse(response as unknown as Record<string, unknown>),
			).toThrow('page without OData content');
		});

		it('should preserve expanded navigation properties in items', () => {
			const response = {
				value: [
					{
						ID: 'OP-1',
						openAmount: 1000,
						invoice: { ID: 'INV-1', invoiceNumber: 'RE-2024-0001' },
						customer: { ID: 'CUST-1', companyName: 'Acme' },
					},
				],
			};
			const items = extractItemsFromResponse(response);
			expect(items[0].invoice).toEqual({ ID: 'INV-1', invoiceNumber: 'RE-2024-0001' });
			expect(items[0].customer).toEqual({ ID: 'CUST-1', companyName: 'Acme' });
		});
	});

	describe('extractNextLink', () => {
		it('should extract V2 next link from d.__next', () => {
			const response = { d: { results: [], __next: 'http://sap/next' } };
			expect(extractNextLink(response)).toBe('http://sap/next');
		});

		it('should extract V4 next link from @odata.nextLink', () => {
			const response = { '@odata.nextLink': 'Products?$skip=100', value: [] };
			expect(extractNextLink(response)).toBe('Products?$skip=100');
		});

		it('should return undefined when no next link', () => {
			expect(extractNextLink({ d: { results: [] } })).toBeUndefined();
			expect(extractNextLink({ value: [] })).toBeUndefined();
		});
	});

	describe('fetchAllItems', () => {
		it('should fetch single page of results', async () => {
			const items = [{ ID: '1' }, { ID: '2' }];
			const requestFn = vi.fn().mockResolvedValueOnce({ value: items });

			const result = await fetchAllItems(requestFn);
			expect(result).toEqual(items);
			expect(requestFn).toHaveBeenCalledTimes(1);
		});

		it('should follow @odata.nextLink for pagination', async () => {
			const requestFn = vi
				.fn()
				.mockResolvedValueOnce({
					value: Array(100).fill({ ID: '1' }),
					'@odata.nextLink': 'Products?$skip=100',
				})
				.mockResolvedValueOnce({
					value: [{ ID: '101' }],
				});

			const result = await fetchAllItems(requestFn);
			expect(Array.isArray(result)).toBe(true);
			expect((result as any[]).length).toBe(101);
			expect(requestFn).toHaveBeenCalledTimes(2);
		});

		it('should respect maxItems limit', async () => {
			const requestFn = vi.fn().mockResolvedValueOnce({
				value: Array(100).fill({ ID: '1' }),
				'@odata.nextLink': 'Products?$skip=100',
			});

			const result = await fetchAllItems(requestFn, { maxItems: 50 });
			expect(typeof result === 'object' && !Array.isArray(result)).toBe(true);
			const paginationResult = result as any;
			expect(paginationResult.data.length).toBe(50);
			expect(paginationResult.limitReached).toBe(true);
		});

		it('should handle errors with continueOnFail', async () => {
			const requestFn = vi.fn().mockRejectedValueOnce(new Error('Network error'));

			const result = await fetchAllItems(requestFn, { continueOnFail: true });
			expect(typeof result === 'object' && !Array.isArray(result)).toBe(true);
			const paginationResult = result as any;
			expect(paginationResult.errors.length).toBe(1);
			expect(paginationResult.partial).toBe(true);
		});

		// push(...items) passed every row of a page as an argument and exceeded
		// the call stack: at about 125,000 rows in n8n on Node 24, and between
		// 200,000 and 500,000 in a vitest worker, which has a larger stack
		describe('a page of 500,000 rows', () => {
			const ROWS = 500_000;
			const page = async () => ({
				value: Array.from({ length: ROWS }, (_, index) => ({ ID: index })),
			});

			it('returns every row without a limit', async () => {
				const result = (await fetchAllItems(page)) as Array<{ ID: number }>;
				expect(result).toHaveLength(ROWS);
				expect(result[ROWS - 1].ID).toBe(ROWS - 1);
			});

			it('cuts the rows at a limit just below the page size', async () => {
				const result = await fetchAllItems(page, { maxItems: ROWS - 1 });
				const data = (result as { data: Array<{ ID: number }> }).data;
				expect(data).toHaveLength(ROWS - 1);
				expect(data[ROWS - 2].ID).toBe(ROWS - 2);
			});
		});

		it('should throw errors without continueOnFail', async () => {
			const requestFn = vi.fn().mockRejectedValueOnce(new Error('Network error'));

			await expect(fetchAllItems(requestFn)).rejects.toThrow('Network error');
		});
	});

	// SAP Gateway leaves $top and $skip to the service code (IS_PAGING in
	// GET_ENTITYSET), so a service may ignore either. A page by $skip that
	// repeats the page before is recognized by its row ids only.
	describe('paging by $skip when the service ignores $top or $skip', () => {
		const ROW = {
			v2: (id: number) => ({
				__metadata: { uri: `https://sap.example.test/sap/opu/odata/sap/ZSRV/Items('${id}')` },
				ID: id,
			}),
			v4: (id: number) => ({ '@odata.id': `Items(${id})`, ID: id }),
			none: (id: number) => ({ ID: id }),
		};

		/** A service with `total` rows that answers with up to `answerSize` of them */
		function service(
			total: number,
			answerSize: number,
			kind: keyof typeof ROW,
			ignoresSkip = false,
		) {
			return vi.fn(async (query?: IDataObject) => {
				const skip = ignoresSkip ? 0 : Number(query?.$skip ?? 0);
				const count = Math.max(0, Math.min(answerSize, total - skip));
				const rows = Array.from({ length: count }, (_, index) => ROW[kind](skip + index + 1));
				return kind === 'v2' ? { d: { results: rows } } : { value: rows };
			});
		}

		it('reads a service that ignores $top but pages by $skip completely', async () => {
			const requestFn = service(12, 5, 'v2');

			const result = await fetchAllItems(requestFn, { pageSize: 2 });
			expect(result).toHaveLength(12);
			expect(requestFn.mock.calls.map(([query]) => query?.$skip)).toEqual([undefined, 5, 10, 12]);
		});

		it.each(['v2', 'v4'] as const)(
			'stops quietly when a short first page comes again for $skip (%s)',
			async (kind) => {
				const requestFn = service(3, 3, kind, true);

				const result = await fetchAllItems(requestFn, { pageSize: 100 });
				expect(result).toEqual([ROW[kind](1), ROW[kind](2), ROW[kind](3)]);
				expect(requestFn).toHaveBeenCalledTimes(2);
			},
		);

		it.each(['v2', 'v4'] as const)(
			'stops quietly when an oversized first page comes again for $skip (%s)',
			async (kind) => {
				const requestFn = service(50, 50, kind, true);

				const result = await fetchAllItems(requestFn, { pageSize: 7 });
				expect(result).toHaveLength(50);
				expect(requestFn).toHaveBeenCalledTimes(2);
			},
		);

		it.each(['v2', 'v4'] as const)(
			'reports skipIgnored when a full first page comes again for $skip (%s)',
			async (kind) => {
				const requestFn = service(50, 7, kind, true);

				const result = (await fetchAllItems(requestFn, { pageSize: 7 })) as IPaginationResult;
				expect(result.skipIgnored).toBe(true);
				expect(result.partial).toBe(true);
				expect(result.data).toHaveLength(7);
				expect(requestFn).toHaveBeenCalledTimes(2);
			},
		);

		it('takes the same rows in another order as the same page', async () => {
			const rows = Array.from({ length: 7 }, (_, index) => ROW.v4(index + 1));
			const requestFn = vi
				.fn()
				.mockResolvedValueOnce({ value: rows })
				.mockResolvedValueOnce({ value: [...rows].reverse() });

			const result = (await fetchAllItems(requestFn, { pageSize: 7 })) as IPaginationResult;
			expect(result.skipIgnored).toBe(true);
			expect(result.data).toEqual(rows);
		});

		it('never compares rows without an id, so the page limit bounds the paging', async () => {
			const requestFn = service(3, 3, 'none', true);

			const result = (await fetchAllItems(requestFn, { pageSize: 100 })) as IPaginationResult;
			expect(result.pageLimitReached).toBe(true);
			expect(result.skipIgnored).toBeUndefined();
			expect(requestFn).toHaveBeenCalledTimes(MAX_PAGES);
		});
	});
});
