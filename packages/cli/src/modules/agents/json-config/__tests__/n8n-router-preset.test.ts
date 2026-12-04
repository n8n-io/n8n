import type { AgentJsonConfig } from '@n8n/api-types';

import {
	N8N_ROUTER_JUDGE_HEADER,
	N8N_ROUTER_PRESET_HEADER,
	withN8nRouterPreset,
} from '../n8n-router-preset';

const tiers = {
	simple: { provider: 'openai', model: 'gpt-6-luna' },
	moderate: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
	complex: { provider: 'moonshotai', model: 'kimi-k3' },
} as const;

/** What the gateway reads: a provider is named by its credential type. */
const sentTiers = {
	simple: { credentialType: 'openAiApi', model: 'gpt-6-luna' },
	moderate: { credentialType: 'anthropicApi', model: 'claude-sonnet-5-5' },
	complex: { credentialType: 'moonshotApi', model: 'kimi-k3' },
};

const config = (model: string, withPreset = true) =>
	({
		name: 'agent',
		model,
		instructions: '',
		...(withPreset && { config: { n8nRouter: { label: 'Mine', tiers, useJudge: true } } }),
	}) as AgentJsonConfig;

const resolved = {
	id: 'n8n-router/custom',
	apiKey: 'jwt',
	baseURL: 'https://gw/v1',
	apiStyle: 'chat',
};

const decode = (value: unknown) =>
	JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8')) as unknown;

describe('withN8nRouterPreset', () => {
	it('sends the tiers and the judge choice of a custom preset in a header, without the label', () => {
		const result = withN8nRouterPreset(config('n8n-router/custom'), resolved) as {
			headers: Record<string, string>;
		};
		expect(result).toMatchObject(resolved);
		expect(decode(result.headers[N8N_ROUTER_PRESET_HEADER])).toEqual({
			tiers: sentTiers,
			useJudge: true,
			fallback: false,
		});
	});

	it('sends the fallback choice of a custom preset', () => {
		const withFallback = config('n8n-router/custom');
		withFallback.config = { n8nRouter: { label: 'Mine', tiers, fallback: true } };
		const result = withN8nRouterPreset(withFallback, resolved) as {
			headers: Record<string, string>;
		};
		expect(decode(result.headers[N8N_ROUTER_PRESET_HEADER])).toMatchObject({
			useJudge: false,
			fallback: true,
		});
	});

	it('turns the judge off for a built-in preset when the agent says so', () => {
		const agent = config('n8n-router/openai', false);
		agent.config = { n8nRouterJudge: false };
		const result = withN8nRouterPreset(agent, resolved) as { headers: Record<string, string> };
		expect(result.headers).toEqual({ [N8N_ROUTER_JUDGE_HEADER]: 'off' });
	});

	it('sends no judge header unless the agent turned the judge off', () => {
		const agent = config('n8n-router/openai', false);
		agent.config = { n8nRouterJudge: true };
		expect(withN8nRouterPreset(agent, resolved)).toBe(resolved);
	});

	it('leaves the judge of a custom preset to the preset', () => {
		const agent = config('n8n-router/custom');
		agent.config = { ...agent.config, n8nRouterJudge: false };
		const result = withN8nRouterPreset(agent, resolved) as { headers: Record<string, string> };
		expect(result.headers).not.toHaveProperty(N8N_ROUTER_JUDGE_HEADER);
	});

	it('keeps headers the model config already has', () => {
		const result = withN8nRouterPreset(config('n8n-router/custom'), {
			...resolved,
			headers: { 'x-other': '1' },
		}) as { headers: Record<string, string> };
		expect(result.headers['x-other']).toBe('1');
		expect(result.headers[N8N_ROUTER_PRESET_HEADER]).toBeDefined();
	});

	it.each([
		['a built-in preset', config('n8n-router/openai')],
		['another provider', config('openai/gpt-6-luna')],
		['a custom preset model without a preset', config('n8n-router/custom', false)],
	])('leaves the model config unchanged for %s', (_name, agentConfig) => {
		expect(withN8nRouterPreset(agentConfig, resolved)).toBe(resolved);
	});

	it('leaves a model id string unchanged', () => {
		expect(withN8nRouterPreset(config('n8n-router/custom'), 'n8n-router/custom')).toBe(
			'n8n-router/custom',
		);
	});
});
