import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { configure, screen, waitFor, within } from '@testing-library/vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import AgentModelPicker from '../components/model-picker-prototype/AgentModelPicker.vue';
import {
	FAKE_MODEL_CATALOG,
	FAKE_MODEL_CONNECTIONS,
} from '../components/model-picker-prototype/fakeModelCatalog';
import {
	filterModels,
	formatContext,
	formatCost,
	getPresets,
	pickConnection,
	type ModelPickerModel,
} from '../components/model-picker-prototype/modelPicker.utils';
import { useModelPickerScenario } from '../components/model-picker-prototype/modelPickerScenarios';
import ModelPickerScenarioSwitch from '../components/model-picker-prototype/ModelPickerScenarioSwitch.vue';

configure({ testIdAttribute: 'data-testid' });

function model(overrides: Partial<ModelPickerModel> & { id: string }): ModelPickerModel {
	return {
		name: overrides.id,
		lab: overrides.id.split('/')[0],
		providers: ['openrouter'],
		textOutput: true,
		cost: { input: 1, output: 1 },
		limits: { context: 100_000 },
		...overrides,
	};
}

/** The search of the model list. Its placeholder names the provider when the list is narrowed to one. */
function listSearch(dialog: HTMLElement) {
	return within(dialog).getByPlaceholderText(/^Search .+ models…$/);
}

/** Widens the provider column with its toggle, so its rows show their names. At rest it is a rail of icons. */
async function openProviders(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
	await user.click(within(dialog).getByTestId('agent-model-picker-providers-toggle'));
	return within(dialog).getByRole('listbox', { name: 'Providers' });
}

/** The models the default scenario offers: the ones a connected provider serves. */
function connectedModels() {
	const providers = new Set(FAKE_MODEL_CONNECTIONS.flatMap((connection) => connection.providers));
	return FAKE_MODEL_CATALOG.filter((entry) =>
		entry.providers.some((provider) => providers.has(provider)),
	);
}

