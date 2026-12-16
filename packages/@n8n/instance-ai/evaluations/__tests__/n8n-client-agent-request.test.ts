import { afterEach, vi } from 'vitest';

import { N8nClient } from '../clients/n8n-client';

// The harness tests mock the client, so only this file pins what the client
// puts on the wire for an Agent run.

function mockFetch() {
	const fn = vi.fn((_url: string | URL, _init?: RequestInit) => ({
		ok: true,
		status: 200,
		headers: { get: () => null },
		json: () => ({ data: { llmUsage: [] } }),
		text: () => '',
	}));
	vi.stubGlobal('fetch', fn);
	return fn;
}

afterEach(() => vi.unstubAllGlobals());

function bodyOf(fn: ReturnType<typeof mockFetch>): Record<string, unknown> {
	const [, init] = fn.mock.calls[0] as [string, RequestInit];
	return JSON.parse(init.body as string) as Record<string, unknown>;
}

describe('N8nClient.executeAgentWithLlmMock request body', () => {
	it('sends the approval policy', async () => {
		const fetchMock = mockFetch();

		await new N8nClient('http://n8n.test').executeAgentWithLlmMock(
			'agent-1',
			'p-1',
			'hints',
			undefined,
			undefined,
			{ approvals: { deny: ['delete_card'] } },
		);

		expect(bodyOf(fetchMock).approvals).toEqual({ deny: ['delete_card'] });
	});

	it('leaves the approval policy out when none is set', async () => {
		const fetchMock = mockFetch();

		await new N8nClient('http://n8n.test').executeAgentWithLlmMock('agent-1', 'p-1', 'hints');

		expect(bodyOf(fetchMock)).not.toHaveProperty('approvals');
	});
});
