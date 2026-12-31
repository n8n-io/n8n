import { Agent, getModelProviderQuirks } from '@n8n/agents';
import { isRecord } from '@n8n/utils/is-record';

import { applyAgentThinking } from '../../../src/agent/apply-agent-thinking';
import { createEvalAgent } from '../../../src/utils/eval-agents';
import { resolveSentEffort } from '../judge-effort';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type Effort = (typeof EFFORTS)[number];

/** The body of the request that a real eval agent makes. Only `fetch` is fake. */
async function requestBody(model: string, effort?: Effort): Promise<Record<string, unknown>> {
	const bodies: unknown[] = [];
	const agent = createEvalAgent('judge', {
		model,
		effort,
		instructions: 'Judge.',
		modelFetch: async (_url, init) => {
			if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body));
			return await Promise.resolve(new Response('{"error":{"message":"no"}}', { status: 400 }));
		},
	});
	await agent.generate('Go');
	const [body] = bodies;
	if (!isRecord(body)) throw new Error(`${model} made no request`);
	return body;
}

function thinkingConfigIn(body: Record<string, unknown>): Record<string, unknown> {
	const config = isRecord(body.generationConfig) ? body.generationConfig.thinkingConfig : undefined;
	return isRecord(config) ? config : {};
}

function effortIn(body: Record<string, unknown>): unknown {
	const { output_config: anthropic, reasoning, reasoning_effort: chat } = body;
	if (isRecord(anthropic)) return anthropic.effort;
	if (isRecord(reasoning)) return reasoning.effort;
	return chat ?? thinkingConfigIn(body).thinkingLevel;
}

/** The effort in the options of an agent, for a provider that needs a login before a request. */
function effortOnAgent(modelId: string, effort: Effort | undefined): unknown {
	const agent = new Agent('judge').model({ id: modelId as `${string}/${string}`, apiKey: 'k' });
	applyAgentThinking(agent, modelId, effort);
	const { thinking, reasoning } = agent.snapshot;
	if (reasoning) return reasoning;
	if (!thinking) return undefined;
	const options = getModelProviderQuirks(modelId).thinkingToProviderOptions?.(thinking, modelId);
	const [sent] = Object.values(options ?? {});
	return isRecord(sent?.reasoningConfig) ? sent.reasoningConfig.maxReasoningEffort : sent?.effort;
}

