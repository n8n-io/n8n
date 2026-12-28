import { describe, expect, it } from 'vitest';

import type { AgentJsonConfig } from '@/features/agents/types';

import { appliedFieldsFor, isStillApplied, modelChangeFor, undoChangeFor } from './improve-apply';

const config = {
	name: 'Agent',
	model: 'openai/gpt-5.4',
	credential: 'cred-openai',
	instructions: '',
} as unknown as AgentJsonConfig;

const noReasoning = () => undefined;

describe('modelChangeFor', () => {
	it('sets the model and the credential of a comparison key', () => {
		expect(modelChangeFor('anthropic/claude-sonnet-4-6@cred-2', config, noReasoning)).toMatchObject(
			{
				model: 'anthropic/claude-sonnet-4-6',
				credential: 'cred-2',
			},
		);
	});

	it('keeps the credential of the agent for a model of the same provider without one', () => {
		expect(modelChangeFor('openai/gpt-5.4-mini', config, noReasoning)).toMatchObject({
			model: 'openai/gpt-5.4-mini',
			credential: 'cred-openai',
		});
	});

	it('drops the credential for a model of another provider without one', () => {
		expect(modelChangeFor('anthropic/claude-haiku-4-6', config, noReasoning)?.credential).toBe(
			undefined,
		);
	});

	it('returns null for a key without a provider', () => {
		expect(modelChangeFor('gpt-5.4', config, noReasoning)).toBeNull();
	});
});

describe('appliedFieldsFor, isStillApplied and undoChangeFor', () => {
	it('keeps only the fields that the change sets to a new value', () => {
		const fields = appliedFieldsFor(config, {
			model: 'anthropic/claude-sonnet-4-5',
			credential: 'cred-anthropic',
			providerTools: config.providerTools,
		});

		expect(fields.map((field) => field.key)).toEqual(['model', 'credential']);
		expect(undoChangeFor(fields)).toEqual({ model: 'openai/gpt-5.4', credential: 'cred-openai' });
	});

	it('says whether the draft still has every applied value', () => {
		const fields = appliedFieldsFor(config, { model: 'openai/gpt-5.4-mini' });
		const applied = { ...config, model: 'openai/gpt-5.4-mini' } as AgentJsonConfig;

		expect(isStillApplied(applied, fields)).toBe(true);
		expect(isStillApplied({ ...applied, instructions: 'Edited' } as AgentJsonConfig, fields)).toBe(
			true,
		);
		expect(isStillApplied({ ...applied, model: 'openai/gpt-4o' } as AgentJsonConfig, fields)).toBe(
			false,
		);
	});
});
