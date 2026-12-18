import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { configure, screen, waitFor, within } from '@testing-library/vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import AgentModelPicker from '../components/model-picker/AgentModelPicker.vue';
import {
	FAKE_MODEL_CATALOG,
	FAKE_MODEL_CONNECTIONS,
} from '../components/model-picker/fakeModelCatalog';
import {
	filterModels,
	formatContext,
	formatCost,
	getPresets,
	pickConnection,
	type ModelPickerModel,
} from '../components/model-picker/modelPicker.utils';
import { useModelPickerScenario } from '../components/model-picker/modelPickerScenarios';
import ModelPickerScenarioSwitch from '../components/model-picker/ModelPickerScenarioSwitch.vue';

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

function listSearch(dialog: HTMLElement) {
	return within(dialog).getByPlaceholderText('Search all models…');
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

	it('should filter by search text, features, input cost, and provider', () => {
		const models = [
			model({ id: 'acme/vision-pro', vision: true, cost: { input: 3, output: 9 } }),
			model({ id: 'acme/painter', imageOutput: true, cost: { input: 2, output: 9 } }),
			model({ id: 'acme/thinker', reasoning: true, cost: { input: 0.5, output: 2 } }),
			model({ id: 'acme/free', cost: { input: 0, output: 0 } }),
		];
		const ids = (filters: Omit<Parameters<typeof filterModels>[1], 'providers'>) =>
			filterModels(models, { providers: [], ...filters }).map(({ id }) => id);

		expect(ids({ search: ' THINK ', features: [], maxInputCost: Infinity })).toEqual([
			'acme/thinker',
		]);
		// Image covers both image input and image generation.
		expect(ids({ search: '', features: ['image'], maxInputCost: Infinity })).toEqual([
			'acme/vision-pro',
			'acme/painter',
		]);
		expect(ids({ search: '', features: [], maxInputCost: 1 })).toEqual([
			'acme/thinker',
			'acme/free',
		]);
		expect(ids({ search: '', features: [], maxInputCost: 0 })).toEqual(['acme/free']);

		// A provider filter lists only the models its providers serve.
		const byProvider = [
			model({ id: 'anthropic/a', providers: ['anthropic'] }),
			model({ id: 'openai/b', providers: ['openai', 'openrouter'] }),
		];
		const filtered = filterModels(byProvider, {
			search: '',
			features: [],
			maxInputCost: Infinity,
			providers: ['openrouter'],
		});
		expect(filtered.map(({ id }) => id)).toEqual(['openai/b']);
	});

	it('should keep the current connection, then prefer a credential over Gateway credits', () => {
		const sonnet = model({ id: 'anthropic/claude-sonnet-5-5', providers: ['anthropic'] });

		expect(pickConnection(sonnet, FAKE_MODEL_CONNECTIONS)?.id).toBe('anthropic-account');
		expect(pickConnection(sonnet, FAKE_MODEL_CONNECTIONS, 'gateway:anthropic')?.id).toBe(
			'gateway:anthropic',
		);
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
			// No provider filter is set, so the button shows no count.
			expect(within(dialog).getByTestId('agent-model-picker-providers')).toHaveTextContent(
				/^Providers$/,
			);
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

		// The two ways to more models show.
		expect(within(noMatch).getByRole('button', { name: 'Connect provider' })).toBeInTheDocument();
		expect(within(noMatch).getByRole('button', { name: 'Change credential' })).toBeInTheDocument();

		// Clearing the search brings the whole list back.
		await user.clear(listSearch(dialog));
		const restored = within(dialog).getByRole('listbox', { name: 'All models' });
		expect(within(restored).getAllByRole('option')).toHaveLength(total);
	});

	it('should filter by the highest input price with the Cost slider', async () => {
		const user = userEvent.setup();
		renderComponent();

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const cost = within(dialog).getByTestId('agent-model-picker-cost');
		expect(cost).toHaveTextContent(/^Cost$/);

		// The slider starts at its last stop: any price. One step down sets a limit.
		await user.click(cost);
		const slider = await screen.findByRole('slider', { name: 'Max input price' });
		expect(slider).toHaveAttribute('aria-valuetext', 'Any cost');
		slider.focus();
		await user.keyboard('{ArrowLeft}');
		expect(slider).toHaveAttribute('aria-valuetext', '$15/M');
		expect(cost).toHaveTextContent('Input up to $15/M');

		// The first stop lists the free models only.
		await user.keyboard('{Home}');
		expect(cost).toHaveTextContent(/^Free$/);

		// Clear puts the slider back on any price.
		await user.click(screen.getByTestId('agent-model-picker-cost-clear'));
		expect(cost).toHaveTextContent(/^Cost$/);
	});

	it('should narrow the list to the providers the user clicks, and clear the filters', async () => {
		const user = userEvent.setup();
		renderComponent();

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		const providers = within(dialog).getByTestId('agent-model-picker-providers');
		// Every provider is listed, so the button shows no count.
		expect(providers).toHaveTextContent(/^Providers$/);

		// A model that Anthropic does not serve is in the list.
		const other = FAKE_MODEL_CATALOG.find(
			(entry) => entry.providers.includes('openai') && !entry.providers.includes('anthropic'),
		);
		if (!other) throw new Error('The fake catalog has no model that only OpenAI serves');
		await user.type(listSearch(dialog), other.id);
		expect(within(dialog).getAllByRole('option').length).toBeGreaterThan(0);

		// A provider row opens its credentials. Its checkbox narrows the list to the provider.
		await user.click(providers);
		const anthropic = await screen.findByRole('menuitem', { name: /Anthropic/ });
		// The row names the credential the provider uses.
		expect(anthropic).toHaveTextContent('Anthropic account');
		// Gateway credits are a credential of a provider, not a row of their own.
		expect(screen.getByRole('menuitem', { name: /Moonshot/ })).toHaveTextContent('Gateway credits');
		await user.click(within(anthropic).getByTestId('agent-model-picker-provider-checkbox'));

		expect(providers).toHaveTextContent('Providers · 1');
		expect(within(dialog).getByTestId('agent-model-picker-no-match')).toBeInTheDocument();
		// The notice of the resource lists says that filters are applied.
		expect(within(dialog).getByTestId('agent-model-picker-filters-applied')).toHaveTextContent(
			'Filters are applied. Remove filters',
		);

		// Unticking the provider lists every provider again.
		await user.click(within(anthropic).getByTestId('agent-model-picker-provider-checkbox'));
		expect(providers).toHaveTextContent(/^Providers$/);
		expect(within(dialog).queryByTestId('agent-model-picker-no-match')).toBeNull();

		// With the filter back on, the empty page offers to clear it. The search stays.
		await user.click(within(anthropic).getByTestId('agent-model-picker-provider-checkbox'));
		await user.keyboard('{Escape}');
		expect(within(dialog).getByTestId('agent-model-picker-no-match')).toBeInTheDocument();
		await user.click(within(dialog).getByTestId('agent-model-picker-reset-filters'));
		expect(listSearch(dialog)).toHaveValue(other.id);
		expect(within(dialog).getAllByRole('option').length).toBeGreaterThan(0);

		// Changing a credential opens the Providers menu, where each provider's credential is chosen.
		await user.type(listSearch(dialog), ' no such model');
		await user.click(within(dialog).getByRole('button', { name: 'Change credential' }));
		expect(await screen.findByRole('menuitem', { name: /Anthropic/ })).toBeInTheDocument();
	});

	it('should offer every credential of a provider in the Credential field', async () => {
		const user = userEvent.setup();
		renderComponent();

		// The agent starts on Claude Sonnet 5.5 with the first Anthropic credential.
		const credential = screen.getByTestId('agent-model-picker-connection');
		expect(credential).toHaveTextContent('Anthropic account');

		// The field opens the picker's Providers menu: a provider row opens its credentials.
		await user.click(credential);
		const anthropic = await screen.findByRole('menuitem', { name: /Anthropic/ });
		// The row names the credential in use.
		expect(anthropic).toHaveTextContent('Anthropic account');
		anthropic.focus();
		await user.keyboard('{ArrowRight}');
		const team = await screen.findByRole('menuitem', { name: 'Anthropic · Team' });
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

		// The credential menu of the model is the picker's Providers menu. It ends with a way to add a provider.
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

	it('should offer the credentials a provider already has on its connect page', async () => {
		const user = userEvent.setup();
		renderComponent();

		// The agent starts on Claude Sonnet 5.5 with the first Anthropic credential.
		const credential = screen.getByTestId('agent-model-picker-connection');
		expect(credential).toHaveTextContent('Anthropic account');

		// Creating a credential for Anthropic, which has four with its Gateway credits.
		await user.click(credential);
		const anthropic = await screen.findByRole('menuitem', { name: /Anthropic/ });
		anthropic.focus();
		await user.keyboard('{ArrowRight}');
		const create = await screen.findByRole('menuitem', { name: 'Create credential' });
		create.focus();
		await user.keyboard('{Enter}');

		const dialog = await screen.findByRole('dialog');
		const existing = await within(dialog).findByTestId('agent-model-picker-existing-credentials');
		expect(existing).toHaveTextContent('You already have 4 credentials for Anthropic.');

		// Its button goes back to the Credential field and opens its menu, without a new credential.
		await user.click(within(existing).getByTestId('agent-model-picker-use-existing'));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		const reopened = await screen.findByRole('menuitem', { name: /Anthropic/ });
		reopened.focus();
		await user.keyboard('{ArrowRight}');
		const team = await screen.findByRole('menuitem', { name: 'Anthropic · Team' });
		team.focus();
		await user.keyboard('{Enter}');

		expect(credential).toHaveTextContent('Anthropic · Team');
	});

	it('should ask for a provider when the Providers menu creates a credential', async () => {
		const user = userEvent.setup();
		renderComponent();

		await user.click(screen.getByTestId('agent-model-picker-trigger'));
		const dialog = await screen.findByRole('dialog');
		await user.click(within(dialog).getByTestId('agent-model-picker-providers'));
		await user.click(await screen.findByRole('menuitem', { name: 'Connect provider' }));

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
	});
});
