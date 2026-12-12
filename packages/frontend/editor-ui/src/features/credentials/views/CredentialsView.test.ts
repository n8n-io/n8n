import { usePostHog } from '@/app/stores/posthog.store';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestProject } from '@/features/collaboration/projects/__tests__/utils';
import { createTestingPinia } from '@pinia/testing';
import { useCredentialsStore } from '../credentials.store';
import type { CredentialRestriction } from '@n8n/api-types';
import type { ICredentialsResponse } from '../credentials.types';
import CredentialsView from './CredentialsView.vue';
import { useUIStore } from '@/app/stores/ui.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mockedStore } from '@/__tests__/utils';
import { waitFor, within, fireEvent } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { STORES } from '@n8n/stores';
import { CREDENTIAL_SELECT_MODAL_KEY } from '../credentials.constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { createRouter, createWebHistory } from 'vue-router';
import { flushPromises } from '@vue/test-utils';
import { CREDENTIAL_EMPTY_VALUE } from 'n8n-workflow';
import * as projectsApi from '@/features/collaboration/projects/projects.api';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';

const mockAuthorize = vi.fn();
const mockIsOAuthCredentialType = vi.fn(() => true);

vi.mock('../composables/useCredentialOAuth', () => ({
	useCredentialOAuth: () => ({
		authorize: mockAuthorize,
		isOAuthCredentialType: mockIsOAuthCredentialType,
	}),
}));

vi.mock('@/app/composables/useGlobalEntityCreation', () => ({
	useGlobalEntityCreation: () => ({
		menu: [],
	}),
}));

vi.mock('@/features/collaboration/projects/projects.api', () => ({
	getProject: vi.fn(),
}));

vi.mock('@/app/api/workflow-dependencies', () => ({
	getResourceDependencyCounts: vi.fn().mockResolvedValue({}),
	getResourceDependencies: vi.fn().mockResolvedValue({}),
}));

const router = createRouter({
	history: createWebHistory(),
	routes: [
		{
			name: VIEWS.HOMEPAGE,
			path: '/',
			component: { template: '<div></div>' },
		},
		{
			path: '/:projectId?/credentials/:credentialId?',
			name: VIEWS.CREDENTIALS,
			component: { template: '<div></div>' },
		},
		{
			path: '/projects/:projectId/credentials/:credentialId?',
			name: VIEWS.PROJECTS_CREDENTIALS,
			component: { template: '<div></div>' },
		},
		{
			path: '/shared/credentials/:credentialId?',
			name: VIEWS.SHARED_CREDENTIALS,
			component: { template: '<div></div>' },
		},
		{
			path: '/entity-un-authorized',
			name: VIEWS.ENTITY_UNAUTHORIZED,
			component: { template: '<div></div>' },
		},
		{
			path: '/entity-not-found',
			name: VIEWS.ENTITY_NOT_FOUND,
			component: { template: '<div></div>' },
		},
	],
});

const initialState = {
	[STORES.SETTINGS]: {
		settings: { enterprise: { variables: true, projects: { team: { limit: -1 } } } },
	},
};

const renderComponent = createComponentRenderer(CredentialsView, {
	global: { stubs: { ProjectHeader: true }, plugins: [router] },
});

const mockedProjectsApi = vi.mocked(projectsApi);

