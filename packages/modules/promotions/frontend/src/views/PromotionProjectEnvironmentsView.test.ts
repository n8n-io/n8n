import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import {
	PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW,
	PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
	PROMOTIONS_SETTINGS_VIEW,
} from '../promotions.constants';
import type * as PromotionsApi from '../promotionsSettings.api';
import type { PromotionEnvironmentSummary } from '../promotionsSettings.api';
import PromotionProjectEnvironmentsView from './PromotionProjectEnvironmentsView.vue';

const api = vi.hoisted(() => ({
	fetchPromotionEnvironments: vi.fn<typeof PromotionsApi.fetchPromotionEnvironments>(),
	deletePromotionEnvironment: vi.fn<typeof PromotionsApi.deletePromotionEnvironment>(),
	deleteProviderIfUnused: vi.fn<typeof PromotionsApi.deleteProviderIfUnused>(),
}));
vi.mock('../promotionsSettings.api', () => api);

const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', async () => ({
	...(await vi.importActual<object>('vue-router')),
	useRouter: () => ({ push }),
}));

const mockConfirm = vi.fn();
vi.mock('@n8n/design-system/legacy', async () => ({
	...(await vi.importActual<object>('@n8n/design-system/legacy')),
	useMessage: () => ({ confirm: mockConfirm }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: vi.fn(), showMessage: vi.fn() }),
}));

const timestamps = {
	createdAt: '2026-09-01T00:00:00.000Z',
	updatedAt: '2026-09-01T00:00:00.000Z',
};

const environment = (overrides: Partial<PromotionEnvironmentSummary>) =>
	({
		id: 'environment-billing',
		name: 'Billing production',
		scope: 'projects',
		direction: 'apply',
		remote: { schemaVersion: 1, remoteUrl: 'git@git.example.com:acme/billing.git' },
		provider: {
			id: 'provider-git',
			name: 'Company Git',
			type: 'git',
			authType: 'ssh-key',
			...timestamps,
		},
		settings: { schemaVersion: 1, branchName: 'main' },
		projects: [{ id: 'project-billing', name: 'Billing' }],
		...timestamps,
		...overrides,
	}) as PromotionEnvironmentSummary;

const billing = environment({});
const shared = environment({
	id: 'environment-shared',
	name: 'Shared staging',
	direction: 'promote',
	settings: { schemaVersion: 1, baseBranchName: 'release', createBranchOnPromotion: false },
	projects: [
		{ id: 'project-finance', name: 'Finance' },
		{ id: 'project-marketing', name: 'Marketing' },
	],
});
const spare = environment({ id: 'environment-spare', name: 'Spare', projects: [] });
const environments = [billing, shared, spare];

const renderView = createComponentRenderer(PromotionProjectEnvironmentsView);

const shownNames = () =>
	environments.map(({ name }) => name).filter((name) => screen.queryByText(name));

const searchFor = async (text: string) => {
	const input = screen.getByRole('textbox', { name: 'Search by name or project' });
	await userEvent.clear(input);
	if (text) await userEvent.type(input, text);
};

const openMenu = async (name: string) => {
	await userEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
};

