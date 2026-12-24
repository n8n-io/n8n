import { PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE } from '@n8n/api-types';
import { INBOX_VIEW } from '@n8n/frontend-constants/inbox';
import { capabilities, capabilityRegistry, type ProjectContext } from '@n8n/frontend-module-sdk';
import { createComponentRenderer, mockedStore } from '@n8n/frontend-test-utils';
import type * as RestApiClient from '@n8n/rest-api-client';
import { ResponseError, type ProjectListItem } from '@n8n/rest-api-client';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { mock } from 'vitest-mock-extended';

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
	linkProjectToPromotionEnvironment:
		vi.fn<typeof PromotionsApi.linkProjectToPromotionEnvironment>(),
	unlinkProjectFromPromotionEnvironment:
		vi.fn<typeof PromotionsApi.unlinkProjectFromPromotionEnvironment>(),
	fetchPromotionApplyPackageProjects:
		vi.fn<typeof PromotionsApi.fetchPromotionApplyPackageProjects>(),
}));
vi.mock('../promotionsSettings.api', () => api);

const projectsApi = vi.hoisted(() => ({
	searchProjects: vi.fn<typeof RestApiClient.searchProjects>(),
	createPublicProject: vi.fn<typeof RestApiClient.createPublicProject>(),
}));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...projectsApi,
}));

const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', async () => ({
	...(await vi.importActual<object>('vue-router')),
	useRouter: () => ({ push }),
}));

const showError = vi.hoisted(() => vi.fn());
const showMessage = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showMessage }),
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
const orders = environment({
	id: 'environment-orders',
	name: 'Orders production',
	direction: 'promote',
	settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
	projects: [],
});
const environments = [billing, shared, spare, orders];
const ordersLinked = { ...orders, projects: [{ id: 'project-orders', name: 'Orders' }] };
const returns = { id: 'project-returns', name: 'Returns' };
const spareLinked = { ...spare, projects: [returns] };
const packageProjects = (...data: Array<typeof returns & { missing: boolean }>) => ({
	environmentId: spare.id,
	git: { branchName: 'main', commitSha: 'a'.repeat(40) },
	data,
});
const returnsDetails = {
	icon: { type: 'icon' as const, value: 'box' },
	description: 'Returns team',
	customTelemetryTags: [{ key: 'team', value: 'returns' }],
};
const repositoryProject = (missing: boolean) =>
	packageProjects({ ...returns, ...returnsDetails, missing });

const teamProject = (id: string, name: string) => ({ id, name }) as ProjectListItem;
const teamProjects = [
	teamProject('project-orders', 'Orders'),
	teamProject('project-finance', 'Finance'),
	teamProject('project-billing', 'Billing'),
	teamProject('project-marketing', 'Marketing'),
];

const OPEN_REVIEWS = new ResponseError(
	'Finance has open promotion reviews in Shared staging. Close them, then try again.',
	{ httpStatusCode: 409, meta: { code: PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE } },
);

const renderView = createComponentRenderer(PromotionProjectEnvironmentsView);

const shownNames = () =>
	environments.map(({ name }) => name).filter((name) => screen.queryByText(name));

const searchFor = async (text: string) => {
	const input = screen.getByRole('textbox', { name: 'Search environments' });
	await userEvent.clear(input);
	if (text) await userEvent.type(input, text);
};

const openMenu = async (name: string) => {
	await userEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
};

const picker = (name: string) =>
	screen.getByRole('button', { name: new RegExp(`, project of ${name}$`) });

const openPicker = async (name: string) => {
	await screen.findByText(name);
	await userEvent.click(picker(name));
	return await screen.findByRole('menu');
};

const pick = async (name: string, project: string) => {
	const menu = await openPicker(name);
	await userEvent.click(await within(menu).findByRole('menuitem', { name: project }));
	return await screen.findByTestId('promotion-project-change-dialog');
};

const LINK_ERROR = (project: string) => `Couldn't add ${project}`;
const REMINDER = 'Linked any instances? Update their environments too.';

const production = environment({
	id: 'environment-production',
	name: 'Production',
	scope: 'instance',
	direction: 'promote',
	projects: [],
});

/** Serves the project environments, and Production as the default Promote environment. */
const serve = (projectEnvironments: PromotionEnvironmentSummary[]) =>
	api.fetchPromotionEnvironments.mockImplementation(async (_context, options) =>
		options?.scope === 'instance' ? [production] : projectEnvironments,
	);