describe('CredentialsView', () => {
	beforeEach(async () => {
		createTestingPinia({ initialState });
		mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
		await router.push('/');
		await router.isReady();

		// Mock getProject to prevent actual API calls when routes with projectId are navigated to
		mockedProjectsApi.getProject.mockResolvedValue(createTestProject({}));
	});

	afterEach(() => {
		vi.clearAllMocks();
		mockAuthorize.mockReset();
	});

	const enableDynamicCredentials = () => {
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings = {
			...settingsStore.settings,
			envFeatureFlags: {
				N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true,
			},
			activeModules: ['dynamic-credentials'],
		} as unknown as typeof settingsStore.settings;
		settingsStore.isModuleActive = vi.fn().mockReturnValue(true);
	};

	it('should render credentials', () => {
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.allCredentials = [
			{
				id: '1',
				name: 'test',
				type: 'test',
				description: 'Use for production reports',
				createdAt: '2021-05-05T00:00:00Z',
				updatedAt: '2021-05-05T00:00:00Z',
				isManaged: false,
			},
		];
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.isProjectHome = false;
		const { getByTestId } = renderComponent();
		expect(getByTestId('resources-list-item')).toBeVisible();
		expect(getByTestId('credential-card-description')).toHaveTextContent(
			'Use for production reports',
		);
	});

	it('should disable cards based on permissions', () => {
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.allCredentials = [
			{
				id: '1',
				name: 'test',
				type: 'test',
				createdAt: '2021-05-05T00:00:00Z',
				updatedAt: '2021-05-05T00:00:00Z',
				scopes: ['credential:update'],
				isManaged: false,
			},
			{
				id: '2',
				name: 'test2',
				type: 'test2',
				createdAt: '2021-05-05T00:00:00Z',
				updatedAt: '2021-05-05T00:00:00Z',
				isManaged: false,
			},
		];
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.isProjectHome = false;
		const { getAllByTestId } = renderComponent();

		const items = getAllByTestId('resources-list-item');
		expect(items.length).toBe(2);

		expect(within(items[1]).getByText('Read only')).toBeInTheDocument();
	});

	describe('create credential', () => {
		it('should show the modal on the route if the user has the scope to create credentials in the project.', async () => {
			const uiStore = mockedStore(useUIStore);
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.currentProject = createTestProject({ scopes: ['credential:create'] });
			const { rerender } = renderComponent();
			await rerender({ credentialId: 'create' });
			expect(uiStore.openModalWithData).toHaveBeenCalledWith({
				name: CREDENTIAL_SELECT_MODAL_KEY,
				data: {},
			});
		});

		it('loads the policy of the project that a new credential goes to', async () => {
			await router.push('/team-1/credentials');
			const policies = mockedStore(useTypeAvailabilityPoliciesStore);

			renderComponent();

			expect(policies.fetchForProject).toHaveBeenCalledWith('team-1');
		});

		it('should not show the modal on the route if the user has no scope to create credential in the project', async () => {
			const uiStore = mockedStore(useUIStore);
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.currentProject = createTestProject({ scopes: ['credential:read'] });
			const { rerender } = renderComponent();
			await rerender({ credentialId: 'create' });
			expect(uiStore.openModal).not.toHaveBeenCalled();
		});
	});

	describe('open existing credential', () => {
		it('should show the modal on the route if the user has permission to read or update', async () => {
			const uiStore = mockedStore(useUIStore);
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialById = vi.fn().mockImplementation(() => ({
				id: 'abc123',
				name: 'test',
				type: 'test',
				createdAt: '2021-05-05T00:00:00Z',
				updatedAt: '2021-05-05T00:00:00Z',
				scopes: ['credential:read'],
			}));
			const { rerender } = renderComponent();
			await rerender({ credentialId: 'abc123' });
			expect(uiStore.openExistingCredential).toHaveBeenCalledWith('abc123', expect.anything());
		});

		it('should not show the modal on the route if the user has no permission to read or update', async () => {
			const uiStore = mockedStore(useUIStore);
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.getCredentialById = vi.fn().mockImplementation(() => ({
				id: 'abc123',
				name: 'test',
				type: 'test',
				createdAt: '2021-05-05T00:00:00Z',
				updatedAt: '2021-05-05T00:00:00Z',
				scopes: ['credential:list'],
			}));
			const { rerender } = renderComponent();
			await rerender({ credentialId: 'abc123' });
			expect(uiStore.openExistingCredential).not.toHaveBeenCalled();
		});

		it('should update credentialId route param when opened', async () => {
			const replaceSpy = vi.spyOn(router, 'replace');
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.isProjectHome = false;
			projectsStore.currentProject = createTestProject({ scopes: ['credential:read'] });
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'test',
					type: 'test',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
			];
			const { getByTestId } = renderComponent();

			/**
			 * userEvent DOES NOT work here
			 */
			await fireEvent.click(getByTestId('resources-list-item'));
			await waitFor(() =>
				expect(replaceSpy).toHaveBeenCalledWith(
					expect.objectContaining({ params: { credentialId: '1' } }),
				),
			);
		});
	});

	it("should redirect to unauthorized page if user doesn't have read or update permissions", async () => {
		const replaceSpy = vi.spyOn(router, 'replace');
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.getCredentialById = vi.fn().mockImplementation(() => ({
			id: 'abc123',
			name: 'test',
			type: 'test',
			createdAt: '2021-05-05T00:00:00Z',
			updatedAt: '2021-05-05T00:00:00Z',
			scopes: [],
		}));
		const { rerender } = renderComponent();
		await rerender({ credentialId: 'abc123' });
		expect(replaceSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				name: VIEWS.ENTITY_UNAUTHORIZED,
				params: { entityType: 'credential' },
			}),
		);
	});

	it("should redirect to not found page if the credential doesn't exist", async () => {
		const replaceSpy = vi.spyOn(router, 'replace');
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.getCredentialById = vi.fn().mockImplementation(() => undefined);
		const { rerender } = renderComponent();
		await rerender({ credentialId: 'abc123' });
		expect(replaceSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				name: VIEWS.ENTITY_NOT_FOUND,
				params: { entityType: 'credential' },
			}),
		);
	});

	describe('filters', () => {
		it('should filter by type', async () => {
			await router.push({ name: VIEWS.CREDENTIALS, query: { type: ['test'] } });
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentialTypes = [
				{
					name: 'test',
					displayName: 'test',
					properties: [],
				},
			];
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'test',
					type: 'test',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
				{
					id: '1',
					name: 'test',
					type: 'another',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
			];
			const { getAllByTestId } = renderComponent();
			expect(getAllByTestId('resources-list-item').length).toBe(1);
		});

		it('should filter by setupNeeded', async () => {
			await router.push({ name: VIEWS.CREDENTIALS, query: { setupNeeded: 'true' } });
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'test',
					type: 'test',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
					data: {} as unknown as string,
				},
				{
					id: '1',
					name: 'test',
					type: 'another',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
					data: { anyKey: 'any' } as unknown as string,
				},
			];
			const { getAllByTestId, getByTestId } = renderComponent();
			await flushPromises();
			expect(getAllByTestId('resources-list-item').length).toBe(1);

			// Open filter popover first
			await fireEvent.click(getByTestId('resources-list-filters-trigger'));
			await fireEvent.click(getByTestId('credential-filter-setup-needed'));
			await waitFor(() => expect(getAllByTestId('resources-list-item').length).toBe(2));
		});

		it('should filter by setupNeeded when object keys are empty', async () => {
			await router.push({ name: VIEWS.CREDENTIALS, query: { setupNeeded: 'true' } });
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'credential needs setup',
					type: 'test',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
					data: { anyKey: '' } as unknown as string,
				},
				{
					id: '2',
					name: 'random',
					type: 'test',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
					data: { anyKey: 'any value' } as unknown as string,
				},
			];
			const { getAllByTestId, getByTestId } = renderComponent();
			await flushPromises();
			expect(getAllByTestId('resources-list-item').length).toBe(1);
			expect(getByTestId('resources-list-item').textContent).toContain('credential needs setup');

			// Open filter popover first
			await fireEvent.click(getByTestId('resources-list-filters-trigger'));
			await fireEvent.click(getByTestId('credential-filter-setup-needed'));
			await waitFor(() => expect(getAllByTestId('resources-list-item').length).toBe(2));
		});

		it('should filter by setupNeeded when object keys are "CREDENTIAL_EMPTY_VALUE"', async () => {
			await router.push({ name: VIEWS.CREDENTIALS, query: { setupNeeded: 'true' } });
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'credential needs setup',
					type: 'test',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
					data: { anyKey: CREDENTIAL_EMPTY_VALUE } as unknown as string,
				},
				{
					id: '2',
					name: 'random',
					type: 'test',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
					data: { anyKey: 'any value' } as unknown as string,
				},
			];
			const { getAllByTestId, getByTestId } = renderComponent();
			await flushPromises();
			expect(getAllByTestId('resources-list-item').length).toBe(1);
			expect(getByTestId('resources-list-item').textContent).toContain('credential needs setup');

			// Open filter popover first
			await fireEvent.click(getByTestId('resources-list-filters-trigger'));
			await fireEvent.click(getByTestId('credential-filter-setup-needed'));
			await waitFor(() => expect(getAllByTestId('resources-list-item').length).toBe(2));
		});

		// Regression tests for IAM-1646: search must narrow active filters rather than bypass them.
		it('should keep the active type filter when typing a search term that matches another type display name', async () => {
			await router.push({ name: VIEWS.CREDENTIALS, query: { type: ['postgres'] } });
			const credentialTypes = [
				{
					name: 'postgres',
					displayName: 'Postgres',
					properties: [],
				},
				{
					name: 'googleCloudStorageOAuth2Api',
					displayName: 'Google Cloud Storage OAuth2 API',
					properties: [],
				},
				{
					name: 'jiraSoftwareCloudApi',
					displayName: 'Jira SW Cloud API',
					properties: [],
				},
			];
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentialTypes = credentialTypes;
			credentialsStore.credentialTypesById = Object.fromEntries(
				credentialTypes.map((type) => [type.name, type]),
			);
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'Cloud Postgres DB',
					type: 'postgres',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
				{
					id: '2',
					name: 'Local Postgres DB',
					type: 'postgres',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
				{
					id: '3',
					name: 'Google Cloud Storage account',
					type: 'googleCloudStorageOAuth2Api',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
				{
					id: '4',
					name: 'Jira account',
					type: 'jiraSoftwareCloudApi',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
			];

			const { getAllByTestId, getByTestId } = renderComponent();
			await flushPromises();

			// Before searching, only Postgres credentials are visible.
			expect(getAllByTestId('resources-list-item')).toHaveLength(2);

			await fireEvent.input(getByTestId('resources-list-search'), { target: { value: 'cloud' } });
			await flushPromises();

			const items = getAllByTestId('resources-list-item');
			expect(items).toHaveLength(1);
			expect(items[0]).toHaveTextContent('Cloud Postgres DB');
		});

		it('should keep the active owner filter when typing a search term that matches a credential type display name', async () => {
			const teamA = createTestProject({ id: 'team-a', name: 'Team A', type: ProjectTypes.Team });
			const teamB = createTestProject({ id: 'team-b', name: 'Team B', type: ProjectTypes.Team });
			await router.push({ name: VIEWS.CREDENTIALS, query: { homeProject: teamA.id } });

			const jiraType = {
				name: 'jiraSoftwareCloudApi',
				displayName: 'Jira SW Cloud API',
				properties: [],
			};
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentialTypes = [jiraType];
			credentialsStore.credentialTypesById = { [jiraType.name]: jiraType };
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'Team A Jira',
					type: 'jiraSoftwareCloudApi',
					homeProject: teamA,
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
				{
					id: '2',
					name: 'Team B Jira',
					type: 'jiraSoftwareCloudApi',
					homeProject: teamB,
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
			];

			const { getAllByTestId, getByTestId } = renderComponent();
			await flushPromises();

			// Before searching, only Team A credentials are visible.
			expect(getAllByTestId('resources-list-item')).toHaveLength(1);

			await fireEvent.input(getByTestId('resources-list-search'), { target: { value: 'cloud' } });
			await flushPromises();

			const items = getAllByTestId('resources-list-item');
			expect(items).toHaveLength(1);
			expect(items[0]).toHaveTextContent('Team A Jira');
		});

		it('should still match by credential type display name when active filters are satisfied', async () => {
			await router.push({
				name: VIEWS.CREDENTIALS,
				query: { type: ['jiraSoftwareCloudApi'] },
			});
			const jiraType = {
				name: 'jiraSoftwareCloudApi',
				displayName: 'Jira SW Cloud API',
				properties: [],
			};
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentialTypes = [jiraType];
			credentialsStore.credentialTypesById = { [jiraType.name]: jiraType };
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'Confluence check',
					type: 'jiraSoftwareCloudApi',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
			];

			const { getAllByTestId, getByTestId } = renderComponent();
			await flushPromises();

			await fireEvent.input(getByTestId('resources-list-search'), { target: { value: 'cloud' } });
			await flushPromises();

			const items = getAllByTestId('resources-list-item');
			expect(items).toHaveLength(1);
			expect(items[0]).toHaveTextContent('Confluence check');
		});

		it('should combine search, type, and owner filters together', async () => {
			const teamA = createTestProject({ id: 'team-a', name: 'Team A', type: ProjectTypes.Team });
			const teamB = createTestProject({ id: 'team-b', name: 'Team B', type: ProjectTypes.Team });
			await router.push({
				name: VIEWS.CREDENTIALS,
				query: { type: ['jiraSoftwareCloudApi'], homeProject: teamA.id },
			});

			const credentialTypes = [
				{
					name: 'jiraSoftwareCloudApi',
					displayName: 'Jira SW Cloud API',
					properties: [],
				},
				{
					name: 'postgres',
					displayName: 'Postgres',
					properties: [],
				},
			];
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentialTypes = credentialTypes;
			credentialsStore.credentialTypesById = Object.fromEntries(
				credentialTypes.map((type) => [type.name, type]),
			);
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'Team A Jira',
					type: 'jiraSoftwareCloudApi',
					homeProject: teamA,
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
				{
					id: '2',
					name: 'Team B Jira',
					type: 'jiraSoftwareCloudApi',
					homeProject: teamB,
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
				{
					id: '3',
					name: 'Team A Cloud Postgres',
					type: 'postgres',
					homeProject: teamA,
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
			];

			const { getAllByTestId, getByTestId } = renderComponent();
			await flushPromises();

			await fireEvent.input(getByTestId('resources-list-search'), { target: { value: 'cloud' } });
			await flushPromises();

			const items = getAllByTestId('resources-list-item');
			expect(items).toHaveLength(1);
			expect(items[0]).toHaveTextContent('Team A Jira');
		});

		it('should show no results when search only matches credentials excluded by the type filter', async () => {
			await router.push({
				name: VIEWS.CREDENTIALS,
				query: { type: ['slackApi'] },
			});
			const credentialTypes = [
				{
					name: 'slackApi',
					displayName: 'Slack API',
					properties: [],
				},
				{
					name: 'githubApi',
					displayName: 'GitHub API',
					properties: [],
				},
			];
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentialTypes = credentialTypes;
			credentialsStore.credentialTypesById = Object.fromEntries(
				credentialTypes.map((type) => [type.name, type]),
			);
			credentialsStore.allCredentials = [
				{
					id: '1',
					name: 'Workspace Slack',
					type: 'slackApi',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
				{
					id: '2',
					name: 'Org GitHub',
					type: 'githubApi',
					createdAt: '2021-05-05T00:00:00Z',
					updatedAt: '2021-05-05T00:00:00Z',
					scopes: ['credential:update'],
					isManaged: false,
				},
			];

			const { queryAllByTestId, getByTestId } = renderComponent();
			await flushPromises();

			await fireEvent.input(getByTestId('resources-list-search'), { target: { value: 'GitHub' } });
			await flushPromises();

			expect(queryAllByTestId('resources-list-item')).toHaveLength(0);
			expect(getByTestId('resources-list-empty')).toBeInTheDocument();
		});
	});

	describe('credentials shared with all users and projects', () => {
		it('excludes global credentials by default for the personal project page', async () => {
			const personalProject = createTestProject({
				id: 'personal-project-id',
				type: ProjectTypes.Personal,
			});
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = personalProject;
			projectsStore.currentProject = personalProject;

			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.fetchAllCredentials.mockClear();

			await router.push({
				name: VIEWS.CREDENTIALS,
				params: { projectId: personalProject.id },
			});
			renderComponent();
			await flushPromises();

			expect(credentialsStore.fetchAllCredentials).toHaveBeenCalledWith(
				expect.objectContaining({
					projectId: personalProject.id,
					includeGlobal: false,
				}),
			);
		});

		it('requests global credentials for the Shared with you page', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.fetchAllCredentials.mockClear();

			await router.push({
				name: VIEWS.SHARED_CREDENTIALS,
			});
			renderComponent();
			await flushPromises();

			expect(credentialsStore.fetchAllCredentials).toHaveBeenCalledWith(
				expect.objectContaining({
					projectId: undefined,
					onlySharedWithMe: true,
					includeGlobal: true,
				}),
			);
		});

		// Regression tests for IAM-2044: global credentials owned by other projects
		// must not clutter a project's Credentials tab by default.
		describe('project Credentials tab default list (IAM-2044)', () => {
			const buildCredential = (
				overrides: Partial<ICredentialsResponse> & Pick<ICredentialsResponse, 'id' | 'name'>,
			): ICredentialsResponse => ({
				type: 'httpBasicAuth',
				createdAt: '2025-01-01T00:00:00Z',
				updatedAt: '2025-01-01T00:00:00Z',
				scopes: ['credential:read', 'credential:update'],
				isManaged: false,
				isGlobal: false,
				...overrides,
			});

			const mockCredentialFetch = (instanceCredentials: ICredentialsResponse[]) => {
				const credentialsStore = mockedStore(useCredentialsStore);
				credentialsStore.fetchAllCredentials.mockImplementation(async (options = {}) => {
					const { projectId, includeGlobal = true } = options;
					const matching = instanceCredentials.filter((credential) => {
						if (!projectId) return true;
						const belongsToProject =
							credential.homeProject?.id === projectId ||
							credential.sharedWithProjects?.some((project) => project.id === projectId);
						return belongsToProject || (includeGlobal && credential.isGlobal === true);
					});
					credentialsStore.allCredentials = matching;
					return matching;
				});
				return credentialsStore;
			};

			it('should still show global credentials in the Overview Credentials tab', async () => {
				const teamA = createTestProject({
					id: 'team-a',
					name: 'Team A',
					type: ProjectTypes.Team,
				});
				const teamB = createTestProject({
					id: 'team-b',
					name: 'Team B',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.isProjectHome = true;

				mockCredentialFetch([
					buildCredential({
						id: 'cred-team-a',
						name: 'Team A GitHub',
						homeProject: teamA,
						isGlobal: false,
					}),
					buildCredential({
						id: 'cred-global',
						name: 'Global OpenAI',
						homeProject: teamB,
						isGlobal: true,
					}),
				]);

				const { getAllByTestId } = renderComponent();
				await flushPromises();

				const items = getAllByTestId('resources-list-item');
				expect(items).toHaveLength(2);
				expect(items.map((item) => item.textContent)).toEqual(
					expect.arrayContaining([
						expect.stringContaining('Team A GitHub'),
						expect.stringContaining('Global OpenAI'),
					]),
				);
			});

			it('should not show global credentials owned by another project in a team project Credentials tab by default', async () => {
				const teamA = createTestProject({
					id: 'team-a',
					name: 'Team A',
					type: ProjectTypes.Team,
				});
				const teamB = createTestProject({
					id: 'team-b',
					name: 'Team B',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.currentProject = teamA;
				projectsStore.isProjectHome = false;

				mockCredentialFetch([
					buildCredential({
						id: 'cred-team-a',
						name: 'Team A GitHub',
						homeProject: teamA,
						isGlobal: false,
					}),
					buildCredential({
						id: 'cred-team-a-global',
						name: 'Team A Global Slack',
						homeProject: teamA,
						isGlobal: true,
					}),
					buildCredential({
						id: 'cred-other-global',
						name: 'Global OpenAI',
						homeProject: teamB,
						isGlobal: true,
					}),
				]);

				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: teamA.id },
				});
				const { getAllByTestId } = renderComponent();
				await flushPromises();

				const items = getAllByTestId('resources-list-item');
				const itemTexts = items.map((item) => item.textContent ?? '');
				expect(itemTexts).toContainEqual(expect.stringContaining('Team A GitHub'));
				expect(itemTexts).toContainEqual(expect.stringContaining('Team A Global Slack'));
				expect(itemTexts).not.toContainEqual(expect.stringContaining('Global OpenAI'));
				expect(items).toHaveLength(2);
			});

			it('should not show global credentials owned by another project in a personal project Credentials tab by default', async () => {
				const personalProject = createTestProject({
					id: 'personal-1',
					name: 'Personal',
					type: ProjectTypes.Personal,
				});
				const teamB = createTestProject({
					id: 'team-b',
					name: 'Team B',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.personalProject = personalProject;
				projectsStore.currentProject = personalProject;
				projectsStore.isProjectHome = false;

				mockCredentialFetch([
					buildCredential({
						id: 'cred-personal',
						name: 'Personal Notion',
						homeProject: personalProject,
						isGlobal: false,
					}),
					buildCredential({
						id: 'cred-other-global',
						name: 'Global OpenAI',
						homeProject: teamB,
						isGlobal: true,
					}),
				]);

				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: personalProject.id },
				});
				const { getAllByTestId } = renderComponent();
				await flushPromises();

				const items = getAllByTestId('resources-list-item');
				const itemTexts = items.map((item) => item.textContent ?? '');
				expect(itemTexts).toContainEqual(expect.stringContaining('Personal Notion'));
				expect(itemTexts).not.toContainEqual(expect.stringContaining('Global OpenAI'));
				expect(items).toHaveLength(1);
			});

			it('should still show credentials directly shared with a team project by default', async () => {
				const teamA = createTestProject({
					id: 'team-a',
					name: 'Team A',
					type: ProjectTypes.Team,
				});
				const teamB = createTestProject({
					id: 'team-b',
					name: 'Team B',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.currentProject = teamA;
				projectsStore.isProjectHome = false;

				mockCredentialFetch([
					buildCredential({
						id: 'cred-team-a',
						name: 'Team A GitHub',
						homeProject: teamA,
						isGlobal: false,
					}),
					buildCredential({
						id: 'cred-shared-direct',
						name: 'Team B Shared Postgres',
						homeProject: teamB,
						sharedWithProjects: [teamA],
						isGlobal: false,
					}),
					buildCredential({
						id: 'cred-other-global',
						name: 'Global OpenAI',
						homeProject: teamB,
						isGlobal: true,
					}),
				]);

				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: teamA.id },
				});
				const { getAllByTestId } = renderComponent();
				await flushPromises();

				const items = getAllByTestId('resources-list-item');
				const itemTexts = items.map((item) => item.textContent ?? '');
				expect(itemTexts).toContainEqual(expect.stringContaining('Team A GitHub'));
				expect(itemTexts).toContainEqual(expect.stringContaining('Team B Shared Postgres'));
				expect(itemTexts).not.toContainEqual(expect.stringContaining('Global OpenAI'));
				expect(items).toHaveLength(2);
			});

			it('should allow filtering in global credentials on a project tab and resetting back to default', async () => {
				const teamA = createTestProject({
					id: 'team-a',
					name: 'Team A',
					type: ProjectTypes.Team,
				});
				const teamB = createTestProject({
					id: 'team-b',
					name: 'Team B',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.currentProject = teamA;
				projectsStore.isProjectHome = false;

				const credentialsStore = mockCredentialFetch([
					buildCredential({
						id: 'cred-team-a',
						name: 'Team A GitHub',
						homeProject: teamA,
						isGlobal: false,
					}),
					buildCredential({
						id: 'cred-other-global',
						name: 'Global OpenAI',
						homeProject: teamB,
						isGlobal: true,
					}),
				]);

				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: teamA.id },
				});
				const { getAllByTestId, getByTestId } = renderComponent();
				await flushPromises();

				expect(getAllByTestId('resources-list-item')).toHaveLength(1);

				await fireEvent.click(getByTestId('resources-list-filters-trigger'));
				await fireEvent.click(getByTestId('credential-filter-show-global'));
				await flushPromises();

				await waitFor(() => expect(getAllByTestId('resources-list-item')).toHaveLength(2));
				expect(
					getAllByTestId('resources-list-item').map((item) => item.textContent ?? ''),
				).toContainEqual(expect.stringContaining('Global OpenAI'));
				expect(router.currentRoute.value.query.showGlobal).toBe('true');
				expect(getByTestId('resources-list-filters-applied-info').textContent).toContain(
					'Filters are applied.',
				);
				expect(credentialsStore.fetchAllCredentials).toHaveBeenLastCalledWith(
					expect.objectContaining({
						projectId: teamA.id,
						includeGlobal: true,
					}),
				);

				await fireEvent.click(getByTestId('workflows-filter-reset'));
				await flushPromises();

				await waitFor(() => expect(getAllByTestId('resources-list-item')).toHaveLength(1));
				expect(router.currentRoute.value.query.showGlobal).toBeUndefined();
				expect(credentialsStore.fetchAllCredentials).toHaveBeenLastCalledWith(
					expect.objectContaining({
						projectId: teamA.id,
						includeGlobal: false,
					}),
				);
			});

			it('should restore the showGlobal filter from the URL on a personal project tab', async () => {
				const personalProject = createTestProject({
					id: 'personal-1',
					name: 'Personal',
					type: ProjectTypes.Personal,
				});
				const teamB = createTestProject({
					id: 'team-b',
					name: 'Team B',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.personalProject = personalProject;
				projectsStore.currentProject = personalProject;
				projectsStore.isProjectHome = false;

				mockCredentialFetch([
					buildCredential({
						id: 'cred-personal',
						name: 'Personal Notion',
						homeProject: personalProject,
						isGlobal: false,
					}),
					buildCredential({
						id: 'cred-other-global',
						name: 'Global OpenAI',
						homeProject: teamB,
						isGlobal: true,
					}),
				]);

				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: personalProject.id },
					query: { showGlobal: 'true' },
				});
				const { getAllByTestId } = renderComponent();
				await flushPromises();

				const items = getAllByTestId('resources-list-item');
				expect(items).toHaveLength(2);
				expect(items.map((item) => item.textContent ?? '')).toContainEqual(
					expect.stringContaining('Global OpenAI'),
				);
			});

			it('should not render the showGlobal filter on the Overview Credentials tab', async () => {
				const teamA = createTestProject({
					id: 'team-a',
					name: 'Team A',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.isProjectHome = true;

				mockCredentialFetch([
					buildCredential({
						id: 'cred-team-a',
						name: 'Team A GitHub',
						homeProject: teamA,
						isGlobal: false,
					}),
				]);

				const { getByTestId, findByTestId, queryByTestId } = renderComponent();
				await flushPromises();

				await fireEvent.click(getByTestId('resources-list-filters-trigger'));
				expect(await findByTestId('credential-filter-setup-needed')).toBeInTheDocument();
				expect(queryByTestId('credential-filter-show-global')).not.toBeInTheDocument();
			});

			it('should preserve includeGlobal=false when refreshing credentials on a project tab', async () => {
				enableDynamicCredentials();
				const teamA = createTestProject({
					id: 'team-a',
					name: 'Team A',
					type: ProjectTypes.Team,
				});
				const teamB = createTestProject({
					id: 'team-b',
					name: 'Team B',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.currentProject = teamA;
				projectsStore.isProjectHome = false;

				const privateCred = buildCredential({
					id: 'cred-private',
					name: 'Team A Private OAuth',
					type: 'oAuth2Api',
					homeProject: teamA,
					scopes: ['credential:connect'],
					isResolvable: true,
					connectedByMe: false,
				});
				const credentialsStore = mockCredentialFetch([
					privateCred,
					buildCredential({
						id: 'cred-other-global',
						name: 'Global OpenAI',
						homeProject: teamB,
						isGlobal: true,
					}),
				]);
				credentialsStore.getCredentialById = vi.fn().mockReturnValue(privateCred);
				mockAuthorize.mockResolvedValue(true);

				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: teamA.id },
				});
				const { getByTestId, getAllByTestId } = renderComponent();
				await flushPromises();
				credentialsStore.fetchAllCredentials.mockClear();

				await userEvent.click(getByTestId('credential-card-connect'));
				await flushPromises();

				expect(credentialsStore.fetchAllCredentials).toHaveBeenCalledWith(
					expect.objectContaining({
						projectId: teamA.id,
						includeGlobal: false,
					}),
				);
				expect(getAllByTestId('resources-list-item')).toHaveLength(1);
			});

			it('should reset showGlobal when switching from one project tab to another', async () => {
				const teamA = createTestProject({
					id: 'team-a',
					name: 'Team A',
					type: ProjectTypes.Team,
				});
				const teamB = createTestProject({
					id: 'team-b',
					name: 'Team B',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.currentProject = teamA;
				projectsStore.isProjectHome = false;

				const credentialsStore = mockCredentialFetch([
					buildCredential({
						id: 'cred-team-a',
						name: 'Team A GitHub',
						homeProject: teamA,
						isGlobal: false,
					}),
					buildCredential({
						id: 'cred-team-b',
						name: 'Team B Jira',
						homeProject: teamB,
						isGlobal: false,
					}),
					buildCredential({
						id: 'cred-global',
						name: 'Global OpenAI',
						homeProject: teamA,
						isGlobal: true,
					}),
				]);

				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: teamA.id },
					query: { showGlobal: 'true' },
				});
				const { getAllByTestId } = renderComponent();
				await flushPromises();

				expect(getAllByTestId('resources-list-item')).toHaveLength(2);

				projectsStore.currentProject = teamB;
				credentialsStore.fetchAllCredentials.mockClear();
				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: teamB.id },
				});
				await flushPromises();

				expect(credentialsStore.fetchAllCredentials).toHaveBeenLastCalledWith(
					expect.objectContaining({
						projectId: teamB.id,
						includeGlobal: false,
					}),
				);
				await waitFor(() => {
					const items = getAllByTestId('resources-list-item');
					expect(items).toHaveLength(1);
					expect(items[0].textContent).toContain('Team B Jira');
				});
			});

			it('should ignore a superseded initialize completion when switching projects while a fetch is in flight', async () => {
				const teamA = createTestProject({
					id: 'team-a',
					name: 'Team A',
					type: ProjectTypes.Team,
				});
				const teamB = createTestProject({
					id: 'team-b',
					name: 'Team B',
					type: ProjectTypes.Team,
				});
				const projectsStore = mockedStore(useProjectsStore);
				projectsStore.currentProject = teamA;
				projectsStore.isProjectHome = false;

				const teamACred = buildCredential({
					id: 'cred-team-a',
					name: 'Team A GitHub',
					homeProject: teamA,
					isGlobal: false,
				});
				const teamBCred = buildCredential({
					id: 'cred-team-b',
					name: 'Team B Jira',
					homeProject: teamB,
					isGlobal: false,
				});
				const globalCred = buildCredential({
					id: 'cred-global',
					name: 'Global OpenAI',
					homeProject: teamA,
					isGlobal: true,
				});

				const credentialsStore = mockedStore(useCredentialsStore);
				let resolveGlobalFetch: ((value: ICredentialsResponse[]) => void) | undefined;
				let resolveTeamBFetch: ((value: ICredentialsResponse[]) => void) | undefined;
				let latestRequestId = 0;
				credentialsStore.fetchAllCredentials.mockImplementation(async (options = {}) => {
					const requestId = ++latestRequestId;
					if (options.projectId === teamA.id && options.includeGlobal) {
						const result = await new Promise<ICredentialsResponse[]>((resolve) => {
							resolveGlobalFetch = resolve;
						});
						if (requestId === latestRequestId) {
							credentialsStore.allCredentials = result;
						}
						return result;
					}
					if (options.projectId === teamB.id) {
						const result = await new Promise<ICredentialsResponse[]>((resolve) => {
							resolveTeamBFetch = resolve;
						});
						if (requestId === latestRequestId) {
							credentialsStore.allCredentials = result;
						}
						return result;
					}
					const result = [teamACred];
					if (requestId === latestRequestId) {
						credentialsStore.allCredentials = result;
					}
					return result;
				});

				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: teamA.id },
				});
				const { getByTestId, queryAllByTestId, getAllByTestId } = renderComponent();
				await flushPromises();

				// Enable Show global credentials on Team A, leaving its request in flight.
				await fireEvent.click(getByTestId('resources-list-filters-trigger'));
				await fireEvent.click(getByTestId('credential-filter-show-global'));
				await waitFor(() => expect(resolveGlobalFetch).toBeDefined());

				// Switch to Team B before Team A's includeGlobal=true request completes.
				projectsStore.currentProject = teamB;
				await router.push({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: { projectId: teamB.id },
				});
				await waitFor(() => expect(resolveTeamBFetch).toBeDefined());

				// Superseded Team A request resolves first: view must remain loading.
				resolveGlobalFetch?.([teamACred, globalCred]);
				await flushPromises();
				expect(queryAllByTestId('resources-list-item')).toHaveLength(0);

				// Latest Team B request resolves: only Team B credentials render.
				resolveTeamBFetch?.([teamBCred]);
				await flushPromises();
				await waitFor(() => {
					const items = getAllByTestId('resources-list-item');
					expect(items).toHaveLength(1);
					expect(items[0].textContent).toContain('Team B Jira');
				});
			});
		});
	});

	describe('private credentials connect flow', () => {
		const buildPrivateUnconnectedCredential = (
			overrides: Partial<ICredentialsResponse> = {},
		): ICredentialsResponse =>
			({
				id: 'cred-1',
				name: 'Private OAuth cred',
				type: 'oAuth2Api',
				createdAt: '2021-05-05T00:00:00Z',
				updatedAt: '2021-05-05T00:00:00Z',
				scopes: ['credential:connect'],
				isManaged: false,
				isResolvable: true,
				connectedByMe: false,
				...overrides,
			}) as ICredentialsResponse;

		it('maps connectedByMe and isResolvable to the credential card', () => {
			enableDynamicCredentials();
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentials = [buildPrivateUnconnectedCredential()];

			const { getByTestId } = renderComponent();

			expect(getByTestId('credential-card-connect')).toBeInTheDocument();
			expect(getByTestId('card-badge')).toBeInTheDocument();
		});

		it('shows no connect prompt or connected label for connected private credentials', () => {
			enableDynamicCredentials();
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentials = [
				buildPrivateUnconnectedCredential({ connectedByMe: true }),
			];

			const { getByTestId, queryByTestId } = renderComponent();

			expect(queryByTestId('credential-card-connect')).not.toBeInTheDocument();
			expect(queryByTestId('credential-card-connected')).not.toBeInTheDocument();
			expect(getByTestId('card-badge')).toBeInTheDocument();
		});

		it('does not show the "Needs first setup" badge for private credentials with empty data', () => {
			enableDynamicCredentials();
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentials = [
				buildPrivateUnconnectedCredential({
					connectedByMe: true,
					data: {} as unknown as string,
				}),
			];

			const { getByTestId } = renderComponent();

			expect(getByTestId('resources-list-item').textContent).not.toContain('Needs first setup');
		});

		it('refetches credentials when the Connect button completes successfully', async () => {
			enableDynamicCredentials();
			const credentialsStore = mockedStore(useCredentialsStore);
			const credential = buildPrivateUnconnectedCredential();
			credentialsStore.allCredentials = [credential];
			credentialsStore.getCredentialById = vi.fn().mockReturnValue(credential);
			mockAuthorize.mockResolvedValue(true);

			const { getByTestId } = renderComponent();
			await flushPromises();
			credentialsStore.fetchAllCredentials.mockClear();

			await userEvent.click(getByTestId('credential-card-connect'));
			await flushPromises();

			expect(mockAuthorize).toHaveBeenCalledWith(credential);
			expect(credentialsStore.fetchAllCredentials).toHaveBeenCalled();
		});

		it('does not refetch credentials when the Connect flow is cancelled or fails', async () => {
			enableDynamicCredentials();
			const credentialsStore = mockedStore(useCredentialsStore);
			const credential = buildPrivateUnconnectedCredential();
			credentialsStore.allCredentials = [credential];
			credentialsStore.getCredentialById = vi.fn().mockReturnValue(credential);
			mockAuthorize.mockResolvedValue(false);

			const { getByTestId } = renderComponent();
			await flushPromises();
			credentialsStore.fetchAllCredentials.mockClear();

			await userEvent.click(getByTestId('credential-card-connect'));
			await flushPromises();

			expect(mockAuthorize).toHaveBeenCalled();
			expect(credentialsStore.fetchAllCredentials).not.toHaveBeenCalled();
		});
	});

	describe('restricted credentials', () => {
		const typeRestricted = {
			reason: 'typeRestricted' as const,
			restriction: { name: 'slackApi', available: false, scope: 'project' as const },
		};
		const nodesRestricted = {
			reason: 'nodesRestricted' as const,
			restriction: { name: 'n8n-nodes-base.jira', available: false, scope: 'instance' as const },
			nodeTypes: ['n8n-nodes-base.jira'],
		};

		const credential = (
			id: string,
			type: string,
			restriction?: CredentialRestriction,
			overrides: Partial<ICredentialsResponse> = {},
		): ICredentialsResponse => ({
			id,
			name: `${type} credential`,
			type,
			createdAt: '2021-05-05T00:00:00Z',
			updatedAt: '2021-05-05T00:00:00Z',
			scopes: ['credential:update'],
			isManaged: false,
			homeProject: {
				id: 'team-1',
				name: 'team-1',
				icon: null,
				type: ProjectTypes.Team,
				createdAt: '',
				updatedAt: '',
			},
			...(restriction ? { restriction } : {}),
			...overrides,
		});

		const setup = ({
			enabled = true,
			credentials = [credential('1', 'slackApi', typeRestricted), credential('2', 'gmailOAuth2')],
		}: { enabled?: boolean; credentials?: ICredentialsResponse[] } = {}) => {
			const policies = mockedStore(useTypeAvailabilityPoliciesStore);
			policies.isEnabled = enabled;
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentials = credentials;
			credentialsStore.restrictionsById = Object.fromEntries(
				credentials.flatMap(({ id, restriction }) => (restriction ? [[id, restriction]] : [])),
			);
			return credentialsStore;
		};

		it.each([true, false])(
			'asks the server for restrictions only when the policies module is on (%s)',
			async (enabled) => {
				const credentialsStore = setup({ enabled });

				renderComponent();
				await flushPromises();

				expect(credentialsStore.fetchAllCredentials).toHaveBeenCalledWith(
					expect.objectContaining({ includeRestrictions: enabled }),
				);
			},
		);

		it('marks a credential that the server restricts, on Overview too', async () => {
			setup();

			const { getAllByTestId } = renderComponent();

			const [slack, gmail] = getAllByTestId('resources-list-item');
			expect(within(slack).getByTestId('credential-card-restricted')).toHaveTextContent(
				'Restricted',
			);
			expect(within(gmail).queryByTestId('credential-card-restricted')).not.toBeInTheDocument();
		});

		it('marks nothing when the policies module is off', async () => {
			setup({ enabled: false });

			const { queryByTestId, getByTestId, findByTestId } = renderComponent();
			await flushPromises();
			await fireEvent.click(getByTestId('resources-list-filters-trigger'));

			expect(await findByTestId('credential-filter-setup-needed')).toBeInTheDocument();
			expect(queryByTestId('credential-card-restricted')).not.toBeInTheDocument();
			expect(queryByTestId('credential-filter-cannot-be-used')).not.toBeInTheDocument();
		});

		it('filters on the credentials that cannot be used and keeps the filter in the URL', async () => {
			await router.push('/team-1/credentials');
			setup();

			const { getAllByTestId, getByTestId } = renderComponent();
			await flushPromises();
			expect(getAllByTestId('resources-list-item')).toHaveLength(2);

			await fireEvent.click(getByTestId('resources-list-filters-trigger'));
			await fireEvent.click(getByTestId('credential-filter-cannot-be-used-all'));

			await waitFor(() => expect(getAllByTestId('resources-list-item')).toHaveLength(1));
			expect(getByTestId('resources-list-item')).toHaveTextContent('slackApi credential');
			await waitFor(() =>
				expect(router.currentRoute.value.query.cannotBeUsed).toBe('typeRestricted,nodesRestricted'),
			);
		});

		it('restores the filter from the URL and matches only the selected reason', async () => {
			await router.push({
				path: '/team-1/credentials',
				query: { cannotBeUsed: 'nodesRestricted,unknown' },
			});
			setup();

			const { queryAllByTestId } = renderComponent();
			await flushPromises();

			expect(queryAllByTestId('resources-list-item')).toHaveLength(0);
		});

		it('marks a restricted credential that has no home project', async () => {
			setup({
				credentials: [credential('1', 'slackApi', typeRestricted, { homeProject: undefined })],
			});

			const { getByTestId } = renderComponent();
			await flushPromises();

			expect(getByTestId('credential-card-restricted')).toHaveTextContent('Restricted');
		});

		it('marks credentials on Overview before the personal project loads, and loads its policy after', async () => {
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = null;
			setup();
			const policies = mockedStore(useTypeAvailabilityPoliciesStore);

			const { getAllByTestId } = renderComponent();
			await flushPromises();

			expect(getAllByTestId('credential-card-restricted')).toHaveLength(1);
			expect(policies.fetchForProject).not.toHaveBeenCalled();

			projectsStore.personalProject = createTestProject({ id: 'personal-1' });
			await flushPromises();

			expect(policies.fetchForProject).toHaveBeenCalledWith('personal-1');
		});

		it('filters on restricted nodes only', async () => {
			await router.push('/team-1/credentials');
			setup({
				credentials: [
					credential('1', 'slackApi', typeRestricted),
					credential('2', 'jiraSoftwareCloudApi', nodesRestricted),
					credential('3', 'gmailOAuth2'),
				],
			});

			const { getAllByTestId, getByTestId } = renderComponent();
			await flushPromises();
			expect(getAllByTestId('resources-list-item')).toHaveLength(3);

			await fireEvent.click(getByTestId('resources-list-filters-trigger'));
			await fireEvent.click(getByTestId('credential-filter-cannot-be-used-nodesRestricted'));

			await waitFor(() => expect(getAllByTestId('resources-list-item')).toHaveLength(1));
			expect(getByTestId('resources-list-item')).toHaveTextContent(
				'jiraSoftwareCloudApi credential',
			);
			expect(getByTestId('credential-card-restricted')).toHaveTextContent('Restricted');
			await waitFor(() =>
				expect(router.currentRoute.value.query.cannotBeUsed).toBe('nodesRestricted'),
			);
		});

		it('ignores a filter kept in the URL when the policies module is off', async () => {
			await router.push({
				path: '/team-1/credentials',
				query: { cannotBeUsed: 'typeRestricted' },
			});
			setup({ enabled: false });

			const { getAllByTestId } = renderComponent();
			await flushPromises();

			expect(getAllByTestId('resources-list-item')).toHaveLength(2);
		});
	});
});
