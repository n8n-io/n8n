import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import type { N8nRouterCustomPreset } from '@n8n/api-types';

import AgentN8nRouterPresetModal from '../components/AgentN8nRouterPresetModal.vue';
import type { AgentModelsByProvider } from '../model-providers';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

// The dialog shell is covered elsewhere; the stub keeps the title, body and footer visible.
vi.mock('../components/modals/AgentModal.vue', () => ({
	default: {
		name: 'AgentModal',
		props: {
			open: { type: Boolean, default: false },
			title: { type: String, default: '' },
			titleError: { type: String, default: '' },
			editableTitle: { type: Boolean, default: false },
		},
		emits: ['update:open', 'update:title'],
		template:
			'<div v-if="open"><input data-testid="title" :value="title" @input="$emit(\'update:title\', $event.target.value)" /><span data-testid="title-error">{{ titleError }}</span><slot /><slot name="footerActions" /></div>',
	},
}));

// Native selects instead of the Reka UI ones, so a test can pick an option.
const { nativeSelect } = vi.hoisted(() => ({
	nativeSelect: {
		props: {
			modelValue: { type: String, default: '' },
			items: { type: Array, default: () => [] },
		},
		emits: ['update:modelValue'],
		template:
			'<select v-bind="$attrs" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option value=""></option><option v-for="item in items" :key="item.value" :value="item.value">{{ item.label }}</option></select>',
	},
}));
vi.mock('@n8n/design-system', async (importOriginal) => ({
	...(await importOriginal<object>()),
	N8nSelect2: nativeSelect,
	N8nCombobox2: nativeSelect,
}));

const model = (provider: string, id: string) => ({
	provider,
	model: id,
	name: id,
	metadata: { functionCalling: true, available: true },
});

const modelsByProvider = {
	openai: {
		models: [
			model('openai', 'gpt-6-luna'),
			model('openai', 'gpt-6.1-terra'),
			model('openai', 'gpt-6.2-sol'),
		],
	},
	anthropic: { models: [model('anthropic', 'claude-sonnet-5-5')] },
	google: { models: [model('google', 'gemini-3-flash')] },
	xai: { models: [model('xai', 'grok-5')] },
	// A router target without a model to offer.
	deepseek: { models: [] },
	// Has models, but the router does not route to it.
	openrouter: { models: [model('openrouter', 'openai/gpt-6-luna')] },
} as unknown as AgentModelsByProvider;

const saved: N8nRouterCustomPreset = {
	label: 'Support routing',
	tiers: {
		simple: { provider: 'openai', model: 'gpt-6-luna' },
		moderate: { provider: 'openai', model: 'gpt-6.1-terra' },
		complex: { provider: 'openai', model: 'gpt-6.2-sol' },
	},
};

function render(preset: N8nRouterCustomPreset | null = null) {
	return mount(AgentN8nRouterPresetModal, {
		props: { open: true, preset, modelsByProvider },
	});
}

const select = (wrapper: ReturnType<typeof render>, testId: string) =>
	wrapper.get(`[data-testid="${testId}"]`);

describe('AgentN8nRouterPresetModal', () => {
	it('offers the providers the router can reach that have a model', () => {
		const wrapper = render();
		const options = select(wrapper, 'agent-n8n-router-provider-simple')
			.findAll('option')
			.map((option) => option.attributes('value'))
			.filter(Boolean);
		expect(options).toEqual(['openai', 'anthropic', 'google', 'xai']);
	});

	it('shows an error for each tier without a model and does not save', async () => {
		const wrapper = render();
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		for (const tier of ['simple', 'moderate', 'complex']) {
			expect(wrapper.find(`[data-testid="agent-n8n-router-model-error-${tier}"]`).exists()).toBe(
				true,
			);
		}
		expect(wrapper.emitted('save')).toBeUndefined();
	});

	it('links each error to its select and focuses the first invalid tier', async () => {
		const wrapper = mount(AgentN8nRouterPresetModal, {
			props: { open: true, preset: null, modelsByProvider },
			attachTo: document.body,
		});
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		expect(select(wrapper, 'agent-n8n-router-model-simple').attributes('aria-describedby')).toBe(
			'agent-n8n-router-model-error-simple',
		);
		expect(document.activeElement).toBe(select(wrapper, 'agent-n8n-router-model-simple').element);
		wrapper.unmount();
	});

	it('saves the model chosen for each tier', async () => {
		const wrapper = render();
		await select(wrapper, 'agent-n8n-router-model-simple').setValue('gpt-6-luna');
		await select(wrapper, 'agent-n8n-router-model-moderate').setValue('gpt-6.1-terra');
		await select(wrapper, 'agent-n8n-router-model-complex').setValue('gpt-6.2-sol');
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		// The name is not editable, so a new preset gets the default name.
		expect(wrapper.emitted('save')).toEqual([
			[{ ...saved, label: 'agents.n8nRouterPreset.defaultName' }],
		]);
		expect(wrapper.emitted('update:open')).toEqual([[false]]);
	});

	it('saves a tier on another provider, once a model of that provider is chosen', async () => {
		const wrapper = render(saved);
		await select(wrapper, 'agent-n8n-router-provider-simple').setValue('anthropic');
		// The OpenAI model does not belong to the new provider, so the tier needs one.
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');
		expect(wrapper.emitted('save')).toBeUndefined();

		await select(wrapper, 'agent-n8n-router-model-simple').setValue('claude-sonnet-5-5');
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		expect(wrapper.emitted('save')).toEqual([
			[
				{
					...saved,
					tiers: { ...saved.tiers, simple: { provider: 'anthropic', model: 'claude-sonnet-5-5' } },
				},
			],
		]);
	});

	it('ignores a provider the router cannot reach', async () => {
		const wrapper = render(saved);
		await select(wrapper, 'agent-n8n-router-provider-simple').setValue('openrouter');
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		expect(wrapper.emitted('save')).toEqual([[saved]]);
	});

	it('shows a fixed title and keeps the name, judge and fallback choices of a saved preset', async () => {
		const wrapper = render({ ...saved, useJudge: true, fallback: true });
		expect(wrapper.get<HTMLInputElement>('[data-testid="title"]').element.value).toBe(
			'agents.n8nRouterPreset.defaultName',
		);
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		expect(wrapper.emitted('save')).toEqual([[{ ...saved, useJudge: true, fallback: true }]]);
	});

	it('leaves the fallback off unless the user turns it on', async () => {
		const wrapper = render(saved);
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		expect(wrapper.emitted('save')).toEqual([[saved]]);
	});
});
