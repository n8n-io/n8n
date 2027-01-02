import type { PromotionRepository } from '@n8n/api-types';
import { createComponentRenderer, mockedStore } from '@n8n/frontend-test-utils';
import type { IUser } from '@n8n/rest-api-client';
import { useUsersStore } from '@n8n/stores/users.store';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { mock } from 'vitest-mock-extended';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';

import { usePromotionCheckout } from '../composables/usePromotionCheckout';
import {
	PROMOTIONS_ENVIRONMENT_ADD_VIEW,
	PROMOTIONS_ENVIRONMENT_EDIT_VIEW,
	PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW,
	PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
	PROMOTIONS_PROJECT_ENVIRONMENTS_VIEW,
	PROMOTIONS_SETTINGS_VIEW,
} from '../promotions.constants';
import type * as PromotionsSettings from '../promotions.api';
import type * as PromotionsApi from '../promotionsSettings.api';
import type { PromotionEnvironment } from '../promotionsSettings.api';
import PromotionEnvironmentView from './PromotionEnvironmentView.vue';

const api = vi.hoisted(() => ({
	fetchPromotionEnvironments: vi.fn<typeof PromotionsApi.fetchPromotionEnvironments>(),
	fetchPromotionEnvironment: vi.fn<typeof PromotionsApi.fetchPromotionEnvironment>(),
	createPromotionEnvironment: vi.fn<typeof PromotionsApi.createPromotionEnvironment>(),
	updatePromotionEnvironment: vi.fn<typeof PromotionsApi.updatePromotionEnvironment>(),
	connectPromotionCheckout: vi.fn<typeof PromotionsApi.connectPromotionCheckout>(),
	createPromotionProvider: vi.fn<typeof PromotionsApi.createPromotionProvider>(),
	fetchPromotionProvider: vi.fn<typeof PromotionsApi.fetchPromotionProvider>(),
	updatePromotionProvider: vi.fn<typeof PromotionsApi.updatePromotionProvider>(),
	deleteProviderIfUnused: vi.fn<typeof PromotionsApi.deleteProviderIfUnused>(),
	fetchPromotionRepositories: vi.fn<typeof PromotionsApi.fetchPromotionRepositories>(),
	fetchPromotionBranches: vi.fn<typeof PromotionsApi.fetchPromotionBranches>(),
}));

vi.mock('../promotionsSettings.api', () => api);

const getPromotionSettings = vi.hoisted(() =>
	vi.fn<typeof PromotionsSettings.getPromotionSettings>(),
);
vi.mock('../promotions.api', () => ({ getPromotionSettings }));

const mockShowMessage = vi.fn();
const mockConfirm = vi.fn();

vi.mock('@n8n/design-system/legacy', async () => ({
	...(await vi.importActual<object>('@n8n/design-system/legacy')),
	useMessage: () => ({ confirm: mockConfirm }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: vi.fn(), showMessage: mockShowMessage }),
}));

const timestamps = {
	createdAt: '2026-09-01T00:00:00.000Z',
	updatedAt: '2026-09-01T00:00:00.000Z',
};

const gitProvider = {
	id: 'provider-git',
	name: 'Company Git',
	type: 'git' as const,
	authType: 'ssh-key' as const,
	...timestamps,
};

const applyEnvironment = (overrides: Partial<PromotionEnvironment> = {}): PromotionEnvironment =>
	({
		id: 'environment-apply',
		name: 'Development',
		scope: 'instance',
		direction: 'apply',
		remote: { schemaVersion: 1, remoteUrl: 'git@git.example.com:team/workflows.git' },
		provider: gitProvider,
		settings: { schemaVersion: 1, branchName: 'main' },
		checkout: { hasCheckout: true, matchesEnvironment: true },
		...timestamps,
		...overrides,
	}) as PromotionEnvironment;

const repository: PromotionRepository = {
	id: '42',
	name: 'Workflows',
	fullPath: 'team/workflows',
	remoteUrl: 'https://gitlab.example.com/team/workflows.git',
	defaultBranch: 'develop',
};

const renderRouterView = createComponentRenderer(RouterView);