describe('modelPicker.utils', () => {
	it('should suggest a recommended, a cheaper, and a largest-context model', () => {
		const models = [
			model({ id: 'anthropic/claude-sonnet-5-5', cost: { input: 2, output: 10 } }),
			model({ id: 'anthropic/claude-haiku-5-5', cost: { input: 0.1, output: 0.5 } }),
			model({ id: 'openai/gpt-pro', cost: { input: 2, output: 8 } }),
			model({ id: 'meta/llama', cost: { input: 0.5, output: 1 } }),
			model({ id: 'acme/free', cost: { input: 0, output: 0 } }),
			model({ id: 'meta/llama-long', limits: { context: 9_000_000 } }),
			model({ id: 'google/gemini-long', limits: { context: 2_000_000 } }),
		];

		expect(getPresets(models).map(({ id, model: preset }) => [id, preset.id])).toEqual([
			['recommended', 'anthropic/claude-sonnet-5-5'],
			// Another lab, at most half the price. The first in catalog order wins.
			['cheaper', 'meta/llama'],
			// A third lab, even though Meta has a longer context.
			['largestContext', 'google/gemini-long'],
		]);
		expect(getPresets([])).toEqual([]);
	});

	it('should filter by search text, features, and input cost', () => {
		const models = [
			model({ id: 'acme/vision-pro', vision: true, cost: { input: 3, output: 9 } }),
			model({ id: 'acme/painter', imageOutput: true, cost: { input: 2, output: 9 } }),
			model({ id: 'acme/thinker', reasoning: true, cost: { input: 0.5, output: 2 } }),
			model({ id: 'acme/free', cost: { input: 0, output: 0 } }),
		];
		const ids = (filters: Parameters<typeof filterModels>[1]) =>
			filterModels(models, filters).map(({ id }) => id);

		expect(ids({ search: ' THINK ', features: [], cost: 'any' })).toEqual(['acme/thinker']);
		// Image covers both image input and image generation.
		expect(ids({ search: '', features: ['image'], cost: 'any' })).toEqual([
			'acme/vision-pro',
			'acme/painter',
		]);
		expect(ids({ search: '', features: [], cost: 'upTo1' })).toEqual(['acme/thinker', 'acme/free']);
		expect(ids({ search: '', features: [], cost: 'free' })).toEqual(['acme/free']);
	});

	it('should keep the current connection, then prefer a credential over Gateway credits', () => {
		const sonnet = model({ id: 'anthropic/claude-sonnet-5-5', providers: ['anthropic'] });

		expect(pickConnection(sonnet, FAKE_MODEL_CONNECTIONS)?.id).toBe('anthropic-account');
		expect(pickConnection(sonnet, FAKE_MODEL_CONNECTIONS, 'gateway')?.id).toBe('gateway');
		expect(pickConnection(sonnet, [])).toBeUndefined();
	});

	it('should format context sizes and prices', () => {
		expect(formatContext(1_000_000)).toBe('1M');
		expect(formatContext(200_000)).toBe('200K');
		expect(formatCost(0.045)).toBe('$0.045');
		expect(formatCost(10)).toBe('$10');
	});

	it('should ship a large fake catalog where each model has a provider', () => {
		expect(FAKE_MODEL_CATALOG.length).toBeGreaterThan(1000);
		for (const entry of FAKE_MODEL_CATALOG) {
			expect(entry.providers.length).toBeGreaterThan(0);
			if (entry.cost) expect(entry.cost.input).toBeTypeOf('number');
		}
	});

	it('should map models to the providers that serve them', () => {
		const providersOf = (id: string) =>
			FAKE_MODEL_CATALOG.find((entry) => entry.id === id)?.providers;
		// A maker's own key runs its models. Gateways and clouds carry many makers.
		expect(providersOf('anthropic/claude-sonnet-5-5')).toEqual(
			expect.arrayContaining(['anthropic', 'aws-bedrock', 'openrouter']),
		);
		// An open-weight model has no maker key, only hosts.
		expect(providersOf('meta/llama-3.1-70b')).not.toContain('anthropic');
		expect(providersOf('meta/llama-3.1-70b')).toEqual(
			expect.arrayContaining(['groq', 'openrouter']),
		);
		// An OpenRouter variant stays on OpenRouter.
		expect(providersOf('google/gemini-4-carbon:batch')).toEqual(['openrouter']);
	});

	it('should suggest only models an agent can run', () => {
		const presets = getPresets([
			model({ id: 'anthropic/claude-sonnet-5-5', cost: { input: 3, output: 15 } }),
			model({
				id: 'acme/embed',
				textOutput: false,
				embeddings: true,
				cost: { input: 0.01, output: 0 },
			}),
			model({ id: 'acme/huge:batch', variant: true, limits: { context: 9_000_000 } }),
			model({ id: 'acme/large', limits: { context: 2_000_000 } }),
		]);
		expect(presets.map(({ model: preset }) => preset.id)).toEqual([
			'anthropic/claude-sonnet-5-5',
			'acme/large',
		]);
	});
});

