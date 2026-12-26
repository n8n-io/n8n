import {
	isWorkflowListSortField,
	isWorkflowListSortOrder,
	ListWorkflowsQueryDto,
	WORKFLOW_LIST_SORT_FIELDS,
	WORKFLOW_LIST_SORT_ORDERS,
} from '../list-workflows-query.dto';

describe('ListWorkflowsQueryDto', () => {
	test('accepts an empty query and applies defaults', () => {
		const result = ListWorkflowsQueryDto.safeParse({});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.offset).toBe(0);
			expect(result.data.limit).toBe(100);
			expect(result.data.excludePinnedData).toBe(false);
			expect(result.data.includeParentFolder).toBe(false);
			expect(result.data.isArchived).toBeUndefined();
			expect(result.data.sortBy).toBeUndefined();
			expect(result.data.sortOrder).toBeUndefined();
		}
	});

	test('parses isArchived from a query string', () => {
		const archived = ListWorkflowsQueryDto.safeParse({ isArchived: 'true' });
		const notArchived = ListWorkflowsQueryDto.safeParse({ isArchived: 'false' });
		const invalid = ListWorkflowsQueryDto.safeParse({ isArchived: 'yes' });

		expect(archived.success).toBe(true);
		if (archived.success) {
			expect(archived.data.isArchived).toBe(true);
		}
		expect(notArchived.success).toBe(true);
		if (notArchived.success) {
			expect(notArchived.data.isArchived).toBe(false);
		}
		expect(invalid.success).toBe(false);
	});

	test('parses includeParentFolder from a query string', () => {
		const result = ListWorkflowsQueryDto.safeParse({ includeParentFolder: 'true' });

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.includeParentFolder).toBe(true);
		}
	});

	test.each(WORKFLOW_LIST_SORT_FIELDS)('accepts sortBy %s', (sortBy) => {
		for (const sortOrder of WORKFLOW_LIST_SORT_ORDERS) {
			const result = ListWorkflowsQueryDto.safeParse({ sortBy, sortOrder });

			expect(result.success).toBe(true);
			if (result.success) {
				expect(result.data.sortBy).toBe(sortBy);
				expect(result.data.sortOrder).toBe(sortOrder);
			}
		}
	});

	test.each(['nodes', 'connections', 'settings', 'tags', 'shared', 'name:asc', 'NAME', ''])(
		'rejects sortBy %s',
		(sortBy) => {
			const result = ListWorkflowsQueryDto.safeParse({ sortBy });

			expect(result.success).toBe(false);
			if (!result.success) {
				expect(result.error.issues[0]?.path).toEqual(['sortBy']);
			}
		},
	);

	test.each(['ASC', 'descending', ''])('rejects sortOrder %s', (sortOrder) => {
		const result = ListWorkflowsQueryDto.safeParse({ sortOrder });

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0]?.path).toEqual(['sortOrder']);
		}
	});

	describe('sort type guards', () => {
		test.each(WORKFLOW_LIST_SORT_FIELDS)('isWorkflowListSortField accepts %s', (field) => {
			expect(isWorkflowListSortField(field)).toBe(true);
		});

		test.each(['nodes', 'NAME', ''])('isWorkflowListSortField rejects %s', (field) => {
			expect(isWorkflowListSortField(field)).toBe(false);
		});

		test.each(WORKFLOW_LIST_SORT_ORDERS)('isWorkflowListSortOrder accepts %s', (order) => {
			expect(isWorkflowListSortOrder(order)).toBe(true);
		});

		test.each(['ASC', 'descending', ''])('isWorkflowListSortOrder rejects %s', (order) => {
			expect(isWorkflowListSortOrder(order)).toBe(false);
		});
	});
});
