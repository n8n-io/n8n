import { createLlmCheck } from '../../binaryChecks/checks/create-llm-check';
import { judgeExpectations } from '../../build-expectations/assertion-judge';
import { verifyChecklist } from '../../checklist/verifier';
import type { WorkflowResponse } from '../../clients/n8n-client';
import type { VerificationArtifact } from '../../harness/scenario-execution';
import { judgeRoute } from '../../routing/judge';
import { listUsedJudges, resetUsedJudges } from '../judges';

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));

// Only the call to the model is fake. The model and the effort come from the real settings.
vi.mock('../../../src/utils/eval-agents', async (importOriginal) => {
	const agent = { generate, stream: generate, structuredOutput: () => agent };
	return {
		...(await importOriginal<object>()),
		createEvalAgent: () => agent,
	};
});
vi.mock('@n8n/utils/sleep', () => ({ sleep: async () => await Promise.resolve() }));

const artifact: VerificationArtifact = { workflowContext: '', scenarioContext: '' };

const askChecklist = async () =>
	await verifyChecklist(
		[{ id: 1, description: 'It works', category: 'execution', strategy: 'llm' }],
		artifact,
	);
const askExpectations = async () => await judgeExpectations([], ['It works']);
const askCheck = async () =>
	await createLlmCheck({
		name: 'fits',
		description: 'fits',
		dimension: 'intent_match',
		systemPrompt: 'Judge the workflow.',
		humanTemplate: '{generatedWorkflow}',
	}).run({} as WorkflowResponse, { prompt: 'Build', modelId: 'anthropic/claude-check-model' });
const askRoute = async () => await judgeRoute({ steps: [] });

describe('the judges that the harness records', () => {
	beforeEach(() => {
		resetUsedJudges();
		generate.mockRejectedValue(new Error('no model in tests'));
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
		vi.stubEnv('N8N_INSTANCE_AI_EVAL_JUDGE_MODEL', '');
		vi.stubEnv('N8N_INSTANCE_AI_EVAL_JUDGE_EFFORT', '');
		vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', '');
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		generate.mockReset();
	});

	it.each([
		['eval-checklist-verifier', askChecklist, 'anthropic/claude-sonnet-5-5', 'high'],
		['eval-build-expectations-verifier', askExpectations, 'anthropic/claude-sonnet-5-5', 'high'],
		['eval-binary-fits', askCheck, 'anthropic/claude-check-model', 'high'],
		['eval-routing-judge', askRoute, 'anthropic/claude-sonnet-5-5', 'medium'],
	])('records %s once, also when the call fails', async (name, ask, model, effort) => {
		await Promise.allSettled([ask()]);

		expect(generate).toHaveBeenCalled();
		expect(listUsedJudges()).toEqual([
			{ name, model, ...(effort ? { effort } : {}), promptHash: expect.any(String) },
		]);
	});

	it('records the effort that the environment sets for the routing judge', async () => {
		vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', 'low');

		await Promise.allSettled([askRoute()]);

		expect(listUsedJudges()).toEqual([expect.objectContaining({ effort: 'low' })]);
	});

	it.each([
		['eval-checklist-verifier', askChecklist],
		['eval-build-expectations-verifier', askExpectations],
		['eval-binary-fits', askCheck],
	])('records the effort that the provider takes for %s', async (_, ask) => {
		vi.stubEnv('XAI_API_KEY', 'test-key');
		vi.stubEnv('N8N_INSTANCE_AI_EVAL_JUDGE_MODEL', 'xai/grok-4.5');

		await Promise.allSettled([ask()]);

		expect(listUsedJudges()).toEqual([expect.objectContaining({ effort: 'medium' })]);
	});

	it.each([
		['eval-checklist-verifier', askChecklist],
		['eval-build-expectations-verifier', askExpectations],
		['eval-binary-fits', askCheck],
	])('records the model and the effort that the environment sets for %s', async (_, ask) => {
		vi.stubEnv('N8N_INSTANCE_AI_EVAL_JUDGE_MODEL', 'anthropic/claude-opus-4-8');
		vi.stubEnv('N8N_INSTANCE_AI_EVAL_JUDGE_EFFORT', 'low');

		await Promise.allSettled([ask()]);

		expect(listUsedJudges()).toEqual([
			expect.objectContaining({ model: 'anthropic/claude-opus-4-8', effort: 'low' }),
		]);
	});

	it.each([
		['eval-build-expectations-verifier', askExpectations],
		['eval-binary-fits', askCheck],
	])('records no effort for %s when the SDK drops it', async (_, ask) => {
		vi.stubEnv('OPENAI_API_KEY', 'test-key');
		vi.stubEnv('N8N_INSTANCE_AI_EVAL_JUDGE_MODEL', 'openai/gpt-4.1');

		await Promise.allSettled([ask()]);

		const [judge] = listUsedJudges();
		expect(judge.model).toBe('openai/gpt-4.1');
		expect(judge).not.toHaveProperty('effort');
	});

	it.each([
		['openai/gpt-5.5', 'high'],
		['openai/gpt-4.1', undefined],
		['openai/gpt-6-luna', undefined],
	])('records the effort in the native checklist request for %s', async (model, effort) => {
		const fetchMock = vi.fn().mockRejectedValue(new Error('no network in tests'));
		vi.stubGlobal('fetch', fetchMock);
		vi.stubEnv('OPENAI_API_KEY', 'test-key');
		vi.stubEnv('N8N_INSTANCE_AI_EVAL_JUDGE_MODEL', model);
		// The native request does not read this setting.
		vi.stubEnv('N8N_INSTANCE_AI_EVAL_JUDGE_EFFORT', 'low');

		await Promise.allSettled([askChecklist()]);

		const body = JSON.parse(String(fetchMock.mock.calls[0][1].body)) as {
			reasoning?: { effort: string };
		};
		expect(body.reasoning?.effort).toBe(effort);
		expect(listUsedJudges()[0].effort).toBe(effort);
	});
});
