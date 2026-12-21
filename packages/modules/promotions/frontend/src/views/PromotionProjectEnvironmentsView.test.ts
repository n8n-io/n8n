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
	deleteProviderIfUnused: vi.fn<typeof PromotionsApi.deleteProviderIfUnused>(),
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
const repositoryProject = (missing: boolean) => packageProjects({ ...returns, missing });
const LINK_ERROR = "Couldn't add the project";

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

const PUSH_REJECTED =
	'The Git host rejected the push. To link a project, n8n commits directly to the base branch of the instance Promote environment. Check the branch protection and push rules of this branch on the Git host, and allow the provider credentials to push to it.';

// Serves the environment list that the page loads, for tests that start from another list.
const serve = (list: PromotionEnvironmentSummary[]) =>
	api.fetchPromotionEnvironments.mockResolvedValue(list);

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

const openLinkDialog = async () => {
	await userEvent.click(
		await screen.findByRole('button', { name: 'Add project to Orders production' }),
	);
	return await screen.findByTestId('promotion-project-link-dialog');
};

const projectField = () => screen.getByRole('combobox', { name: 'Project' });

const selectProject = async (name: string) => {
	await userEvent.click(projectField());
	await userEvent.click(await screen.findByRole('option', { name }));
};

const ordersRow = () => screen.getByRole('row', { name: /Orders production/ });
const spareRow = () => screen.getByRole('row', { name: /Spare/ });
const spareLinkButton = async () =>
	await screen.findByRole('button', { name: 'Add project to Spare' });

