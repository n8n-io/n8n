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

// Native selects instead of the Element Plus ones, so a test can pick an option.
vi.mock('@n8n/design-system', async (importOriginal) => ({
	...(await importOriginal<object>()),
	N8nSelect: {
		props: { modelValue: { type: String, default: '' } },
		emits: ['update:modelValue'],
		template:
			'<select v-bind="$attrs" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option value=""></option><slot /></select>',
	},
	N8nOption: {
		props: { value: String, label: String },
		template: '<option :value="value">{{ label }}</option>',
	},
}));

const model = (provider: string, id: string) => ({
	provider,
	model: id,
	name: id,
	metadata: { functionCalling: true, available: true },
});

const modelsByProvider = {
	openai: { models: [model('openai', 'gpt-6-luna'), model('openai', 'gpt-6.2-sol')] },
	anthropic: { models: [model('anthropic', 'claude-sonnet-5-5')] },
	google: { models: [model('google', 'gemini-3-flash')] },
	xai: { models: [model('xai', 'grok-5')] },
} as unknown as AgentModelsByProvider;

const saved: N8nRouterCustomPreset = {
	label: 'Support routing',
	tiers: {
		simple: { provider: 'openai', model: 'gpt-6-luna' },
		moderate: { provider: 'google', model: 'gemini-3-flash' },
		complex: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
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
	it('offers only the providers the router can reach', () => {
		const wrapper = render();
		const options = select(wrapper, 'agent-n8n-router-provider-simple')
			.findAll('option')
			.map((option) => option.attributes('value'))
			.filter(Boolean);
		expect(options).toEqual(['openai', 'anthropic', 'google']);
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

	it('saves the models chosen for each tier, across providers', async () => {
		const wrapper = render();
		await select(wrapper, 'agent-n8n-router-model-simple').setValue('gpt-6-luna');
		await select(wrapper, 'agent-n8n-router-provider-moderate').setValue('google');
		await select(wrapper, 'agent-n8n-router-model-moderate').setValue('gemini-3-flash');
		await select(wrapper, 'agent-n8n-router-provider-complex').setValue('anthropic');
		await select(wrapper, 'agent-n8n-router-model-complex').setValue('claude-sonnet-5-5');
		await wrapper.get('[data-testid="title"]').setValue('Support routing');
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		expect(wrapper.emitted('save')).toEqual([[saved]]);
		expect(wrapper.emitted('update:open')).toEqual([[false]]);
	});

	it('clears the model when the provider of its tier changes', async () => {
		const wrapper = render(saved);
		await select(wrapper, 'agent-n8n-router-provider-simple').setValue('anthropic');
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		expect(wrapper.find('[data-testid="agent-n8n-router-model-error-simple"]').exists()).toBe(true);
		expect(wrapper.emitted('save')).toBeUndefined();
	});

	it('opens a saved preset and keeps the judge choice', async () => {
		const wrapper = render({ ...saved, useJudge: true });
		expect(wrapper.get<HTMLInputElement>('[data-testid="title"]').element.value).toBe(
			'Support routing',
		);
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		expect(wrapper.emitted('save')).toEqual([[{ ...saved, useJudge: true }]]);
	});

	it('needs a name', async () => {
		const wrapper = render(saved);
		await wrapper.get('[data-testid="title"]').setValue(' ');
		await select(wrapper, 'agent-n8n-router-preset-save').trigger('click');

		expect(wrapper.get('[data-testid="title-error"]').text()).toBe(
			'agents.n8nRouterPreset.nameRequired',
		);
		expect(wrapper.emitted('save')).toBeUndefined();
	});
});
