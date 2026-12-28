import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { configure, screen, waitFor, within } from '@testing-library/vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentModelPicker from '@/features/agents/components/model-picker/AgentModelPicker.vue';
import ModelPickerList from '@/features/agents/components/model-picker/ModelPickerList.vue';
import {
	builtInProviderDisplay,
	filterModels,
	getPresets,
	toInstalledPickerModels,
	toPickerModels,
	type ModelPickerModel,
	type ModelPickerProvider,
} from '@/features/agents/components/model-picker/modelPicker.utils';
import type { AgentModelOption, AgentModelsByProvider } from '@/features/agents/model-providers';
import { AI_GATEWAY_MANAGED_TAG, type AgentCatalogModel } from '@n8n/api-types';

configure({ testIdAttribute: 'data-testid' });

// The real form brings the credential editor. This one saves at once.
vi.mock('@n8n/frontend-module-type-availability-policies', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/frontend-module-type-availability-policies')>()),
	RestrictedMenuItemMarker: {
		name: 'RestrictedMenuItemMarker',
		props: ['nodeTypeName', 'restriction', 'kind', 'telemetrySource'],
		emits: ['contactAdmin'],
		template:
			'<span data-testid="restricted-marker" @click="$emit(\'contactAdmin\', \'project\')">{{ nodeTypeName }}</span>',
	},
	ContactAdminModal: {
		name: 'ContactAdminModal',
		props: ['open', 'typeName', 'audience', 'kind', 'telemetrySource'],
		template:
			'<div v-if="open" data-testid="contact-admin-modal">{{ typeName }} {{ audience }}</div>',
	},
}));

vi.mock('@/features/agents/components/model-picker/ModelPickerCredentialForm.vue', async () => {
	const { defineComponent, h } = await import('vue');
	return {
		// The picker loads the form with defineAsyncComponent, which reads `default` of an ES module.
		__esModule: true,
		default: defineComponent({
			props: { provider: { type: String, required: true }, projectId: String },
			emits: ['created'],
			setup(props, { emit, expose }) {
				expose({ save: () => emit('created', { id: `new-${props.provider}` }), isSaving: false });
				return () => h('div', { 'data-testid': 'credential-form' }, props.provider);
			},
		}),
	};
});

function model(overrides: Partial<ModelPickerModel> & { id: string }): ModelPickerModel {
	const provider = overrides.provider ?? 'openai';
	return {
		key: `${provider}/${overrides.id}`,
		provider,
		providerName: provider,
		icon: {},
		name: overrides.id,
		cost: { input: 1, output: 1 },
		contextTokens: 100_000,
		snapshot: false,
		...overrides,
	};
}

function option(
	provider: AgentModelOption['provider'],
	details: Partial<AgentCatalogModel> & { id: string },
): AgentModelOption {
	return {
		provider,
		model: details.id,
		name: details.name ?? details.id,
		metadata: { functionCalling: true, available: true },
		details: { name: details.id, toolCall: true, ...details },
	};
}

