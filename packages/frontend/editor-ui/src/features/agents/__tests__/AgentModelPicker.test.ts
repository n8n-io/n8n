import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { configure, screen, waitFor, within } from '@testing-library/vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentModelPicker from '@/features/agents/components/model-picker/AgentModelPicker.vue';
import ModelPickerList from '@/features/agents/components/model-picker/ModelPickerList.vue';
import {
	filterModels,
	getPresets,
	toPickerModels,
	type ModelPickerModel,
} from '@/features/agents/components/model-picker/modelPicker.utils';
import type { AgentModelOption, AgentModelsByProvider } from '@/features/agents/model-providers';
import type { AgentCatalogModel } from '@n8n/api-types';

configure({ testIdAttribute: 'data-testid' });

function model(overrides: Partial<ModelPickerModel> & { id: string }): ModelPickerModel {
	const provider = overrides.provider ?? 'openai';
	return {
		key: `${provider}/${overrides.id}`,
		provider,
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

		it('should recommend the model with the highest priority over the resolver default', () => {
			const models = [
				model({ id: 'gpt-pro' }),
				model({ id: 'gpt-launch', priority: 5 }),
				model({ id: 'gpt-promoted', priority: 1 }),
			];
			expect(getPresets(models, 'openai/gpt-pro')[0].model.id).toBe('gpt-launch');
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
			filterModels(models, { search: '', features: [], cost: 'any', ...filters }).map(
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
			expect(filtered({ cost: 'upTo1' })).toEqual(['thinker', 'free', 'paidOutput']);
			expect(filtered({})).toContain('unpriced');
		});

		it('should list only models with no input and no output price as free', () => {
			expect(filtered({ cost: 'free' })).toEqual(['free']);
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
		expect(screen.getByRole('button', { name: 'Loading' })).toBe(trigger);
		expect(trigger).not.toHaveTextContent('gpt-mini');
		expect(screen.queryByTestId('agent-model-picker-credential')).toBeNull();

		await rerender({ isLoading: false });

		await waitFor(() => expect(trigger).toHaveTextContent('GPT Mini'));
		expect(screen.queryByTestId('agent-model-picker-trigger-loading')).toBeNull();
		expect(trigger).not.toHaveAttribute('aria-label');
		expect(screen.getByTestId('agent-model-picker-credential')).toBeInTheDocument();
	});

	it('should emit the provider and the model of a suggestion', async () => {
		const user = userEvent.setup();
		const { emitted } = renderComponent({
			props: { models, selected: null, defaultModelKey: 'openai/gpt-pro' },
		});

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const suggested = within(dialog).getByRole('listbox', { name: 'Suggested models' });
		await user.click(within(suggested).getByRole('option', { name: /Cheaper/ }));

		expect(emitted('change')).toEqual([[{ provider: 'openai', model: 'gpt-mini' }]]);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('should emit a model chosen from the filtered list', async () => {
		const user = userEvent.setup();
		const { emitted } = renderComponent({ props: { models, selected: null } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-show-all'));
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
		expect(within(dialog).queryByTestId('agent-model-picker-show-all')).toBeNull();
	});

	it('should not show the empty state when every model is a dated snapshot', async () => {
		const user = userEvent.setup();
		const snapshots = [model({ id: 'gpt-4o-2024-08-06', snapshot: true })];
		renderComponent({ props: { models: snapshots, selected: null } });

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).queryByTestId('agent-model-picker-empty')).toBeNull();
		expect(within(dialog).getByTestId('agent-model-picker-show-all')).toBeInTheDocument();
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
				variant: 'all',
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
