import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PromotionRepository } from '@n8n/api-types';
import { createComponentRenderer, mockedStore } from '@n8n/frontend-test-utils';
import type { IUser } from '@n8n/rest-api-client';
import { useUsersStore } from '@n8n/stores/users.store';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { preprocessCSS, resolveConfig, type ResolvedConfig } from 'vite';
import { mock } from 'vitest-mock-extended';
import { nextTick } from 'vue';
import { compileStyleAsync, parse } from 'vue/compiler-sfc';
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
		api.createPromotionEnvironment.mockResolvedValue(applyEnvironment());
		await renderAt('/add/promote');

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
		it('lists supported providers followed by upcoming providers in order and opens the dialog for supported ones', async () => {
			await renderAt('/add/apply');

			const genericGit = await screen.findByRole('button', { name: 'Generic Git' });
			const gitlab = screen.getByRole('button', { name: 'GitLab' });
			const providerGroup = screen.getByTestId('settings-row-group');
			const providerNames = within(providerGroup)
				.getAllByRole('button')
				.map((button) => button.getAttribute('aria-label'));
			expect(providerNames).toEqual(['Generic Git', 'GitLab', 'Bitbucket', 'GitHub', 'n8n']);

			expect(genericGit).toBeVisible();
			expect(genericGit).not.toHaveAttribute('aria-disabled');
			expect(genericGit.querySelector('svg[data-icon="git-branch"]')).toBeTruthy();
			expect(genericGit.querySelector('svg[data-icon="chevron-right"]')).toBeTruthy();
			expect(gitlab).toBeVisible();
			expect(gitlab).not.toHaveAttribute('aria-disabled');
			expect(gitlab.querySelector('svg[data-icon="gitlab"]')).toBeTruthy();
			expect(gitlab.querySelector('svg[data-icon="chevron-right"]')).toBeTruthy();

			await userEvent.click(gitlab);
			expect(await screen.findByRole('dialog')).toBeVisible();
		});

		it.each([
			{
				provider: 'Bitbucket',
				icon: 'git-branch',
				description: 'Connect a Bitbucket repository.',
			},
			{
				provider: 'GitHub',
				icon: 'git-branch',
				description: 'Connect a GitHub repository.',
			},
			{
				provider: 'n8n',
				icon: 'n8n',
				description: 'Connect to another n8n instance directly.',
			},
		])(
			'shows upcoming provider $provider as a disabled option that cannot be selected',
			async ({ provider, icon, description }) => {
				await renderAt('/add/apply');

				await screen.findByRole('button', { name: 'Generic Git' });

				const option = screen.getByRole('button', { name: provider });
				expect(option).toBeVisible();
				expect(option).toHaveAttribute('aria-disabled', 'true');
				expect(option).not.toHaveAttribute('tabindex');
				expect(within(option).getByText(description)).toBeVisible();
				expect(within(option).getByText('Coming soon')).toBeVisible();
				expect(option.querySelector(`svg[data-icon="${icon}"]`)).toBeTruthy();
				expect(option.querySelector('svg[data-icon="chevron-right"]')).toBeNull();

				await userEvent.click(option);
				expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
				expect(screen.queryByTestId('promotion-environment-name-input')).not.toBeInTheDocument();
				expect(screen.getByRole('button', { name: 'Generic Git' })).toBeVisible();
			},
		);

		it.each(['/add/promote', '/project-environments/add/apply'])(
			'shows upcoming disabled providers on %s',
			async (path) => {
				await renderAt(path);

				await screen.findByRole('button', { name: 'Generic Git' });

				for (const provider of ['Bitbucket', 'GitHub', 'n8n']) {
					expect(screen.getByRole('button', { name: provider })).toHaveAttribute(
						'aria-disabled',
						'true',
					);
				}
			},
		);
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

		it('does not offer the review setting on a Generic Git project Promote environment', async () => {
			api.fetchPromotionEnvironments.mockResolvedValue([applyEnvironment()]);
			api.createPromotionEnvironment.mockResolvedValue(projectEnvironment());
			await renderAt('/project-environments/add/promote');

			await createGitProvider();
			await fillInput(
				'promotion-environment-remote-url-input',
				'git@git.example.com:team/billing.git',
			);
			await fillInput('promotion-environment-name-input', 'Billing');
			const addButton = await screen.findByRole('button', { name: 'Add environment' });
			expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
			await userEvent.click(addButton);

			await waitFor(() =>
				expect(api.createPromotionEnvironment).toHaveBeenCalledWith(
					expect.anything(),
					expect.objectContaining({
						scope: 'projects',
						direction: 'promote',
						settings: expect.objectContaining({ createBranchOnPromotion: false }),
					}),
				),
			);
		});

		it.each([
			{ path: '/project-environments/add/apply', button: 'Cancel' },
			{ path: '/project-environments/add/apply', button: 'Back to Project environments' },
			{ path: '/project-environments/edit/environment-project', button: 'Save' },
			{ path: '/project-environments/edit/environment-project', button: 'Cancel' },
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

	// LIGO-1656: When "Add environment" enters its loading state, the form disables the
	// GitLab selects. Element Plus `resetInputHeight()` then writes an inline `height: 38px`
	// onto `.el-input__inner`, overriding `.el-select--large .el-input__inner { height: 42px }`
	// (clamped to `min-height: 40px`) and shifting the form below up by 2px.
	describe('loading state layout stability (LIGO-1656)', () => {
		const currentDir = dirname(fileURLToPath(import.meta.url));
		const designSystemDir = dirname(
			createRequire(import.meta.url).resolve('@n8n/design-system/package.json'),
		);

		const mountedStyles: HTMLStyleElement[] = [];

		async function compileSfcStyles(sfcPath: string, viteConfig: ResolvedConfig): Promise<string> {
			const source = readFileSync(sfcPath, 'utf8');
			const { descriptor } = parse(source, { filename: sfcPath });
			const chunks: string[] = [];

			for (const style of descriptor.styles) {
				let css = style.content;
				if (style.lang === 'scss' || style.lang === 'sass') {
					const preprocessed = await preprocessCSS(css, `${sfcPath}.${style.lang}`, viteConfig);
					css = preprocessed.code;
				}

				const compiled = await compileStyleAsync({
					source: css,
					filename: sfcPath,
					id: 'data-v-test',
					scoped: Boolean(style.scoped),
					modules: Boolean(style.module),
					modulesOptions: {
						generateScopedName: '[local]',
					},
				});

				if (compiled.errors.length > 0) {
					throw new Error(`Failed to compile styles for ${sfcPath}: ${compiled.errors.join('\n')}`);
				}

				chunks.push(compiled.code);
			}

			return chunks.join('\n');
		}

		function resolveCssLengthPx(element: HTMLElement, rawValue: string, depth = 0): number | null {
			const value = rawValue.trim();
			if (!value || value === 'auto' || value === 'none' || depth > 5) return null;

			const varMatch = /^var\(\s*(--[^,\s)]+)\s*(?:,\s*(.+))?\)$/.exec(value);
			if (varMatch) {
				const [, varName, fallback] = varMatch;
				const resolved = getComputedStyle(element).getPropertyValue(varName).trim();
				return resolveCssLengthPx(element, resolved || fallback || '', depth + 1);
			}

			if (value.endsWith('px')) {
				const px = Number.parseFloat(value);
				return Number.isNaN(px) ? null : px;
			}

			if (value.endsWith('rem')) {
				const rem = Number.parseFloat(value);
				return Number.isNaN(rem) ? null : rem * 16;
			}

			return null;
		}

		function getEffectiveCssHeight(element: HTMLElement): string {
			const style = getComputedStyle(element);
			const heightPx = resolveCssLengthPx(element, style.height);
			const minHeightPx = resolveCssLengthPx(element, style.minHeight);
			const maxHeightPx = resolveCssLengthPx(element, style.maxHeight);

			if (heightPx !== null || minHeightPx !== null) {
				let effective = Math.max(heightPx ?? 0, minHeightPx ?? 0);
				if (maxHeightPx !== null) {
					effective = Math.min(effective, maxHeightPx);
				}
				return `${effective}px`;
			}

			return style.height && style.minHeight
				? `${style.height} (min: ${style.minHeight})`
				: style.height || style.minHeight || 'auto';
		}

		beforeAll(async () => {
			const viteConfig = await resolveConfig(
				{
					configFile: false,
					root: designSystemDir,
					logLevel: 'silent',
					resolve: {
						alias: [{ find: '@n8n/design-system', replacement: resolve(designSystemDir, 'src') }],
					},
				},
				'serve',
			);

			const themeFile = resolve(designSystemDir, 'src/css/index.scss');
			const themeCss = (await preprocessCSS(readFileSync(themeFile, 'utf8'), themeFile, viteConfig))
				.code;
			const sfcCss = await Promise.all([
				compileSfcStyles(resolve(designSystemDir, 'src/components/N8nInput/Input.vue'), viteConfig),
				compileSfcStyles(
					resolve(designSystemDir, 'src/components/N8nSelect/Select.vue'),
					viteConfig,
				),
				compileSfcStyles(
					resolve(designSystemDir, 'src/v2/components/Combobox/Combobox.vue'),
					viteConfig,
				),
				compileSfcStyles(
					resolve(currentDir, '../components/PromotionGitHostSelect.vue'),
					viteConfig,
				),
				compileSfcStyles(resolve(currentDir, './PromotionEnvironmentView.vue'), viteConfig),
			]);

			for (const css of [themeCss, ...sfcCss]) {
				const style = document.createElement('style');
				style.textContent = css;
				document.head.append(style);
				mountedStyles.push(style);
			}
		}, 60_000);

		afterAll(() => {
			for (const style of mountedStyles.splice(0)) {
				style.remove();
			}
		});

		let spies: Array<{ mockRestore: () => void }> = [];

		beforeEach(() => {
			// jsdom leaves offsetParent as null on every element, which causes Element Plus
			// resetInputHeight() to bail out early. Report connected controls as laid out.
			const offsetParentSpy = vi
				.spyOn(HTMLElement.prototype, 'offsetParent', 'get')
				.mockImplementation(function (this: HTMLElement) {
					return this.isConnected ? document.body : null;
				});

			// jsdom does not inherit CSS custom properties across ancestors in getComputedStyle.
			// Walk ancestors for `--*` lookups so Element Plus resetInputHeight() and token
			// heights match browser inheritance.
			const originalGetComputedStyle = window.getComputedStyle.bind(window);
			const getComputedStyleSpy = vi
				.spyOn(window, 'getComputedStyle')
				.mockImplementation((element, pseudoElt) => {
					const style = originalGetComputedStyle(element, pseudoElt);
					return new Proxy(style, {
						get(target, prop) {
							if (prop === 'getPropertyValue') {
								return (name: string) => {
									const direct = target.getPropertyValue(name);
									if (direct || !name.startsWith('--')) return direct;
									let ancestor = element.parentElement;
									while (ancestor) {
										const inherited = originalGetComputedStyle(ancestor).getPropertyValue(name);
										if (inherited) return inherited;
										ancestor = ancestor.parentElement;
									}
									return '';
								};
							}
							const value: unknown = Reflect.get(target, prop, target);
							return typeof value === 'function' ? value.bind(target) : value;
						},
					});
				});

			spies = [offsetParentSpy, getComputedStyleSpy];
		});

		afterEach(() => {
			for (const spy of spies.splice(0)) {
				spy.mockRestore();
			}
		});

		it('keeps Generic Git form field heights stable when "Add environment" enters its loading state', async () => {
			let resolveSave!: (env: PromotionEnvironment) => void;
			api.fetchPromotionEnvironments.mockResolvedValue([applyEnvironment()]);
			api.createPromotionEnvironment.mockReturnValue(
				new Promise<PromotionEnvironment>((resolve) => {
					resolveSave = resolve;
				}),
			);
			const router = await renderAt('/add/promote');

			await userEvent.click(await screen.findByTestId('promotion-provider-type-git'));
			await fillInput('promotion-environment-name-input', 'Production');

			const nameInput = within(screen.getByTestId('promotion-environment-name-input')).getByRole(
				'textbox',
			);
			const remoteUrlInput = within(
				screen.getByTestId('promotion-environment-remote-url-input'),
			).getByRole('textbox');
			const branchInput = within(
				screen.getByTestId('promotion-environment-branch-input'),
			).getByRole('textbox');
			const saveButton = screen.getByTestId('promotion-environment-save');

			const before = {
				name: getEffectiveCssHeight(nameInput),
				remoteUrl: getEffectiveCssHeight(remoteUrlInput),
				branch: getEffectiveCssHeight(branchInput),
			};

			try {
				await userEvent.click(saveButton);
				await waitFor(() => expect(saveButton).toHaveAttribute('aria-busy', 'true'));
				await nextTick();
				await nextTick();

				expect({
					name: getEffectiveCssHeight(nameInput),
					remoteUrl: getEffectiveCssHeight(remoteUrlInput),
					branch: getEffectiveCssHeight(branchInput),
				}).toEqual(before);
			} finally {
				resolveSave(applyEnvironment());
			}

			await waitFor(() => expect(router.currentRoute.value.name).toBe(PROMOTIONS_SETTINGS_VIEW));
		});

		it.each([
			{
				label: 'Add environment',
				path: '/add/promote',
				pickProvider: async () =>
					await userEvent.click(await screen.findByRole('button', { name: 'GitLab' })),
				expectedRoute: PROMOTIONS_SETTINGS_VIEW,
			},
			{
				label: 'Add project environment',
				path: '/project-environments/add/promote',
				pickProvider: createGitLabProvider,
				expectedRoute: PROMOTIONS_PROJECT_ENVIRONMENTS_VIEW,
			},
		])(
			'keeps GitLab form field heights stable when "$label" enters its loading state',
			async ({ path, pickProvider, expectedRoute }) => {
				const gitlabProvider = { ...gitProvider, id: 'provider-gitlab', type: 'gitlab' as const };
				let resolveSave!: (env: PromotionEnvironment) => void;
				api.fetchPromotionEnvironments.mockResolvedValue([
					applyEnvironment({ provider: gitlabProvider }),
				]);
				api.fetchPromotionRepositories.mockResolvedValue({ data: [repository], nextCursor: null });
				api.fetchPromotionBranches.mockResolvedValue({
					data: [{ name: 'develop', isDefault: true }],
					nextCursor: null,
				});
				api.createPromotionEnvironment.mockReturnValue(
					new Promise<PromotionEnvironment>((resolve) => {
						resolveSave = resolve;
					}),
				);
				const router = await renderAt(path);

				await pickProvider();
				await fillInput('promotion-environment-name-input', 'Production');

				const branchSelect = screen.getByTestId('promotion-environment-branch-select');
				const branchCombobox = within(branchSelect).getByRole('combobox');
				const branchHeightBeforeRepoSelection = getEffectiveCssHeight(branchCombobox);

				const repositorySelect = screen.getByTestId('promotion-environment-repository-select');
				const repositoryCombobox = within(repositorySelect).getByRole('combobox');
				await userEvent.click(repositoryCombobox);
				await userEvent.click(await screen.findByText('team/workflows'));

				await waitFor(() => expect(branchCombobox).toBeEnabled());
				await nextTick();
				await nextTick();
				expect(getEffectiveCssHeight(branchCombobox)).toBe(branchHeightBeforeRepoSelection);

				const nameInput = within(screen.getByTestId('promotion-environment-name-input')).getByRole(
					'textbox',
				);
				const saveButton = screen.getByTestId('promotion-environment-save');

				const before = {
					name: getEffectiveCssHeight(nameInput),
					repository: getEffectiveCssHeight(repositoryCombobox),
					branch: getEffectiveCssHeight(branchCombobox),
				};

				try {
					await userEvent.click(saveButton);
					await waitFor(() => expect(saveButton).toHaveAttribute('aria-busy', 'true'));
					await nextTick();
					await nextTick();

					expect({
						name: getEffectiveCssHeight(nameInput),
						repository: getEffectiveCssHeight(repositoryCombobox),
						branch: getEffectiveCssHeight(branchCombobox),
					}).toEqual(before);
				} finally {
					resolveSave(applyEnvironment({ provider: gitlabProvider }));
				}

				await waitFor(() => expect(router.currentRoute.value.name).toBe(expectedRoute));
			},
		);

		it('keeps GitLab form field heights stable when Edit environment enters its loading state', async () => {
			const gitlabProvider = { ...gitProvider, id: 'provider-gitlab', type: 'gitlab' as const };
			const existing = applyEnvironment({
				provider: gitlabProvider,
				remote: {
					schemaVersion: 1,
					remoteUrl: repository.remoteUrl,
					repositoryPath: repository.fullPath,
				},
				settings: { schemaVersion: 1, branchName: 'develop' },
			});
			let resolveSave!: (env: PromotionEnvironment) => void;
			api.fetchPromotionEnvironment.mockResolvedValue(existing);
			api.fetchPromotionRepositories.mockResolvedValue({ data: [repository], nextCursor: null });
			api.fetchPromotionBranches.mockResolvedValue({
				data: [{ name: 'develop', isDefault: true }],
				nextCursor: null,
			});
			api.updatePromotionEnvironment.mockReturnValue(
				new Promise<PromotionEnvironment>((resolve) => {
					resolveSave = resolve;
				}),
			);
			const router = await renderAt('/edit/environment-apply');

			const repositorySelect = await screen.findByTestId('promotion-environment-repository-select');
			const repositoryCombobox = within(repositorySelect).getByRole('combobox');
			const branchSelect = screen.getByTestId('promotion-environment-branch-select');
			const branchCombobox = within(branchSelect).getByRole('combobox');
			const nameInput = within(screen.getByTestId('promotion-environment-name-input')).getByRole(
				'textbox',
			);
			const saveButton = screen.getByTestId('promotion-environment-save');

			const before = {
				name: getEffectiveCssHeight(nameInput),
				repository: getEffectiveCssHeight(repositoryCombobox),
				branch: getEffectiveCssHeight(branchCombobox),
			};

			try {
				await userEvent.click(saveButton);
				await waitFor(() => expect(saveButton).toHaveAttribute('aria-busy', 'true'));
				await nextTick();
				await nextTick();

				expect({
					name: getEffectiveCssHeight(nameInput),
					repository: getEffectiveCssHeight(repositoryCombobox),
					branch: getEffectiveCssHeight(branchCombobox),
				}).toEqual(before);
			} finally {
				resolveSave(existing);
			}

			await waitFor(() => expect(router.currentRoute.value.name).toBe(PROMOTIONS_SETTINGS_VIEW));
		});
	});
});
