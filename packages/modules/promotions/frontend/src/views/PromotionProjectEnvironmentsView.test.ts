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
/** The default instance environment of the Promote direction. Apply has none here. */
const production = environment({
	id: 'environment-production',
	name: 'Production',
	scope: 'instance',
	direction: 'promote',
	projects: [],
});
const REMINDER = 'Linked any instances? Update their environments too.';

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
	const input = screen.getByRole('textbox', { name: 'Search by name or project' });
	await userEvent.clear(input);
	if (text) await userEvent.type(input, text);
};

const openMenu = async (name: string) => {
	await userEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
};

/** Answers the project environments with the given list, and the instance environments with Production. */
const serve = (list: PromotionEnvironmentSummary[] | Promise<PromotionEnvironmentSummary[]>) =>
	api.fetchPromotionEnvironments.mockImplementation(async (_, filter) =>
		filter?.scope === 'instance' ? [production] : await list,
	);

const picker = (name: string) => screen.getByRole('button', { name: `Project of ${name}` });

const openPicker = async (name: string) => {
	await userEvent.click(await screen.findByRole('button', { name: `Project of ${name}` }));
	return await screen.findAllByRole('menuitem');
};

const pick = async (name: string, project: string) => {
	await openPicker(name);
	await userEvent.click(await screen.findByRole('menuitem', { name: project }));
};

const changeDialog = async () => await screen.findByTestId('promotion-project-change-dialog');

