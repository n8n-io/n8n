import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { createTestProject } from '../__tests__/utils';
import * as router from 'vue-router';
import type { RouteLocationNormalizedLoadedGeneric } from 'vue-router';
import ProjectHeader from './ProjectHeader.vue';
import { useProjectsStore } from '../projects.store';
import type { Project, ProjectListItem } from '../projects.types';
import { ProjectTypes } from '../projects.types';
import { EnterpriseEditionFeature } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	PERSONAL_SELF_HEALING_VIEW,
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
} from '@n8n/frontend-constants/self-healing';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useProjectPages } from '@/features/collaboration/projects/composables/useProjectPages';
import { useUIStore } from '@/app/stores/ui.store';
import { computed } from 'vue';
import { useUsersStore } from '@n8n/stores/users.store';
import { mock } from 'vitest-mock-extended';
import type { IUser } from '@n8n/rest-api-client';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';

const mockPush = vi.fn();
const createAppMock = vi.fn();
vi.mock('vue-router', async () => {
	const actual = await vi.importActual('vue-router');
	const params = {};
	const location = {};
	return {
		...actual,
		useRouter: () => ({
			push: mockPush,
		}),
		useRoute: () => ({
			params,
			location,
		}),
	};
});

const mcpServers = vi.hoisted(() => ({ enabled: true, openCreateMcpServerDialog: vi.fn() }));
vi.mock('@/experiments/customMcpServers/customMcpServersEnabled', () => ({
	customMcpServersEnabled: () => mcpServers.enabled,
}));
vi.mock('@n8n/frontend-module-mcp-servers', () => ({
	useOpenCreateMcpServerDialog: () => mcpServers.openCreateMcpServerDialog,
}));

const trackClickedNewAgent = vi.fn();
vi.mock('@/features/agents/composables/useAgentTelemetry', () => ({
	useAgentTelemetry: () => ({
		trackClickedNewAgent,
	}),
}));

vi.mock('@/features/collaboration/projects/composables/useProjectPages', () => ({
	useProjectPages: vi.fn().mockReturnValue({
		isOverviewSubPage: false,
		isSharedSubPage: false,
		isProjectsSubPage: false,
	}),
}));

const projectTabsSpy = vi.fn().mockReturnValue({
	render: vi.fn(),
});

const ProjectCreateResourceStub = {
	props: {
		actions: Array,
	},
	template: `
		<div>
			<div data-test-id="add-resource"><button role="button"></button></div>
			<slot></slot>
			<button data-test-id="action-credential" @click="$emit('action', 'credential')">Credentials</button>
			<button data-test-id="action-workflow" @click="$emit('action', 'workflow')">Workflow</button>
			<button data-test-id="action-dataTable" @click="$emit('action', 'dataTable')">Data Table</button>
			<button data-test-id="action-agent" @click="$emit('action', 'agent')">Agent</button>
			<button data-test-id="action-app" @click="$emit('action', 'app')">App</button>
			<div data-test-id="add-resource-actions" >
				<button v-for="action in $props.actions" :key="action.value" :data-test-id="'menu-' + action.value" :disabled="action.disabled" @click="$emit('action', action.value)"></button>
			</div>
		</div>
	`,
};

const renderComponent = createComponentRenderer(ProjectHeader, {
	global: {
		stubs: {
			ProjectTabs: projectTabsSpy,
			ProjectCreateResource: ProjectCreateResourceStub,
		},
	},
});

let route: ReturnType<typeof router.useRoute>;
let projectsStore: ReturnType<typeof mockedStore<typeof useProjectsStore>>;
let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;
let uiStore: ReturnType<typeof mockedStore<typeof useUIStore>>;
let projectPages: ReturnType<typeof useProjectPages>;
let usersStore: ReturnType<typeof mockedStore<typeof useUsersStore>>;