const renderAt = async (path: string) => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: PROMOTIONS_SETTINGS_VIEW, component: { render: () => null } },
			{
				path: '/add/:direction',
				name: PROMOTIONS_ENVIRONMENT_ADD_VIEW,
				component: PromotionEnvironmentView,
				props: true,
			},
			{
				path: '/edit/:environmentId',
				name: PROMOTIONS_ENVIRONMENT_EDIT_VIEW,
				component: PromotionEnvironmentView,
				props: true,
			},
			{
				path: '/project-environments',
				name: PROMOTIONS_PROJECT_ENVIRONMENTS_VIEW,
				component: { render: () => null },
			},
			{
				path: '/project-environments/add/:direction',
				name: PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW,
				component: PromotionEnvironmentView,
				props: (route) => ({ direction: route.params.direction, scope: 'projects' }),
			},
			{
				path: '/project-environments/edit/:environmentId',
				name: PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
				component: PromotionEnvironmentView,
				props: (route) => ({ environmentId: route.params.environmentId, scope: 'projects' }),
			},
		],
	});
	await router.push(path);
	renderRouterView({ global: { plugins: [router] } });
	return router;
};

const allowConnect = () => {
	mockedStore(useUsersStore).currentUser = mock<IUser>({
		globalScopes: ['promotions:manageEnvironments'],
	});
};

const fillInput = async (testId: string, value: string) => {
	const element = await screen.findByTestId(testId);
	const input = within(element).queryByRole('textbox') ?? element;
	await userEvent.clear(input);
	await userEvent.type(input, value);
};

const createGitProvider = async () => {
	api.createPromotionProvider.mockResolvedValue({
		provider: { ...gitProvider, id: 'provider-new', config: { schemaVersion: 1 } },
		publicKey: 'ssh-ed25519 NEW-KEY',
	});
	await userEvent.click(await screen.findByRole('button', { name: 'Generic Git' }));
	await fillInput('promotion-provider-name-input', 'Company Git');
	await userEvent.click(screen.getByTestId('promotion-provider-save-button'));
	await userEvent.click(await screen.findByTestId('promotion-provider-done-button'));
};

const createGitLabProvider = async () => {
	api.createPromotionProvider.mockResolvedValue({
		provider: {
			...gitProvider,
			id: 'provider-new',
			type: 'gitlab',
			authType: 'token',
			config: { schemaVersion: 1, baseUrl: 'https://gitlab.example.com' },
		},
		publicKey: null,
	});
	await userEvent.click(await screen.findByRole('button', { name: 'GitLab' }));
	await fillInput('promotion-provider-name-input', 'Company GitLab');
	await fillInput('promotion-provider-base-url-input', 'https://gitlab.example.com');
	await fillInput('promotion-provider-password-input', 'token');
	await userEvent.click(screen.getByTestId('promotion-provider-save-button'));
};

