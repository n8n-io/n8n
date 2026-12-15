import type { CallToolResult } from '@modelcontextprotocol/server';
import { assertConformsToOutputSchema, withToolConformanceCheck } from '@test/mcp-tool-conformance';
import { z } from 'zod';

import { createListTagsTool } from '../tools/list-tags.tool';

const outputSchema = {
	items: z.array(z.object({ id: z.string(), createdAt: z.string() })),
	count: z.number(),
	error: z.string().optional(),
} satisfies z.ZodRawShape;

const text = (value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }];

describe('assertConformsToOutputSchema', () => {
	const check = (result: CallToolResult) => () =>
		assertConformsToOutputSchema('test_tool', outputSchema, result);

	it('accepts a conforming result', () => {
		const structuredContent = { items: [{ id: '1', createdAt: '2026-01-01' }], count: 1 };
		expect(check({ content: text(structuredContent), structuredContent })).not.toThrow();
	});

	it('checks the JSON form, as a client receives it', () => {
		const structuredContent = { items: [{ id: '1', createdAt: new Date(0) }], count: 1 };
		expect(check({ content: text(structuredContent), structuredContent })).not.toThrow();
	});

	it('rejects an undeclared property in a nested object', () => {
		const structuredContent = { items: [{ id: '1', createdAt: '2026-01-01', extra: 1 }], count: 1 };
		expect(check({ content: text(structuredContent), structuredContent })).toThrow(
			"/items/0 must NOT have additional properties 'extra'",
		);
	});

	it('rejects a missing required property', () => {
		const structuredContent = { items: [] };
		expect(check({ content: text(structuredContent), structuredContent })).toThrow(
			"must have required property 'count'",
		);
	});

	it('checks error results that carry structuredContent', () => {
		const structuredContent = { error: 'failed' };
		expect(check({ content: text(structuredContent), structuredContent, isError: true })).toThrow(
			'(error result)',
		);
	});

	it('accepts an error result without structuredContent', () => {
		expect(check({ content: text({ error: 'failed' }), isError: true })).not.toThrow();
	});

	it('rejects a success result without structuredContent', () => {
		expect(check({ content: text({}) })).toThrow('returned no structuredContent');
	});
});

describe('withToolConformanceCheck', () => {
	it('checks the results of the tools that a factory creates', async () => {
		const createTool = withToolConformanceCheck(() => ({
			name: 'test_tool',
			config: { outputSchema },
			handler: async () => ({ content: text({}), structuredContent: { count: 'one' } }),
		}));

		await expect(createTool().handler()).rejects.toThrow('/count must be number');
	});

	it('is applied to the tool factories in tests', () => {
		expect(createListTagsTool.name).toBe('checkedToolFactory');
	});
});
