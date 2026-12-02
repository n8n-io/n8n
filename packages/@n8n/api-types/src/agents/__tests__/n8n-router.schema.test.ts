import { AgentJsonConfigSchema, RunnableAgentJsonConfigSchema } from '../agent-json-config.schema';
import { N8N_ROUTER_CUSTOM_MODEL, N8nRouterCustomPresetSchema } from '../n8n-router.schema';

const preset = {
	label: 'My routing',
	tiers: {
		simple: { provider: 'openai', model: 'gpt-6-luna' },
		moderate: { provider: 'google', model: 'gemini-3-flash' },
		complex: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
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
	it('accepts a model of each tier from different providers', () => {
		expect(N8nRouterCustomPresetSchema.safeParse(preset).success).toBe(true);
	});

	it.each([
		[
			'a provider the router cannot reach',
			{ ...preset.tiers, simple: { provider: 'xai', model: 'x' } },
		],
		['a missing tier', { simple: preset.tiers.simple, moderate: preset.tiers.moderate }],
		['an empty model', { ...preset.tiers, complex: { provider: 'openai', model: ' ' } }],
	])('rejects %s', (_name, tiers) => {
		expect(N8nRouterCustomPresetSchema.safeParse({ ...preset, tiers }).success).toBe(false);
	});

	it('rejects an empty label', () => {
		expect(N8nRouterCustomPresetSchema.safeParse({ ...preset, label: ' ' }).success).toBe(false);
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
			RunnableAgentJsonConfigSchema.safeParse(agent({ model: 'n8n-router/balanced' })).success,
		).toBe(true);
	});
});