describe('resolveSentEffort', () => {
	beforeEach(() => {
		for (const name of [
			'N8N_INSTANCE_AI_REASONING_EFFORT',
			'N8N_INSTANCE_AI_REPLAY_REASONING',
			'N8N_INSTANCE_AI_MODEL_URL',
			'N8N_INSTANCE_AI_EVAL_MODEL',
			'N8N_INSTANCE_AI_EVAL_MODEL_URL',
			'N8N_INSTANCE_AI_EVAL_USAGE_LOG',
			'EVAL_MODAL_LLM_HEADERS',
		]) {
			vi.stubEnv(name, '');
		}
		vi.stubEnv('OPENAI_BASE_URL', undefined);
		vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'anthropic/builder');
		vi.stubEnv('N8N_INSTANCE_AI_MODEL_API_KEY', 'test-key');
	});

	afterEach(() => vi.unstubAllEnvs());

	// Model, sent effort when the caller asks for `high`, sent effort when it asks for none.
	describe.each([
		['anthropic/claude-sonnet-5-5', 'high', 'medium'],
		['anthropic/claude-haiku-4-5', undefined, undefined],
		['anthropic/gateway-alias', undefined, undefined],
		['google/gemini-3-flash-preview', 'high', undefined],
		['google/gemini-3-pro-preview', 'high', undefined],
		['openrouter/moonshotai/kimi-k3', 'high', undefined],
		['openai/gpt-6.1-sol', 'high', 'medium'],
		['openai/gpt-5.5', 'high', 'high'],
		['openai/gpt-5.5-2026-04-23', 'high', 'high'],
		['openai/gpt-5.1-chat-latest', 'high', 'high'],
		['openai/gpt-5-chat-latest', undefined, undefined],
		['openai/gpt-7-new', 'high', 'medium'],
		['openai/o3-mini', 'high', 'high'],
		['openai/gpt-4.1', undefined, undefined],
		['openai/gpt-4o', undefined, undefined],
		['openai/ft:gpt-4.1:team', undefined, undefined],
		['openai/other-model', undefined, undefined],
		['xai/grok-4.5', 'medium', 'medium'],
		['xai/grok-3', undefined, undefined],
		['moonshotai/kimi-k3', 'low', 'low'],
		['mistral/mistral-large-latest', undefined, undefined],
	] as const)('%s', (model, withHigh, withNone) => {
		it('is the known effort', () => {
			expect(resolveSentEffort(model, 'high')).toBe(withHigh);
			expect(resolveSentEffort(model, undefined)).toBe(withNone);
		});

		it.each([undefined, ...EFFORTS])('is the effort in the request for %s', async (effort) => {
			expect(resolveSentEffort(model, effort)).toBe(effortIn(await requestBody(model, effort)));
		});
	});

	it('is the level that sets the token budget of Gemini 2', async () => {
		const model = 'google/gemini-2.5-pro';
		const budgets = new Map<string | undefined, unknown>();
		for (const effort of EFFORTS) {
			const { thinkingBudget } = thinkingConfigIn(await requestBody(model, effort));
			const recorded = resolveSentEffort(model, effort);
			expect(thinkingBudget).toEqual(expect.any(Number));
			// The same record always means the same budget.
			expect(budgets.get(recorded) ?? thinkingBudget).toBe(thinkingBudget);
			budgets.set(recorded, thinkingBudget);
		}
		expect([...budgets.keys()]).toEqual(['low', 'medium', 'high']);
		expect(new Set(budgets.values()).size).toBe(3);
	});

	describe('with a custom base URL', () => {
		it.each([
			['openai/gpt-4.1', 'https://gateway.test/v1', 'high'],
			['openai/other-model', 'https://gateway.test/v1', 'high'],
			['openai/gpt-4.1', 'https://api.openai.com/v1', undefined],
			['custom/unknown-model', 'https://gateway.test/v1', undefined],
			['custom/Kimi-K3', 'https://gateway.test/v1', 'low'],
		] as const)('%s on %s', async (model, url, expected) => {
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', model);
			vi.stubEnv('N8N_INSTANCE_AI_MODEL_URL', url);

			expect(resolveSentEffort(model, 'high')).toBe(expected);
			expect(effortIn(await requestBody(model, 'high'))).toBe(expected);
		});

		// These providers take the effort of the environment, not the effort of the judge.
		it.each([
			['custom/Kimi-K3', 'low', 'low'],
			['custom/Kimi-K3', 'high', 'high'],
			['moonshotai/kimi-k3', 'high', 'high'],
		])('%s takes %s from the environment', async (model, configured, expected) => {
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', model);
			vi.stubEnv('N8N_INSTANCE_AI_MODEL_URL', 'https://gateway.test/v1');
			vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', configured);

			expect(resolveSentEffort(model, 'medium')).toBe(expected);
			expect(effortIn(await requestBody(model, 'medium'))).toBe(expected);
		});
	});

	// The eval settings cannot give a full Azure credential, so an Azure judge makes no request.
	it('is the effort of the environment for other Azure deployments', () => {
		const model = 'azure-openai/gpt-6-luna';
		expect(resolveSentEffort(model, 'high')).toBeUndefined();
		expect(effortOnAgent(model, 'high')).toBeUndefined();

		vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', 'low');
		expect(resolveSentEffort(model, 'high')).toBe('low');
		expect(effortOnAgent(model, 'high')).toBe('low');
	});

	it('is absent for Claude on Foundry, because the runtime does not know the served model', () => {
		expect(resolveSentEffort('azure-openai/anthropic/claude-opus-5-5', 'high')).toBeUndefined();
	});

	it.each([
		['aws-bedrock/anthropic.claude-opus-4-8', 'high', 'medium'],
		['aws-bedrock/amazon.nova-pro-v1:0', undefined, undefined],
		['google-vertex-anthropic/claude-opus-4-8', 'high', 'medium'],
		['google-vertex/claude-opus-4-8', 'high', 'medium'],
		['google-vertex/gemini-3-flash-preview', 'high', undefined],
		['google-vertex/mistral-medium-3', undefined, undefined],
	] as const)('%s is the effort in the options of the agent', (model, withHigh, withNone) => {
		expect(resolveSentEffort(model, 'high')).toBe(withHigh);
		expect(effortOnAgent(model, 'high')).toBe(withHigh);
		expect(resolveSentEffort(model, undefined)).toBe(withNone);
		expect(effortOnAgent(model, undefined)).toBe(withNone);
	});
});