const ordersRow = () => screen.getByRole('row', { name: /Orders production/ });
const spareRow = () => screen.getByRole('row', { name: /Spare/ });

const openRemoveDialog = async (name: string) => {
	await openMenu(name);
	await userEvent.click(await screen.findByTestId('action-remove'));
	return await screen.findByTestId('promotion-environment-remove-dialog');
};

describe('PromotionProjectEnvironmentsView', () => {
	beforeAll(() => {
		Element.prototype.scrollIntoView = vi.fn();
	});

	beforeEach(() => {
		vi.resetAllMocks();
		api.deletePromotionEnvironment.mockResolvedValue({});
		api.unlinkProjectFromPromotionEnvironment.mockResolvedValue({});
		createTestingPinia();
		api.linkProjectToPromotionEnvironment.mockImplementation(
			async (_context, environmentId, projectId) => ({ environmentId, projectId }),
		);
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings = {
			...settingsStore.settings,
			inbox: { enabled: true, availableTypes: [], failedTypes: [] },
		};
		serve(environments);
		projectsApi.searchProjects.mockResolvedValue({ count: 4, data: teamProjects });
		capabilityRegistry.provide(capabilities.projectContext, mock<ProjectContext>());
	});

	afterEach(() => {
		capabilityRegistry.clear();
	});

	it('shows one row for each project environment with its linked projects', async () => {
		renderView();

		const billingRow = await screen.findByRole('row', { name: /Billing production/ });
		expect(
			within(billingRow).getByRole('button', {
				name: 'Billing, project of Billing production',
			}),
		).toHaveTextContent('Billing');
		expect(within(billingRow).getByTitle(billing.remote.remoteUrl)).toHaveTextContent(
			'acme/billing',
		);
		const sharedRow = screen.getByRole('row', { name: /Shared staging/ });
		expect(sharedRow).toHaveTextContent('Finance');
		expect(sharedRow).toHaveTextContent('Marketing');
		expect(within(sharedRow).queryByRole('button', { name: /project of/ })).not.toBeInTheDocument();
		expect(
			within(spareRow()).getByRole('button', { name: 'No project selected, project of Spare' }),
		).toHaveTextContent('No project selected');
		expect(api.fetchPromotionEnvironments).toHaveBeenCalledWith(expect.anything(), {
			scope: 'projects',
		});
	});

	it('finds environments by name, linked project, repository and branch, in any case, and filters by direction', async () => {
		renderView();
		await screen.findByText('Spare');

		await searchFor('SPARE');
		expect(shownNames()).toEqual(['Spare']);
		await searchFor('market');
		expect(shownNames()).toEqual(['Shared staging']);
		await searchFor('ACME/BILLING');
		expect(shownNames()).toEqual(environments.map(({ name }) => name));
		await searchFor('release');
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

	describe('project filter', () => {
		const openProjectFilter = async () => {
			await screen.findByText('Spare');
			await userEvent.click(screen.getByRole('button', { name: 'Filters' }));
			await userEvent.click(await screen.findByRole('combobox', { name: 'Projects' }));
		};
		const filterCount = () => screen.queryByTestId('promotion-project-environments-filters-count');

		it('lists only the projects that use an environment by name, and filters by one or more of them', async () => {
			serve([shared, billing, spare, orders]);
			renderView();
			await openProjectFilter();

			const options = await screen.findAllByRole('option');
			expect(options.map((option) => option.textContent?.trim())).toEqual([
				'Billing',
				'Finance',
				'Marketing',
			]);
			await userEvent.click(screen.getByRole('option', { name: 'Finance' }));
			await waitFor(() => expect(shownNames()).toEqual(['Shared staging']));
			await userEvent.click(await screen.findByRole('option', { name: 'Billing' }));
			await waitFor(() => expect(shownNames()).toEqual(['Billing production', 'Shared staging']));
			expect(filterCount()).toHaveTextContent('1');
		});

		it('combines with the direction filter, counts both, and resets both', async () => {
			renderView();
			await openProjectFilter();
			await userEvent.click(await screen.findByRole('option', { name: 'Billing' }));
			await userEvent.click(await screen.findByRole('option', { name: 'Finance' }));
			await userEvent.keyboard('{Escape}');

			await userEvent.click(await screen.findByRole('combobox', { name: 'Direction' }));
			await userEvent.click(await screen.findByRole('option', { name: 'Promote' }));

			await waitFor(() => expect(shownNames()).toEqual(['Shared staging']));
			expect(filterCount()).toHaveTextContent('2');
			await userEvent.click(screen.getByTestId('promotion-project-environments-filters-reset'));
			await waitFor(() => expect(shownNames()).toEqual(environments.map(({ name }) => name)));
			expect(filterCount()).not.toBeInTheDocument();
		});

		it('stops filtering by a project after the last environment that uses it is removed', async () => {
			renderView();
			await openProjectFilter();
			await userEvent.click(await screen.findByRole('option', { name: 'Finance' }));
			await waitFor(() => expect(shownNames()).toEqual(['Shared staging']));
			await userEvent.keyboard('{Escape}');
			await userEvent.keyboard('{Escape}');

			serve([billing, spare, orders]);
			const dialog = await openRemoveDialog('Shared staging');
			await userEvent.click(within(dialog).getByRole('button', { name: 'Remove environment' }));

			await waitFor(() =>
				expect(shownNames()).toEqual(['Billing production', 'Spare', 'Orders production']),
			);
			expect(filterCount()).not.toBeInTheDocument();
		});

		it('leaves out the project filter while no project uses an environment', async () => {
			serve([spare, orders]);
			renderView();
			await screen.findByText('Spare');
			await userEvent.click(screen.getByRole('button', { name: 'Filters' }));

			expect(await screen.findByRole('combobox', { name: 'Direction' })).toBeVisible();
			expect(screen.queryByRole('combobox', { name: 'Projects' })).not.toBeInTheDocument();
		});
	});

	it('shows an empty state with one add button and hides the table and toolbar when there is no project environment', async () => {
		api.fetchPromotionEnvironments.mockResolvedValue([]);
		renderView();

		const empty = await screen.findByTestId('promotion-project-environments-empty');
		expect(within(empty).getByText('No environments yet')).toBeVisible();
		expect(empty).toHaveTextContent(
			'Add an environment, then choose the projects that can use it.',
		);
		expect(screen.queryByRole('table')).not.toBeInTheDocument();
		expect(screen.queryByRole('textbox', { name: 'Search environments' })).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Filters' })).not.toBeInTheDocument();
		const addButtons = screen.getAllByRole('button', { name: 'Add environment' });
		expect(addButtons).toHaveLength(1);
		expect(empty).toContainElement(addButtons[0]);

		await userEvent.click(addButtons[0]);
		await userEvent.click(await screen.findByRole('menuitem', { name: /^Apply/ }));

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

		await userEvent.click(await screen.findByRole('button', { name: 'Add environment' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: /^Promote/ }));
		expect(push).toHaveBeenCalledWith({
			name: PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW,
			params: { direction: 'promote' },
		});

		await userEvent.click(screen.getByRole('button', { name: /Back to Environments/ }));
		expect(push).toHaveBeenLastCalledWith({ name: PROMOTIONS_SETTINGS_VIEW });
	});

	it('opens the edit page from the row menu', async () => {
		renderView();

		await openMenu('Spare');
		await userEvent.click(await screen.findByTestId('action-edit'));

		expect(push).toHaveBeenCalledWith({
			name: PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
			params: { environmentId: spare.id },
		});
	});

	it.each([
		{ action: 'Remove environment', deletes: true },
		{ action: 'Cancel', deletes: false },
	])(
		'removes the environment only when the user confirms: $action',
		async ({ action, deletes }) => {
			renderView();

			const dialog = await openRemoveDialog('Spare');
			api.fetchPromotionEnvironments.mockResolvedValue([billing, shared]);
			await userEvent.click(within(dialog).getByRole('button', { name: action }));

			if (deletes) {
				await waitFor(() => expect(screen.queryByText('Spare')).not.toBeInTheDocument());
				expect(api.deletePromotionEnvironment).toHaveBeenCalledWith(
					expect.anything(),
					'environment-spare',
				);
				await waitFor(() =>
					expect(screen.getByRole('button', { name: 'Add environment' })).toHaveFocus(),
				);
			} else {
				await flushPromises();
				expect(api.deletePromotionEnvironment).not.toHaveBeenCalled();
				expect(screen.getByText('Spare')).toBeInTheDocument();
			}
		},
	);

	it('switches to the empty state and focuses its add button after removing the last environment', async () => {
		api.fetchPromotionEnvironments.mockResolvedValue([spare]);
		renderView();

		const dialog = await openRemoveDialog('Spare');
		api.fetchPromotionEnvironments.mockResolvedValue([]);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Remove environment' }));

		const empty = await screen.findByTestId('promotion-project-environments-empty');
		expect(screen.queryByRole('table')).not.toBeInTheDocument();
		expect(screen.queryByRole('textbox', { name: 'Search environments' })).not.toBeInTheDocument();
		await waitFor(() =>
			expect(within(empty).getByRole('button', { name: 'Add environment' })).toHaveFocus(),
		);
	});

	it.each(['Cancel', 'Escape'])(
		'returns focus to the actions button of the row when the environment removal is closed with %s',
		async (close) => {
			renderView();

			const dialog = await openRemoveDialog('Billing production');
			if (close === 'Cancel') {
				await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
			} else {
				await userEvent.keyboard('{Escape}');
			}

			await waitFor(() =>
				expect(
					screen.getByRole('button', { name: 'Actions for Billing production' }),
				).toHaveFocus(),
			);
			expect(api.deletePromotionEnvironment).not.toHaveBeenCalled();
		},
	);

	it('disables every row action while the table reloads after a removal', async () => {
		renderView();

		const dialog = await openRemoveDialog('Spare');
		const reload = Promise.withResolvers<PromotionEnvironmentSummary[]>();
		api.fetchPromotionEnvironments.mockReturnValue(reload.promise);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Remove environment' }));

		const menus = environments.map(({ name }) =>
			screen.getByRole('button', { name: `Actions for ${name}` }),
		);
		await waitFor(() => menus.forEach((menu) => expect(menu).toBeDisabled()));
		expect(picker('Orders production')).toBeDisabled();
		reload.resolve([billing, shared, orders]);
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Actions for Billing production' })).toBeEnabled(),
		);
	});

	it.each([
		{
			name: 'Shared staging',
			body: 'n8n deletes this environment. The next Promote of Finance, Marketing uses the default environment again. This will remove the files of Finance, Marketing from the Shared staging repository.',
			note: 'On the target instance, remove Finance, Marketing from its Apply environment too.',
		},
		{
			name: 'Billing production',
			body: 'n8n deletes this environment. The next Apply of Billing uses the default environment again.',
			note: 'On the source instance, remove Billing from its Promote environment too. Then both instances use the same repository again.',
		},
	])(
		'names the project of $name and the step on the other instance before the removal',
		async ({ name, body, note }) => {
			api.fetchPromotionEnvironments.mockResolvedValue([
				billing,
				{ ...shared, provider: { ...shared.provider, type: 'gitlab', authType: 'token' } },
				spare,
				orders,
			]);
			renderView();

			const dialog = await openRemoveDialog(name);

			expect(dialog).toHaveTextContent(`Remove ${name}?`);
			expect(dialog).toHaveTextContent(body);
			expect(within(dialog).getByRole('note')).toHaveTextContent(note);
			expect(dialog).not.toHaveTextContent('open promotion reviews');
			expect(
				within(dialog).getByRole('button', { name: 'Remove environment' }).className,
			).toContain('destructive');
		},
	);

	it('shows the general removal text when the environment has no project', async () => {
		renderView();

		const dialog = await openRemoveDialog('Spare');

		expect(dialog).toHaveTextContent('Remove Spare?');
		expect(dialog).toHaveTextContent('This removes Spare from this instance');
		expect(within(dialog).queryByRole('note')).toBeNull();
	});

	it('keeps the remove dialog open with the server text and a way to the Inbox when open reviews hold the project', async () => {
		api.deletePromotionEnvironment.mockRejectedValue(OPEN_REVIEWS);
		renderView();

		const dialog = await openRemoveDialog('Shared staging');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Remove environment' }));

		expect(await within(dialog).findByRole('alert')).toHaveTextContent(OPEN_REVIEWS.message);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Open the Inbox' }));
		expect(push).toHaveBeenCalledWith({ name: INBOX_VIEW });
	});

	it('says in a toast that stays open that the repository still holds the project when its removal failed', async () => {
		api.deletePromotionEnvironment.mockResolvedValue({
			warnings: [{ message: 'The repository still holds the project.' }],
		});
		renderView();

		const dialog = await openRemoveDialog('Shared staging');
		api.fetchPromotionEnvironments.mockResolvedValue([billing, spare, orders]);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Remove environment' }));

		await waitFor(() =>
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Environment Shared staging removed',
				message:
					'The files of Finance, Marketing are still in the Shared staging repository, because the Git host rejected the change. Remove them by hand if needed. Linked any instances? Update their environments too.',
				type: 'warning',
				duration: 0,
			}),
		);
	});

	it('treats an environment that is already gone as removed', async () => {
		api.deletePromotionEnvironment.mockRejectedValue(
			new ResponseError('Promotion environment not found', { httpStatusCode: 404 }),
		);
		renderView();

		const dialog = await openRemoveDialog('Spare');
		api.fetchPromotionEnvironments.mockResolvedValue([billing, shared, orders]);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Remove environment' }));

		await waitFor(() => expect(screen.queryByText('Spare')).not.toBeInTheDocument());
		expect(screen.queryByTestId('promotion-environment-remove-dialog')).not.toBeInTheDocument();
		expect(showMessage).toHaveBeenCalledWith({
			title: 'Environment Spare removed',
			message: 'Linked any instances? Update their environments too.',
			type: 'success',
		});
	});

	describe('Project picker', () => {
		it('has only Edit environment and Remove environment in the row menu', async () => {
			renderView();

			await openMenu('Billing production');

			expect(
				(await screen.findAllByRole('menuitem')).map((item) => item.textContent?.trim()),
			).toEqual(['Edit environment', 'Remove environment']);
		});

		it('disables the projects that another environment of the same direction uses, with the reason', async () => {
			projectsApi.searchProjects.mockResolvedValue({
				count: 4,
				data: [...teamProjects, teamProject('project-returns', 'Returns')],
			});
			serve([billing, shared, spare, ordersLinked]);
			renderView();

			const menu = await openPicker('Orders production');

			const item = async (name: string) => await within(menu).findByRole('menuitem', { name });
			expect(await item('Finance')).toHaveAttribute('data-disabled');
			expect(await item('Marketing')).toHaveAttribute('data-disabled');
			expect(await item('Orders')).not.toHaveAttribute('data-disabled');
			expect(await item('Billing')).not.toHaveAttribute('data-disabled');
			expect(projectsApi.searchProjects).toHaveBeenCalledWith(expect.anything(), {
				type: 'team',
				search: undefined,
				take: 20,
				skip: 0,
			});
		});

		it('names the default environment and the files that move when the project of a Promote environment changes', async () => {
			serve([billing, shared, spare, ordersLinked]);
			renderView();

			const dialog = await pick('Orders production', 'Billing');

			expect(dialog).toHaveTextContent(
				"Once confirmed, Orders promotes to Production, the default environment. This will remove Orders's files from the Orders production repository. Billing will promote to Orders production. This will remove Billing's files from the Production repository.",
			);
		});

		it('adds the project after the confirm, then reloads, says what the project does now and focuses the row menu', async () => {
			serve(environments);
			renderView();

			const dialog = await pick('Orders production', 'Orders');
			serve([billing, shared, spare, ordersLinked]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

			expect(await within(ordersRow()).findByText('Orders')).toBeInTheDocument();
			expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				orders.id,
				'project-orders',
			);
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Environment Orders production updated',
				message: `Orders now promotes to Orders production. ${REMINDER}`,
				type: 'success',
			});
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'Actions for Orders production' })).toHaveFocus(),
			);
		});

		it('warns that the default repository still holds the project when the Git host refuses the removal', async () => {
			api.linkProjectToPromotionEnvironment.mockImplementation(
				async (_context, environmentId, projectId) => ({
					environmentId,
					projectId,
					warnings: [{ message: 'The Git host rejected the push.' }],
				}),
			);
			renderView();

			const dialog = await pick('Orders production', 'Orders');
			await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith({
					title: 'Environment Orders production updated',
					message: `Orders now promotes to Orders production. Its files are still in the Production repository, because the Git host rejected the change. The next Promote of the default environment Production includes their removal. ${REMINDER}`,
					type: 'warning',
					duration: 0,
				}),
			);
		});

		it('names the default environment in the warning when another admin added it after the page loaded', async () => {
			api.fetchPromotionEnvironments.mockImplementation(async (_context, options) =>
				options?.scope === 'instance' ? [] : [billing, shared, spare, orders],
			);
			api.linkProjectToPromotionEnvironment.mockImplementation(
				async (_context, environmentId, projectId) => ({
					environmentId,
					projectId,
					warnings: [{ message: 'The Git host rejected the push.' }],
				}),
			);
			renderView();

			const dialog = await pick('Orders production', 'Orders');
			serve([billing, shared, spare, orders]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith(
					expect.objectContaining({
						message: expect.stringContaining('Its files are still in the Production repository'),
						type: 'warning',
					}),
				),
			);
		});

		it('removes the project after the confirm and says so in the toast', async () => {
			renderView();

			const dialog = await pick('Billing production', 'No project selected');
			serve([{ ...billing, projects: [] }, shared, spare, orders]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Stop using' }));

			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith({
					title: 'Environment Billing production updated',
					message: `Billing removed from Billing production. ${REMINDER}`,
					type: 'success',
				}),
			);
			expect(api.unlinkProjectFromPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				billing.id,
				'project-billing',
			);
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
		});

		it('says in a toast that stays open that the repository still holds the project when its removal failed', async () => {
			api.unlinkProjectFromPromotionEnvironment.mockResolvedValue({
				warnings: [{ message: 'The repository still holds the project.' }],
			});
			serve([billing, shared, spare, ordersLinked]);
			renderView();

			const dialog = await pick('Orders production', 'No project selected');
			serve([billing, shared, spare, orders]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Stop using' }));

			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith({
					title: 'Environment Orders production updated',
					message: `Orders removed from Orders production. Its files are still in the Orders production repository, because the Git host rejected the change. Remove them by hand if needed. ${REMINDER}`,
					type: 'warning',
					duration: 0,
				}),
			);
		});

		it('names the old project in the toast when the project changed but the old one stays in the repository', async () => {
			api.unlinkProjectFromPromotionEnvironment.mockResolvedValue({
				warnings: [{ message: 'The repository still holds the project.' }],
			});
			serve([billing, shared, spare, ordersLinked]);
			renderView();

			const dialog = await pick('Orders production', 'Billing');
			await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith({
					title: 'Environment Orders production updated',
					message: `Billing now promotes to Orders production. The files of Orders are still in the Orders production repository, because the Git host rejected the change. Remove them by hand if needed. ${REMINDER}`,
					type: 'warning',
					duration: 0,
				}),
			);
		});

		it('names both repositories when the Git host refuses both removals of a project change', async () => {
			api.unlinkProjectFromPromotionEnvironment.mockResolvedValue({
				warnings: [{ message: 'The Git host rejected the push.' }],
			});
			api.linkProjectToPromotionEnvironment.mockImplementation(
				async (_context, environmentId, projectId) => ({
					environmentId,
					projectId,
					warnings: [{ message: 'The Git host rejected the push.' }],
				}),
			);
			serve([billing, shared, spare, ordersLinked]);
			renderView();

			const dialog = await pick('Orders production', 'Billing');
			await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith({
					title: 'Environment Orders production updated',
					message: `Billing now promotes to Orders production. Its files are still in the Production repository, because the Git host rejected the change. The next Promote of the default environment Production includes their removal. The files of Orders are still in the Orders production repository, because the Git host rejected the change. Remove them by hand if needed. ${REMINDER}`,
					type: 'warning',
					duration: 0,
				}),
			);
		});

		it.each(['Cancel', 'Escape'])(
			'changes nothing and focuses the actions button of the row when the admin closes the dialog with %s',
			async (close) => {
				renderView();

				const dialog = await pick('Orders production', 'Orders');
				if (close === 'Cancel')
					await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
				else await userEvent.keyboard('{Escape}');

				await waitFor(() =>
					expect(
						screen.getByRole('button', { name: 'Actions for Orders production' }),
					).toHaveFocus(),
				);
				expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
			},
		);

		it('shows no project in the row when the old project left but the new one was not added, after the admin closes the dialog', async () => {
			api.linkProjectToPromotionEnvironment.mockRejectedValue(
				new ResponseError('Git authentication failed. Check the provider credentials.', {
					httpStatusCode: 400,
				}),
			);
			serve([billing, shared, spare, ordersLinked]);
			renderView();

			const dialog = await pick('Orders production', 'Billing');
			serve(environments);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
			expect(await within(dialog).findByTestId('promotion-project-change-error')).toHaveTextContent(
				"Orders was removed from Orders production. Billing wasn't added: Git authentication failed. Check the provider credentials.",
			);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

			expect(
				await screen.findByRole('button', {
					name: 'No project selected, project of Orders production',
				}),
			).toBeInTheDocument();
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'Actions for Orders production' })).toHaveFocus(),
			);
		});

		describe('on an Apply environment', () => {
			const refused = (message: string, httpStatusCode = 400) =>
				new ResponseError(message, { httpStatusCode });

			it('reads the repository when the admin opens the picker, and not when the table loads', async () => {
				api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(false));
				renderView();
				await screen.findByText('Spare');
				expect(api.fetchPromotionApplyPackageProjects).not.toHaveBeenCalled();

				const menu = await openPicker('Spare');

				expect(await within(menu).findByRole('menuitem', { name: 'Returns' })).toBeVisible();
				expect(api.fetchPromotionApplyPackageProjects).toHaveBeenCalledWith(
					expect.anything(),
					spare.id,
				);
			});

			it('reads the repository again on the next open and shows the empty state when the project is gone', async () => {
				api.fetchPromotionApplyPackageProjects
					.mockResolvedValueOnce(repositoryProject(false))
					.mockResolvedValueOnce(packageProjects());
				renderView();

				let menu = await openPicker('Spare');
				expect(await within(menu).findByRole('menuitem', { name: 'Returns' })).toBeVisible();
				await userEvent.keyboard('{Escape}');
				menu = await openPicker('Spare');

				expect(await within(menu).findByTestId('promotion-project-picker-empty')).toBeVisible();
				expect(api.fetchPromotionApplyPackageProjects).toHaveBeenCalledTimes(2);
			});

			it('reads the repository again when the admin opens the picker after a failed read', async () => {
				api.fetchPromotionApplyPackageProjects
					.mockRejectedValueOnce(refused('Another promotion operation is running', 423))
					.mockResolvedValueOnce(repositoryProject(false));
				renderView();

				let menu = await openPicker('Spare');
				await within(menu).findByTestId('promotion-project-picker-message');
				await userEvent.keyboard('{Escape}');
				menu = await openPicker('Spare');

				expect(await within(menu).findByRole('menuitem', { name: 'Returns' })).toBeVisible();
				expect(api.fetchPromotionApplyPackageProjects).toHaveBeenCalledTimes(2);
			});

			it('reads the repository once for a search and a pick in the same list', async () => {
				api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(false));
				renderView();

				const menu = await openPicker('Spare');
				await within(menu).findByRole('menuitem', { name: 'Returns' });
				await userEvent.type(within(menu).getByPlaceholderText('Search projects'), 'Ret');
				await userEvent.click(await within(menu).findByRole('menuitem', { name: 'Returns' }));

				expect(await screen.findByTestId('promotion-project-change-dialog')).toBeVisible();
				expect(api.fetchPromotionApplyPackageProjects).toHaveBeenCalledTimes(1);
			});

			it('offers only the current project when the environment has one', async () => {
				renderView();

				const menu = await openPicker('Billing production');

				await waitFor(() =>
					expect(
						within(menu)
							.getAllByRole('menuitem')
							.map((item) => item.textContent?.trim()),
					).toEqual(['No project selected', 'Billing']),
				);
				expect(api.fetchPromotionApplyPackageProjects).not.toHaveBeenCalled();
				expect(projectsApi.searchProjects).not.toHaveBeenCalled();
			});

			it('shows the projects of a repository with several projects, all disabled with the reason, also a project that another environment uses', async () => {
				api.fetchPromotionApplyPackageProjects.mockResolvedValue(
					packageProjects(
						{ ...returns, missing: false },
						{ id: 'project-billing', name: 'Billing', missing: false },
					),
				);
				renderView();

				const menu = await openPicker('Spare');
				const returnsItem = await within(menu).findByRole('menuitem', { name: 'Returns' });
				const billingItem = within(menu).getByRole('menuitem', { name: 'Billing' });

				expect(returnsItem).toHaveAttribute('data-disabled');
				expect(billingItem).toHaveAttribute('data-disabled');
				await userEvent.hover(billingItem);
				expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(
					'This repository holds several projects. A project Apply environment needs a repository with one project.',
				);
				await userEvent.click(billingItem);
				expect(screen.queryByTestId('promotion-project-change-dialog')).not.toBeInTheDocument();
			});

			it('shows the empty state with the reason when the repository holds no project', async () => {
				api.fetchPromotionApplyPackageProjects.mockResolvedValue(packageProjects());
				renderView();

				const menu = await openPicker('Spare');
				const empty = await within(menu).findByTestId('promotion-project-picker-empty');

				await userEvent.hover(empty);
				expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(
					'This repository holds no project yet. Promote the project from the source instance first.',
				);
			});

			it('keeps the picker usable and says so when the repository cannot be read', async () => {
				api.fetchPromotionApplyPackageProjects.mockRejectedValue(
					refused('Another promotion operation is running', 423),
				);
				renderView();

				const menu = await openPicker('Spare');

				expect(
					await within(menu).findByTestId('promotion-project-picker-message'),
				).toHaveTextContent("Couldn't read the repository of Spare. Close the list and try again.");
			});

			it('creates the missing project in the missing projects dialog, then adds it', async () => {
				api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(true));
				projectsApi.createPublicProject.mockResolvedValue(mock());
				renderView();

				const menu = await openPicker('Spare');
				await userEvent.click(await within(menu).findByRole('menuitem', { name: 'Returns' }));
				const dialog = await screen.findByTestId('promotion-missing-projects-dialog');
				serve([billing, shared, spareLinked, orders]);
				await userEvent.click(
					within(dialog).getByRole('button', { name: 'Add 1 missing project' }),
				);

				expect(
					await within(spareRow()).findByRole('button', { name: 'Returns, project of Spare' }),
				).toBeInTheDocument();
				expect(projectsApi.createPublicProject).toHaveBeenCalledWith(expect.anything(), {
					...returns,
					...returnsDetails,
				});
				expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledWith(
					expect.anything(),
					spare.id,
					returns.id,
				);
				expect(showMessage).toHaveBeenCalledWith({
					title: 'Environment Spare updated',
					message: `Returns now applies from Spare. ${REMINDER}`,
					type: 'success',
				});
			});

			it('creates and adds nothing and focuses the picker when the admin closes the missing projects dialog', async () => {
				api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(true));
				renderView();

				const menu = await openPicker('Spare');
				await userEvent.click(await within(menu).findByRole('menuitem', { name: 'Returns' }));
				await userEvent.click(await screen.findByTestId('promotion-missing-projects-cancel'));

				await waitFor(() => expect(picker('Spare')).toHaveFocus());
				expect(projectsApi.createPublicProject).not.toHaveBeenCalled();
				expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
			});

			it('names the created project when it cannot be added, and adds it on the next pick without creating it again', async () => {
				api.fetchPromotionApplyPackageProjects
					.mockResolvedValueOnce(repositoryProject(true))
					.mockResolvedValueOnce(repositoryProject(false));
				projectsApi.createPublicProject.mockResolvedValue(mock());
				const locked = refused('Another promotion operation is running', 423);
				api.linkProjectToPromotionEnvironment.mockRejectedValueOnce(locked);
				renderView();

				let menu = await openPicker('Spare');
				await userEvent.click(await within(menu).findByRole('menuitem', { name: 'Returns' }));
				const missing = await screen.findByTestId('promotion-missing-projects-dialog');
				await userEvent.click(
					within(missing).getByRole('button', { name: 'Add 1 missing project' }),
				);

				await waitFor(() => expect(showError).toHaveBeenCalledWith(locked, LINK_ERROR('Returns')));
				await waitFor(() => expect(picker('Spare')).toBeEnabled());

				menu = await openPicker('Spare');
				await userEvent.click(await within(menu).findByRole('menuitem', { name: 'Returns' }));
				const dialog = await screen.findByTestId('promotion-project-change-dialog');
				serve([billing, shared, spareLinked, orders]);
				await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

				expect(
					await within(spareRow()).findByRole('button', { name: 'Returns, project of Spare' }),
				).toBeInTheDocument();
				expect(projectsApi.createPublicProject).toHaveBeenCalledTimes(1);
				expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledTimes(2);
			});
		});
	});
});