describe('AgentModelPicker', () => {
	const renderComponent = createComponentRenderer(AgentModelPicker, {
		pinia: createTestingPinia(),
		global: { stubs: { ModelSelectorTriggerIcon: true } },
	});
	const renderSwitch = createComponentRenderer(ModelPickerScenarioSwitch);

	it('should open on the full list and select a suggested model from it', async () => {
		const user = userEvent.setup();
		renderComponent();

		const trigger = screen.getByTestId('agent-model-picker-trigger');
		// With providers connected, the agent starts on the recommended model.
		expect(trigger).toHaveTextContent('Claude Sonnet 5.5');

		await user.click(trigger);
		const dialog = await screen.findByRole('dialog');
		// The picker has one page of models: the whole list, with no step before it.
		const all = within(dialog).getByRole('listbox', { name: 'All models' });
		expect(within(dialog).queryByRole('button', { name: /back/i })).toBeNull();
		// The three suggestions lead the list. A label marks each.
		const labels = within(all)
			.getAllByTestId('agent-model-picker-preset')
			.map((label) => label.textContent?.trim());
		expect(labels).toEqual(['Balanced', 'Cheaper', 'Long sessions']);

		// Each suggestion is from a different lab. Cheaper is an open-weight model here.
		await user.click(within(all).getByRole('option', { name: /Cheaper/ }));
		expect(trigger).toHaveTextContent('Llama 5 405B');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

		await user.click(trigger);
		await user.click(
			within(await screen.findByRole('dialog')).getByRole('option', { name: /Balanced/ }),
		);

		expect(trigger).toHaveTextContent('Claude Sonnet 5.5');
		// Llama ran on OpenRouter, which also runs Sonnet, so the credential stays.
		expect(screen.getByTestId('agent-model-picker-connection')).toHaveTextContent(
			'OpenRouter account',
		);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

		// The list marks the selected model with the tick of the menus.
		await user.click(trigger);
		const reopened = await screen.findByRole('dialog');
		const selected = within(reopened).getByRole('option', { name: /Balanced/ });
		expect(selected).toHaveAttribute('aria-selected', 'true');
		expect(within(selected).getByTestId('agent-model-picker-selected')).toBeInTheDocument();
		const cheaper = within(reopened).getByRole('option', { name: /Cheaper/ });
		expect(within(cheaper).queryByTestId('agent-model-picker-selected')).toBeNull();
	});

	describe('prototype scenarios', () => {
		afterEach(() => {
			const { scenario, skipKeyCheck, previewModels } = useModelPickerScenario();
			scenario.value = 'connected';
			skipKeyCheck.value = true;
			previewModels.value = true;
		});

		it('should start empty and list the models of the first provider connected', async () => {
			const user = userEvent.setup();
			useModelPickerScenario().scenario.value = 'empty';
			renderComponent();
			const credentialsStore = useCredentialsStore();
			vi.mocked(credentialsStore.createNewCredential).mockResolvedValue({
				id: 'mistral-credential',
				name: 'Mistral account',
				type: 'mistralCloudApi',
			} as ICredentialsResponse);

			await user.click(screen.getByTestId('agent-model-picker-trigger'));
			const dialog = await screen.findByRole('dialog');
			expect(within(dialog).queryByRole('listbox', { name: 'All models' })).toBeNull();

			// With the model preview on, the provider list is the first page. Without it,
			// an empty page comes first and its button opens the list.
			const create = within(dialog).queryByRole('button', { name: 'Create credential' });
			if (create) await user.click(create);
			const choices = within(dialog).getByRole('listbox', { name: 'Choose a provider' });
			await user.click(within(choices).getByRole('option', { name: /^Mistral/ }));
			// The form loads on first use. The first load in a run can take a moment.
			await within(dialog).findByTestId(
				'agent-model-picker-credential-form',
				{},
				{ timeout: 10_000 },
			);
			await user.click(within(dialog).getByTestId('agent-model-picker-credential-save'));

			// On to the model list, with only the models Mistral serves.
			const all = await within(dialog).findByRole('listbox', { name: 'All models' });
			const mistralModels = FAKE_MODEL_CATALOG.filter((entry) =>
				entry.providers.includes('mistral'),
			);
			expect(within(all).getAllByRole('option')).toHaveLength(Math.min(100, mistralModels.length));
			// The provider column lists it as the one provider, under the row for every provider.
			const providers = await openProviders(user, dialog);
			const rows = within(providers).getAllByRole('option');
			expect(rows).toHaveLength(2);
			expect(rows[0]).toHaveTextContent('All providers');
			expect(rows[1]).toHaveTextContent('Mistral');
		});

		it('should search providers by their name only, not by the models they serve', async () => {
			const user = userEvent.setup();
			useModelPickerScenario().scenario.value = 'empty';
			renderComponent();

			await user.click(screen.getByTestId('agent-model-picker-trigger'));
			const dialog = await screen.findByRole('dialog');
			const search = within(dialog).getByPlaceholderText('Search providers…');
			await waitFor(() => expect(search).toHaveFocus());

			// The rows name models, but a model's name is no way to pick a provider.
			await user.keyboard('gemini');
			expect(within(dialog).queryByRole('listbox', { name: 'Choose a provider' })).toBeNull();
			expect(within(dialog).getByText('No providers found')).toBeInTheDocument();

			await user.clear(search);
			await user.type(search, 'goog');
			const choices = within(dialog).getByRole('listbox', { name: 'Choose a provider' });
			const names = within(choices)
				.getAllByRole('option')
				.map((option) => option.textContent);
			expect(names).toHaveLength(2);
			expect(names.every((name) => name?.includes('Google'))).toBe(true);
		});

		it("should preview a provider's whole list of models, read-only and sortable", async () => {
			const user = userEvent.setup();
			useModelPickerScenario().scenario.value = 'empty';
			renderComponent();

			await user.click(screen.getByTestId('agent-model-picker-trigger'));
			const dialog = await screen.findByRole('dialog');
			await user.click(within(dialog).getByRole('option', { name: /^Mistral/ }));
			const list = await within(dialog).findByTestId('agent-model-picker-provider-preview-list');

			const mistralModels = FAKE_MODEL_CATALOG.filter((entry) =>
				entry.providers.includes('mistral'),
			);
			// The whole list is there, in a frame that scrolls. It draws a page of 100 at a time.
			expect(within(list).getAllByRole('listitem')).toHaveLength(
				Math.min(100, mistralModels.length),
			);
			expect(within(dialog).queryByRole('button', { name: /Show all/ })).toBeNull();
			// The preview is for reading. Nothing in it can be chosen.
			expect(within(list).queryByRole('option')).toBeNull();

			// It is the picker's own list, so its columns sort: the dearest input price first.
			await user.click(within(list).getByTestId('agent-model-picker-sort-input'));
			const dearest = [...mistralModels].sort(
				(a, b) => (b.cost?.input ?? -1) - (a.cost?.input ?? -1),
			)[0];
			expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(dearest.name);
		});

		it('should start on an empty page when the model preview is off', async () => {
			const user = userEvent.setup();
			const { scenario, previewModels } = useModelPickerScenario();
			scenario.value = 'empty';
			previewModels.value = false;
			renderComponent();

			await user.click(screen.getByTestId('agent-model-picker-trigger'));
			const dialog = await screen.findByRole('dialog');
			const empty = within(dialog).getByTestId('agent-model-picker-empty');
			await user.click(within(empty).getByRole('button', { name: /Create credential/ }));

			expect(within(dialog).getByRole('listbox', { name: 'Choose a provider' })).toBeVisible();
			expect(within(dialog).queryByTestId('agent-model-picker-provider-preview-line')).toBeNull();
		});

		it('should keep the Credential field on the page, greyed out, until a provider is connected', () => {
			useModelPickerScenario().scenario.value = 'empty';
			renderComponent();

			const credential = screen.getByTestId('agent-model-picker-connection');
			expect(credential).toBeDisabled();
			expect(credential).toHaveTextContent('Select credential');
		});

		it('should start again when the scenario changes', async () => {
			const user = userEvent.setup();
			renderComponent();
			const trigger = screen.getByTestId('agent-model-picker-trigger');

			await user.click(trigger);
			const dialog = await screen.findByRole('dialog');
			await user.click(within(dialog).getByRole('option', { name: /Balanced/ }));
			expect(trigger).toHaveTextContent('Claude Sonnet 5.5');

			useModelPickerScenario().scenario.value = 'empty';

			await waitFor(() => expect(trigger).toHaveTextContent('Select model'));
			await user.click(trigger);
			// With nothing connected, the model preview opens the picker on the provider list.
			const emptyDialog = await screen.findByRole('dialog');
			expect(
				await within(emptyDialog).findByRole('listbox', { name: 'Choose a provider' }),
			).toBeVisible();
			expect(within(emptyDialog).queryByRole('listbox', { name: 'All models' })).toBeNull();
		});

		it('should offer the current picker first, then the two new-picker scenarios', async () => {
			const user = userEvent.setup();
			renderSwitch();
			const { scenario, showsCurrentPicker } = useModelPickerScenario();

			await user.click(screen.getByTestId('agent-model-picker-scenario'));
			const items = await screen.findAllByRole('menuitem');
			expect(items.map((item) => item.textContent?.trim())).toEqual(
				expect.arrayContaining([
					'Current picker',
					'New picker · No credentials',
					'New picker · Credits and keys',
				]),
			);

			await user.click(screen.getByRole('menuitem', { name: 'Current picker' }));
			expect(scenario.value).toBe('current');
			expect(showsCurrentPicker.value).toBe(true);
		});
	});

	it('should lead the list with the selected model when it is not a suggestion', async () => {
		const user = userEvent.setup();
		renderComponent();
		const trigger = screen.getByTestId('agent-model-picker-trigger');

		await user.click(trigger);
		const dialog = await screen.findByRole('dialog');
		await user.type(listSearch(dialog), 'Gemini 4 Argon');
		const all = within(dialog).getByRole('listbox', { name: 'All models' });
		// The model comes first, before its dated snapshots.
		await user.click(within(all).getAllByRole('option', { name: /Gemini 4 Argon/ })[0]);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

		await user.click(trigger);
		const reopened = await screen.findByRole('dialog');
		// Each opening shows the whole list again, not the last search.
		expect(listSearch(reopened)).toHaveValue('');
		const options = within(
			within(reopened).getByRole('listbox', { name: 'All models' }),
		).getAllByRole('option');
		// The selected model leads the list, above the three suggestions.
		expect(options[0]).toHaveTextContent('Gemini 4 Argon');
		// The tick marks it. Only the suggestions carry a label.
		expect(within(options[0]).getByTestId('agent-model-picker-selected')).toBeInTheDocument();
		expect(within(options[0]).queryByTestId('agent-model-picker-preset')).toBeNull();
		expect(within(options[1]).getByTestId('agent-model-picker-preset')).toHaveTextContent(
			'Balanced',
		);
	});

	it('should sort the list by a column', async () => {
		const user = userEvent.setup();
		renderComponent();

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const all = within(dialog).getByRole('listbox', { name: 'All models' });
		const first = () => within(all).getAllByRole('option')[0];
		const sortInput = within(dialog).getByTestId('agent-model-picker-sort-input');
		const prices = connectedModels().flatMap((entry) =>
			entry.cost?.input === undefined ? [] : [entry.cost.input],
		);

		// High to low, then low to high, then the suggestions first again.
		await user.click(sortInput);
		expect(first()).toHaveTextContent(formatCost(Math.max(...prices)));
		await user.click(sortInput);
		expect(first()).toHaveTextContent(formatCost(Math.min(...prices)));
		await user.click(sortInput);
		expect(first()).toHaveTextContent('Balanced');
	});

	it('should list all models and filter them by search text', async () => {
		const user = userEvent.setup();
		renderComponent();

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');

		const all = within(dialog).getByRole('listbox', { name: 'All models' });
		const options = within(all).getAllByRole('option');
		const total = options.length;
		// A long catalog draws a page at a time. Scrolling to the end draws the next page.
		expect(total).toBe(100);
		// The suggested models come first, in the order of the suggestions.
		expect(options[0]).toHaveTextContent('Claude Sonnet 5.5');
		expect(options[1]).toHaveTextContent('Llama 5 405B');
		expect(options[2]).toHaveTextContent('Gemini 3.5 Pro');

		await user.type(listSearch(dialog), 'gemini');

		// The search reads the model name and the model id.
		expect(within(all).getAllByRole('option').length).toBeLessThan(total);
		expect(within(all).getAllByRole('option', { name: /Gemini 4 Argon/ })[0]).toBeVisible();
		expect(within(all).queryByRole('option', { name: /Claude Sonnet 5\.5/ })).toBeNull();

		await user.type(listSearch(dialog), ' no such model');
		const noMatch = within(dialog).getByTestId('agent-model-picker-no-match');
		expect(noMatch).toHaveTextContent('No models match');

		// Clearing the filters brings the whole list back.
		await user.click(within(noMatch).getByRole('button', { name: 'Clear filters' }));
		expect(listSearch(dialog)).toHaveValue('');
		const restored = within(dialog).getByRole('listbox', { name: 'All models' });
		expect(within(restored).getAllByRole('option')).toHaveLength(total);
	});

	it('should filter by features and cost from one filter button', async () => {
		const user = userEvent.setup();
		renderComponent();

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const rows = () => within(dialog).queryAllByTestId('agent-model-picker-row');
		const all = rows().length;

		// One funnel button opens a panel with both filters. With none in use it shows no number.
		const button = within(dialog).getByRole('button', { name: 'Filters' });
		expect(within(button).queryByTestId('agent-model-picker-filters-count')).toBeNull();
		await user.click(button);

		// A feature narrows the list, and the button counts it.
		await user.click(await screen.findByRole('checkbox', { name: 'Embeddings' }));
		expect(within(button).getByTestId('agent-model-picker-filters-count')).toHaveTextContent('1');
		expect(rows().length).toBeLessThan(all);

		// The second cost is Free. The test environment names a radio by its value, not its label.
		const costs = within(screen.getByRole('radiogroup', { name: 'Cost' })).getAllByRole('radio');
		expect(screen.getByText('Free')).toBeInTheDocument();
		await user.click(costs[1]);
		expect(costs[1]).toBeChecked();
		expect(within(button).getByTestId('agent-model-picker-filters-count')).toHaveTextContent('2');

		// One action clears both.
		await user.click(screen.getByRole('button', { name: 'Reset all' }));
		expect(within(button).queryByTestId('agent-model-picker-filters-count')).toBeNull();
		expect(rows()).toHaveLength(all);
	});

	it('should show only the models of the provider chosen in the provider column', async () => {
		const user = userEvent.setup();
		renderComponent();

		const trigger = screen.getByTestId('agent-model-picker-trigger');
		await user.click(trigger);
		const dialog = await screen.findByRole('dialog');
		// At rest the provider column is a rail of icons: every provider is on it, named
		// for screen readers and by its tooltip, not in words.
		const rail = within(dialog).getByRole('listbox', { name: 'Providers' });
		const toggle = within(dialog).getByTestId('agent-model-picker-providers-toggle');
		expect(toggle).toHaveAccessibleName('Providers');
		// Like the toggle of the app's sidebar, it has no pressed state, wide or narrow.
		expect(toggle).not.toHaveAttribute('aria-expanded');
		expect(within(rail).getAllByRole('option')).toHaveLength(8);
		expect(rail).not.toHaveTextContent('MiniMax');

		// A click on an icon narrows the list without widening the column. The search says to what.
		await user.click(within(rail).getByRole('option', { name: 'Google' }));
		expect(listSearch(dialog)).toHaveAttribute('placeholder', 'Search Google models…');
		await user.click(within(rail).getByRole('option', { name: 'All providers' }));
		expect(listSearch(dialog)).toHaveAttribute('placeholder', 'Search all models…');

		// Widened, it shows a row for every provider, then one for each connected provider.
		// The Gateway credits are not a row of their own: each provider they pay for is a
		// row, and names them as its connection.
		const providers = await openProviders(user, dialog);
		expect(toggle).not.toHaveAttribute('aria-expanded');
		const all = within(providers).getByRole('option', { name: /^All providers/ });
		expect(all).toHaveAttribute('aria-selected', 'true');
		expect(all).toHaveTextContent('7 connected');
		expect(within(providers).getAllByRole('option')).toHaveLength(8);
		expect(within(providers).queryByRole('option', { name: /^Gateway credits/ })).toBeNull();
		const miniMax = within(providers).getByRole('option', { name: /^MiniMax/ });
		expect(miniMax).toHaveTextContent('Gateway credits');
		// A provider with a credential of its own starts on it.
		const openRouter = within(providers).getByRole('option', { name: /^OpenRouter/ });
		expect(openRouter).toHaveTextContent('OpenRouter account');

		const models = () => within(dialog).queryAllByTestId('agent-model-picker-row');
		const servedBy = (provider: string) =>
			FAKE_MODEL_CATALOG.filter((entry) => entry.providers.some((other) => other === provider));
		expect(models()).toHaveLength(Math.min(100, connectedModels().length));

		// A click on a provider shows only its models.
		await user.click(miniMax);
		expect(miniMax).toHaveAttribute('aria-selected', 'true');
		expect(listSearch(dialog)).toHaveAttribute('placeholder', 'Search MiniMax models…');
		expect(models()).toHaveLength(Math.min(100, servedBy('minimax').length));

		// A search looks in the chosen provider only.
		const onlyOpenRouter = servedBy('openrouter').find(
			(entry) => !entry.providers.includes('minimax'),
		);
		if (!onlyOpenRouter) throw new Error('The fake catalog has no model that MiniMax lacks');
		await user.type(listSearch(dialog), onlyOpenRouter.id);
		expect(within(dialog).getByTestId('agent-model-picker-no-match')).toBeInTheDocument();
		await user.click(openRouter);
		expect(models().length).toBeGreaterThan(0);
		await user.clear(listSearch(dialog));

		// A second click on the chosen provider goes back to every provider.
		await user.click(openRouter);
		expect(all).toHaveAttribute('aria-selected', 'true');
		expect(models()).toHaveLength(Math.min(100, connectedModels().length));

		// A model picked while one provider is chosen runs on that provider. Anthropic
		// serves Claude Sonnet 5.5 too, and is the connection the agent started on.
		expect(screen.getByTestId('agent-model-picker-connection')).toHaveTextContent(
			'Anthropic account',
		);
		await user.click(openRouter);
		await user.click(within(dialog).getByRole('option', { name: /Claude Sonnet 5\.5/ }));
		expect(trigger).toHaveTextContent('Claude Sonnet 5.5');
		expect(screen.getByTestId('agent-model-picker-connection')).toHaveTextContent(
			'OpenRouter account',
		);
	});

	it('should choose the credential of a provider from its row', async () => {
		const user = userEvent.setup();
		renderComponent();

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const providers = await openProviders(user, dialog);

		// The button of the row opens the credentials of the provider. The Gateway credits are one of them.
		await user.click(within(providers).getByRole('button', { name: 'Anthropic credentials' }));
		expect(await screen.findByRole('menuitem', { name: /Gateway credits/ })).toHaveTextContent(
			'$1.48 left',
		);
		await user.click(screen.getByRole('menuitem', { name: 'Anthropic · Team' }));
		await user.keyboard('{Escape}');
		// Neither click chose the row, which now names the chosen credential.
		const anthropic = await within(providers).findByRole('option', { name: /^Anthropic/ });
		expect(anthropic).toHaveAttribute('aria-selected', 'false');
		expect(anthropic).toHaveTextContent('Anthropic · Team');

		// Claude Sonnet 5.5 is selected. The credential of its provider changes with the choice.
		await user.click(within(dialog).getByRole('option', { name: /Balanced/ }));
		expect(screen.getByTestId('agent-model-picker-connection')).toHaveTextContent(
			'Anthropic · Team',
		);
	});

	it('should offer every credential of a provider in the Credential field', async () => {
		const user = userEvent.setup();
		renderComponent();

		// The agent starts on Claude Sonnet 5.5 with the first Anthropic credential.
		const credential = screen.getByTestId('agent-model-picker-connection');
		expect(credential).toHaveTextContent('Anthropic account');

		// The field opens a menu of the connections that run the model: a provider row opens its credentials.
		await user.click(credential);
		const anthropic = await screen.findByRole('menuitem', { name: /Anthropic/ });
		// The row names the credential in use.
		expect(anthropic).toHaveTextContent('Anthropic account');
		anthropic.focus();
		await user.keyboard('{ArrowRight}');
		const team = await screen.findByRole('menuitem', { name: 'Anthropic · Team' });
		// The Gateway credits pay for Anthropic too, so they are among its credentials.
		expect(screen.getByRole('menuitem', { name: /Gateway credits/ })).toBeInTheDocument();
		team.focus();
		await user.keyboard('{Enter}');

		expect(credential).toHaveTextContent('Anthropic · Team');
	});

	it('should create a credential in the dialog and use it for the selected model', async () => {
		const user = userEvent.setup();
		renderComponent();
		const credentialsStore = useCredentialsStore();
		vi.mocked(credentialsStore.createNewCredential).mockResolvedValue({
			id: 'new-credential',
			name: 'Anthropic · New',
			type: 'anthropicApi',
		} as ICredentialsResponse);

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const picker = await screen.findByRole('dialog');
		await user.click(within(picker).getByRole('option', { name: /Balanced/ }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

		// The credential menu of the model ends with a way to add a provider.
		await user.click(screen.getByTestId('agent-model-picker-connection'));
		await user.click(await screen.findByRole('menuitem', { name: 'Connect provider' }));

		// Every provider is offered. The ones that serve the model come first.
		const dialog = await screen.findByRole('dialog');
		const choices = within(dialog).getByRole('listbox', { name: 'Choose a provider' });
		const [first] = within(choices).getAllByRole('option');
		expect(first).toHaveTextContent('Anthropic');
		await user.click(first);
		expect(within(dialog).getByText('Connect to Anthropic')).toBeVisible();
		expect(
			await within(dialog).findByTestId(
				'agent-model-picker-credential-form',
				{},
				{ timeout: 10_000 },
			),
		).toBeVisible();

		await user.click(within(dialog).getByTestId('agent-model-picker-credential-save'));

		expect(credentialsStore.createNewCredential).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'anthropicApi' }),
			undefined,
			undefined,
			{ skipStoreUpdate: true },
		);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(screen.getByTestId('agent-model-picker-connection')).toHaveTextContent(
			'Anthropic · New',
		);
	});

	it('should ask for a provider when the provider column connects one', async () => {
		const user = userEvent.setup();
		renderComponent();

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');

		// On the rail, the plus leads to the provider list. Back returns to the models.
		await user.click(
			within(dialog).getByRole('button', { name: 'Connect provider to access more models' }),
		);
		expect(within(dialog).getByRole('listbox', { name: 'Choose a provider' })).toBeVisible();
		await user.click(within(dialog).getByRole('button', { name: /back/i }));
		expect(within(dialog).getByRole('listbox', { name: 'All models' })).toBeVisible();

		await openProviders(user, dialog);
		const providers = within(dialog).getByTestId('agent-model-picker-providers');

		// The column lists the connected providers, then one row that connects another.
		// That row says what it does and why.
		expect(within(providers).getAllByRole('option')).toHaveLength(8);
		const connect = within(providers).getByRole('button', { name: /^Connect provider/ });
		expect(connect).toHaveTextContent('To access more models');
		await user.click(connect);

		// The search takes focus and narrows the providers by name.
		const search = within(dialog).getByPlaceholderText(/Search providers/);
		await waitFor(() => expect(search).toHaveFocus());
		await user.keyboard('groq');
		const choices = within(dialog).getByRole('listbox', { name: 'Choose a provider' });
		expect(within(choices).getAllByRole('option')).toHaveLength(1);
		await user.keyboard('zz');
		expect(within(dialog).getByText('No providers found')).toBeVisible();
		await user.keyboard('{Backspace}{Backspace}');
		await user.click(within(dialog).getByRole('option', { name: /Groq/ }));
		expect(within(dialog).getByText('Connect to Groq')).toBeVisible();

		// Back goes to the provider choice, then to the models.
		await user.click(within(dialog).getByRole('button', { name: /back/i }));
		expect(within(dialog).getByRole('listbox', { name: 'Choose a provider' })).toBeVisible();
		await user.click(within(dialog).getByRole('button', { name: /back/i }));
		expect(within(dialog).getByRole('listbox', { name: 'All models' })).toBeVisible();
		expect(within(dialog).queryByRole('button', { name: /back/i })).toBeNull();

		// The credentials of a connected provider end with a way to add another, for that provider.
		await user.click(within(providers).getByRole('button', { name: 'OpenRouter credentials' }));
		await user.click(await screen.findByRole('menuitem', { name: 'Create credential' }));
		expect(within(dialog).getByText('Connect to OpenRouter')).toBeVisible();
	});
});