const openRemoveProjectDialog = async (project: string, environmentName: string) => {
	await openMenu(environmentName);
	await userEvent.click(
		await screen.findByRole('menuitem', {
			name: new RegExp(`^Remove (project )?${project} from ${environmentName}$`),
		}),
	);
	return await screen.findByTestId('promotion-project-unlink-dialog');
};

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
		createTestingPinia();
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings = {
			...settingsStore.settings,
			inbox: { enabled: true, availableTypes: [], failedTypes: [] },
		};
		api.fetchPromotionEnvironments.mockResolvedValue(environments);
		projectsApi.searchProjects.mockResolvedValue({ count: 4, data: teamProjects });
		capabilityRegistry.provide(capabilities.projectContext, mock<ProjectContext>());
	});

	afterEach(() => {
		capabilityRegistry.clear();
	});

	it('shows one row for each project environment with its linked projects', async () => {
		renderView();

		const billingRow = await screen.findByRole('row', { name: /Billing production/ });
		expect(billingRow).toHaveTextContent('Billing');
		expect(
			within(billingRow).queryByRole('button', { name: /Add project/ }),
		).not.toBeInTheDocument();
		expect(within(billingRow).getByTitle(billing.remote.remoteUrl)).toHaveTextContent(
			'acme/billing',
		);
		const sharedRow = screen.getByRole('row', { name: /Shared staging/ });
		expect(sharedRow).toHaveTextContent('Finance');
		expect(sharedRow).toHaveTextContent('Marketing');
		expect(
			within(sharedRow).queryByRole('button', { name: /Add project/ }),
		).not.toBeInTheDocument();
		expect(
			within(spareRow()).getByRole('button', { name: 'Add project to Spare' }),
		).toHaveTextContent('Add project');
		expect(
			within(ordersRow()).getByRole('button', { name: 'Add project to Orders production' }),
		).toHaveTextContent('Add project');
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

	it.each([
		{ environment: spare, items: [['Edit environment'], ['Remove environment']], opensEdit: true },
		{
			environment: billing,
			items: [
				['Edit environment'],
				['Remove project', 'Remove project Billing from Billing production'],
				['Remove environment'],
			],
			opensEdit: false,
		},
		{
			environment: shared,
			items: [
				['Edit environment'],
				['Remove Finance', 'Remove Finance from Shared staging'],
				['Remove Marketing', 'Remove Marketing from Shared staging'],
				['Remove environment'],
			],
			opensEdit: false,
		},
	])(
		'offers one remove item for each project of $environment.name',
		async ({ environment: { id, name }, items, opensEdit }) => {
			renderView();

			await openMenu(name);
			const menuItems = await screen.findAllByRole('menuitem');
			expect(menuItems).toHaveLength(items.length);
			items.forEach(([label, accessibleName = label], index) => {
				expect(within(menuItems[index]).getByText(label, { exact: true })).toBeVisible();
				expect(menuItems[index]).toHaveAccessibleName(accessibleName);
			});
			if (!opensEdit) return;
			await userEvent.click(screen.getByTestId('action-edit'));

			expect(push).toHaveBeenCalledWith({
				name: PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
				params: { environmentId: id },
			});
		},
	);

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

	it.each([
		{ dialog: 'the environment removal', close: 'Cancel' },
		{ dialog: 'the environment removal', close: 'Escape' },
		{ dialog: 'the project removal', close: 'Cancel' },
		{ dialog: 'the project removal', close: 'Escape' },
	])(
		'returns focus to the actions button of the row when $dialog is closed with $close',
		async ({ dialog: kind, close }) => {
			renderView();

			const dialog =
				kind === 'the project removal'
					? await openRemoveProjectDialog('Billing', 'Billing production')
					: await openRemoveDialog('Billing production');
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
			expect(api.unlinkProjectFromPromotionEnvironment).not.toHaveBeenCalled();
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
		expect(screen.getByRole('button', { name: 'Add project to Orders production' })).toBeDisabled();
		reload.resolve([billing, shared, orders]);
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Actions for Billing production' })).toBeEnabled(),
		);
	});

	it.each([
		{
			name: 'Shared staging',
			body: "n8n deletes this environment. The next Promote of Finance, Marketing uses the default environment again. n8n doesn't change or delete anything in the repository.",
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
		expect(api.deleteProviderIfUnused).toHaveBeenCalledWith(expect.anything(), 'provider-git');
		expect(showMessage).toHaveBeenCalledWith({
			title: 'Environment Spare removed',
			message: 'Linked any instances? Update their environments too.',
			type: 'success',
		});
	});

	describe('Remove project', () => {
		it.each([
			{
				project: 'Finance',
				environmentName: 'Shared staging',
				body: "The next Promote of Finance uses the default environment again. n8n doesn't change or delete anything in the repository of Shared staging.",
				note: 'On the target instance, remove Finance from its Apply environment too.',
			},
			{
				project: 'Billing',
				environmentName: 'Billing production',
				body: 'The next Apply of Billing uses the default environment again.',
				note: 'On the source instance, remove Billing from its Promote environment too. Then both instances use the same repository again.',
			},
		])(
			'asks first for $project in $environmentName, and Cancel sends nothing',
			async ({ project, environmentName, body, note }) => {
				renderView();

				const dialog = await openRemoveProjectDialog(project, environmentName);

				expect(dialog).toHaveTextContent(`Remove project from ${environmentName}?`);
				expect(dialog).toHaveTextContent(body);
				expect(within(dialog).getByRole('note')).toHaveTextContent(note);
				const action = within(dialog).getByRole('button', { name: 'Remove project' });
				expect(action.className).not.toContain('destructive');
				await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
				await waitFor(() =>
					expect(screen.queryByTestId('promotion-project-unlink-dialog')).not.toBeInTheDocument(),
				);
				expect(api.unlinkProjectFromPromotionEnvironment).not.toHaveBeenCalled();
			},
		);

		it('shows no project in the row after the removal and focuses the actions button of the row', async () => {
			renderView();
			const dialog = await openRemoveProjectDialog('Billing', 'Billing production');
			api.fetchPromotionEnvironments.mockResolvedValue([
				{ ...billing, projects: [] },
				shared,
				spare,
				orders,
			]);

			await userEvent.click(within(dialog).getByRole('button', { name: 'Remove project' }));

			expect(api.unlinkProjectFromPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				'environment-billing',
				'project-billing',
			);
			const billingRow = () => screen.getByRole('row', { name: /Billing production/ });
			await waitFor(() => expect(billingRow()).toHaveTextContent('Add project'));
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Project removed',
				message: 'The next Apply of Billing uses the default environment again.',
				type: 'success',
			});
			expect(screen.queryByTestId('promotion-project-unlink-dialog')).not.toBeInTheDocument();
			await waitFor(() =>
				expect(
					screen.getByRole('button', { name: 'Actions for Billing production' }),
				).toHaveFocus(),
			);
		});

		it('keeps the dialog open with the server text and the project in the row when the server refuses, and reloads on Cancel', async () => {
			api.unlinkProjectFromPromotionEnvironment.mockRejectedValue(OPEN_REVIEWS);
			renderView();
			const dialog = await openRemoveProjectDialog('Finance', 'Shared staging');

			await userEvent.click(within(dialog).getByRole('button', { name: 'Remove project' }));

			expect(await within(dialog).findByRole('alert')).toHaveTextContent(OPEN_REVIEWS.message);
			expect(
				within(screen.getByText('Shared staging').closest('tr')!).getByText('Finance'),
			).toBeInTheDocument();
			await userEvent.click(within(dialog).getByRole('button', { name: 'Open the Inbox' }));
			expect(push).toHaveBeenCalledWith({ name: INBOX_VIEW });

			api.fetchPromotionEnvironments.mockResolvedValue([
				billing,
				{ ...shared, projects: [{ id: 'project-marketing', name: 'Marketing' }] },
				spare,
				orders,
			]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

			await waitFor(() =>
				expect(screen.getByRole('row', { name: /Shared staging/ })).not.toHaveTextContent(
					'Finance',
				),
			);
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'Actions for Shared staging' })).toHaveFocus(),
			);
		});

		it('shows the open reviews text without a way to the Inbox while the Inbox is off', async () => {
			const settingsStore = mockedStore(useSettingsStore);
			settingsStore.settings = {
				...settingsStore.settings,
				inbox: { enabled: false, availableTypes: [], failedTypes: [] },
			};
			api.unlinkProjectFromPromotionEnvironment.mockRejectedValue(OPEN_REVIEWS);
			renderView();
			const dialog = await openRemoveProjectDialog('Finance', 'Shared staging');

			await userEvent.click(within(dialog).getByRole('button', { name: 'Remove project' }));

			expect(await within(dialog).findByRole('alert')).toHaveTextContent(OPEN_REVIEWS.message);
			expect(within(dialog).queryByRole('button', { name: 'Open the Inbox' })).toBeNull();
		});
	});

	describe('Add project', () => {
		it('opens the dialog with the note about the default environment and the target instance', async () => {
			renderView();

			const dialog = await openLinkDialog();

			expect(dialog).toHaveTextContent('Add project to Orders production');
			expect(await within(dialog).findByRole('note')).toHaveTextContent(
				'n8n removes the project from the default environment. On the target instance, add the project to its Apply environment too.',
			);
		});

		it('offers the team projects without a Promote project environment, also when the search hides their row', async () => {
			renderView();
			await screen.findByText('Spare');
			await searchFor('Orders');

			await openLinkDialog();
			await userEvent.click(projectField());

			const options = await screen.findAllByRole('option');
			expect(options.map((option) => option.textContent?.trim())).toEqual(['Billing', 'Orders']);
			expect(projectsApi.searchProjects).toHaveBeenCalledWith(expect.anything(), {
				type: 'team',
			});
		});

		it('shows the field error and sends nothing when the admin confirms without a project', async () => {
			renderView();
			await openLinkDialog();

			await userEvent.click(screen.getByTestId('promotion-project-link-confirm'));

			const error = await screen.findByText('Select a team project to add.');
			expect(projectField()).toHaveAttribute('aria-invalid', 'true');
			expect(projectField()).toHaveAccessibleDescription('Select a team project to add.');
			expect(error).toBeVisible();
			await waitFor(() => expect(projectField()).toHaveFocus());
			await waitFor(() => expect(projectField()).toHaveAttribute('aria-expanded', 'false'));
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
		});

		it('adds nothing when the admin selects a project and cancels', async () => {
			renderView();
			await openLinkDialog();
			await selectProject('Orders');

			await userEvent.click(screen.getByTestId('promotion-project-link-cancel'));

			await waitFor(() =>
				expect(screen.queryByTestId('promotion-project-link-dialog')).not.toBeInTheDocument(),
			);
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
			expect(
				within(ordersRow()).getByRole('button', { name: 'Add project to Orders production' }),
			).toBeInTheDocument();
		});

		it('shows the project in the row after the project is added, and focuses the actions button of the row', async () => {
			renderView();
			await openLinkDialog();
			await selectProject('Orders');
			const reload = Promise.withResolvers<PromotionEnvironmentSummary[]>();
			api.fetchPromotionEnvironments.mockReturnValue(reload.promise);

			await userEvent.click(screen.getByTestId('promotion-project-link-confirm'));

			expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				'environment-orders',
				'project-orders',
			);
			await waitFor(() =>
				expect(
					screen.getByRole('button', { name: 'Add project to Orders production' }),
				).toBeDisabled(),
			);
			expect(screen.getByRole('button', { name: 'Actions for Spare' })).toBeDisabled();
			reload.resolve([billing, shared, spare, ordersLinked]);
			expect(await within(ordersRow()).findByText('Orders')).toBeInTheDocument();
			expect(
				within(ordersRow()).queryByRole('button', { name: /Add project/ }),
			).not.toBeInTheDocument();
			expect(screen.queryByTestId('promotion-project-link-dialog')).not.toBeInTheDocument();
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'Actions for Orders production' })).toHaveFocus(),
			);
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Project added',
				message: 'The next Promote of Orders uses Orders production.',
				type: 'success',
			});
		});

		it.each([
			{ error: new ResponseError(PUSH_REJECTED, { httpStatusCode: 400 }), offersInbox: false },
			{ error: OPEN_REVIEWS, offersInbox: true },
		])(
			'shows the server text and keeps the row without the project when the server refuses to add it: $error.message',
			async ({ error, offersInbox }) => {
				api.linkProjectToPromotionEnvironment.mockRejectedValue(error);
				renderView();
				await openLinkDialog();
				await selectProject('Orders');

				await userEvent.click(screen.getByTestId('promotion-project-link-confirm'));

				expect(await screen.findByRole('alert')).toHaveTextContent(error.message);
				expect(screen.queryByRole('button', { name: 'Open the Inbox' }) !== null).toBe(offersInbox);
				expect(
					screen.getByRole('button', { name: 'Add project to Orders production', hidden: true }),
				).toBeInTheDocument();

				api.fetchPromotionEnvironments.mockResolvedValue([billing, shared, spare, ordersLinked]);
				await userEvent.click(screen.getByTestId('promotion-project-link-cancel'));

				expect(await within(ordersRow()).findByText('Orders')).toBeInTheDocument();
				await waitFor(() =>
					expect(
						screen.getByRole('button', { name: 'Actions for Orders production' }),
					).toHaveFocus(),
				);
			},
		);

		it.each([
			{
				case: 'the project list fails to load',
				setup: () => projectsApi.searchProjects.mockRejectedValue(new Error('Network error')),
				reason: "Couldn't load the team projects. Close the dialog and try again.",
			},
			{
				case: 'no team project is left',
				setup: () =>
					projectsApi.searchProjects.mockResolvedValue({
						count: 2,
						data: [
							teamProject('project-finance', 'Finance'),
							teamProject('project-marketing', 'Marketing'),
						],
					}),
				reason: 'Every team project already has a Promote environment.',
			},
		])('disables Add project when $case', async ({ setup, reason }) => {
			setup();
			renderView();
			await openLinkDialog();

			const confirm = screen.getByTestId('promotion-project-link-confirm');
			await waitFor(() => expect(confirm).toHaveAccessibleDescription(reason));
			expect(confirm).toHaveAttribute('aria-disabled', 'true');
			await userEvent.click(confirm);
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
		});
	});

	describe('Link project on an Apply row', () => {
		const refused = (message: string, httpStatusCode = 400) =>
			new ResponseError(message, { httpStatusCode });

		it('reads the repository on each click, and not when the table loads', async () => {
			api.fetchPromotionApplyPackageProjects.mockRejectedValue(refused('Read failed'));
			renderView();
			await screen.findByText('Spare');
			expect(api.fetchPromotionApplyPackageProjects).not.toHaveBeenCalled();

			await userEvent.click(await spareLinkButton());
			await waitFor(() => expect(showError).toHaveBeenCalledTimes(1));
			await waitFor(async () => expect(await spareLinkButton()).toBeEnabled());
			await userEvent.click(await spareLinkButton());

			await waitFor(() => expect(api.fetchPromotionApplyPackageProjects).toHaveBeenCalledTimes(2));
			expect(api.fetchPromotionApplyPackageProjects).toHaveBeenCalledWith(
				expect.anything(),
				spare.id,
			);
		});

		it('shows the Link button of the row as loading while it reads the repository', async () => {
			const read = Promise.withResolvers<ReturnType<typeof repositoryProject>>();
			api.fetchPromotionApplyPackageProjects.mockReturnValue(read.promise);
			renderView();
			await screen.findByText('Spare');

			await userEvent.click(await spareLinkButton());

			await waitFor(async () =>
				expect(await spareLinkButton()).toHaveAttribute('aria-busy', 'true'),
			);
			const ordersLink = screen.getByRole('button', { name: 'Add project to Orders production' });
			expect(ordersLink).toBeDisabled();
			expect(ordersLink).not.toHaveAttribute('aria-busy');
			read.reject(refused('Read failed'));
			await waitFor(async () => expect(await spareLinkButton()).not.toHaveAttribute('aria-busy'));
		});

		it('links the project of the repository at once when it exists here', async () => {
			api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(false));
			renderView();
			await screen.findByText('Spare');
			api.fetchPromotionEnvironments.mockResolvedValue([
				billing,
				shared,
				{ ...spare, projects: [{ id: returns.id, name: 'Returns EU' }] },
				orders,
			]);

			await userEvent.click(await spareLinkButton());

			expect(await within(spareRow()).findByText('Returns EU')).toBeInTheDocument();
			expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				spare.id,
				returns.id,
			);
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Project added',
				message: 'The next Apply of Returns EU uses Spare.',
				type: 'success',
			});
			expect(screen.queryByTestId('promotion-missing-projects-dialog')).not.toBeInTheDocument();
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'Actions for Spare' })).toHaveFocus(),
			);
		});

		it('creates the missing project in the dialog, then links it', async () => {
			api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(true));
			projectsApi.createPublicProject.mockResolvedValue(mock());
			renderView();
			await screen.findByText('Spare');

			await userEvent.click(await spareLinkButton());
			const dialog = await screen.findByTestId('promotion-missing-projects-dialog');
			api.fetchPromotionEnvironments.mockResolvedValue([billing, shared, spareLinked, orders]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Add 1 missing project' }));

			expect(await within(spareRow()).findByText('Returns')).toBeInTheDocument();
			expect(projectsApi.createPublicProject).toHaveBeenCalledWith(expect.anything(), returns);
			expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				spare.id,
				returns.id,
			);
		});

		it('creates and links nothing when the admin closes the dialog', async () => {
			api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(true));
			renderView();
			await screen.findByText('Spare');

			await userEvent.click(await spareLinkButton());
			await userEvent.click(await screen.findByTestId('promotion-missing-projects-cancel'));

			await waitFor(() =>
				expect(screen.queryByTestId('promotion-missing-projects-dialog')).not.toBeInTheDocument(),
			);
			expect(projectsApi.createPublicProject).not.toHaveBeenCalled();
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
			await waitFor(async () => expect(await spareLinkButton()).toHaveFocus());
		});

		it('keeps the created project when the link fails, and links it on the next click', async () => {
			api.fetchPromotionApplyPackageProjects
				.mockResolvedValueOnce(repositoryProject(true))
				.mockResolvedValueOnce(repositoryProject(false));
			projectsApi.createPublicProject.mockResolvedValue(mock());
			const locked = refused('Another promotion operation is running', 423);
			api.linkProjectToPromotionEnvironment.mockRejectedValueOnce(locked);
			renderView();
			await screen.findByText('Spare');

			await userEvent.click(await spareLinkButton());
			const dialog = await screen.findByTestId('promotion-missing-projects-dialog');
			await userEvent.click(within(dialog).getByRole('button', { name: 'Add 1 missing project' }));

			await waitFor(() => expect(showError).toHaveBeenCalledWith(locked, LINK_ERROR));
			expect(projectsApi.createPublicProject).toHaveBeenCalledTimes(1);
			await waitFor(async () => expect(await spareLinkButton()).toBeEnabled());

			api.fetchPromotionEnvironments.mockResolvedValue([billing, shared, spareLinked, orders]);
			await userEvent.click(await spareLinkButton());

			expect(await within(spareRow()).findByText('Returns')).toBeInTheDocument();
			expect(projectsApi.createPublicProject).toHaveBeenCalledTimes(1);
			expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledTimes(2);
		});

		const busy = refused('Another promotion operation is running', 423);
		it.each([
			{
				case: 'holds several projects',
				read: async () =>
					packageProjects(
						{ ...returns, missing: false },
						{ id: 'project-other', name: 'Other', missing: true },
					),
				error: expect.objectContaining({
					message:
						'This repository holds several projects. A project Apply environment needs a repository with one project.',
				}),
			},
			{
				case: 'holds no project',
				read: async () => packageProjects(),
				error: expect.objectContaining({
					message:
						'This repository holds no project yet. Promote the project from the source instance first.',
				}),
			},
			{
				case: 'is busy',
				read: async () => await Promise.reject(busy),
				error: busy,
			},
		])('shows the reason and links nothing when the repository $case', async ({ read, error }) => {
			api.fetchPromotionApplyPackageProjects.mockImplementation(read);
			renderView();
			await screen.findByText('Spare');

			await userEvent.click(await spareLinkButton());

			await waitFor(() => expect(showError).toHaveBeenCalledWith(error, LINK_ERROR));
			expect(screen.queryByTestId('promotion-missing-projects-dialog')).not.toBeInTheDocument();
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
			await waitFor(async () => expect(await spareLinkButton()).toHaveFocus());
		});

		it('shows the server text and keeps the row unlinked when the server refuses the link', async () => {
			api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(false));
			const conflict = refused('This project already has a apply promotion environment', 409);
			api.linkProjectToPromotionEnvironment.mockRejectedValue(conflict);
			renderView();
			await screen.findByText('Spare');
			api.fetchPromotionEnvironments.mockResolvedValue([billing, shared, spare, ordersLinked]);

			await userEvent.click(await spareLinkButton());

			await waitFor(() => expect(showError).toHaveBeenCalledWith(conflict, LINK_ERROR));
			expect(await within(ordersRow()).findByText('Orders')).toBeInTheDocument();
			expect(showMessage).not.toHaveBeenCalled();
			await waitFor(async () => expect(await spareLinkButton()).toBeEnabled());
			expect(within(spareRow()).queryByText('Returns')).not.toBeInTheDocument();
		});
	});
});