describe('PromotionProjectEnvironmentsView', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		createTestingPinia();
		api.fetchPromotionEnvironments.mockResolvedValue(environments);
	});

	it('shows one row for each project environment with its linked projects', async () => {
		renderView();

		const billingRow = await screen.findByRole('row', { name: /Billing production/ });
		expect(billingRow).toHaveTextContent('Billing');
		expect(within(billingRow).getByTitle(billing.remote.remoteUrl)).toHaveTextContent(
			'acme/billing',
		);
		expect(screen.getByRole('row', { name: /Shared staging/ })).toHaveTextContent(
			'Finance, Marketing',
		);
		expect(screen.getByRole('row', { name: /Spare/ })).toHaveTextContent('Not linked');
		expect(api.fetchPromotionEnvironments).toHaveBeenCalledWith(expect.anything(), {
			scope: 'projects',
		});
	});

	it('finds environments by name and by linked project, in any case, and filters by direction', async () => {
		renderView();
		await screen.findByText('Spare');

		await searchFor('SPARE');
		expect(shownNames()).toEqual(['Spare']);
		await searchFor('market');
		expect(shownNames()).toEqual(['Shared staging']);
		await searchFor('');
		await userEvent.click(screen.getByRole('button', { name: 'Filters' }));
		await userEvent.click(await screen.findByRole('combobox', { name: 'Direction' }));
		await userEvent.click(await screen.findByRole('option', { name: 'Apply' }));

		await waitFor(() => expect(shownNames()).toEqual(['Billing production', 'Spare']));
		const trigger = screen.getByTestId('promotion-project-environments-filters-trigger');
		expect(screen.getByTestId('promotion-project-environments-filters-count')).toHaveTextContent(
			'1',
		);
		expect(trigger).toHaveTextContent('Filters');
		await userEvent.click(screen.getByTestId('promotion-project-environments-filters-reset'));
		await waitFor(() => expect(shownNames()).toEqual(environments.map(({ name }) => name)));
		expect(trigger).not.toHaveTextContent('Filters');
		expect(
			screen.queryByTestId('promotion-project-environments-filters-count'),
		).not.toBeInTheDocument();
	});

	it('shows an empty state with an add button when there is no project environment', async () => {
		api.fetchPromotionEnvironments.mockResolvedValue([]);
		renderView();

		const empty = await screen.findByTestId('promotion-project-environments-empty');
		expect(
			within(empty).getByRole('heading', { name: 'No project environments yet' }),
		).toBeVisible();
		expect(empty).toHaveTextContent(
			'Add a project environment to give team projects their own repository and branch.',
		);
		await userEvent.click(within(empty).getByRole('button', { name: 'Add project environment' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Apply' }));

		expect(push).toHaveBeenCalledWith({
			name: PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW,
			params: { direction: 'apply' },
		});
	});

	it('shows a text row without a button when nothing matches', async () => {
		renderView();
		await screen.findByText('Spare');
		await searchFor('nothing like this');

		const noMatch = await screen.findByTestId('promotion-project-environments-no-match');
		expect(noMatch).toHaveTextContent('No project environments match the search or the filter');
		expect(within(noMatch.closest('td')!).queryByRole('button')).not.toBeInTheDocument();
	});

	it('shows an error instead of the text row when loading fails', async () => {
		api.fetchPromotionEnvironments.mockRejectedValue(new Error('Network error'));
		renderView();

		expect(
			await screen.findByTestId('promotion-project-environments-load-error'),
		).toHaveTextContent("Couldn't load environments");
		expect(screen.queryByTestId('promotion-project-environments-empty')).not.toBeInTheDocument();
		expect(screen.queryByTestId('promotion-project-environments-no-match')).not.toBeInTheDocument();
	});

	it('opens the add page for the chosen direction, and goes back to the Environments page', async () => {
		renderView();

		await userEvent.click(await screen.findByRole('button', { name: 'Add project environment' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Promote' }));
		expect(push).toHaveBeenCalledWith({
			name: PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW,
			params: { direction: 'promote' },
		});

		await userEvent.click(screen.getByRole('button', { name: /Back to Environments/ }));
		expect(push).toHaveBeenLastCalledWith({ name: PROMOTIONS_SETTINGS_VIEW });
	});

	it('offers Edit and Remove only, and opens the edit page', async () => {
		renderView();

		await openMenu('Spare');
		const items = await screen.findAllByRole('menuitem');
		expect(items.map((item) => item.textContent?.trim())).toEqual(['Edit', 'Remove']);
		await userEvent.click(screen.getByTestId('action-edit'));

		expect(push).toHaveBeenCalledWith({
			name: PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
			params: { environmentId: 'environment-spare' },
		});
	});

	it.each([
		{ answer: 'confirm', deletes: true },
		{ answer: 'cancel', deletes: false },
	])(
		'removes the environment only when the user confirms: $answer',
		async ({ answer, deletes }) => {
			mockConfirm.mockResolvedValue(answer);
			renderView();

			await openMenu('Spare');
			api.fetchPromotionEnvironments.mockResolvedValue([billing, shared]);
			await userEvent.click(await screen.findByTestId('action-remove'));

			await waitFor(() => expect(mockConfirm).toHaveBeenCalled());
			if (deletes) {
				await waitFor(() => expect(screen.queryByText('Spare')).not.toBeInTheDocument());
				expect(api.deletePromotionEnvironment).toHaveBeenCalledWith(
					expect.anything(),
					'environment-spare',
				);
				await waitFor(() =>
					expect(screen.getByRole('button', { name: 'Add project environment' })).toHaveFocus(),
				);
			} else {
				await flushPromises();
				expect(api.deletePromotionEnvironment).not.toHaveBeenCalled();
				expect(screen.getByText('Spare')).toBeInTheDocument();
			}
		},
	);

	it('disables every row menu while a removal runs', async () => {
		mockConfirm.mockResolvedValue('confirm');
		const removal = Promise.withResolvers<undefined>();
		api.deletePromotionEnvironment.mockReturnValue(removal.promise);
		renderView();

		await openMenu('Spare');
		await userEvent.click(await screen.findByTestId('action-remove'));

		const menus = environments.map(({ name }) =>
			screen.getByRole('button', { name: `Actions for ${name}` }),
		);
		await waitFor(() => menus.forEach((menu) => expect(menu).toBeDisabled()));
		removal.resolve(undefined);
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Actions for Billing production' })).toBeEnabled(),
		);
	});
});
