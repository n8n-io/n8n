import { ListWorkflowsQueryDto } from '../list-workflows-query.dto';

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
});