describe('modelPicker.utils', () => {
	describe('toPickerModels', () => {
		it('should make one row for each provider and model', () => {
			const rows = toPickerModels({
				openai: { models: [option('openai', { id: 'gpt-6' })] },
				openrouter: { models: [option('openrouter', { id: 'gpt-6' })] },
			});
			expect(rows.map((row) => row.key)).toEqual(['openai/gpt-6', 'openrouter/gpt-6']);
		});

		it('should hide models that do not write text, and keep models with unknown modalities', () => {
			const rows = toPickerModels({
				openai: {
					models: [
						option('openai', { id: 'gpt-6', modalities: { input: ['text'], output: ['text'] } }),
						option('openai', { id: 'image-2', modalities: { output: ['image'] } }),
						option('openai', { id: 'text-embedding-3-large' }),
						option('openai', { id: 'custom-model' }),
					],
				},
			});
			expect(rows.map((row) => row.id)).toEqual(['gpt-6', 'custom-model']);
		});

		it('should mark dated snapshots', () => {
			const rows = toPickerModels({
				openai: {
					models: [
						option('openai', { id: 'gpt-4o' }),
						option('openai', { id: 'gpt-4o-2024-08-06' }),
					],
				},
			} satisfies AgentModelsByProvider);
			expect(rows.map((row) => row.snapshot)).toEqual([false, true]);
		});
	});

	describe('toInstalledPickerModels', () => {
		it('should make one row for each chat model of an installed node', () => {
			const rows = toInstalledPickerModels([
				{
					nodeType: 'CUSTOM.gatewayChatModel',
					displayName: 'Gateway Chat Model',
					credentialTypes: ['gatewayApi'],
					credentialId: 'gateway-cred',
					credentials: [{ id: 'gateway-cred', name: 'Gateway' }],
					models: [
						{ id: 'Llama 3 70B', name: 'Llama 3 70B' },
						{ id: 'alibaba/qwen3-vl-embedding-8b', name: 'Qwen3 VL Embedding' },
						{ id: 'bge-reranker-v2', name: 'BGE Reranker' },
					],
					isLoading: false,
					unavailable: false,
				},
			]);

			expect(rows, 'an agent cannot run embedding or rerank models').toEqual([
				{
					key: 'installed:CUSTOM.gatewayChatModel/Llama 3 70B',
					provider: 'installed:CUSTOM.gatewayChatModel',
					providerName: 'Gateway Chat Model',
					icon: { credentialType: 'gatewayApi', nodeType: 'CUSTOM.gatewayChatModel' },
					id: 'Llama 3 70B',
					name: 'Llama 3 70B',
					snapshot: false,
				},
			]);
		});
	});

	describe('getPresets', () => {
		const ids = (presets: ReturnType<typeof getPresets>) =>
			presets.map(({ id, model: preset }) => [id, preset.key]);

		it('should suggest a recommended, a cheaper and a largest-context model', () => {
			const models = [
				model({ id: 'gpt-pro', cost: { input: 2, output: 8 } }),
				model({ id: 'gpt-mini', cost: { input: 0.2, output: 0.8 } }),
				model({ id: 'sonnet', provider: 'anthropic', cost: { input: 0.5, output: 2 } }),
				model({ id: 'free', cost: { input: 0, output: 0 } }),
				model({ id: 'gpt-long', contextTokens: 9_000_000 }),
				model({ id: 'gemini-long', provider: 'google', contextTokens: 2_000_000 }),
			];

			expect(ids(getPresets(models, 'openai/gpt-pro'))).toEqual([
				['recommended', 'openai/gpt-pro'],
				// Another provider at half the price or less wins over a cheaper model of the same provider.
				['cheaper', 'anthropic/sonnet'],
				// A third provider, even though OpenAI has a longer context.
				['largestContext', 'google/gemini-long'],
			]);
			expect(getPresets([])).toEqual([]);
		});

		it('should recommend the resolver default, else the model with the highest priority', () => {
			const models = [
				model({ id: 'gpt-pro' }),
				model({ id: 'gpt-launch', priority: 5 }),
				model({ id: 'gpt-promoted', priority: 1 }),
			];
			// The default of a new agent and the recommendation are the same row.
			expect(getPresets(models, 'openai/gpt-pro')[0].model.id).toBe('gpt-pro');
			expect(getPresets(models)[0].model.id).toBe('gpt-launch');
		});

		it('should not suggest dated snapshots', () => {
			const models = [
				model({ id: 'gpt-4o-2024-08-06', snapshot: true, cost: { input: 0.1, output: 0.1 } }),
				model({ id: 'gpt-4o' }),
			];
			expect(ids(getPresets(models, 'openai/gpt-4o-2024-08-06'))).toEqual([
				['recommended', 'openai/gpt-4o'],
			]);
		});

		it('should suggest the most expensive model of another provider at half the price or less', () => {
			const models = [
				model({ id: 'gpt-pro', cost: { input: 2, output: 8 } }),
				model({ id: 'nano', provider: 'google', cost: { input: 0.05, output: 0.1 } }),
				model({ id: 'sonnet', provider: 'anthropic', cost: { input: 1, output: 4 } }),
				model({ id: 'too-close', provider: 'xai', cost: { input: 2, output: 4 } }),
			];
			expect(ids(getPresets(models, 'openai/gpt-pro'))[1]).toEqual(['cheaper', 'anthropic/sonnet']);
		});

		it('should not treat a model without a price as cheaper', () => {
			const models = [model({ id: 'gpt-pro' }), model({ id: 'unknown', cost: undefined })];
			expect(getPresets(models, 'openai/gpt-pro').map(({ id }) => id)).not.toContain('cheaper');
		});
	});

	describe('filterModels', () => {
		const models = [
			model({ id: 'vision', inputModalities: ['text', 'image'], cost: { input: 3, output: 9 } }),
			model({ id: 'speaker', outputModalities: ['text', 'audio'], cost: { input: 2, output: 9 } }),
			model({ id: 'thinker', provider: 'anthropic', reasoning: true }),
			model({ id: 'free', cost: { input: 0, output: 0 } }),
			model({ id: 'paidOutput', cost: { input: 0, output: 2 } }),
			model({ id: 'unpriced', cost: undefined }),
		];
		const filtered = (filters: Partial<Parameters<typeof filterModels>[1]>) =>
			filterModels(models, { search: '', features: [], maxInputCost: Infinity, ...filters }).map(
				({ id }) => id,
			);

		it('should filter by search text on the name, the ID and the provider', () => {
			expect(filtered({ search: 'THINK' })).toEqual(['thinker']);
			expect(filtered({ search: 'anthropic' })).toEqual(['thinker']);
		});

		it('should filter by features', () => {
			expect(filtered({ features: ['image'] })).toEqual(['vision']);
			expect(filtered({ features: ['audio'] })).toEqual(['speaker']);
			expect(filtered({ features: ['reasoning'] })).toEqual(['thinker']);
		});

		it('should filter by input cost, and leave out models without a price', () => {
			expect(filtered({ maxInputCost: 2 })).toEqual(['speaker', 'thinker', 'free', 'paidOutput']);
			expect(filtered({})).toContain('unpriced');
		});

		it('should list only models with no input and no output price as free', () => {
			expect(filtered({ maxInputCost: 0 })).toEqual(['free']);
		});
	});
});