describe('ProjectHeader', () => {
	beforeEach(() => {
		createTestingPinia();
		route = router.useRoute();
		projectsStore = mockedStore(useProjectsStore);
		settingsStore = mockedStore(useSettingsStore);
		usersStore = mockedStore(useUsersStore);
		uiStore = mockedStore(useUIStore);
		projectPages = useProjectPages();

		projectsStore.teamProjectsLimit = -1;
		mcpServers.enabled = false;
		settingsStore.settings.folders = { enabled: false };
		settingsStore.isDataTableFeatureEnabled = true;

		// Setup default moduleTabs structure
		uiStore.moduleTabs = {
			shared: {},
			overview: {},
			project: {},
		};
		capabilityRegistry.clear();
		capabilityRegistry.provide(capabilities.createAppAssistantHandoff, () => ({
			available: computed(() => true),
			openApp: vi.fn(),
			createApp: createAppMock,
		}));
	});

	afterEach(() => {
		delete route.params.projectId;
		vi.clearAllMocks();
	});

	it('should not render title icon on overview page', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);
		const { container } = renderComponent();

		expect(container.querySelector('svg[data-icon=home]')).not.toBeInTheDocument();
	});

	it('should render the correct icon', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		const { container, rerender } = renderComponent();

		// We no longer render icon for personal project
		projectsStore.currentProject = { type: ProjectTypes.Personal } as Project;
		await rerender({});
		expect(container.querySelector('svg[data-icon=user]')).not.toBeInTheDocument();

		const projectName = 'My Project';
		projectsStore.currentProject = { name: projectName } as Project;
		await rerender({});
		expect(container.querySelector('svg[data-icon=layers]')).toBeVisible();
	});

	it('Overview: should render the correct title and subtitle', async () => {
		settingsStore.isDataTableFeatureEnabled = false;
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);
		const { getByTestId, rerender } = renderComponent();
		const overviewSubtitle = 'All the workflows, credentials and executions you have access to';

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent('Overview');
		expect(getByTestId('project-subtitle')).toHaveTextContent(overviewSubtitle);
	});

	it('Shared with you: should render the correct title and subtitle', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
		const { getByTestId, rerender } = renderComponent();
		const sharedSubtitle = 'Workflows and credentials other users have shared with you';

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent('Shared with you');
		expect(getByTestId('project-subtitle')).toHaveTextContent(sharedSubtitle);
	});

	it('Personal: should render the correct title and subtitle', async () => {
		settingsStore.isDataTableFeatureEnabled = false;
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		const { getByTestId, rerender } = renderComponent();
		const personalSubtitle = 'Workflows and credentials owned by you';

		projectsStore.currentProject = { type: ProjectTypes.Personal } as Project;

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent('Personal');
		expect(getByTestId('project-subtitle')).toHaveTextContent(personalSubtitle);
	});

	it('Personal: should render the correct title when currentProject is null but personalProject exists', async () => {
		settingsStore.isDataTableFeatureEnabled = false;
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		const { getByTestId, rerender } = renderComponent();
		const personalSubtitle = 'Workflows and credentials owned by you';

		projectsStore.currentProject = null;
		projectsStore.personalProject = { type: ProjectTypes.Personal } as Project;

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent('Personal');
		expect(getByTestId('project-subtitle')).toHaveTextContent(personalSubtitle);
	});

	it('Team project: should render the correct title and no subtitle if there is no description', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isProjectsSubPage', 'get').mockReturnValue(true);
		const { getByTestId, queryByTestId, rerender } = renderComponent();

		const projectName = 'My Project';
		projectsStore.currentProject = { name: projectName } as Project;

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent(projectName);
		expect(queryByTestId('project-subtitle')).not.toBeInTheDocument();
	});

	it('Team project: should render the correct title and subtitle if there is a description', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isProjectsSubPage', 'get').mockReturnValue(true);
		const { getByTestId, rerender } = renderComponent();

		const projectName = 'My Project';
		const projectDescription = 'This is a team project description';
		projectsStore.currentProject = {
			name: projectName,
			description: projectDescription,
		} as Project;

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent(projectName);
		expect(getByTestId('project-subtitle')).toHaveTextContent(projectDescription);
	});

	it('should render ProjectTabs Settings if project is team project and user has update scope', () => {
		route.params.projectId = '123';
		projectsStore.currentProject = createTestProject({
			scopes: ['project:update'],
		});
		renderComponent();

		expect(projectTabsSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				'show-settings': true,
			}),
			null,
		);
	});

	it('should render ProjectTabs without Settings if no project update, manageMembers or externalSecretsProvider:read permission', () => {
		route.params.projectId = '123';
		projectsStore.currentProject = createTestProject({
			scopes: ['project:read'],
		});
		renderComponent();

		expect(projectTabsSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				'show-settings': false,
			}),
			null,
		);
	});

	it('should render ProjectTabs Settings if project member has project:manageMembers scope', () => {
		route.params.projectId = '123';
		projectsStore.currentProject = createTestProject({
			scopes: ['project:read', 'project:manageMembers'],
		});
		renderComponent();

		expect(projectTabsSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				'show-settings': true,
			}),
			null,
		);
	});

	it('should render ProjectTabs Settings if project editor has externalSecretsProvider:read scope', () => {
		route.params.projectId = '123';
		projectsStore.currentProject = createTestProject({
			scopes: ['project:read', 'externalSecretsProvider:read', 'externalSecretsProvider:list'],
		});
		renderComponent();

		expect(projectTabsSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				'show-settings': true,
			}),
			null,
		);
	});

	it('should render ProjectTabs without Settings if project is not team project', () => {
		route.params.projectId = '123';
		projectsStore.currentProject = createTestProject({
			type: ProjectTypes.Personal,
			scopes: ['project:update'],
		});
		renderComponent();

		expect(projectTabsSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				'show-settings': false,
			}),
			null,
		);
	});

	it('should create a workflow', async () => {
		const project = createTestProject({
			scopes: ['workflow:create'],
		});
		projectsStore.currentProject = project;

		const { getByRole } = renderComponent({
			global: { stubs: { ProjectCreateResource: false } },
		});

		expect(getByRole('button', { name: 'More create options' })).toBeInTheDocument();
		await userEvent.click(getByRole('button', { name: 'Create workflow' }));

		expect(mockPush).toHaveBeenCalledWith({
			name: VIEWS.NEW_WORKFLOW,
			query: { projectId: project.id },
		});
	});

	describe('new agent telemetry', () => {
		beforeEach(() => {
			settingsStore.isModuleActive = vi.fn().mockImplementation((mod) => mod === 'agents');
			settingsStore.isAgentsEnabled = true;
			const project = createTestProject({
				scopes: ['workflow:create', 'agent:create'],
			});
			projectsStore.currentProject = project;
			projectsStore.myProjects = [project] as unknown as ProjectListItem[];
		});

		it('tracks source=button when the agent main button is clicked', async () => {
			const { getByTestId } = renderComponent({ props: { mainButton: 'agent' } });

			await userEvent.click(getByTestId('add-resource-agent'));

			expect(trackClickedNewAgent).toHaveBeenCalledTimes(1);
			expect(trackClickedNewAgent).toHaveBeenCalledWith('button', expect.any(String));
		});

		it('tracks source=dropdown when the agent action is selected from the dropdown', async () => {
			const { getByTestId } = renderComponent();

			await userEvent.click(within(getByTestId('add-resource')).getByRole('button'));
			await waitFor(() => expect(getByTestId('action-agent')).toBeVisible());
			await userEvent.click(getByTestId('action-agent'));

			expect(trackClickedNewAgent).toHaveBeenCalledTimes(1);
			expect(trackClickedNewAgent).toHaveBeenCalledWith('dropdown', expect.any(String));
		});
	});

	describe('dropdown', () => {
		it('should create a credential', async () => {
			const project = createTestProject({
				scopes: ['credential:create'],
			});
			projectsStore.currentProject = project;

			const { getByTestId } = renderComponent();

			await userEvent.click(within(getByTestId('add-resource')).getByRole('button'));

			await waitFor(() => expect(getByTestId('action-credential')).toBeVisible());

			await userEvent.click(getByTestId('action-credential'));

			expect(mockPush).toHaveBeenCalledWith(
				expect.objectContaining({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: {
						projectId: project.id,
						credentialId: 'create',
					},
				}),
			);
		});
	});

	describe('Create MCP server in the dropdown', () => {
		beforeEach(() => {
			mcpServers.enabled = true;
		});

		it('shows the item on the workflows tab and opens the dialog in the project', async () => {
			const project = createTestProject({ scopes: ['workflow:create', 'mcpServer:create'] });
			projectsStore.currentProject = project;

			const { getByTestId } = renderComponent();

			const item = getByTestId('menu-mcpServer');
			expect(item).toBeEnabled();
			await userEvent.click(item);

			expect(mcpServers.openCreateMcpServerDialog).toHaveBeenCalledWith(project.id);
		});

		it('opens the dialog without a project on Overview, so the builder picks one', async () => {
			const spy = vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);
			try {
				projectsStore.personalProject = createTestProject({
					type: ProjectTypes.Personal,
					scopes: ['mcpServer:create'],
				});

				const { getByTestId } = renderComponent();
				await userEvent.click(getByTestId('menu-mcpServer'));

				expect(mcpServers.openCreateMcpServerDialog).toHaveBeenCalledWith(undefined);
			} finally {
				spy.mockRestore();
			}
		});

		it('disables the item without the mcpServer:create scope', () => {
			projectsStore.currentProject = createTestProject({ scopes: ['workflow:create'] });

			const { getByTestId } = renderComponent();

			expect(getByTestId('menu-mcpServer')).toBeDisabled();
		});

		it('disables the item on a read-only branch', () => {
			mockedStore(useSourceControlStore).preferences.branchReadOnly = true;
			projectsStore.currentProject = createTestProject({ scopes: ['mcpServer:create'] });

			const { getByTestId } = renderComponent();

			expect(getByTestId('menu-mcpServer')).toBeDisabled();
		});

		it('hides the item when custom MCP servers are off', () => {
			mcpServers.enabled = false;
			projectsStore.currentProject = createTestProject({ scopes: ['mcpServer:create'] });

			const { queryByTestId } = renderComponent();

			expect(queryByTestId('menu-mcpServer')).not.toBeInTheDocument();
		});

		it('does not repeat the item when it is the main button', () => {
			projectsStore.currentProject = createTestProject({ scopes: ['mcpServer:create'] });

			const { getByTestId, queryByTestId } = renderComponent({
				props: { mainButton: 'mcpServer' },
			});

			expect(getByTestId('add-resource-mcpServer')).toBeInTheDocument();
			expect(queryByTestId('menu-mcpServer')).not.toBeInTheDocument();
			expect(getByTestId('menu-workflow')).toBeInTheDocument();
		});
	});

	it('should not render creation button in setting page', async () => {
		projectsStore.currentProject = createTestProject({
			type: ProjectTypes.Personal,
		});
		vi.spyOn(router, 'useRoute').mockReturnValueOnce({
			name: VIEWS.PROJECT_SETTINGS,
		} as RouteLocationNormalizedLoadedGeneric);
		const { queryByTestId } = renderComponent();
		expect(queryByTestId('add-resource-buttons')).not.toBeInTheDocument();
	});

	it('should hide agent controls when agents are disabled', () => {
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		settingsStore.isModuleActive = vi.fn().mockImplementation((module) => module === 'agents');
		settingsStore.isAgentsEnabled = false;
		uiStore.moduleTabs.project = {
			agents: [{ value: 'agents', label: 'Agents' }],
		};
		const project = createTestProject({ scopes: ['workflow:create', 'agent:create'] });
		projectsStore.currentProject = project;
		projectsStore.myProjects = [project] as unknown as ProjectListItem[];

		const { getByTestId, queryByTestId } = renderComponent({ props: { mainButton: 'agent' } });

		expect(projectTabsSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				'additional-tabs': [],
			}),
			null,
		);
		expect(queryByTestId('menu-agent')).not.toBeInTheDocument();
		expect(queryByTestId('add-resource-agent')).not.toBeInTheDocument();
		expect(getByTestId('add-resource-workflow')).toBeEnabled();
	});

	describe('customProjectTabs', () => {
		it('should pass tabs for shared page type when on shared sub page', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			const mockTabs = [
				{ value: 'shared-tab-1', label: 'Shared Tab 1' },
				{ value: 'shared-tab-2', label: 'Shared Tab 2' },
			];

			uiStore.moduleTabs.shared = {
				module1: mockTabs,
				module2: [],
			};

			settingsStore.isModuleActive = vi
				.fn()
				.mockReturnValueOnce(true) // module1 is active
				.mockReturnValueOnce(false); // module2 is inactive

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					'additional-tabs': mockTabs,
				}),
				null,
			);
		});

		it('should pass tabs for overview page type when on overview sub page', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);

			const mockTabs = [{ value: 'overview-tab-1', label: 'Overview Tab 1' }];

			uiStore.moduleTabs.overview = {
				overviewModule: mockTabs,
			};

			settingsStore.isModuleActive = vi.fn().mockReturnValue(true);

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					'additional-tabs': mockTabs,
				}),
				null,
			);
		});

		it('should pass tabs for project page type when not on shared or overview sub pages', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			const mockTabs = [
				{ value: 'project-tab-1', label: 'Project Tab 1' },
				{ value: 'project-tab-2', label: 'Project Tab 2' },
			];

			uiStore.moduleTabs.project = {
				projectModule: mockTabs,
			};

			settingsStore.isModuleActive = vi.fn().mockReturnValue(true);

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					'additional-tabs': mockTabs,
				}),
				null,
			);
		});

		it('should filter out tabs from inactive modules', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			const activeTabs = [{ value: 'active-tab', label: 'Active Tab' }];
			const inactiveTabs = [{ value: 'inactive-tab', label: 'Inactive Tab' }];

			uiStore.moduleTabs.project = {
				activeModule: activeTabs,
				inactiveModule: inactiveTabs,
			};

			settingsStore.isModuleActive = vi
				.fn()
				.mockImplementation((module: string) => module === 'activeModule');

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					'additional-tabs': activeTabs,
				}),
				null,
			);
		});

		it('should flatten tabs from multiple active modules', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			const module1Tabs = [
				{ value: 'module1-tab1', label: 'Module 1 Tab 1' },
				{ value: 'module1-tab2', label: 'Module 1 Tab 2' },
			];
			const module2Tabs = [{ value: 'module2-tab1', label: 'Module 2 Tab 1' }];

			uiStore.moduleTabs.project = {
				module1: module1Tabs,
				module2: module2Tabs,
				module3: [], // Empty tabs array
			};

			settingsStore.isModuleActive = vi.fn().mockReturnValue(true);

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					'additional-tabs': [...module1Tabs, ...module2Tabs],
				}),
				null,
			);
		});

		it('should pass empty array when no modules are active', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			uiStore.moduleTabs.project = {
				module1: [{ value: 'tab1', label: 'Tab 1' }],
				module2: [{ value: 'tab2', label: 'Tab 2' }],
			};

			settingsStore.isModuleActive = vi.fn().mockReturnValue(false);

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					'additional-tabs': [],
				}),
				null,
			);
		});

		it('should pass empty array when no modules exist for the tab type', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			uiStore.moduleTabs.project = {}; // No modules

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					'additional-tabs': [],
				}),
				null,
			);
		});
	});

	describe('personal self-healing tab', () => {
		const selfHealingTab = {
			label: 'Self-healing',
			value: PERSONAL_SELF_HEALING_VIEW,
			hasPreviewBadge: true,
			to: { name: PERSONAL_SELF_HEALING_VIEW, params: { projectId: 'project' } },
		};

		beforeEach(() => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
			route.params.projectId = 'project';
			usersStore.currentUserId = 'user';
		});

		afterEach(() => {
			delete route.params.projectId;
		});

		function setProject(
			type: Project['type'],
			enabled: boolean,
			assistant: { enabled?: boolean; setupCompleted?: boolean } = {},
		) {
			settingsStore.moduleSettings = {
				'instance-ai': {
					workflowSuggestionsEnabled: enabled,
					enabled: assistant.enabled ?? true,
					setupCompleted: assistant.setupCompleted ?? true,
				},
			} as typeof settingsStore.moduleSettings;
			projectsStore.currentProject = {
				id: 'project',
				type,
				relations: [
					{ id: 'user', role: type === 'personal' ? 'project:personalOwner' : 'project:admin' },
				],
				scopes: type === 'personal' ? ['project:read'] : ['project:read', 'project:update'],
			} as Project;
		}

		it('adds the tab to the personal project when self-healing is enabled', () => {
			setProject(ProjectTypes.Personal, true);

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({ 'additional-tabs': [selfHealingTab] }),
				null,
			);
		});

		it('opens a personal configuration from the header and keeps workflow creation in the menu', async () => {
			setProject(ProjectTypes.Personal, true);
			const { getByRole, getByTestId } = renderComponent({ props: { mainButton: 'selfHealing' } });

			await userEvent.click(getByRole('button', { name: 'Add configuration' }));

			expect(mockPush).toHaveBeenCalledWith({
				name: PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'project', configurationId: 'new' },
			});
			expect(getByTestId('menu-workflow')).toBeInTheDocument();
		});

		it('disables configuration creation when the current project does not match the route', () => {
			setProject(ProjectTypes.Personal, true);
			route.params.projectId = 'another-project';
			const { getByRole } = renderComponent({ props: { mainButton: 'selfHealing' } });

			expect(getByRole('button', { name: 'Add configuration' })).toBeDisabled();
		});

		it.each([
			{ enabled: false, setupCompleted: true },
			{ enabled: true, setupCompleted: false },
		])(
			'keeps the tab on the personal project when Assistant enabled=$enabled and setupCompleted=$setupCompleted',
			(assistant) => {
				setProject(ProjectTypes.Personal, true, assistant);

				renderComponent();

				expect(projectTabsSpy).toHaveBeenCalledWith(
					expect.objectContaining({ 'additional-tabs': [selfHealingTab] }),
					null,
				);
			},
		);

		it.each([
			{ type: ProjectTypes.Personal, enabled: false },
			{ type: ProjectTypes.Team, enabled: true },
		])('does not add the tab to a $type project when enabled=$enabled', ({ type, enabled }) => {
			setProject(type, enabled);

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({ 'additional-tabs': [] }),
				null,
			);
		});
	});

	describe('ProjectCreateResource', () => {
		it('should render menu items', () => {
			const { getByTestId } = renderComponent();
			const actionsContainer = getByTestId('add-resource-actions');
			expect(actionsContainer).toBeInTheDocument();
			expect(actionsContainer.children).toHaveLength(2);
		});

		it('should not render dataTable menu item if data table feature is disabled', () => {
			settingsStore.isDataTableFeatureEnabled = false;
			const { getByTestId } = renderComponent();
			const actionsContainer = getByTestId('add-resource-actions');
			expect(actionsContainer).toBeInTheDocument();
			expect(actionsContainer.children).toHaveLength(1);
		});

		// Regression test for AGENT-1825
		it('should place Create agent first in the dropdown when Create workflow is the primary action', () => {
			settingsStore.isAgentsEnabled = true;
			settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables] = true;
			settingsStore.isDataTableFeatureEnabled = true;
			const project = createTestProject({
				scopes: [
					'workflow:create',
					'agent:create',
					'credential:create',
					'projectVariable:create',
					'dataTable:create',
				],
			});
			projectsStore.currentProject = project;
			projectsStore.myProjects = [project] as unknown as ProjectListItem[];

			const { getByTestId } = renderComponent();

			expect(getByTestId('add-resource-workflow')).toBeInTheDocument();
			const menuTestIds = Array.from(getByTestId('add-resource-actions').children).map((el) =>
				el.getAttribute('data-test-id'),
			);
			expect(menuTestIds).toEqual([
				'menu-agent',
				'menu-credential',
				'menu-variable',
				'menu-dataTable',
			]);
		});

		// Regression test for AGENT-1825
		it('should place Create agent directly after Create workflow in the dropdown when another action is primary', () => {
			settingsStore.isAgentsEnabled = true;
			settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables] = true;
			settingsStore.isDataTableFeatureEnabled = true;
			const project = createTestProject({
				scopes: [
					'workflow:create',
					'agent:create',
					'credential:create',
					'projectVariable:create',
					'dataTable:create',
				],
			});
			projectsStore.currentProject = project;
			projectsStore.myProjects = [project] as unknown as ProjectListItem[];

			const { getByTestId } = renderComponent({ props: { mainButton: 'credential' } });

			expect(getByTestId('add-resource-credential')).toBeInTheDocument();
			const menuTestIds = Array.from(getByTestId('add-resource-actions').children).map((el) =>
				el.getAttribute('data-test-id'),
			);
			expect(menuTestIds).toEqual([
				'menu-workflow',
				'menu-agent',
				'menu-variable',
				'menu-dataTable',
			]);
		});
	});

	describe('mainButton prop', () => {
		it('creates an app when app is the main action', async () => {
			settingsStore.isAppsEnabled = true;
			const project = createTestProject({ scopes: ['app:create'] });
			projectsStore.currentProject = project;
			projectsStore.personalProject = project;
			const { getByTestId } = renderComponent({ props: { mainButton: 'app' } });

			await userEvent.click(getByTestId('add-resource-app'));

			const appId = createAppMock.mock.calls.at(-1)?.[0]?.appId;
			expect(appId).toEqual(expect.any(String));
			expect(createAppMock).toHaveBeenCalledWith({ projectId: project.id, appId });
		});

		it('opens the create dialog of MCP servers when mcpServer is the main action', async () => {
			mcpServers.enabled = true;
			const project = createTestProject({ scopes: ['mcpServer:create'] });
			projectsStore.currentProject = project;
			const { getByTestId } = renderComponent({ props: { mainButton: 'mcpServer' } });

			await userEvent.click(getByTestId('add-resource-mcpServer'));

			expect(mcpServers.openCreateMcpServerDialog).toHaveBeenCalledWith(project.id);
		});

		it('falls back to the workflow button when custom MCP servers are off', () => {
			mcpServers.enabled = false;
			projectsStore.currentProject = createTestProject({
				scopes: ['workflow:create', 'mcpServer:create'],
			});

			const { getByTestId, queryByTestId } = renderComponent({
				props: { mainButton: 'mcpServer' },
			});

			expect(getByTestId('add-resource-workflow')).toBeInTheDocument();
			expect(queryByTestId('add-resource-mcpServer')).not.toBeInTheDocument();
		});

		it('should render workflow button as main by default', () => {
			const project = createTestProject({
				scopes: ['workflow:create'],
			});
			projectsStore.currentProject = project;

			const { getByTestId } = renderComponent();

			expect(getByTestId('add-resource-workflow')).toBeInTheDocument();
		});

		it('should render dataTable button as main when mainButton is dataTable', () => {
			const project = createTestProject({
				scopes: ['dataTable:create'],
			});
			projectsStore.currentProject = project;

			const { getByTestId } = renderComponent({ props: { mainButton: 'dataTable' } });

			expect(getByTestId('add-resource-dataTable')).toBeInTheDocument();
		});

		it('should create credential when credential is main button', async () => {
			const project = createTestProject({
				scopes: ['credential:create'],
			});
			projectsStore.currentProject = project;

			const { getByTestId } = renderComponent({ props: { mainButton: 'credential' } });

			await userEvent.click(getByTestId('add-resource-credential'));

			expect(mockPush).toHaveBeenCalledWith(
				expect.objectContaining({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: {
						projectId: project.id,
						credentialId: 'create',
					},
				}),
			);
		});

		it('disables credential creation while the route project has not loaded yet', async () => {
			route.params.projectId = 'team-project';
			projectsStore.currentProject = null;
			projectsStore.personalProject = createTestProject({
				id: 'personal-project',
				type: ProjectTypes.Personal,
				scopes: ['credential:create'],
			});

			const { getByTestId, queryByTestId, rerender } = renderComponent({
				props: { mainButton: 'credential' },
			});

			expect(getByTestId('add-resource-credential')).toBeDisabled();
			expect(queryByTestId('project-name')).not.toBeInTheDocument();

			projectsStore.currentProject = createTestProject({
				id: 'team-project',
				name: 'Team Project',
				scopes: ['credential:create'],
			});
			await rerender({ mainButton: 'credential' });

			expect(getByTestId('add-resource-credential')).toBeEnabled();
			await userEvent.click(getByTestId('add-resource-credential'));

			expect(mockPush).toHaveBeenCalledWith(
				expect.objectContaining({
					name: VIEWS.PROJECTS_CREDENTIALS,
					params: {
						projectId: 'team-project',
						credentialId: 'create',
					},
				}),
			);
		});

		it('disables credential creation while the loaded project belongs to a different route', () => {
			route.params.projectId = 'team-project-b';
			projectsStore.currentProject = createTestProject({
				id: 'team-project-a',
				scopes: ['credential:create'],
			});

			const { getByTestId } = renderComponent({ props: { mainButton: 'credential' } });

			expect(getByTestId('add-resource-credential')).toBeDisabled();
		});

		it('should enable variable create button if project scope allows it', () => {
			const project = createTestProject({
				scopes: ['projectVariable:create'],
			});
			projectsStore.currentProject = project;
			settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables] = true;

			const { getByTestId } = renderComponent({ props: { mainButton: 'variable' } });

			expect(getByTestId('add-resource-variable')).toBeInTheDocument();
			expect(getByTestId('add-resource-variable')).toBeEnabled();
		});

		it('should enable create variable button if global scope allows it', () => {
			usersStore.currentUser = mock<IUser>({
				globalScopes: ['variable:create'],
			});
			settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables] = true;

			const { getByTestId } = renderComponent({ props: { mainButton: 'variable' } });

			expect(getByTestId('add-resource-variable')).toBeInTheDocument();
			expect(getByTestId('add-resource-variable')).toBeEnabled();
		});

		it('should not enable variable create button if no scope allows it', () => {
			const project = createTestProject({
				scopes: [],
			});
			projectsStore.currentProject = project;
			settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables] = true;

			const { queryByTestId } = renderComponent({ props: { mainButton: 'variable' } });

			expect(queryByTestId('add-resource-variable')).toBeDisabled();
		});

		it('should disable variable create button if Variables feature is not enabled', () => {
			const project = createTestProject({
				scopes: ['projectVariable:create'],
			});
			projectsStore.currentProject = project;
			settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables] = false;

			const { queryByTestId } = renderComponent({ props: { mainButton: 'variable' } });

			expect(queryByTestId('add-resource-variable')).toBeDisabled();
		});

		it('should enable agent create button when project scope allows it', () => {
			settingsStore.isModuleActive = vi.fn().mockImplementation((mod) => mod === 'agents');
			settingsStore.isAgentsEnabled = true;
			const project = createTestProject({ scopes: ['agent:create'] });
			projectsStore.currentProject = project;
			projectsStore.myProjects = [project] as unknown as ProjectListItem[];

			const { getByTestId } = renderComponent({ props: { mainButton: 'agent' } });

			expect(getByTestId('add-resource-agent')).toBeInTheDocument();
			expect(getByTestId('add-resource-agent')).toBeEnabled();
		});

		it('keeps Create agent disabled while permitted dropdown actions still work', async () => {
			settingsStore.isAgentsEnabled = true;
			const project = createTestProject({ scopes: ['workflow:create', 'agent:create'] });
			projectsStore.currentProject = project;
			projectsStore.myProjects = [project] as unknown as ProjectListItem[];

			const { getByTestId, queryByTestId } = renderComponent({
				props: { mainButton: 'agent', disableAgentCreation: true },
			});

			expect(getByTestId('add-resource-agent')).toBeDisabled();
			expect(queryByTestId('add-resource-workflow')).not.toBeInTheDocument();
			expect(queryByTestId('menu-agent')).not.toBeInTheDocument();
			expect(getByTestId('menu-credential')).toBeDisabled();
			const workflowAction = getByTestId('menu-workflow');
			expect(workflowAction).toBeEnabled();
			await userEvent.click(workflowAction);
			expect(mockPush).toHaveBeenCalledWith(
				expect.objectContaining({
					name: VIEWS.NEW_WORKFLOW,
					query: expect.objectContaining({ projectId: project.id }),
				}),
			);
		});

		it('should disable agent create button when no scope allows it', () => {
			settingsStore.isModuleActive = vi.fn().mockImplementation((mod) => mod === 'agents');
			settingsStore.isAgentsEnabled = true;
			const project = createTestProject({ scopes: [] });
			projectsStore.currentProject = project;
			projectsStore.myProjects = [project] as unknown as ProjectListItem[];

			const { getByTestId } = renderComponent({ props: { mainButton: 'agent' } });

			expect(getByTestId('add-resource-agent')).toBeDisabled();
		});
	});
});
