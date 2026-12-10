import { INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH } from '@n8n/api-types';
import { afterEach, vi } from 'vitest';

import { N8nClient } from '../clients/n8n-client';
import { shouldRetryScenarioExecution } from '../harness/transient-error';

// The eval endpoints refuse scenario hints over their limit, so a scenario
// whose data setup is longer fails before any request, with a message that
// says what to shorten, and is not retried.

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

const tooLong = 'x'.repeat(INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH + 1);
const atLimit = 'x'.repeat(INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH);

async function errorOf(run: () => Promise<unknown>): Promise<string> {
	try {
		await run();
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	throw new Error('expected the call to fail');
}

describe('N8nClient scenario hints over the endpoint limit', () => {
	it('fails an Agent run before sending it, naming the length and the limit', async () => {
		const fetchMock = mockFetch();

		const message = await errorOf(
			async () =>
				await new N8nClient('http://n8n.test').executeAgentWithLlmMock('agent-1', 'p-1', tooLong),
		);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(message).toContain(String(INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH + 1));
		expect(message).toContain(String(INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH));
		expect(shouldRetryScenarioExecution(message, 1)).toBe(false);
	});

	it('fails a workflow run before sending it', async () => {
		const fetchMock = mockFetch();

		await expect(
			new N8nClient('http://n8n.test').executeWithLlmMock('wf-1', tooLong),
		).rejects.toThrow(String(INSTANCE_AI_EVAL_SCENARIO_HINTS_MAX_LENGTH));
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('sends hints at the limit', async () => {
		const fetchMock = mockFetch();

		await new N8nClient('http://n8n.test').executeAgentWithLlmMock('agent-1', 'p-1', atLimit);

		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