describe('AgentModelPicker', () => {
	const renderComponent = createComponentRenderer(AgentModelPicker, {
		pinia: createTestingPinia(),
		global: { stubs: { ModelSelectorTriggerIcon: true } },
	});

	const models = [
		model({ id: 'gpt-pro', name: 'GPT Pro', cost: { input: 2, output: 8 } }),
		model({ id: 'gpt-mini', name: 'GPT Mini', cost: { input: 0.2, output: 0.8 } }),
		model({ id: 'o-think', name: 'O Think', reasoning: true }),
	];

	const providers: ModelPickerProvider[] = [
		{
			provider: 'openai',
			...builtInProviderDisplay('openai'),
			selectedId: AI_GATEWAY_MANAGED_TAG,
			credentials: [
				{ id: AI_GATEWAY_MANAGED_TAG, name: 'Gateway credits' },
				{ id: 'openai-1', name: 'OpenAI account' },
			],
		},
		{
			provider: 'anthropic',
			...builtInProviderDisplay('anthropic'),
			selectedId: 'anthropic-1',
			credentials: [{ id: 'anthropic-1', name: 'Anthropic account' }],
		},
	];

	it('should show the selected model and its credential on the trigger', async () => {
		renderComponent({
			props: {
				models,
				selected: { ...option('openai', { id: 'gpt-mini' }), name: 'GPT Mini' },
				credentialName: 'OpenAI account',
			},
		});
		const trigger = screen.getByTestId('agent-model-picker-trigger');
		await waitFor(() => expect(trigger).toHaveTextContent('GPT Mini'));
		expect(screen.getByTestId('agent-model-picker-credential')).toHaveTextContent('OpenAI account');
	});

	it('should show placeholders, not an empty choice, while a new agent waits for its default model', async () => {
		const { rerender } = renderComponent({
			props: { models, selected: null, providers, defaultLoading: true },
		});
		const trigger = screen.getByTestId('agent-model-picker-trigger');
		expect(screen.getByTestId('agent-model-picker-trigger-loading')).toBeInTheDocument();
		expect(trigger).toHaveAccessibleName('Loading');
		expect(trigger).not.toHaveTextContent('Select model');
		expect(screen.getByTestId('agent-model-picker-credential')).toBeDisabled();
		expect(screen.getByTestId('agent-model-picker-credential-loading')).toBeInTheDocument();

		await rerender({ defaultLoading: false });
		await waitFor(() => expect(trigger).toHaveTextContent('Select model'));
	});

	it('should show a placeholder on the trigger until the catalog has loaded', async () => {
		const { rerender } = renderComponent({
			props: {
				models,
				selected: { ...option('openai', { id: 'gpt-mini' }), name: 'gpt-mini' },
				credentialName: 'OpenAI account',
				isLoading: true,
			},
		});
		const trigger = screen.getByTestId('agent-model-picker-trigger');
		// The raw id and the credential do not show while the catalog loads.
		expect(screen.getByTestId('agent-model-picker-trigger-loading')).toBeInTheDocument();
		expect(trigger).toHaveAccessibleName('Loading');
		expect(trigger).not.toHaveTextContent('gpt-mini');
		const credential = screen.getByTestId('agent-model-picker-credential');
		expect(credential).toBeDisabled();
		expect(screen.getByTestId('agent-model-picker-credential-loading')).toBeInTheDocument();
		expect(credential).toHaveAccessibleName('Loading');
		expect(credential).not.toHaveTextContent('Select credential');

		await rerender({ isLoading: false });

		await waitFor(() => expect(trigger).toHaveTextContent('GPT Mini'));
		expect(screen.queryByTestId('agent-model-picker-trigger-loading')).toBeNull();
		expect(trigger).not.toHaveAttribute('aria-label');
		expect(credential).toHaveTextContent('OpenAI account');
	});

	it('should show a placeholder for the credential until the credentials have loaded', async () => {
		const { rerender } = renderComponent({
			props: {
				models,
				selected: option('openai', { id: 'gpt-mini' }),
				credentialName: 'OpenAI account',
				providers,
				providersLoading: true,
			},
		});
		const credential = screen.getByTestId('agent-model-picker-credential');
		expect(screen.getByTestId('agent-model-picker-credential-loading')).toBeInTheDocument();
		expect(credential).toBeDisabled();
		expect(credential).not.toHaveTextContent('Select credential');

		await rerender({ providersLoading: false });

		await waitFor(() =>
			expect(screen.queryByTestId('agent-model-picker-credential-loading')).toBeNull(),
		);
		expect(credential).toHaveTextContent('OpenAI account');
		expect(credential).toBeEnabled();
	});

	it('should show the credential field greyed out until a model is selected', async () => {
		const user = userEvent.setup();
		renderComponent({ props: { models, selected: null, providers } });
		const credential = screen.getByTestId('agent-model-picker-credential');
		expect(credential).toHaveTextContent('Select credential');
		// The keyboard still reaches it, and it says why it waits.
		expect(credential).toHaveAttribute('aria-disabled', 'true');
		expect(credential).toHaveAccessibleName('Select credential');
		expect(credential).toHaveAccessibleDescription('Select a model first');
		await user.tab();
		await user.tab();
		expect(credential).toHaveFocus();
		await user.keyboard('{Enter}');
		expect(screen.queryByRole('menu')).toBeNull();
	});

	it('should start the name of the credential field with the credential that it shows', async () => {
		renderComponent({
			props: {
				models,
				selected: option('openai', { id: 'gpt-mini' }),
				credentialName: 'OpenAI account',
				providers,
			},
		});
		const credential = screen.getByTestId('agent-model-picker-credential');
		await waitFor(() => expect(credential).toHaveAccessibleName('OpenAI account'));
	});

	it('should list the selected model first, then the suggestions, each with its label', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models: [...models, model({ id: 'gpt-old', name: 'GPT Old' })],
				selected: option('openai', { id: 'gpt-old' }),
				defaultModelKey: 'openai/gpt-pro',
				providers,
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const rows = within(dialog).getAllByTestId('agent-model-picker-row');
		// The selected model leads when it is not a suggestion. Its tick says what it is.
		expect(rows.slice(0, 3).map((row) => row.textContent)).toEqual([
			expect.stringMatching(/GPT Old/),
			expect.stringMatching(/GPT Pro.*Balanced/),
			expect.stringMatching(/GPT Mini.*Cheaper/),
		]);
		expect(within(rows[0]).getByTestId('agent-model-picker-selected')).toBeInTheDocument();
		expect(within(dialog).queryByText('Selected')).toBeNull();
	});

	it('should emit the provider and the model of a suggestion', async () => {
		const user = userEvent.setup();
		const { emitted } = renderComponent({
			props: { models, selected: null, defaultModelKey: 'openai/gpt-pro', providers },
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const all = within(dialog).getByRole('listbox', { name: 'All models' });
		await user.click(within(all).getByRole('option', { name: /Cheaper/ }));

		expect(emitted('change')).toEqual([[{ provider: 'openai', model: 'gpt-mini' }]]);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('should emit a model chosen from the filtered list', async () => {
		const user = userEvent.setup();
		const { emitted } = renderComponent({ props: { models, selected: null, providers } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.type(within(dialog).getByTestId('agent-model-picker-search'), 'think');

		const all = within(dialog).getByRole('listbox', { name: 'All models' });
		expect(within(all).getAllByRole('option')).toHaveLength(1);
		await user.click(within(all).getByRole('option', { name: /O Think/ }));

		expect(emitted('change')).toEqual([[{ provider: 'openai', model: 'o-think' }]]);
	});

	it('should show an empty state when no credential gives models', async () => {
		const user = userEvent.setup();
		renderComponent({ props: { models: [], selected: null } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByTestId('agent-model-picker-empty')).toBeInTheDocument();
		expect(within(dialog).queryByTestId('agent-model-picker-more-hint')).toBeNull();
	});

	it('should emit the credential chosen on the trigger, and show the Gateway credits balance', async () => {
		const user = userEvent.setup();
		const { emitted } = renderComponent({
			props: {
				models,
				selected: option('openai', { id: 'gpt-mini' }),
				credentialName: 'Gateway credits',
				providers,
				gatewayBalance: { text: '$12.30 left', type: 'default' },
			},
		});

		await user.click(await screen.findByTestId('agent-model-picker-credential'));
		const menu = await screen.findByRole('menu');
		expect(within(menu).getByRole('menuitem', { name: /Gateway credits/ })).toHaveTextContent(
			'$12.30 left',
		);
		await user.click(within(menu).getByRole('menuitem', { name: /OpenAI account/ }));

		expect(emitted('selectCredential')).toEqual([['openai', 'openai-1']]);
		expect(emitted('change')).toBeUndefined();
	});

	it('should show that the credential is missing', async () => {
		renderComponent({
			props: {
				models,
				selected: option('openai', { id: 'gpt-mini' }),
				credentialName: 'Gateway credits',
				credentialMissing: true,
				providers,
			},
		});
		const credential = screen.getByTestId('agent-model-picker-credential');
		await waitFor(() => expect(credential).toHaveTextContent('Credentials missing'));
	});

	it('should warn on the credential when it cannot run the selected model', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models,
				selected: option('openai', { id: 'gpt-mini', name: 'GPT Mini' }),
				credentialName: 'OpenAI account',
				modelUnavailable: true,
				providers,
			},
		});

		const badge = await screen.findByTestId('agent-model-picker-credential');
		await waitFor(() =>
			expect(badge).toHaveAccessibleName(
				'OpenAI account. GPT Mini is not available with this credential',
			),
		);
		await user.click(badge);
		const menu = await screen.findByRole('menu');
		// A row that cannot be chosen, so it can show the warning icon.
		const warning = within(menu).getByRole('menuitem', {
			name: 'GPT Mini is not available with this credential',
		});
		expect(warning).toHaveAttribute('aria-disabled', 'true');
		expect(warning.querySelector('[data-icon="triangle-alert"]')).not.toBeNull();
		// The user can still switch to a credential that runs the model.
		expect(within(menu).getByRole('menuitem', { name: /Gateway credits/ })).toBeInTheDocument();
	});

	it('should narrow the list to the providers that the user selects, until the filters are removed', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models: [...models, model({ id: 'sonnet', name: 'Sonnet', provider: 'anthropic' })],
				selected: option('openai', { id: 'gpt-mini' }),
				providers,
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const button = within(dialog).getByTestId('agent-model-picker-providers');
		expect(within(dialog).getAllByTestId('agent-model-picker-row')).toHaveLength(4);
		expect(button).toHaveTextContent(/^Providers$/);
		expect(within(dialog).queryByTestId('agent-model-picker-filters-applied')).toBeNull();

		await user.click(button);
		const anthropic = await screen.findByRole('menuitem', { name: /^Anthropic/ });
		await user.click(within(anthropic).getByTestId('agent-model-picker-provider-checkbox'));

		// The selected model of another provider leaves the list too.
		expect(within(dialog).getByTestId('agent-model-picker-row')).toHaveTextContent('Sonnet');
		expect(button).toHaveTextContent('Providers · 1');

		await user.keyboard('{Escape}');
		await user.click(within(dialog).getByTestId('agent-model-picker-reset-filters'));
		expect(within(dialog).getAllByTestId('agent-model-picker-row')).toHaveLength(4);
		expect(button).toHaveTextContent(/^Providers$/);
		expect(within(dialog).queryByTestId('agent-model-picker-filters-applied')).toBeNull();
	});

	it('should check All providers while no provider is checked, and clear the filter from it', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models: [...models, model({ id: 'sonnet', name: 'Sonnet', provider: 'anthropic' })],
				selected: option('openai', { id: 'gpt-mini' }),
				providers,
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const button = within(dialog).getByTestId('agent-model-picker-providers');
		await user.click(button);
		const all = await screen.findByRole('menuitemcheckbox', { name: 'All providers' });
		expect(all).toHaveAttribute('aria-checked', 'true');

		const anthropic = screen.getByRole('menuitem', { name: /^Anthropic/ });
		await user.click(within(anthropic).getByTestId('agent-model-picker-provider-checkbox'));
		expect(all).toHaveAttribute('aria-checked', 'false');
		expect(within(dialog).getAllByTestId('agent-model-picker-row')).toHaveLength(1);

		await user.click(all);
		expect(all).toHaveAttribute('aria-checked', 'true');
		expect(within(dialog).getAllByTestId('agent-model-picker-row')).toHaveLength(4);
		expect(button).toHaveTextContent(/^Providers$/);
	});

	it('should offer to connect a provider or to change the credential when no model matches', async () => {
		const user = userEvent.setup();
		renderComponent({ props: { models, selected: null, providers, canCreateCredential: true } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.type(within(dialog).getByTestId('agent-model-picker-search'), 'nothing like it');

		const noMatch = within(dialog).getByTestId('agent-model-picker-no-match');
		await user.click(within(noMatch).getByTestId('agent-model-picker-change-credential'));
		expect(await screen.findByRole('menuitem', { name: /^OpenAI/ })).toBeInTheDocument();

		await user.keyboard('{Escape}');
		await user.click(within(noMatch).getByRole('button', { name: 'Connect provider' }));
		expect(await within(dialog).findByTestId('agent-model-picker-provider-search')).toBeVisible();
	});

	it('should show the models of a provider that the user connects while a provider filter is on', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models: [...models, model({ id: 'sonnet', name: 'Sonnet', provider: 'anthropic' })],
				selected: null,
				providers,
				canCreateCredential: true,
				onCredentialCreated: vi.fn(),
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		const openai = await screen.findByRole('menuitem', { name: /^OpenAI/ });
		await user.click(within(openai).getByTestId('agent-model-picker-provider-checkbox'));
		await user.keyboard('{Escape}');
		await user.type(within(dialog).getByTestId('agent-model-picker-search'), 'Sonnet');

		const noMatch = within(dialog).getByTestId('agent-model-picker-no-match');
		await user.click(within(noMatch).getByRole('button', { name: 'Connect provider' }));
		await user.type(within(dialog).getByTestId('agent-model-picker-provider-search'), 'anthr');
		await user.keyboard('{Enter}');
		await within(dialog).findByTestId('credential-form');
		await user.click(within(dialog).getByTestId('agent-model-picker-credential-save'));

		await waitFor(() =>
			expect(within(dialog).getByTestId('agent-model-picker-row')).toHaveTextContent('Sonnet'),
		);
		expect(within(dialog).getByTestId('agent-model-picker-providers')).toHaveTextContent(
			'Providers · 2',
		);
	});

	it('should filter by the highest input price, and turn it off at the last stop', async () => {
		const user = userEvent.setup();
		renderComponent({ props: { models, selected: null, providers } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const button = within(dialog).getByTestId('agent-model-picker-cost');
		await user.click(button);
		const slider = await within(dialog).findByRole('slider');
		slider.focus();

		// The first stop lists only free models. The test models all cost something.
		await user.keyboard('{Home}');
		expect(button).toHaveTextContent('Free');
		expect(within(dialog).getByTestId('agent-model-picker-no-match')).toBeInTheDocument();

		await user.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}');
		expect(button).toHaveTextContent('Input up to $1/M');
		expect(within(dialog).getAllByTestId('agent-model-picker-row')).toHaveLength(2);

		await user.keyboard('{End}');
		expect(button).toHaveTextContent(/^Cost$/);
		expect(within(dialog).getAllByTestId('agent-model-picker-row')).toHaveLength(3);
	});

	it('should keep room for the tick next to the balance of unticked Gateway credits', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models,
				selected: option('openai', { id: 'gpt-mini' }),
				credentialName: 'OpenAI account',
				providers: [{ ...providers[0], selectedId: 'openai-1' }],
				gatewayBalance: { text: '$12.30 left', type: 'default' },
			},
		});

		await user.click(await screen.findByTestId('agent-model-picker-credential'));
		const gateway = within(await screen.findByRole('menu')).getByRole('menuitem', {
			name: /Gateway credits/,
		});
		expect(gateway).toHaveTextContent('$12.30 left');
		expect(gateway.querySelector('[class*="tickSpace"]')).not.toBeNull();
	});

	it('should select a provider from its label, and the menu stays open for it', async () => {
		const user = userEvent.setup();
		renderComponent({ props: { models, selected: null, providers } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const button = within(dialog).getByTestId('agent-model-picker-providers');
		await user.click(button);
		const openai = await screen.findByRole('menuitem', { name: /^OpenAI/ });
		await user.click(within(openai).getByText('OpenAI'));
		expect(button).toHaveTextContent('Providers · 1');

		await user.click(within(openai).getByText('OpenAI'));
		expect(button).toHaveTextContent(/^Providers$/);
	});

	it('should show the Gateway credits balance in the sub-menu of a provider', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models,
				selected: null,
				providers,
				gatewayBalance: { text: '$0.40 left', type: 'danger' },
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		(await screen.findByRole('menuitem', { name: /^OpenAI/ })).focus();
		await user.keyboard('{ArrowRight}');

		const gateway = await screen.findByRole('menuitem', { name: /^Gateway credits/ });
		expect(gateway).toHaveTextContent('$0.40 left');
		// Only the unticked credential keeps room for the tick.
		expect(gateway.querySelector('[class*="tickSpace"]')).toBeNull();
		const account = screen.getByRole('menuitem', { name: 'OpenAI account' });
		expect(account.querySelector('[class*="tickSpace"]')).not.toBeNull();
	});

	it('should list models that have no price or context size', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models: [model({ id: 'bare', cost: undefined, contextTokens: undefined })],
				selected: null,
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByRole('option', { name: /bare/ })).toBeInTheDocument();
	});

	it('should emit the credential chosen in the sub-menu of a provider', async () => {
		const user = userEvent.setup();
		const { emitted } = renderComponent({ props: { models, selected: null, providers } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		(await screen.findByRole('menuitem', { name: /^OpenAI/ })).focus();
		// The keyboard opens the sub-menu on its first credential, Gateway credits.
		await user.keyboard('{ArrowRight}');
		await screen.findByRole('menuitem', { name: 'OpenAI account' });
		await user.keyboard('{ArrowDown}{Enter}');

		expect(emitted('selectCredential')).toEqual([['openai', 'openai-1']]);
	});

	it('should create a credential for a provider from its credentials in the Providers menu', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: { models, selected: null, providers, canCreateCredential: true },
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		(await screen.findByRole('menuitem', { name: /^OpenAI/ })).focus();
		await user.keyboard('{ArrowRight}');
		await user.click(await screen.findByRole('menuitem', { name: /Create credential/ }));

		expect(await within(dialog).findByTestId('credential-form')).toHaveTextContent('openai');
	});

	it('should go back to the models from a credential form that the Providers menu opens', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: { models, selected: null, providers, canCreateCredential: true },
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		(await screen.findByRole('menuitem', { name: /^OpenAI/ })).focus();
		await user.keyboard('{ArrowRight}');
		await user.click(await screen.findByRole('menuitem', { name: /Create credential/ }));
		await within(dialog).findByTestId('credential-form');
		await user.click(within(dialog).getByTestId('agent-modal-back'));

		// The user did not see the provider choice, so Back skips it.
		expect(within(dialog).queryByTestId('agent-model-picker-provider-search')).toBeNull();
		expect(within(dialog).getAllByTestId('agent-model-picker-row').length).toBeGreaterThan(0);
	});

	it('should not offer to create a credential in the credentials of a provider without permission', async () => {
		const user = userEvent.setup();
		renderComponent({ props: { models, selected: null, providers } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		(await screen.findByRole('menuitem', { name: /^OpenAI/ })).focus();
		await user.keyboard('{ArrowRight}');
		await screen.findByRole('menuitem', { name: 'OpenAI account' });

		expect(screen.queryByRole('menuitem', { name: /Create credential/ })).toBeNull();
	});

	it('should open on the provider list when nothing is connected, and show the models after connecting', async () => {
		const user = userEvent.setup();
		let finishCreated = () => {};
		const onCredentialCreated = vi.fn(
			async () =>
				await new Promise<void>((resolve) => {
					finishCreated = resolve;
				}),
		);
		renderComponent({
			props: {
				models: [],
				selected: null,
				canCreateCredential: true,
				projectId: 'project-1',
				onCredentialCreated,
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		expect(dialog).toHaveAccessibleName('Connect a model provider');

		await user.type(within(dialog).getByTestId('agent-model-picker-provider-search'), 'anthr');
		await user.keyboard('{Enter}');
		expect(await within(dialog).findByTestId('credential-form')).toHaveTextContent('anthropic');

		await user.click(within(dialog).getByTestId('agent-model-picker-credential-save'));

		expect(onCredentialCreated).toHaveBeenCalledExactlyOnceWith('anthropic', 'new-anthropic');
		// The form stays busy until the new credential's models have loaded.
		expect(within(dialog).getByTestId('credential-form')).toBeVisible();
		expect(within(dialog).getByTestId('agent-model-picker-credential-save')).toBeDisabled();

		expect(within(dialog).getByTestId('agent-model-picker-empty')).not.toBeVisible();

		finishCreated();
		await waitFor(() =>
			expect(within(dialog).getByTestId('agent-model-picker-empty')).toBeVisible(),
		);
	});

	it('should close while the models of a new credential load', async () => {
		const user = userEvent.setup();
		let finishCreated = () => {};
		const onCredentialCreated = vi.fn(
			async () =>
				await new Promise<void>((resolve) => {
					finishCreated = resolve;
				}),
		);
		renderComponent({
			props: {
				models,
				selected: option('openai', { id: 'gpt-mini' }),
				credentialName: 'Gateway credits',
				providers,
				canCreateCredential: true,
				onCredentialCreated,
			},
		});

		await user.click(await screen.findByTestId('agent-model-picker-credential'));
		await user.click(await screen.findByRole('menuitem', { name: /Create credential/ }));
		const dialog = await screen.findByRole('dialog');
		await within(dialog).findByTestId('credential-form');
		await user.click(within(dialog).getByTestId('agent-model-picker-credential-save'));
		expect(onCredentialCreated).toHaveBeenCalledOnce();

		await user.click(within(dialog).getByRole('button', { name: /close/i }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

		// The wait ends after the user opened the picker again. It stays open.
		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		await screen.findByRole('dialog');
		finishCreated();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(screen.getByRole('dialog')).toBeVisible();
	});

	it('should create a credential for the provider of the selected model from the trigger', async () => {
		const user = userEvent.setup();
		const onCredentialCreated = vi.fn();
		renderComponent({
			props: {
				models,
				selected: option('openai', { id: 'gpt-mini' }),
				credentialName: 'Gateway credits',
				providers,
				canCreateCredential: true,
				onCredentialCreated,
			},
		});

		await user.click(await screen.findByTestId('agent-model-picker-credential'));
		await user.click(await screen.findByRole('menuitem', { name: /Create credential/ }));
		const dialog = await screen.findByRole('dialog');
		expect(await within(dialog).findByTestId('credential-form')).toHaveTextContent('openai');

		await user.click(within(dialog).getByTestId('agent-model-picker-credential-save'));

		expect(onCredentialCreated).toHaveBeenCalledExactlyOnceWith('openai', 'new-openai');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('should not offer to create a credential without permission', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models,
				selected: option('openai', { id: 'gpt-mini' }),
				credentialName: 'Gateway credits',
				providers,
			},
		});

		await user.click(await screen.findByTestId('agent-model-picker-credential'));
		await screen.findByRole('menuitem', { name: /OpenAI account/ });
		expect(screen.queryByRole('menuitem', { name: /Create credential/ })).toBeNull();
		await user.keyboard('{Escape}');

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		await screen.findByRole('menuitem', { name: /^OpenAI/ });
		expect(screen.queryByRole('menuitem', { name: /Connect provider/ })).toBeNull();
		expect(within(dialog).queryByTestId('agent-model-picker-add-provider')).toBeNull();
	});

	it('should connect another provider from the row under the list, with a preview of its models', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models,
				catalog: [
					model({
						id: 'sonnet-4',
						name: 'Sonnet 4',
						provider: 'anthropic',
						releaseDate: '2026-01',
					}),
					model({ id: 'opus-4', name: 'Opus 4', provider: 'anthropic', releaseDate: '2026-02' }),
				],
				selected: null,
				providers,
				canCreateCredential: true,
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-add-provider'));

		// Each provider names its newest models before the user connects it.
		const anthropic = within(dialog).getByTestId(
			'agent-model-picker-credential-provider-anthropic',
		);
		expect(anthropic).toHaveTextContent('Opus 4, Sonnet 4');
		await user.click(anthropic);

		const preview = within(dialog).getByTestId('agent-model-picker-provider-preview');
		expect(within(preview).getAllByTestId('agent-model-picker-row')).toHaveLength(2);
		expect(within(preview).queryByRole('option')).toBeNull();
		expect(within(dialog).getByTestId('credential-form')).toHaveTextContent('anthropic');
	});

	it('should say that a provider already has a credential, and lead to the menu that chooses it', async () => {
		const user = userEvent.setup();
		renderComponent({ props: { models, selected: null, providers, canCreateCredential: true } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-add-provider'));
		await user.click(
			within(dialog).getByTestId('agent-model-picker-credential-provider-anthropic'),
		);
		expect(within(dialog).getByTestId('agent-model-picker-existing-credentials')).toHaveTextContent(
			'You already have a credential for Anthropic.',
		);

		await user.click(within(dialog).getByTestId('agent-model-picker-use-existing'));
		expect(await screen.findByRole('menuitem', { name: /^Anthropic/ })).toBeInTheDocument();
		expect(within(dialog).getByTestId('agent-model-picker-search')).toBeVisible();
	});

	it('should not count gateway credits as a credential of the provider', async () => {
		const user = userEvent.setup();
		const gatewayOnly = providers.map((entry) =>
			entry.provider === 'openai'
				? { ...entry, credentials: [{ id: AI_GATEWAY_MANAGED_TAG, name: 'Gateway credits' }] }
				: entry,
		);
		renderComponent({
			props: { models, selected: null, providers: gatewayOnly, canCreateCredential: true },
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-add-provider'));
		await user.click(within(dialog).getByTestId('agent-model-picker-credential-provider-openai'));

		await within(dialog).findByTestId('credential-form');
		expect(within(dialog).queryByTestId('agent-model-picker-existing-credentials')).toBeNull();
	});

	it('should not offer an existing credential while a new credential saves', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: {
				models,
				selected: null,
				providers,
				canCreateCredential: true,
				onCredentialCreated: vi.fn(async () => await new Promise<void>(() => {})),
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-add-provider'));
		await user.click(
			within(dialog).getByTestId('agent-model-picker-credential-provider-anthropic'),
		);
		await within(dialog).findByTestId('credential-form');
		await user.click(within(dialog).getByTestId('agent-model-picker-credential-save'));

		expect(within(dialog).getByTestId('agent-model-picker-use-existing')).toBeDisabled();
	});

	it('should keep a provider that the user chose while a new credential loads', async () => {
		const user = userEvent.setup();
		let finishCreated = () => {};
		const onCredentialCreated = vi.fn(
			async () =>
				await new Promise<void>((resolve) => {
					finishCreated = resolve;
				}),
		);
		renderComponent({
			props: { models, selected: null, providers, canCreateCredential: true, onCredentialCreated },
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-add-provider'));
		await user.click(
			within(dialog).getByTestId('agent-model-picker-credential-provider-anthropic'),
		);
		await user.click(within(dialog).getByTestId('agent-model-picker-credential-save'));
		expect(onCredentialCreated).toHaveBeenCalledOnce();

		await user.click(within(dialog).getByTestId('agent-modal-back'));
		const other = within(dialog)
			.getAllByTestId(/^agent-model-picker-credential-provider-/)
			.find((button) => !button.dataset.testId?.endsWith('-anthropic'));
		await user.click(other!);
		const form = within(dialog).getByTestId('credential-form');
		expect(form).not.toHaveTextContent('anthropic');

		finishCreated();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(within(dialog).getByTestId('credential-form')).toHaveTextContent(form.textContent ?? '');
	});

	it('should show a checked feature by its box alone, so the menu keeps its width', async () => {
		const user = userEvent.setup();
		renderComponent({ props: { models, selected: null, providers } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-features'));
		const reasoning = await screen.findByRole('menuitemcheckbox', { name: /Reasoning/ });
		await user.click(reasoning);

		expect(reasoning).toHaveAttribute('aria-checked', 'true');
		expect(reasoning.querySelector('[data-test-id="dropdown-menu-item-check"]')).toBeNull();
	});

	it('should say when the preview is still loading or could not load', async () => {
		const user = userEvent.setup();
		const { rerender } = renderComponent({
			props: {
				models,
				catalog: [],
				selected: null,
				providers,
				canCreateCredential: true,
				isLoading: true,
			},
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-add-provider'));
		await user.click(
			within(dialog).getByTestId('agent-model-picker-credential-provider-anthropic'),
		);
		const preview = within(dialog).getByTestId('agent-model-picker-provider-preview');
		expect(preview).toHaveTextContent('Loading the models of this provider');

		await rerender({ isLoading: false });
		expect(preview).toHaveTextContent('n8n could not load the models of this provider');
	});

	it('should open on the model list while the providers still load', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: { models: [], selected: null, canCreateCredential: true, providersLoading: true },
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).queryByTestId('agent-model-picker-provider-search')).toBeNull();
		expect(within(dialog).getByTestId('agent-model-picker-empty')).toBeInTheDocument();
	});

	it('should keep Back on the provider list that the empty state opens', async () => {
		const user = userEvent.setup();
		renderComponent({
			props: { models: [], selected: null, providers, canCreateCredential: true },
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(
			within(within(dialog).getByTestId('agent-model-picker-empty')).getByRole('button'),
		);
		expect(within(dialog).getByTestId('agent-model-picker-provider-search')).toBeInTheDocument();
		expect(within(dialog).getByTestId('agent-modal-back')).toBeInTheDocument();
	});

	it('should not offer to create a credential for an installed node', async () => {
		const user = userEvent.setup();
		const installed: ModelPickerProvider = {
			provider: 'installed:CUSTOM.gatewayChatModel',
			name: 'Gateway Chat Model',
			icon: { credentialType: 'gatewayApi', nodeType: 'CUSTOM.gatewayChatModel' },
			selectedId: 'gateway-cred',
			credentials: [{ id: 'gateway-cred', name: 'Gateway account' }],
		};
		renderComponent({
			props: {
				models,
				selected: { provider: installed.provider, model: 'mistral-small-4', name: 'Mistral' },
				credentialName: 'Gateway account',
				providers: [...providers, installed],
				canCreateCredential: true,
			},
		});

		await user.click(await screen.findByTestId('agent-model-picker-credential'));
		await screen.findByRole('menuitem', { name: /Gateway account/ });
		expect(
			screen.queryByRole('menuitem', { name: /Create credential/ }),
			'the credential form knows only the built-in providers',
		).toBeNull();
	});

	it('should list a restricted installed node last, marked and without credentials', async () => {
		const user = userEvent.setup();
		const locked: ModelPickerProvider = {
			provider: 'installed:CUSTOM.lockedChatModel',
			name: 'Locked Chat Model',
			icon: { credentialType: 'lockedApi', nodeType: 'CUSTOM.lockedChatModel' },
			selectedId: null,
			credentials: [],
			restriction: { name: 'lockedApi', available: false, scope: 'project' },
		};
		renderComponent({ props: { models, selected: null, providers: [locked, ...providers] } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		await screen.findByRole('menuitem', { name: /^OpenAI/ });

		const rows = screen.getAllByRole('menuitem').map((row) => row.textContent ?? '');
		expect(rows.at(-1), 'a restricted node goes after the usable providers').toMatch(
			/^Locked Chat Model/,
		);
		const lockedRow = screen.getByRole('menuitem', { name: /Locked Chat Model/ });
		expect(lockedRow).toHaveAttribute('aria-disabled', 'true');
		expect(within(lockedRow).getByTestId('restricted-marker')).toHaveTextContent(
			'Locked Chat Model',
		);
	});

	it('should close the Providers menu when the user contacts an admin about a restricted node', async () => {
		const user = userEvent.setup();
		const locked: ModelPickerProvider = {
			provider: 'installed:CUSTOM.lockedChatModel',
			name: 'Locked Chat Model',
			icon: { credentialType: 'lockedApi', nodeType: 'CUSTOM.lockedChatModel' },
			selectedId: null,
			credentials: [],
			restriction: { name: 'lockedApi', available: false, scope: 'project' },
		};
		renderComponent({ props: { models, selected: null, providers: [...providers, locked] } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		await user.click(await screen.findByTestId('restricted-marker'));

		await waitFor(() =>
			expect(
				screen.queryByRole('menuitem', { name: /^OpenAI/ }),
				'the menu must not stay open over the dialog',
			).toBeNull(),
		);
		expect(screen.getByTestId('contact-admin-modal')).toHaveTextContent(
			'Locked Chat Model project',
		);
	});

	it('should not show the create button in the empty state without permission', async () => {
		const user = userEvent.setup();
		renderComponent({ props: { models: [], selected: null } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).queryByRole('button', { name: /Create credential/ })).toBeNull();
	});

	it('should not show the empty state when every model is a dated snapshot', async () => {
		const user = userEvent.setup();
		const snapshots = [model({ id: 'gpt-4o-2024-08-06', snapshot: true })];
		renderComponent({ props: { models: snapshots, selected: null } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).queryByTestId('agent-model-picker-empty')).toBeNull();
		expect(within(dialog).getByRole('option', { name: /gpt-4o-2024-08-06/ })).toBeInTheDocument();
	});
});

describe('ModelPickerList', () => {
	const observed: Element[] = [];
	let notify: (target: Element) => void = () => {};

	class FakeIntersectionObserver {
		constructor(private callback: IntersectionObserverCallback) {}
		observe(target: Element) {
			observed.push(target);
			notify = (element) =>
				this.callback(
					[{ target: element, isIntersecting: true } as IntersectionObserverEntry],
					this as unknown as IntersectionObserver,
				);
		}
		unobserve() {}
		disconnect() {}
		takeRecords() {
			return [];
		}
	}

	afterEach(() => {
		vi.unstubAllGlobals();
		observed.length = 0;
	});

	it('should keep the scroll position when new rows arrive, and go to the top when the reset key changes', async () => {
		vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
		const renderList = createComponentRenderer(ModelPickerList, {
			pinia: createTestingPinia(),
			global: { stubs: { ModelSelectorTriggerIcon: true } },
		});
		const props = {
			rows: [{ model: model({ id: 'm1' }) }],
			label: 'All',
			maxima: { context: 1, input: 1, output: 1 },
			resetKey: 'filters-a',
		};
		const { container: rendered, rerender } = renderList({ props });
		const container = rendered as HTMLElement;
		container.style.overflowY = 'auto';
		container.scrollTop = 120;

		// A credential's own model list arrives. The user stays where they were.
		await rerender({
			...props,
			rows: [{ model: model({ id: 'm1' }) }, { model: model({ id: 'm2' }) }],
		});
		await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
		expect(container.scrollTop).toBe(120);

		await rerender({ ...props, resetKey: 'filters-b' });
		await waitFor(() => expect(container.scrollTop).toBe(0));
	});

	it('should observe a new sentinel after each page, so a sentinel still in view loads the next page', async () => {
		vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
		const rows = Array.from({ length: 5 }, (_, index) => ({ model: model({ id: `m${index}` }) }));
		const renderList = createComponentRenderer(ModelPickerList, {
			pinia: createTestingPinia(),
			global: { stubs: { ModelSelectorTriggerIcon: true } },
		});
		renderList({
			props: {
				rows,
				label: 'All',
				maxima: { context: 1, input: 1, output: 1 },
				pageSize: 2,
			},
		});

		await waitFor(() => expect(observed).toHaveLength(1));
		notify(observed[0]);
		await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(4));
		// The second sentinel is a new element. Its first report loads the last page.
		await waitFor(() => expect(observed).toHaveLength(2));
		expect(observed[1]).not.toBe(observed[0]);
		notify(observed[1]);
		await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(5));
	});
});
