vi.mock('../sim/sim-runner', async (importOriginal) => ({
	...(await importOriginal<typeof import('../sim/sim-runner')>()),
	runScenarioInSim: vi.fn(),
}));
// Only the number of runs matters here: the verifier must not call a model.
vi.mock('../checklist/verifier', async (importOriginal) => ({
	...(await importOriginal<typeof import('../checklist/verifier')>()),
	verifyChecklist: vi.fn().mockRejectedValue(new Error('not verified in this test')),
}));

import type { InstanceAiEvalExecutionResult } from '@n8n/api-types';
import { mock } from 'vitest-mock-extended';

import type { N8nClient } from '../clients/n8n-client';
import type { EvalLogger } from '../harness/logger';
import { executeScenario } from '../harness/scenario-execution';
import { runScenarioInSim, type SimScenarioReport } from '../sim/sim-runner';
import type { ExecutionScenario } from '../types';

const silentLogger: EvalLogger = {
	info: () => {},
	verbose: () => {},
	success: () => {},
	warn: () => {},
	error: () => {},
	isVerbose: false,
};

const scenario: ExecutionScenario = {
	name: 'happy-path',
	description: 'runs end to end',
	dataSetup: 'one order arrives',
	successCriteria: 'the order is forwarded',
};

const ran = (errors: string[]) => ({
	kind: 'ran' as const,
	evalResult: {
		executionId: 'exec-1',
		success: false,
		nodeResults: {},
		errors,
	} as unknown as InstanceAiEvalExecutionResult,
	report: {} as SimScenarioReport,
});

describe('sim execution', () => {
	it('runs again when a transient DB abort stops the run, as in mock mode', async () => {
		vi.mocked(runScenarioInSim)
			.mockResolvedValueOnce(ran(['Workflow wf-1 not found or not accessible']))
			.mockResolvedValue(ran(['Slack returned 404']));
		const client = mock<N8nClient>();

		await executeScenario(
			client,
			'wf-1',
			scenario,
			[{ id: 'wf-1', name: 'wf', nodes: [], connections: {}, active: false, versionId: 'v1' }],
			silentLogger,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			{
				options: { adminUrl: 'http://sim', adminToken: 't', worldCacheDir: '/tmp' },
				caseInfo: { userRequest: 'forward orders' },
			},
		).catch(() => {});

		expect(runScenarioInSim).toHaveBeenCalledTimes(2);
	});

	it('runs the scenario with the LLM mock alone when the sim server has nothing to answer', async () => {
		vi.mocked(runScenarioInSim).mockReset();
		vi.mocked(runScenarioInSim).mockResolvedValue({
			kind: 'not-covered',
			reasons: ['no node calls a simulated service'],
		});
		const client = mock<N8nClient>();
		client.executeWithLlmMock.mockResolvedValue(ran(['Billing API returned 500']).evalResult);

		await executeScenario(
			client,
			'wf-1',
			scenario,
			[{ id: 'wf-1', name: 'wf', nodes: [], connections: {}, active: false, versionId: 'v1' }],
			silentLogger,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			{
				options: { adminUrl: 'http://sim', adminToken: 't', worldCacheDir: '/tmp' },
				caseInfo: { userRequest: 'forward orders' },
			},
		).catch(() => {});

		expect(client.executeWithLlmMock).toHaveBeenCalledTimes(1);
		expect(client.executeWithLlmMock.mock.calls[0].slice(0, 2)).toEqual([
			'wf-1',
			'one order arrives',
		]);
	});
});
