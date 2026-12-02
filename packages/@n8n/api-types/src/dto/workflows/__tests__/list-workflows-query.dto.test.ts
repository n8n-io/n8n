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
			expect(result.data.excludeArchived).toBe(false);
		}
	});

	test('parses excludeArchived from a query string', () => {
		const enabled = ListWorkflowsQueryDto.safeParse({ excludeArchived: 'true' });
		const disabled = ListWorkflowsQueryDto.safeParse({ excludeArchived: 'false' });
		const invalid = ListWorkflowsQueryDto.safeParse({ excludeArchived: 'yes' });

		expect(enabled.success).toBe(true);
		if (enabled.success) {
			expect(enabled.data.excludeArchived).toBe(true);
		}
		expect(disabled.success).toBe(true);
		if (disabled.success) {
			expect(disabled.data.excludeArchived).toBe(false);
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