const labels = (items: HTMLElement[]) => items.map((item) => item.textContent?.trim());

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
		createTestingPinia();
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings = {
			...settingsStore.settings,
			inbox: { enabled: true, availableTypes: [], failedTypes: [] },
		};
		serve(environments);
		api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(false));
		projectsApi.searchProjects.mockResolvedValue({ count: 4, data: teamProjects });
		capabilityRegistry.provide(capabilities.projectContext, mock<ProjectContext>());
	});

	afterEach(() => {
		capabilityRegistry.clear();
	});

	it('shows one row for each project environment with its project in a picker', async () => {
		renderView();

		const billingRow = await screen.findByRole('row', { name: /Billing production/ });
		expect(within(billingRow).getByTitle(billing.remote.remoteUrl)).toHaveTextContent(
			'acme/billing',
		);
		expect(picker('Billing production')).toHaveTextContent('Billing');
		expect(picker('Orders production')).toHaveTextContent('No project selected');
		// A project has one environment for each direction, so the picker shows one project.
		expect(picker('Shared staging')).toHaveTextContent('Finance');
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
		serve([]);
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

	it('offers Edit environment and Remove environment in the row menu, and opens the edit page', async () => {
		renderView();

		await openMenu('Shared staging');
		const menuItems = await screen.findAllByRole('menuitem');
		expect(labels(menuItems)).toEqual(['Edit environment', 'Remove environment']);
		await userEvent.click(screen.getByTestId('action-edit'));

		expect(push).toHaveBeenCalledWith({
			name: PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
			params: { environmentId: 'environment-shared' },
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
			serve([billing, shared]);
			await userEvent.click(within(dialog).getByRole('button', { name: action }));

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
		serve(reload.promise);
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
			serve([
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
		serve([billing, shared, orders]);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Remove environment' }));

		await waitFor(() => expect(screen.queryByText('Spare')).not.toBeInTheDocument());
		expect(screen.queryByTestId('promotion-environment-remove-dialog')).not.toBeInTheDocument();
		expect(api.deleteProviderIfUnused).toHaveBeenCalledWith(expect.anything(), 'provider-git');
		expect(showMessage).toHaveBeenCalledWith({ title: 'Environment removed', type: 'success' });
	});

	it('says in the toast which projects use the default environment again after the removal', async () => {
		renderView();

		const dialog = await openRemoveDialog('Shared staging');
		serve([billing, spare, orders]);
		await userEvent.click(within(dialog).getByRole('button', { name: 'Remove environment' }));

		await waitFor(() =>
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Environment removed',
				message: 'The next Promote of Finance, Marketing uses the default environment again.',
				type: 'success',
			}),
		);
	});

	describe('Project picker', () => {
		it('disables the projects that another environment of the same direction uses, and says which one', async () => {
			renderView();

			const items = await openPicker('Orders production');

			expect(labels(items)).toEqual([
				'No project selected',
				'Orders',
				'Finance',
				'Billing',
				'Marketing',
			]);
			const disabled = items.filter((item) => item.hasAttribute('data-disabled'));
			// Billing has an Apply environment, which does not take its Promote place.
			expect(labels(disabled)).toEqual(['Finance', 'Marketing']);
			await userEvent.hover(disabled[0]);
			await waitFor(async () =>
				expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(
					'Finance already promotes to Shared staging.',
				),
			);
			expect(projectsApi.searchProjects).toHaveBeenCalledWith(expect.anything(), {
				type: 'team',
				take: 20,
				skip: 0,
			});
		});

		it('keeps the current project selectable when the admin searches the picker of its own environment', async () => {
			renderView();
			await openPicker('Shared staging');
			projectsApi.searchProjects.mockResolvedValue({
				count: 1,
				data: [teamProject('project-finance', 'Finance')],
			});

			await userEvent.type(screen.getByPlaceholderText('Search projects'), 'Fin');

			await waitFor(() => expect(labels(screen.getAllByRole('menuitem'))).toEqual(['Finance']));
			expect(screen.getByRole('menuitem', { name: 'Finance' })).not.toHaveAttribute(
				'data-disabled',
			);
			expect(projectsApi.searchProjects).toHaveBeenLastCalledWith(expect.anything(), {
				type: 'team',
				search: 'Fin',
				take: 20,
				skip: 0,
			});
		});

		it('adds the picked project after the admin confirms, then shows it in the row with a toast', async () => {
			renderView();
			await pick('Orders production', 'Orders');
			const dialog = await changeDialog();

			expect(within(dialog).getByRole('heading')).toHaveTextContent(
				'Use Orders production for Orders?',
			);
			expect(dialog).toHaveTextContent(
				"Orders will promote to Orders production. This will remove Orders's files from the Production repository.",
			);
			const reload = Promise.withResolvers<PromotionEnvironmentSummary[]>();
			serve(reload.promise);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

			expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				'environment-orders',
				'project-orders',
			);
			expect(api.unlinkProjectFromPromotionEnvironment).not.toHaveBeenCalled();
			await waitFor(() => expect(picker('Spare')).toBeDisabled());
			reload.resolve([billing, shared, spare, ordersLinked]);
			await waitFor(() => expect(picker('Orders production')).toHaveTextContent('Orders'));
			// The toast waits for the whole reload, which also reads the instance environments.
			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith({
					title: 'Environment Orders production updated',
					message: `Orders now promotes to Orders production. ${REMINDER}`,
					type: 'success',
				}),
			);
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'Actions for Orders production' })).toHaveFocus(),
			);
		});

		it('changes nothing when the admin cancels', async () => {
			renderView();
			await pick('Orders production', 'Billing');

			await userEvent.click(within(await changeDialog()).getByRole('button', { name: 'Cancel' }));

			await waitFor(() =>
				expect(screen.queryByTestId('promotion-project-change-dialog')).not.toBeInTheDocument(),
			);
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
			expect(picker('Orders production')).toHaveTextContent('No project selected');
			expect(showMessage).not.toHaveBeenCalled();
		});

		it('removes the project after the admin picks No project selected and confirms Stop using', async () => {
			renderView();
			await pick('Billing production', 'No project selected');
			const dialog = await changeDialog();

			expect(within(dialog).getByRole('heading')).toHaveTextContent(
				'Stop using Billing production for Billing?',
			);
			// Apply has no default instance environment here.
			expect(dialog).toHaveTextContent(
				"Once confirmed, Billing can't be applied until it has another environment. The previously connected repository stays as is.",
			);
			serve([{ ...billing, projects: [] }, shared, spare, orders]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Stop using' }));

			expect(api.unlinkProjectFromPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				'environment-billing',
				'project-billing',
			);
			await waitFor(() =>
				expect(picker('Billing production')).toHaveTextContent('No project selected'),
			);
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Environment Billing production updated',
				message: `Billing removed from Billing production. ${REMINDER}`,
				type: 'success',
			});
		});

		it('names the default instance environment for the old project when the admin picks another one', async () => {
			serve([billing, shared, spare, ordersLinked]);
			renderView();
			await pick('Orders production', 'Billing');
			const dialog = await changeDialog();

			expect(within(dialog).getByRole('heading')).toHaveTextContent(
				'Use Orders production for Billing?',
			);
			expect(dialog).toHaveTextContent(
				'Once confirmed, Orders promotes to Production, the default instance environment. The previously connected repository stays as is. Billing will promote to Orders production.',
			);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith({
					title: 'Environment Orders production updated',
					message: `Billing now promotes to Orders production. ${REMINDER}`,
					type: 'success',
				}),
			);
			expect(api.unlinkProjectFromPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				'environment-orders',
				'project-orders',
			);
			expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				'environment-orders',
				'project-billing',
			);
		});

		it('keeps the dialog open with the server text when the server refuses, and reloads the table on Cancel', async () => {
			api.unlinkProjectFromPromotionEnvironment.mockRejectedValue(OPEN_REVIEWS);
			renderView();
			await pick('Shared staging', 'No project selected');
			const dialog = await changeDialog();

			await userEvent.click(within(dialog).getByRole('button', { name: 'Stop using' }));

			expect(await within(dialog).findByRole('alert')).toHaveTextContent(OPEN_REVIEWS.message);
			expect(picker('Shared staging')).toHaveTextContent('Finance');
			serve([billing, { ...shared, projects: [] }, spare, orders]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

			await waitFor(() =>
				expect(picker('Shared staging')).toHaveTextContent('No project selected'),
			);
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'Actions for Shared staging' })).toHaveFocus(),
			);
			expect(showMessage).not.toHaveBeenCalled();
		});
	});

	describe('Project picker on an Apply row', () => {
		const tooltip = async () => await screen.findByTestId('tooltip-content');

		it('reads the repository of each Apply environment without a project when the page loads, and offers its project', async () => {
			renderView();

			const items = await openPicker('Spare');

			expect(labels(items)).toEqual(['No project selected', 'Returns']);
			expect(api.fetchPromotionApplyPackageProjects).toHaveBeenCalledTimes(1);
			expect(api.fetchPromotionApplyPackageProjects).toHaveBeenCalledWith(
				expect.anything(),
				spare.id,
			);
			expect(projectsApi.searchProjects).not.toHaveBeenCalled();
		});

		it.each([
			{
				case: 'holds several projects',
				read: packageProjects(
					{ ...returns, missing: false },
					{ id: 'project-other', name: 'Other', missing: true },
				),
				reason:
					'This repository holds several projects. A project Apply environment needs a repository with one project.',
			},
			{
				case: 'holds no project',
				read: packageProjects(),
				reason:
					'This repository holds no project yet. Promote the project from the source instance first.',
			},
		])('locks the picker with the reason when the repository $case', async ({ read, reason }) => {
			api.fetchPromotionApplyPackageProjects.mockResolvedValue(read);
			renderView();
			await screen.findByText('Spare');

			await waitFor(() => expect(picker('Spare')).toBeDisabled());
			await userEvent.hover(picker('Spare').closest('span')!);

			await waitFor(async () => expect(await tooltip()).toHaveTextContent(reason));
		});

		it('adds the project of the repository after the admin confirms, when it exists here', async () => {
			renderView();
			await pick('Spare', 'Returns');
			const dialog = await changeDialog();

			expect(within(dialog).getByRole('heading')).toHaveTextContent('Use Spare for Returns?');
			expect(dialog).toHaveTextContent('Returns will apply from Spare.');
			expect(dialog).not.toHaveTextContent('files');
			serve([billing, shared, spareLinked, orders]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));

			await waitFor(() => expect(picker('Spare')).toHaveTextContent('Returns'));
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

		it('creates the missing project in the missing projects dialog, then adds it', async () => {
			api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(true));
			projectsApi.createPublicProject.mockResolvedValue(mock());
			renderView();
			await pick('Spare', 'Returns');

			const dialog = await screen.findByTestId('promotion-missing-projects-dialog');
			expect(screen.queryByTestId('promotion-project-change-dialog')).not.toBeInTheDocument();
			serve([billing, shared, spareLinked, orders]);
			await userEvent.click(within(dialog).getByRole('button', { name: 'Add 1 missing project' }));

			expect(await within(spareRow()).findByText('Returns')).toBeInTheDocument();
			expect(projectsApi.createPublicProject).toHaveBeenCalledWith(expect.anything(), returns);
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

		it('creates and adds nothing when the admin closes the missing projects dialog', async () => {
			api.fetchPromotionApplyPackageProjects.mockResolvedValue(repositoryProject(true));
			renderView();
			await pick('Spare', 'Returns');

			await userEvent.click(await screen.findByTestId('promotion-missing-projects-cancel'));

			await waitFor(() =>
				expect(screen.queryByTestId('promotion-missing-projects-dialog')).not.toBeInTheDocument(),
			);
			expect(projectsApi.createPublicProject).not.toHaveBeenCalled();
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
			expect(picker('Spare')).toHaveTextContent('No project selected');
		});

		it('keeps the created project when the add fails, names the project in the error, and adds it on the next try', async () => {
			api.fetchPromotionApplyPackageProjects
				.mockResolvedValueOnce(repositoryProject(true))
				.mockResolvedValue(repositoryProject(false));
			projectsApi.createPublicProject.mockResolvedValue(mock());
			const locked = new ResponseError('Another promotion operation is running', {
				httpStatusCode: 423,
			});
			api.linkProjectToPromotionEnvironment.mockRejectedValueOnce(locked);
			renderView();
			await pick('Spare', 'Returns');
			const dialog = await screen.findByTestId('promotion-missing-projects-dialog');

			await userEvent.click(within(dialog).getByRole('button', { name: 'Add 1 missing project' }));

			await waitFor(() => expect(showError).toHaveBeenCalledWith(locked, "Couldn't add Returns"));
			expect(projectsApi.createPublicProject).toHaveBeenCalledTimes(1);
			await waitFor(() => expect(picker('Spare')).toBeEnabled());

			serve([billing, shared, spareLinked, orders]);
			await pick('Spare', 'Returns');
			await userEvent.click(within(await changeDialog()).getByRole('button', { name: 'Confirm' }));

			await waitFor(() => expect(picker('Spare')).toHaveTextContent('Returns'));
			expect(projectsApi.createPublicProject).toHaveBeenCalledTimes(1);
			expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledTimes(2);
		});
	});
});
