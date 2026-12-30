import {
	MAX_NODE_RUN_SPANS,
	selectNodeRuns,
	toErrorMessageAttribute,
	type McpNodeRun,
} from '../mcp-node-runs';

const nodeRun = (runIndex: number, overrides: Partial<McpNodeRun> = {}): McpNodeRun => ({
	nodeName: 'Loop body',
	nodeType: 'n8n-nodes-base.set',
	runIndex,
	startedAt: runIndex,
	durationMs: 1,
	...overrides,
});

describe('selectNodeRuns', () => {
	it('keeps the slowest node run when more node runs failed than the limit', () => {
		const slowest = nodeRun(0, { durationMs: 5_000 });
		const failed = Array.from({ length: MAX_NODE_RUN_SPANS + 50 }, (_, i) =>
			nodeRun(i + 1, { error: { type: 'NodeApiError', message: 'No access' } }),
		);

		const selected = selectNodeRuns([...failed, slowest]);

		expect(selected).toHaveLength(MAX_NODE_RUN_SPANS);
		expect(selected[0]).toBe(slowest);
		expect(selected.filter(({ error }) => error)).toHaveLength(MAX_NODE_RUN_SPANS - 1);
	});
});

describe('toErrorMessageAttribute', () => {
	it('removes an email address and a URL from the message', () => {
		const message = toErrorMessageAttribute(
			'No access for maya@example.com at https://example.com/a',
		);

		expect(message).toContain('No access');
		expect(message).not.toContain('maya@example.com');
		expect(message).not.toContain('example.com/a');
	});
});