describe('PromotionEnvironmentView', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		createTestingPinia();
		usePromotionCheckout().connectErrors.clear();
		api.fetchPromotionEnvironments.mockResolvedValue([]);
		api.deleteProviderIfUnused.mockResolvedValue(undefined);
		getPromotionSettings.mockResolvedValue({
			reviewsEnabled: true,
			requireApproval: 'whenConfigured',
			projectEnvironments: false,
		});
	});

	it('reuses the provider of the other environment when the provider type matches', async () => {
		const gitlabProvider = { ...gitProvider, id: 'provider-gitlab', type: 'gitlab' as const };
		api.fetchPromotionEnvironments.mockResolvedValue([
			applyEnvironment({ provider: gitlabProvider }),
		]);
		api.fetchPromotionRepositories.mockResolvedValue({ data: [repository], nextCursor: null });
		api.fetchPromotionBranches.mockResolvedValue({ data: [], nextCursor: null });
		const save = createDeferredPromise<PromotionEnvironment>();
		api.createPromotionEnvironment.mockReturnValue(save.promise);
		const router = await renderAt('/add/promote');

		await userEvent.click(await screen.findByTestId('promotion-provider-type-gitlab'));
		await fillInput('promotion-environment-name-input', 'Production');
		const repositorySelect = screen.getByTestId('promotion-environment-repository-select');
		await userEvent.click(within(repositorySelect).getByRole('combobox'));
		await userEvent.click(await screen.findByText('team/workflows'));
		await userEvent.click(screen.getByTestId('promotion-environment-save'));

		await waitFor(() =>
			expect(api.createPromotionEnvironment).toHaveBeenCalledWith(expect.anything(), {
				name: 'Production',
				scope: 'instance',
				providerId: 'provider-gitlab',
				remote: { schemaVersion: 1, remoteUrl: repository.remoteUrl },
				direction: 'promote',
				settings: { schemaVersion: 1, baseBranchName: 'develop', createBranchOnPromotion: false },
			}),
		);
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
		expect(screen.getByTestId('promotion-environment-save')).toHaveAttribute('aria-busy', 'true');
		expect(within(repositorySelect).getByRole('combobox')).toBeDisabled();
		save.resolve(applyEnvironment());
		await waitFor(() => expect(router.currentRoute.value.name).toBe(PROMOTIONS_SETTINGS_VIEW));
	});

	it('deletes the provider it created when the user leaves without saving', async () => {
		const router = await renderAt('/add/apply');

		await createGitProvider();
		await userEvent.click(await screen.findByTestId('promotion-environment-cancel'));

		await waitFor(() => expect(router.currentRoute.value.name).toBe(PROMOTIONS_SETTINGS_VIEW));
		expect(api.deleteProviderIfUnused).toHaveBeenCalledWith(expect.anything(), 'provider-new');
	});

	it('keeps the environment and remembers the connect error for the overview when the first connect fails', async () => {
		allowConnect();
		api.fetchPromotionEnvironments.mockResolvedValue([applyEnvironment()]);
		api.createPromotionEnvironment.mockResolvedValue(
			applyEnvironment({
				id: 'environment-promote',
				checkout: { hasCheckout: false, matchesEnvironment: false },
			}),
		);
		api.connectPromotionCheckout.mockRejectedValue(new Error('Permission denied (publickey)'));
		const router = await renderAt('/add/promote');

		await userEvent.click(await screen.findByTestId('promotion-provider-type-git'));
		await fillInput('promotion-environment-name-input', 'Production');
		await userEvent.click(screen.getByTestId('promotion-environment-save'));

		await waitFor(() => expect(router.currentRoute.value.name).toBe(PROMOTIONS_SETTINGS_VIEW));
		expect(api.createPromotionEnvironment).toHaveBeenCalledTimes(1);
		expect(mockShowMessage).not.toHaveBeenCalled();
		expect(usePromotionCheckout().connectErrors.get('environment-promote')).toBe(
			'Permission denied (publickey)',
		);
	});

	it('saves the environment when the user presses Enter in a text field', async () => {
		api.fetchPromotionEnvironments.mockResolvedValue([applyEnvironment()]);
		api.createPromotionEnvironment.mockResolvedValue(applyEnvironment());
		await renderAt('/add/promote');

		await userEvent.click(await screen.findByTestId('promotion-provider-type-git'));
		await fillInput('promotion-environment-name-input', 'Production{Enter}');

		await waitFor(() => expect(api.createPromotionEnvironment).toHaveBeenCalledTimes(1));
	});

	it('keeps the branch when the user picks the same GitLab repository again', async () => {
		const gitlabProvider = { ...gitProvider, id: 'provider-gitlab', type: 'gitlab' as const };
		api.fetchPromotionEnvironment.mockResolvedValue(
			applyEnvironment({
				provider: gitlabProvider,
				remote: {
					schemaVersion: 1,
					remoteUrl: repository.remoteUrl,
					repositoryPath: repository.fullPath,
				},
				settings: { schemaVersion: 1, branchName: 'release' },
			}),
		);
		api.fetchPromotionRepositories.mockResolvedValue({ data: [repository], nextCursor: null });
		api.fetchPromotionBranches.mockResolvedValue({ data: [], nextCursor: null });
		api.updatePromotionEnvironment.mockResolvedValue(applyEnvironment());
		await renderAt('/edit/environment-apply');

		const repositorySelect = await screen.findByTestId('promotion-environment-repository-select');
		await userEvent.click(within(repositorySelect).getByRole('combobox'));
		await userEvent.click(await screen.findByRole('option', { name: 'team/workflows' }));
		await userEvent.click(screen.getByTestId('promotion-environment-save'));

		await waitFor(() =>
			expect(api.updatePromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				'environment-apply',
				expect.objectContaining({ settings: { schemaVersion: 1, branchName: 'release' } }),
			),
		);
		expect(mockConfirm).not.toHaveBeenCalled();
	});

	it.each([
		{
			direction: 'promote',
			asks: true,
			overrides: {
				direction: 'promote',
				settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: true },
			} satisfies Partial<PromotionEnvironment>,
		},
		{
			direction: 'apply',
			asks: false,
			overrides: { direction: 'apply' } satisfies Partial<PromotionEnvironment>,
		},
	])(
		'asks before it saves another GitLab repository only for a Promote environment: $direction',
		async ({ asks, overrides }) => {
			const gitlabProvider = { ...gitProvider, id: 'provider-gitlab', type: 'gitlab' as const };
			const other: PromotionRepository = {
				...repository,
				id: '43',
				fullPath: 'team/other',
				remoteUrl: 'https://gitlab.example.com/team/other.git',
			};
			api.fetchPromotionEnvironment.mockResolvedValue(
				applyEnvironment({
					...overrides,
					provider: gitlabProvider,
					remote: {
						schemaVersion: 1,
						remoteUrl: repository.remoteUrl,
						repositoryPath: repository.fullPath,
					},
				}),
			);
			api.fetchPromotionRepositories.mockResolvedValue({
				data: [repository, other],
				nextCursor: null,
			});
			api.fetchPromotionBranches.mockResolvedValue({ data: [], nextCursor: null });
			api.updatePromotionEnvironment.mockResolvedValue(applyEnvironment());
			mockConfirm.mockResolvedValueOnce('cancel').mockResolvedValueOnce('confirm');
			await renderAt('/edit/environment-apply');

			const repositorySelect = await screen.findByTestId('promotion-environment-repository-select');
			await userEvent.click(within(repositorySelect).getByRole('combobox'));
			await userEvent.click(await screen.findByRole('option', { name: 'team/other' }));
			await userEvent.click(screen.getByTestId('promotion-environment-save'));

			if (asks) {
				await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
				expect(mockConfirm).toHaveBeenCalledWith(
					expect.stringContaining('open promotion reviews of Development close'),
					'Change repository?',
					expect.objectContaining({ customClass: 'el-message-box--destructive' }),
				);
				expect(api.updatePromotionEnvironment).not.toHaveBeenCalled();

				await userEvent.click(screen.getByTestId('promotion-environment-save'));
			}

			await waitFor(() =>
				expect(api.updatePromotionEnvironment).toHaveBeenCalledWith(
					expect.anything(),
					'environment-apply',
					expect.objectContaining({
						remote: { schemaVersion: 1, remoteUrl: other.remoteUrl },
					}),
				),
			);
			if (!asks) expect(mockConfirm).not.toHaveBeenCalled();
		},
	);

	it('saves a changed branch and connects again', async () => {
		allowConnect();
		api.fetchPromotionEnvironment.mockResolvedValue(applyEnvironment());
		api.updatePromotionEnvironment.mockResolvedValue(
			applyEnvironment({ checkout: { hasCheckout: true, matchesEnvironment: false } }),
		);
		api.connectPromotionCheckout.mockResolvedValue({ hasCheckout: true } as Awaited<
			ReturnType<typeof PromotionsApi.connectPromotionCheckout>
		>);
		await renderAt('/edit/environment-apply');

		await fillInput('promotion-environment-branch-input', 'release');
		await userEvent.click(screen.getByTestId('promotion-environment-save'));

		await waitFor(() =>
			expect(api.connectPromotionCheckout).toHaveBeenCalledWith(
				expect.anything(),
				'environment-apply',
			),
		);
		expect(api.updatePromotionEnvironment).toHaveBeenCalledWith(
			expect.anything(),
			'environment-apply',
			{ name: 'Development', settings: { schemaVersion: 1, branchName: 'release' } },
		);
		expect(mockConfirm).not.toHaveBeenCalled();
	});

	// LIGO-1617
	it('shows the new provider name after the user renames the provider', async () => {
		const storedProvider = {
			...gitProvider,
			config: { schemaVersion: 1, publicKey: 'ssh-ed25519 STORED-KEY', keyType: 'ed25519' },
		} as PromotionsApi.PromotionProvider;
		api.fetchPromotionEnvironment.mockResolvedValue(applyEnvironment());
		api.fetchPromotionProvider.mockResolvedValue(storedProvider);
		api.updatePromotionProvider.mockResolvedValue({ ...storedProvider, name: 'Company Git EU' });
		await renderAt('/edit/environment-apply');

		const provider = await screen.findByTestId('promotion-environment-provider');
		expect(provider).toHaveTextContent('Company Git');
		await userEvent.click(screen.getByTestId('promotion-environment-edit-credentials'));
		await screen.findByDisplayValue('Company Git');
		const nameInput = screen.getByTestId('promotion-provider-name-input');
		await userEvent.clear(nameInput);
		await userEvent.type(nameInput, 'Company Git EU');
		await userEvent.click(screen.getByTestId('promotion-provider-save-button'));

		await waitFor(() => expect(provider).toHaveTextContent('Company Git EU'));
		expect(api.updatePromotionProvider).toHaveBeenCalledWith(expect.anything(), 'provider-git', {
			name: 'Company Git EU',
		});
	});

	it("shows the GitLab review setting on and locked while approval is always required, and saves the environment's own setting", async () => {
		getPromotionSettings.mockResolvedValue({
			reviewsEnabled: true,
			requireApproval: 'alwaysRequired',
			projectEnvironments: false,
		});
		api.fetchPromotionEnvironment.mockResolvedValue(
			applyEnvironment({
				direction: 'promote',
				provider: { ...gitProvider, id: 'provider-gitlab', type: 'gitlab' as const },
				remote: {
					schemaVersion: 1,
					remoteUrl: repository.remoteUrl,
					repositoryPath: repository.fullPath,
				},
				settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
			}),
		);
		api.fetchPromotionRepositories.mockResolvedValue({ data: [repository], nextCursor: null });
		api.fetchPromotionBranches.mockResolvedValue({ data: [], nextCursor: null });
		api.updatePromotionEnvironment.mockResolvedValue(applyEnvironment());
		await renderAt('/edit/environment-apply');

		const review = await screen.findByRole('checkbox', { name: /Require review before promoting/ });
		await waitFor(() => expect(review).toBeChecked());
		expect(review).toBeDisabled();
		expect(
			screen.getByText(/Require approval is set to Always required in Promotion reviews/),
		).toBeVisible();

		await fillInput('promotion-environment-name-input', 'Staging');
		await userEvent.click(screen.getByTestId('promotion-environment-save'));

		// The stored value, so the environment uses it again when the policy goes back.
		await waitFor(() =>
			expect(api.updatePromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				'environment-apply',
				expect.objectContaining({
					name: 'Staging',
					settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
				}),
			),
		);
	});

	it('hides the review setting for a Generic Git environment and keeps its stored value', async () => {
		getPromotionSettings.mockResolvedValue({
			reviewsEnabled: true,
			requireApproval: 'alwaysRequired',
			projectEnvironments: false,
		});
		api.fetchPromotionEnvironment.mockResolvedValue(
			applyEnvironment({
				direction: 'promote',
				settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: true },
			}),
		);
		api.updatePromotionEnvironment.mockResolvedValue(applyEnvironment());
		await renderAt('/edit/environment-apply');

		const saveButton = await screen.findByRole('button', { name: 'Save' });
		await waitFor(() => expect(getPromotionSettings).toHaveBeenCalled());
		expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

		await userEvent.click(saveButton);
		await waitFor(() =>
			expect(api.updatePromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				'environment-apply',
				expect.objectContaining({
					settings: expect.objectContaining({ createBranchOnPromotion: true }),
				}),
			),
		);
	});

	it('hides the review setting while promotion reviews are off', async () => {
		getPromotionSettings.mockResolvedValue({
			reviewsEnabled: false,
			requireApproval: 'alwaysRequired',
			projectEnvironments: false,
		});
		api.fetchPromotionEnvironment.mockResolvedValue(
			applyEnvironment({
				direction: 'promote',
				provider: { ...gitProvider, id: 'provider-gitlab', type: 'gitlab' as const },
				remote: {
					schemaVersion: 1,
					remoteUrl: repository.remoteUrl,
					repositoryPath: repository.fullPath,
				},
				settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: true },
			}),
		);
		api.fetchPromotionRepositories.mockResolvedValue({ data: [repository], nextCursor: null });
		api.fetchPromotionBranches.mockResolvedValue({ data: [], nextCursor: null });
		await renderAt('/edit/environment-apply');

		expect(await screen.findByRole('button', { name: 'Save' })).toBeVisible();
		await waitFor(() => expect(screen.queryByRole('checkbox')).not.toBeInTheDocument());
	});

	it("keeps the review setting editable when the instance setting can't be loaded", async () => {
		getPromotionSettings.mockRejectedValue(new Error('Network error'));
		api.fetchPromotionEnvironment.mockResolvedValue(
			applyEnvironment({
				direction: 'promote',
				provider: { ...gitProvider, id: 'provider-gitlab', type: 'gitlab' as const },
				remote: {
					schemaVersion: 1,
					remoteUrl: repository.remoteUrl,
					repositoryPath: repository.fullPath,
				},
				settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
			}),
		);
		api.fetchPromotionRepositories.mockResolvedValue({ data: [repository], nextCursor: null });
		api.fetchPromotionBranches.mockResolvedValue({ data: [], nextCursor: null });
		await renderAt('/edit/environment-apply');

		const review = await screen.findByRole('checkbox', { name: /Require review before promoting/ });
		await waitFor(() => expect(getPromotionSettings).toHaveBeenCalled());
		expect(review).toBeEnabled();
		expect(screen.queryByText(/Require approval is set to Always required/)).toBeNull();
	});

	describe('provider picker (LIGO-1663)', () => {
		it('offers the supported providers first, and lets the user choose only those', async () => {
			await renderAt('/add/apply');

			await screen.findByRole('button', { name: 'Generic Git' });
			const providers = within(screen.getByTestId('settings-row-group')).getAllByRole('button');
			expect(providers.map((button) => button.getAttribute('aria-label'))).toEqual([
				'Generic Git',
				'GitLab',
				'Bitbucket',
				'GitHub',
				'n8n',
			]);

			for (const upcoming of providers.slice(2)) {
				expect(upcoming).toHaveAttribute('aria-disabled', 'true');
				await userEvent.click(upcoming);
			}
			expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
			expect(screen.queryByTestId('promotion-environment-name-input')).not.toBeInTheDocument();

			await userEvent.click(screen.getByRole('button', { name: 'GitLab' }));
			expect(await screen.findByRole('dialog')).toBeVisible();
		});
	});

	describe('project environment', () => {
		const projectEnvironment = (overrides: Partial<PromotionEnvironment> = {}) =>
			applyEnvironment({ id: 'environment-project', scope: 'projects', ...overrides });

		it('adds a project environment with its own provider and returns to the project environments page', async () => {
			// The default Apply environment exists. A project environment of that direction can still be added.
			api.fetchPromotionEnvironments.mockResolvedValue([applyEnvironment()]);
			api.createPromotionEnvironment.mockResolvedValue(projectEnvironment());
			const remoteUrl = 'git@git.example.com:team/billing.git';
			const router = await renderAt('/project-environments/add/apply');

			await createGitProvider();
			const remoteUrlInput = await screen.findByTestId('promotion-environment-remote-url-input');
			expect(within(remoteUrlInput).getByRole('textbox')).toHaveValue('');
			await fillInput('promotion-environment-remote-url-input', remoteUrl);
			await fillInput('promotion-environment-name-input', 'Billing');
			await userEvent.click(screen.getByTestId('promotion-environment-save'));

			await waitFor(() =>
				expect(router.currentRoute.value.name).toBe(PROMOTIONS_PROJECT_ENVIRONMENTS_VIEW),
			);
			expect(api.createPromotionEnvironment).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					name: 'Billing',
					scope: 'projects',
					providerId: 'provider-new',
					remote: { schemaVersion: 1, remoteUrl },
					direction: 'apply',
				}),
			);
		});

		it('offers the repositories of the new GitLab token and the review option on a project Promote environment', async () => {
			const gitlabProvider = { ...gitProvider, id: 'provider-gitlab', type: 'gitlab' as const };
			api.fetchPromotionEnvironments.mockResolvedValue([
				applyEnvironment({ provider: gitlabProvider }),
			]);
			api.fetchPromotionRepositories.mockImplementation(async (_context, providerId) => ({
				data: providerId === 'provider-new' ? [repository] : [],
				nextCursor: null,
			}));
			api.fetchPromotionBranches.mockResolvedValue({ data: [], nextCursor: null });
			api.createPromotionEnvironment.mockResolvedValue(projectEnvironment());
			await renderAt('/project-environments/add/promote');

			await createGitLabProvider();
			await fillInput('promotion-environment-name-input', 'Billing');
			const repositorySelect = screen.getByTestId('promotion-environment-repository-select');
			await userEvent.click(within(repositorySelect).getByRole('combobox'));
			await userEvent.click(await screen.findByText('team/workflows'));
			await userEvent.click(
				screen.getByRole('checkbox', { name: /Require review before promoting/ }),
			);
			await userEvent.click(screen.getByTestId('promotion-environment-save'));

			await waitFor(() =>
				expect(api.createPromotionEnvironment).toHaveBeenCalledWith(expect.anything(), {
					name: 'Billing',
					scope: 'projects',
					providerId: 'provider-new',
					remote: { schemaVersion: 1, remoteUrl: repository.remoteUrl },
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'develop', createBranchOnPromotion: true },
				}),
			);
		});

		it.each([
			{ path: '/project-environments/add/apply', button: 'Cancel' },
			{
				path: '/project-environments/edit/environment-project',
				button: 'Back to Project environments',
			},
		])('returns to the project environments page: $button on $path', async ({ path, button }) => {
			api.fetchPromotionEnvironment.mockResolvedValue(projectEnvironment());
			api.updatePromotionEnvironment.mockResolvedValue(projectEnvironment());
			const router = await renderAt(path);

			await userEvent.click(await screen.findByRole('button', { name: button }));

			await waitFor(() =>
				expect(router.currentRoute.value.name).toBe(PROMOTIONS_PROJECT_ENVIRONMENTS_VIEW),
			);
		});

		it('leads to the Environments page when the default edit page gets a project environment', async () => {
			api.fetchPromotionEnvironment.mockResolvedValue(projectEnvironment());
			const router = await renderAt('/edit/environment-project');

			await waitFor(() => expect(router.currentRoute.value.name).toBe(PROMOTIONS_SETTINGS_VIEW));
		});

		it('leads to the project environments page when the project edit page gets an instance environment', async () => {
			api.fetchPromotionEnvironment.mockResolvedValue(applyEnvironment());
			const router = await renderAt('/project-environments/edit/environment-apply');

			await waitFor(() =>
				expect(router.currentRoute.value.name).toBe(PROMOTIONS_PROJECT_ENVIRONMENTS_VIEW),
			);
		});

		it('tells the admin when the connection test fails after a save', async () => {
			allowConnect();
			api.fetchPromotionEnvironment.mockResolvedValue(projectEnvironment());
			api.updatePromotionEnvironment.mockResolvedValue(
				projectEnvironment({ checkout: { hasCheckout: true, matchesEnvironment: false } }),
			);
			api.connectPromotionCheckout.mockRejectedValue(new Error('Permission denied (publickey)'));
			const router = await renderAt('/project-environments/edit/environment-project');

			await userEvent.click(await screen.findByTestId('promotion-environment-save'));

			await waitFor(() =>
				expect(router.currentRoute.value.name).toBe(PROMOTIONS_PROJECT_ENVIRONMENTS_VIEW),
			);
			expect(mockShowMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					title: "Couldn't connect to Development",
					type: 'error',
					message: 'The environment is saved. Permission denied (publickey)',
					duration: 0,
				}),
			);
		});
	});
});
