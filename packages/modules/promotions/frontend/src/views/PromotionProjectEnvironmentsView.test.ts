import { capabilities, capabilityRegistry, type ProjectContext } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import type * as RestApiClient from '@n8n/rest-api-client';
import { ResponseError, type ProjectListItem } from '@n8n/rest-api-client';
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

const mockConfirm = vi.fn();
vi.mock('@n8n/design-system/legacy', async () => ({
	...(await vi.importActual<object>('@n8n/design-system/legacy')),
	useMessage: () => ({ confirm: mockConfirm }),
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

const PUSH_REJECTED =
	'The Git host rejected the push. To link a project, n8n commits directly to the base branch of the instance Promote environment. Check the branch protection and push rules of this branch on the Git host, and allow the provider credentials to push to it.';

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

const openLinkDialog = async () => {
	await userEvent.click(
		await screen.findByRole('button', { name: 'Link project to Orders production' }),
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
	await screen.findByRole('button', { name: 'Link project to Spare' });

describe('PromotionProjectEnvironmentsView', () => {
	beforeAll(() => {
		Element.prototype.scrollIntoView = vi.fn();
	});

	beforeEach(() => {
		vi.resetAllMocks();
		createTestingPinia();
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
			within(billingRow).queryByRole('button', { name: /Link project/ }),
		).not.toBeInTheDocument();
		expect(within(billingRow).getByTitle(billing.remote.remoteUrl)).toHaveTextContent(
			'acme/billing',
		);
		expect(screen.getByRole('row', { name: /Shared staging/ })).toHaveTextContent(
			'Finance, Marketing',
		);
		expect(
			within(screen.getByRole('row', { name: /Shared staging/ })).queryByRole('button', {
				name: /Link project/,
			}),
		).not.toBeInTheDocument();
		expect(
			within(spareRow()).getByRole('button', { name: 'Link project to Spare' }),
		).toHaveTextContent('Link project');
		expect(
			within(ordersRow()).getByRole('button', { name: 'Link project to Orders production' }),
		).toHaveTextContent('Link project');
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
		expect(
			screen.getByRole('button', { name: 'Link project to Orders production' }),
		).toBeDisabled();
		removal.resolve(undefined);
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Actions for Billing production' })).toBeEnabled(),
		);
	});

	describe('Link project', () => {
		it('opens the dialog with the impact text', async () => {
			renderView();

			await openLinkDialog();

			expect(await screen.findByRole('note')).toHaveTextContent(
				'If the instance Promote environment contains this project, n8n removes the project from it with a commit to its base branch.',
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

			const error = await screen.findByText('Select a team project to link.');
			expect(projectField()).toHaveAttribute('aria-invalid', 'true');
			expect(projectField()).toHaveAccessibleDescription('Select a team project to link.');
			expect(error).toBeVisible();
			await waitFor(() => expect(projectField()).toHaveFocus());
			await waitFor(() => expect(projectField()).toHaveAttribute('aria-expanded', 'false'));
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
		});

		it('links nothing when the admin selects a project and cancels', async () => {
			renderView();
			await openLinkDialog();
			await selectProject('Orders');

			await userEvent.click(screen.getByTestId('promotion-project-link-cancel'));

			await waitFor(() =>
				expect(screen.queryByTestId('promotion-project-link-dialog')).not.toBeInTheDocument(),
			);
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
			expect(
				within(ordersRow()).getByRole('button', { name: 'Link project to Orders production' }),
			).toBeInTheDocument();
		});

		it('shows the project in the row after the link', async () => {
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
					screen.getByRole('button', { name: 'Link project to Orders production' }),
				).toBeDisabled(),
			);
			expect(screen.getByRole('button', { name: 'Actions for Spare' })).toBeDisabled();
			reload.resolve([billing, shared, spare, ordersLinked]);
			expect(await within(ordersRow()).findByText('Orders')).toBeInTheDocument();
			expect(
				within(ordersRow()).queryByRole('button', { name: /Link project/ }),
			).not.toBeInTheDocument();
			expect(screen.queryByTestId('promotion-project-link-dialog')).not.toBeInTheDocument();
		});

		it('shows the server text and keeps the row unlinked when the server refuses the link', async () => {
			api.linkProjectToPromotionEnvironment.mockRejectedValue(
				new ResponseError(PUSH_REJECTED, { httpStatusCode: 400 }),
			);
			renderView();
			await openLinkDialog();
			await selectProject('Orders');

			await userEvent.click(screen.getByTestId('promotion-project-link-confirm'));

			expect(await screen.findByRole('alert')).toHaveTextContent(PUSH_REJECTED);
			// The open dialog hides the page from the accessibility tree.
			expect(
				screen.getByRole('button', { name: 'Link project to Orders production', hidden: true }),
			).toBeInTheDocument();

			// Another admin can link the project in the meantime.
			api.fetchPromotionEnvironments.mockResolvedValue([billing, shared, spare, ordersLinked]);
			await userEvent.click(screen.getByTestId('promotion-project-link-cancel'));

			expect(await within(ordersRow()).findByText('Orders')).toBeInTheDocument();
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'Add project environment' })).toHaveFocus(),
			);
		});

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
		])('disables the link when $case', async ({ setup, reason }) => {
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
			const ordersLink = screen.getByRole('button', { name: 'Link project to Orders production' });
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
				title: 'Linked Returns EU to Spare',
				type: 'success',
			});
			expect(screen.queryByTestId('promotion-missing-projects-dialog')).not.toBeInTheDocument();
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'Add project environment' })).toHaveFocus(),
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
