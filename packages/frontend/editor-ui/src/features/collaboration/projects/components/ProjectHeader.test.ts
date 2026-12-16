import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import {
	ResourceListSearchTargetKey,
	ResourceListToolbarTargetKey,
} from '@/app/components/layouts/resourceListToolbar';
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
import { SELF_HEALING_CONFIGURATION_VIEW } from '@n8n/frontend-constants/self-healing';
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
import { useFavoritesStore } from '@/app/stores/favorites.store';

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
// The navigation decides the page name for the title path.
const navigationPage = vi.hoisted(() => ({
	current: { id: 'credentials', label: 'Credentials', active: true } as
		| { id: string; label: string; active: boolean; pagePreview?: boolean }
		| undefined,
}));
vi.mock('@/app/components/appNavigation/useAppNavigation', () => ({
	useAppNavigation: () => ({
		currentLocation: {
			get value() {
				return navigationPage.current
					? { rootTo: '/projects/p1', page: navigationPage.current }
					: undefined;
			},
		},
	}),
}));

const trackClickedNewAgent = vi.fn();
vi.mock('@/features/agents/composables/useAgentTelemetry', () => ({
	useAgentTelemetry: () => ({
		trackClickedNewAgent,
	}),
}));

const hasProjectSettingsOverride: { value: boolean | undefined } = { value: undefined };
vi.mock('@/features/collaboration/projects/projects.utils', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('@/features/collaboration/projects/projects.utils')>();
	return {
		...actual,
		hasProjectSettings: (...args: Parameters<typeof actual.hasProjectSettings>) =>
			hasProjectSettingsOverride.value ?? actual.hasProjectSettings(...args),
	};
});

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
			RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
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
		navigationPage.current = undefined;
		hasProjectSettingsOverride.value = undefined;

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

	it('should give a list layout a place for its toolbar under the main button row', async () => {
		const setToolbarTarget = vi.fn();
		const { getByTestId } = renderComponent({
			global: { provide: { [ResourceListToolbarTargetKey]: setToolbarTarget } },
		});

		const toolbar = getByTestId('project-header-list-toolbar');
		expect(setToolbarTarget).toHaveBeenCalledWith(toolbar);
		expect(toolbar.parentElement).not.toContainElement(getByTestId('add-resource-buttons'));
	});

	it('should give a list layout a place for its search next to the main button', async () => {
		const setSearchTarget = vi.fn();
		const { getByTestId } = renderComponent({
			global: { provide: { [ResourceListSearchTargetKey]: setSearchTarget } },
		});

		const search = getByTestId('project-header-list-search');
		expect(setSearchTarget).toHaveBeenCalledWith(search);
		expect(search.parentElement).toContainElement(getByTestId('add-resource-buttons'));
		// The search works in a read-only environment, so the read-only tooltip leaves it out.
		expect(getByTestId('add-resource-buttons').parentElement).not.toContainElement(search);
	});

	it('should not render a search place outside a list layout', async () => {
		const { queryByTestId } = renderComponent();

		expect(queryByTestId('project-header-list-search')).not.toBeInTheDocument();
	});

	it('should show the project actions and the page actions in one menu in the title row', async () => {
		projectsStore.currentProject = { id: 'p1', name: 'My Project', type: 'team' } as Project;
		const favoritesStore = mockedStore(useFavoritesStore);
		const { getByTestId, emitted } = renderComponent({
			props: { menuItems: [{ id: 'mcp', testId: 'action-mcp', label: 'MCP access' }] },
		});

		const trigger = getByTestId('project-header-actions');
		expect(getByTestId('add-resource-buttons').parentElement).not.toContainElement(trigger);

		await userEvent.click(trigger);
		const menu = await waitFor(() => getByTestId('project-header-actions-dropdown'));
		expect(within(menu).getByTestId('project-favorite-btn')).toBeInTheDocument();

		await userEvent.click(within(menu).getByTestId('action-mcp'));
		expect(emitted('menuSelect')).toEqual([['mcp']]);

		await userEvent.click(trigger);
		await userEvent.click(
			within(await waitFor(() => getByTestId('project-header-actions-dropdown'))).getByTestId(
				'project-favorite-btn',
			),
		);
		expect(favoritesStore.toggleFavorite).toHaveBeenCalledWith('p1', 'project');
	});

	it('should show no menu when the header has no actions', () => {
		projectsStore.currentProject = { id: 'p1', name: 'Personal', type: 'personal' } as Project;
		const { queryByTestId } = renderComponent();

		expect(queryByTestId('project-header-actions')).not.toBeInTheDocument();
	});

	it('should put one list toolbar on the shared pages too', async () => {
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
		const setToolbarTarget = vi.fn();
		const { getByTestId, getAllByTestId } = renderComponent({
			global: { provide: { [ResourceListToolbarTargetKey]: setToolbarTarget } },
		});

		const toolbar = getByTestId('project-header-list-toolbar');
		expect(getAllByTestId('project-header-list-toolbar')).toHaveLength(1);
		expect(setToolbarTarget).toHaveBeenCalledWith(toolbar);
	});

	it('should hide the create button on a page that creates nothing', async () => {
		const { queryByTestId } = renderComponent({ props: { hideCreateButton: true } });

		expect(queryByTestId('add-resource-buttons')).not.toBeInTheDocument();
	});

	it('should not render a toolbar place outside a list layout', async () => {
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
		const { queryByTestId } = renderComponent();

		expect(queryByTestId('project-header-list-toolbar')).not.toBeInTheDocument();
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

	it('Overview: should render the correct title and no subtitle', async () => {
		settingsStore.isDataTableFeatureEnabled = false;
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);
		const { getByTestId, queryByTestId, rerender } = renderComponent();

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent('Home');
		expect(queryByTestId('project-subtitle')).not.toBeInTheDocument();
	});

	it('Shared with you: should render the correct title and no subtitle', async () => {
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
		const { getByTestId, queryByTestId, rerender } = renderComponent();

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent('Shared with you');
		expect(queryByTestId('project-subtitle')).not.toBeInTheDocument();
	});

	it('Personal: should render the correct title and no subtitle', async () => {
		settingsStore.isDataTableFeatureEnabled = false;
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		const { getByTestId, queryByTestId, rerender } = renderComponent();

		projectsStore.currentProject = { type: ProjectTypes.Personal } as Project;

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent('Personal');
		expect(queryByTestId('project-subtitle')).not.toBeInTheDocument();
	});

	it('Personal: should render the correct title when currentProject is null but personalProject exists', async () => {
		settingsStore.isDataTableFeatureEnabled = false;
		vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
		vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
		const { getByTestId, queryByTestId, rerender } = renderComponent();

		projectsStore.currentProject = null;
		projectsStore.personalProject = { type: ProjectTypes.Personal } as Project;

		await rerender({});

		expect(getByTestId('project-name')).toHaveTextContent('Personal');
		expect(queryByTestId('project-subtitle')).not.toBeInTheDocument();
	});

	describe('page path', () => {
		beforeEach(() => {
			navigationPage.current = { id: 'credentials', label: 'Credentials', active: true };
			projectsStore.currentProject = { name: 'My Project' } as Project;
		});

		const pageSlot = {
			page: '<template #page="{ page }"><span data-test-id="page-slot">{{ page.label }}</span></template>',
		};

		it.each([
			['collapsed', true],
			['open', false],
		])(
			'shows the project name as the title when the page does not continue the path (%s)',
			(_, collapsed) => {
				uiStore.sidebarMenuCollapsed = collapsed;
				const { getByTestId, queryByTestId } = renderComponent();

				expect(queryByTestId('project-page-path')).not.toBeInTheDocument();
				expect(getByTestId('project-name')).toHaveTextContent('My Project');
			},
		);

		it('shows the project and the page when the page continues the path', () => {
			const { getByTestId } = renderComponent({ slots: pageSlot });

			expect(getByTestId('project-page-path')).toBeInTheDocument();
			expect(getByTestId('project-name')).toHaveTextContent('My Project');
			expect(getByTestId('page-slot')).toHaveTextContent('Credentials');
		});

		it('shows a Preview tag after the path of a preview page', () => {
			navigationPage.current = { id: 'agents', label: 'Agents', active: true, pagePreview: true };
			const { getByTestId } = renderComponent({ slots: pageSlot });

			expect(getByTestId('project-page-preview')).toBeInTheDocument();
		});

		it('shows no Preview tag after the title of other pages', () => {
			uiStore.sidebarMenuCollapsed = false;
			const { queryByTestId } = renderComponent();

			expect(queryByTestId('project-page-preview')).not.toBeInTheDocument();
		});

		it('leaves the project star out of the page path', () => {
			projectsStore.currentProject = { name: 'My Project', type: 'team' } as Project;
			const { getByTestId, queryByTestId } = renderComponent({ slots: pageSlot });

			expect(getByTestId('project-page-path')).toBeInTheDocument();
			expect(queryByTestId('project-favorite-btn')).not.toBeInTheDocument();
		});

		it.each([
			['collapsed', true],
			['open', false],
		])('lets the page continue the path while the navigation panel is %s', (_, collapsed) => {
			uiStore.sidebarMenuCollapsed = collapsed;
			const { getByTestId, queryByTestId } = renderComponent({
				slots: {
					page: '<template #page="{ page }"><span data-test-id="page-slot">{{ page.label }} › Folder</span></template>',
				},
			});

			expect(getByTestId('page-slot')).toHaveTextContent('Credentials › Folder');
			expect(queryByTestId('project-page-name')).not.toBeInTheDocument();
		});

		it('links the project name and ends the page menu with Project settings', async () => {
			uiStore.sidebarMenuCollapsed = true;
			route.params.projectId = 'p1';
			projectsStore.currentProject = createTestProject({
				id: 'p1',
				name: 'My Project',
				type: ProjectTypes.Team,
				scopes: ['project:update'],
			});
			const { getByTestId } = renderComponent({
				props: { menuItems: [{ id: 'rename', testId: 'action-rename', label: 'Rename' }] },
				slots: {
					page: '<template #page="{ page }"><span data-test-id="page-slot">Folder</span></template>',
				},
			});

			expect(getByTestId('project-name').tagName).toBe('A');

			await userEvent.click(getByTestId('project-header-actions'));
			const menu = await waitFor(() => getByTestId('project-header-actions-dropdown'));
			const items = within(menu).getAllByRole('menuitem');
			expect(items.map((item) => item.textContent?.trim())).toEqual(['Rename', 'Project settings']);
			// The project star stays on the project page.
			expect(within(menu).queryByTestId('project-favorite-btn')).not.toBeInTheDocument();

			await userEvent.click(within(menu).getByTestId('project-settings-btn'));
			expect(mockPush).toHaveBeenCalledWith({
				name: VIEWS.PROJECT_SETTINGS,
				params: { projectId: 'p1' },
			});
		});

		it('shows only the project when the navigation has no page for the route', () => {
			uiStore.sidebarMenuCollapsed = true;
			navigationPage.current = undefined;
			const { queryByTestId } = renderComponent();

			expect(queryByTestId('project-page-path')).not.toBeInTheDocument();
		});

		it('shows the tabs for a project that the navigation does not list', () => {
			navigationPage.current = undefined;
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);
			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalled();
		});

		it.each([
			['collapsed', true],
			['open', false],
		])(
			'lets the page continue the path without a navigation page while the panel is %s',
			(_, collapsed) => {
				uiStore.sidebarMenuCollapsed = collapsed;
				navigationPage.current = undefined;
				projectsStore.currentProject = { name: 'Their Project', type: 'personal' } as Project;
				const { getByTestId } = renderComponent({
					slots: {
						page: '<template #page="{ page }"><span data-test-id="page-slot">{{ page?.label ?? \'Workflows\' }} › Folder</span></template>',
					},
				});

				expect(getByTestId('project-page-path')).toHaveTextContent('Workflows › Folder');
			},
		);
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

	it('should create a workflow', async () => {
		const project = createTestProject({
			scopes: ['workflow:create'],
		});
		projectsStore.currentProject = project;

		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('add-resource-workflow'));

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

		expect(queryByTestId('menu-agent')).not.toBeInTheDocument();
		expect(queryByTestId('add-resource-agent')).not.toBeInTheDocument();
		expect(getByTestId('add-resource-workflow')).toBeEnabled();
	});

	describe('tabs inside a folder', () => {
		afterEach(() => {
			delete route.params.folderId;
		});

		it('should show the tabs at the top of the list', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalled();
		});

		it('should hide the tabs inside a folder', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
			route.params.folderId = 'folder-1';

			renderComponent();

			expect(projectTabsSpy).not.toHaveBeenCalled();
		});
	});

	describe('Home settings', () => {
		const personal = () =>
			createTestProject({ id: 'personal-1', type: ProjectTypes.Personal, name: 'Me' });

		beforeEach(() => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);
			projectsStore.personalProject = personal();
			hasProjectSettingsOverride.value = true;
		});

		it('opens the personal project settings from Home when the license has neither team projects nor folders', async () => {
			projectsStore.isTeamProjectFeatureEnabled = false;
			settingsStore.isFoldersFeatureEnabled = false;
			const { getByTestId } = renderComponent();

			await userEvent.click(getByTestId('project-header-actions'));
			const menu = await waitFor(() => getByTestId('project-header-actions-dropdown'));
			await userEvent.click(within(menu).getByTestId('project-settings-btn'));

			expect(mockPush).toHaveBeenCalledWith({
				name: VIEWS.PROJECT_SETTINGS,
				params: { projectId: 'personal-1' },
			});
		});

		it.each([
			['team projects', true, false],
			['folders', false, true],
		])('shows no settings on Home when the license has %s', (_, teamProjects, folders) => {
			projectsStore.isTeamProjectFeatureEnabled = teamProjects;
			settingsStore.isFoldersFeatureEnabled = folders;
			const { queryByTestId } = renderComponent();

			expect(queryByTestId('project-header-actions')).not.toBeInTheDocument();
		});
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

		it('renders the tabs on the overview page', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(true);

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalled();
		});

		it('does not render the tabs on a project page without a project', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(false);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			renderComponent();

			expect(projectTabsSpy).not.toHaveBeenCalled();
		});

		it('should filter out tabs from inactive modules', () => {
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			const activeTabs = [{ value: 'active-tab', label: 'Active Tab' }];
			const inactiveTabs = [{ value: 'inactive-tab', label: 'Inactive Tab' }];

			uiStore.moduleTabs.shared = {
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
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			const module1Tabs = [
				{ value: 'module1-tab1', label: 'Module 1 Tab 1' },
				{ value: 'module1-tab2', label: 'Module 1 Tab 2' },
			];
			const module2Tabs = [{ value: 'module2-tab1', label: 'Module 2 Tab 1' }];

			uiStore.moduleTabs.shared = {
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
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			uiStore.moduleTabs.shared = {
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
			vi.spyOn(projectPages, 'isSharedSubPage', 'get').mockReturnValue(true);
			vi.spyOn(projectPages, 'isOverviewSubPage', 'get').mockReturnValue(false);

			uiStore.moduleTabs.shared = {}; // No modules

			renderComponent();

			expect(projectTabsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					'additional-tabs': [],
				}),
				null,
			);
		});
	});

	describe('personal self-healing actions', () => {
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

		it('opens a personal configuration from the header and keeps workflow creation in the menu', async () => {
			setProject(ProjectTypes.Personal, true);
			const { getByRole, getByTestId } = renderComponent({ props: { mainButton: 'selfHealing' } });

			await userEvent.click(getByRole('button', { name: 'Add configuration' }));

			expect(mockPush).toHaveBeenCalledWith({
				name: SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'project', configurationId: 'new' },
			});
			expect(getByTestId('menu-workflow')).toBeInTheDocument();
		});

		it('opens the personal project settings from the header menu', async () => {
			setProject(ProjectTypes.Personal, true);
			const { getByTestId } = renderComponent();

			await userEvent.click(getByTestId('project-header-actions'));
			const menu = await waitFor(() => getByTestId('project-header-actions-dropdown'));
			await userEvent.click(within(menu).getByTestId('project-settings-btn'));

			expect(mockPush).toHaveBeenCalledWith(
				expect.objectContaining({ params: { projectId: 'project' } }),
			);
		});

		it('leaves settings out of the personal project menu when self-healing is off', () => {
			setProject(ProjectTypes.Personal, false);
			const { queryByTestId } = renderComponent();

			expect(queryByTestId('project-header-actions')).not.toBeInTheDocument();
		});

		it('disables configuration creation when the current project does not match the route', () => {
			setProject(ProjectTypes.Personal, true);
			route.params.projectId = 'another-project';
			const { getByRole } = renderComponent({ props: { mainButton: 'selfHealing' } });

			expect(getByRole('button', { name: 'Add configuration' })).toBeDisabled();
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
