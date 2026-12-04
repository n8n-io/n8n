import { AgentJsonConfigSchema, RunnableAgentJsonConfigSchema } from '../agent-json-config.schema';
import {
	findN8nRouterTargetProvider,
	getN8nRouterTargetCredentialType,
	N8N_ROUTER_CUSTOM_MODEL,
	N8N_ROUTER_PRESET_PROVIDERS,
	N8N_ROUTER_TARGET_PROVIDERS,
	N8nRouterCustomPresetSchema,
} from '../n8n-router.schema';

const preset = {
	label: 'My routing',
	tiers: {
		simple: { provider: 'openai', model: 'gpt-6-luna' },
		moderate: { provider: 'openai', model: 'gpt-6.1-terra' },
		complex: { provider: 'openai', model: 'gpt-6.2-sol' },
	},
	useJudge: true,
};

const agent = (extra: Record<string, unknown> = {}) => ({
	name: 'router-agent',
	model: N8N_ROUTER_CUSTOM_MODEL,
	credential: 'managed',
	instructions: 'Help the user.',
	...extra,
});

describe('N8nRouterCustomPresetSchema', () => {
	it('accepts a model for each tier', () => {
		expect(N8nRouterCustomPresetSchema.safeParse(preset).success).toBe(true);
	});

	it('accepts another provider for each tier', () => {
		const tiers = {
			simple: { provider: 'deepseek', model: 'deepseek-v4-pro' },
			moderate: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
			complex: { provider: 'moonshotai', model: 'kimi-k3' },
		};
		expect(N8nRouterCustomPresetSchema.safeParse({ ...preset, tiers }).success).toBe(true);
	});

	it.each([
		[
			'a provider the router cannot reach',
			{ ...preset.tiers, simple: { provider: 'openrouter', model: 'openai/gpt-6-luna' } },
		],
		['a missing tier', { simple: preset.tiers.simple, moderate: preset.tiers.moderate }],
		['an empty model', { ...preset.tiers, complex: { provider: 'openai', model: ' ' } }],
	])('rejects %s', (_name, tiers) => {
		expect(N8nRouterCustomPresetSchema.safeParse({ ...preset, tiers }).success).toBe(false);
	});

	it('keeps the fallback choice', () => {
		const parsed = N8nRouterCustomPresetSchema.parse({ ...preset, fallback: true });
		expect(parsed.fallback).toBe(true);
	});

	it('rejects an empty label', () => {
		expect(N8nRouterCustomPresetSchema.safeParse({ ...preset, label: ' ' }).success).toBe(false);
	});
});

describe('n8n Router target providers', () => {
	it('names each target to the gateway by its credential type', () => {
		expect(N8N_ROUTER_TARGET_PROVIDERS.map(getN8nRouterTargetCredentialType)).toEqual([
			'openAiApi',
			'anthropicApi',
			'googlePalmApi',
			'xAiApi',
			'deepSeekApi',
			'moonshotApi',
			'alibabaCloudApi',
			'minimaxApi',
		]);
	});

	it('has a built-in preset for a few of the targets only', () => {
		expect(N8N_ROUTER_PRESET_PROVIDERS).toEqual(['openai', 'google', 'anthropic']);
	});

	it('finds the target that a credential type serves', () => {
		// The gateway serves Kimi as `moonshot`; n8n knows the provider as `moonshotai`.
		expect(findN8nRouterTargetProvider('moonshotApi')).toBe('moonshotai');
		expect(findN8nRouterTargetProvider('openRouterApi')).toBeUndefined();
	});
});

describe('agent config with the n8n Router custom preset', () => {
	it('runs with the preset', () => {
		const result = RunnableAgentJsonConfigSchema.safeParse(
			agent({ config: { n8nRouter: preset } }),
		);
		expect(result.success).toBe(true);
	});

	it('does not run without the preset', () => {
		const result = RunnableAgentJsonConfigSchema.safeParse(agent());
		expect(result.success).toBe(false);
		expect(result.error?.issues[0].path).toEqual(['config', 'n8nRouter']);
	});

	it('saves a draft without the preset, while the user fills it in', () => {
		expect(AgentJsonConfigSchema.safeParse(agent()).success).toBe(true);
	});

	it('does not need a preset for a built-in preset', () => {
		expect(
			RunnableAgentJsonConfigSchema.safeParse(agent({ model: 'n8n-router/openai' })).success,
		).toBe(true);
	});
});
