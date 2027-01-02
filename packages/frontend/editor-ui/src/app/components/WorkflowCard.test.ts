import type { Mock, MockInstance } from 'vitest';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestWorkflow } from '@/__tests__/mocks';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import { MODAL_CONFIRM, WORKFLOW_SHARE_MODAL_KEY } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import WorkflowCard from '@/app/components/WorkflowCard.vue';
import type { WorkflowResource } from '@/Interface';
import type { IUser } from '@n8n/rest-api-client/api/users';
import type { FrontendSettings, WorkflowSelfHealingStatus } from '@n8n/api-types';
import * as vueRouter from 'vue-router';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { useMessage } from '@/app/composables/useMessage';
import { useToast } from '@n8n/composables/useToast';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useWorkflowActivate } from '@/app/composables/useWorkflowActivate';
import { createTestingPinia } from '@pinia/testing';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useMCPStore } from '@n8n/frontend-module-mcp';
import { useUIStore } from '@/app/stores/ui.store';
import { SURFACE_MCP_ONBOARDING_MODAL_KEY } from '@/experiments/surfaceMcpToNewCloudUsers/constants';
// Experiment cleanup: remove with openWorkflowInAssistant.
import { useOpenWorkflowInAssistantStore } from '@/experiments/openWorkflowInAssistant/stores/openWorkflowInAssistant.store';
import { INSTANCE_AI_NEW_VIEW } from '@/features/ai/instanceAi/constants';
import { INBOX_VIEW } from '@n8n/frontend-constants/inbox';
import {
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
	SELF_HEALING_CONFIGURATION_VIEW,
} from '@n8n/frontend-constants/self-healing';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { getWorkflowSelfHealingStatuses } from '@/features/shared/selfHealing/selfHealing.api';
import { setSelfHealingAvailability } from '@/features/shared/selfHealing/selfHealing.test.utils';
import {
	clearSelfHealingStatusCache,
	useSelfHealingStatus,
} from '@/features/shared/selfHealing/useSelfHealingStatus';

const { track } = vi.hoisted(() => ({
	track: vi.fn(),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('@/features/shared/selfHealing/selfHealing.api', () => ({
	getWorkflowSelfHealingStatuses: vi.fn(),
	getExecutionSelfHealingStatuses: vi.fn(),
}));

vi.mock('vue-router', async (importOriginal) => {
	const actual = await importOriginal<typeof import('vue-router')>();
	const push = vi.fn();
	const resolve = vi.fn().mockReturnValue({ href: '' });
	return {
		...actual,
		useRouter: () => ({
			push,
			resolve,
		}),
		useRoute: () => ({
			params: {},
			location: {},
		}),
		RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' },
	};
});

const usageNotice = vi.hoisted(() => ({ mcpServerUsageNotice: vi.fn(async () => null) }));
vi.mock('@/app/utils/mcpServerUsageNotice', () => usageNotice);

vi.mock('@n8n/composables/useToast', () => {
	const showError = vi.fn();
	const showMessage = vi.fn();
	const showToast = vi.fn();
	return {
		useToast: () => ({
			showError,
			showMessage,
			showToast,
		}),
	};
});

vi.mock('@/app/composables/useMessage', () => {
	const confirm = vi.fn(async () => MODAL_CONFIRM);
	return {
		useMessage: () => ({
			confirm,
		}),
	};
});

vi.mock('@/app/composables/useWorkflowActivate', () => {
	const unpublishWorkflowFromHistory = vi.fn().mockResolvedValue(true);
	const publishWorkflow = vi.fn().mockResolvedValue({ success: true });
	return {
		useWorkflowActivate: () => ({
			unpublishWorkflowFromHistory,
			publishWorkflow,
		}),
	};
});

vi.mock('@n8n/utils/event-bus', () => ({
	createEventBus: () => ({
		once: vi.fn((event, callback) => {
			// Auto-trigger the callback for testing
			if (event === 'unpublish') {
				callback();
			}
		}),
		emit: vi.fn(),
	}),
}));

const renderComponent = createComponentRenderer(WorkflowCard, {
	pinia: createTestingPinia({}),
});

const createWorkflow = (overrides = {}): WorkflowResource => ({
	resourceType: 'workflow',
	id: '1',
	name: 'My Workflow',
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
	active: true,
	activeVersionId: 'v1',
	isArchived: false,
	readOnly: false,
	...overrides,
});

describe('WorkflowCard', () => {
	let windowOpenSpy: MockInstance;
	let router: ReturnType<typeof vueRouter.useRouter>;
	let projectsStore: MockedStore<typeof useProjectsStore>;
	let settingsStore: MockedStore<typeof useSettingsStore>;
	let workflowsStore: MockedStore<typeof useWorkflowsStore>;
	let workflowsListStore: MockedStore<typeof useWorkflowsListStore>;
	let usersStore: MockedStore<typeof useUsersStore>;
	let mcpStore: MockedStore<typeof useMCPStore>;
	let uiStore: MockedStore<typeof useUIStore>;
	let message: ReturnType<typeof useMessage>;
	let toast: ReturnType<typeof useToast>;

	beforeEach(async () => {
		router = vueRouter.useRouter();
		projectsStore = mockedStore(useProjectsStore);
		settingsStore = mockedStore(useSettingsStore);
		workflowsStore = mockedStore(useWorkflowsStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		usersStore = mockedStore(useUsersStore);
		mcpStore = mockedStore(useMCPStore);
		uiStore = mockedStore(useUIStore);
		message = useMessage();
		toast = useToast();

		settingsStore.settings = {
			envFeatureFlags: {
				N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true,
			},
			activeModules: ['dynamic-credentials'],
		} as unknown as FrontendSettings;
		vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);

		windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should render a card with the workflow name and open workflow clicking on it', async () => {
		const data = createWorkflow();
		const { getByRole } = renderComponent({ props: { data } });
		const cardTitle = getByRole('heading', { level: 2, name: new RegExp(data.name) });

		expect(cardTitle).toBeInTheDocument();

		await userEvent.click(cardTitle);
		await waitFor(() => {
			expect(router.push).toHaveBeenCalledWith({
				name: VIEWS.WORKFLOW,
				params: { workflowId: data.id },
			});
		});

		// Opens in new tab if meta key is used
		const user = userEvent.setup();

		await user.keyboard('[ControlLeft>]');
		await user.click(cardTitle);
		await waitFor(() => {
			expect(router.push).toHaveBeenCalledTimes(1);
		});
		expect(windowOpenSpy).toHaveBeenCalled();
	});

	it('should open card actions menu and not open workflow, open only on card action', async () => {
		const data = createWorkflow();
		const { getByRole } = renderComponent({ props: { data } });
		const cardActionsOpener = getByRole('button', { name: 'More actions for My Workflow' });
		const controllingId = cardActionsOpener.getAttribute('aria-controls');

		await userEvent.click(cardActionsOpener);
		await waitFor(() => {
			expect(router.push).not.toHaveBeenCalled();
		});

		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		await userEvent.click(within(actions).getByTestId('action-open'));
		expect(actions).not.toHaveTextContent('Move');
		await waitFor(() => {
			expect(router.push).toHaveBeenCalledWith({
				name: VIEWS.WORKFLOW,
				params: { workflowId: data.id },
			});
		});
	});

	it('should open the share modal of the workflow from the card actions', async () => {
		const data = createWorkflow({ scopes: ['workflow:share'] });
		const { getByTestId } = renderComponent({ props: { data } });

		await userEvent.click(within(getByTestId('workflow-card-actions')).getByRole('button'));
		await userEvent.click(getByTestId('action-share'));

		expect(uiStore.openModalWithData).toHaveBeenCalledWith({
			name: WORKFLOW_SHARE_MODAL_KEY,
			data: { id: data.id },
		});
	});

	it('should render name and home project name', () => {
		const projectName = 'Test Project';
		const data = createWorkflow({
			homeProject: {
				name: projectName,
			},
		});
		const { getByRole, getByTestId } = renderComponent({
			props: { data, showOwnershipBadge: true },
		});

		const heading = getByRole('heading');
		const badge = getByTestId('card-badge');

		expect(heading).toHaveTextContent(data.name);
		expect(badge).toHaveTextContent(projectName);
	});

	it('should render name and personal project name', () => {
		const projectName = 'John Doe <john@n8n.io>';
		const data = createWorkflow({
			homeProject: {
				name: projectName,
			},
		});
		const { getByRole, getByTestId } = renderComponent({
			props: { data, showOwnershipBadge: true },
		});

		const heading = getByRole('heading');
		const badge = getByTestId('card-badge');

		expect(heading).toHaveTextContent(data.name);
		expect(badge).toHaveTextContent('John Doe');
	});

	describe('breadcrumb base-path handling', () => {
		const FOLDER_PATH = '/projects/1/folders/1';

		const breadcrumbRenderOptions = () => ({
			props: {
				data: createWorkflow({
					homeProject: { id: '1', name: 'Project 1', type: ProjectTypes.Team },
					parentFolder: { id: '2', name: 'Parent folder', parentFolderId: null },
				}),
				showOwnershipBadge: true,
			},
			global: {
				stubs: {
					ProjectCardBadge: { template: '<div><slot /></div>' },
					N8nBreadcrumbs: { props: ['items'], template: '<div>{{ items[0]?.href }}</div>' },
				},
			},
		});

		beforeEach(() => {
			(router.resolve as unknown as Mock).mockReturnValue({
				href: FOLDER_PATH,
				fullPath: FOLDER_PATH,
			});
		});

		it('renders the parent-folder breadcrumb link', () => {
			const { getByTestId } = renderComponent(breadcrumbRenderOptions());

			expect(getByTestId('workflow-card-breadcrumbs').textContent).toBe(FOLDER_PATH);
		});

		describe('subpath deployment (e.g. N8N_PATH=/n8n/)', () => {
			const BASE_PREFIXED = `/n8n${FOLDER_PATH}`;

			beforeEach(() => {
				(router.resolve as unknown as Mock).mockReturnValue({
					href: BASE_PREFIXED,
					fullPath: FOLDER_PATH,
				});
			});

			it('keeps breadcrumb links base-relative', () => {
				const { getByTestId } = renderComponent(breadcrumbRenderOptions());

				expect(getByTestId('workflow-card-breadcrumbs').textContent).toBe(FOLDER_PATH);
			});
		});
	});

	it("should show 'Move' action if there is move resource permission and team projects available", async () => {
		vi.spyOn(projectsStore, 'isTeamProjectFeatureEnabled', 'get').mockReturnValue(true);
		vi.spyOn(settingsStore, 'isFoldersFeatureEnabled', 'get').mockReturnValue(true);
		vi.spyOn(vueRouter, 'useRoute').mockReturnValueOnce({
			name: VIEWS.PROJECTS,
		} as vueRouter.RouteLocationNormalizedLoadedGeneric);

		const data = createWorkflow({
			scopes: ['workflow:move'],
		});
		const { getByTestId } = renderComponent({ props: { data, areFoldersEnabled: true } });
		const cardActions = getByTestId('workflow-card-actions');

		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');

		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).toHaveTextContent('Move');
	});

	it("should show 'Move' action if there is update resource permission and folders available", async () => {
		vi.spyOn(settingsStore, 'isFoldersFeatureEnabled', 'get').mockReturnValue(true);
		vi.spyOn(vueRouter, 'useRoute').mockReturnValueOnce({
			name: VIEWS.PROJECTS,
		} as vueRouter.RouteLocationNormalizedLoadedGeneric);

		const data = createWorkflow({
			scopes: ['workflow:update'],
		});

		const { getByTestId } = renderComponent({ props: { data, areFoldersEnabled: true } });
		const cardActions = getByTestId('workflow-card-actions');

		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');

		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).toHaveTextContent('Move');
	});

	it("should not show 'Move' action on the 'Shared with you' page", async () => {
		vi.spyOn(settingsStore, 'isFoldersFeatureEnabled', 'get').mockReturnValue(true);

		const data = createWorkflow({
			scopes: ['workflow:update'],
		});

		vi.spyOn(vueRouter, 'useRoute').mockReturnValueOnce({
			name: VIEWS.SHARED_WORKFLOWS,
		} as vueRouter.RouteLocationNormalizedLoadedGeneric);

		const { getByTestId } = renderComponent({ props: { data } });
		const cardActions = getByTestId('workflow-card-actions');

		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');

		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).not.toHaveTextContent('Move');
	});

	it("should not show 'Move' action on read only instance", async () => {
		vi.spyOn(projectsStore, 'isTeamProjectFeatureEnabled', 'get').mockReturnValue(true);
		vi.spyOn(settingsStore, 'isFoldersFeatureEnabled', 'get').mockReturnValue(true);
		vi.spyOn(vueRouter, 'useRoute').mockReturnValueOnce({
			name: VIEWS.PROJECTS,
		} as vueRouter.RouteLocationNormalizedLoadedGeneric);

		const data = createWorkflow({
			scopes: ['workflow:update'],
		});

		const { getByTestId } = renderComponent({
			props: { data, areFoldersEnabled: true, readOnly: true },
		});
		const cardActions = getByTestId('workflow-card-actions');

		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');

		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).not.toHaveTextContent('Move');
	});

	it("should have 'Archive' action on non archived nonactive workflows", async () => {
		const data = createWorkflow({
			active: false,
			isArchived: false,
			scopes: ['workflow:delete'],
		});

		const { getByTestId, emitted } = renderComponent({
			props: { data },
		});
		const cardActions = getByTestId('workflow-card-actions');
		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');
		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).toHaveTextContent('Archive');
		expect(actions).not.toHaveTextContent('Unarchive');
		expect(actions).not.toHaveTextContent('Delete');

		await userEvent.click(getByTestId('action-archive'));

		expect(screen.queryByTestId('workflow-archive-dialog')).not.toBeInTheDocument();
		expect(workflowsStore.archiveWorkflow).toHaveBeenCalledTimes(1);
		expect(workflowsStore.archiveWorkflow).toHaveBeenCalledWith(data.id);
		expect(toast.showError).not.toHaveBeenCalled();
		expect(toast.showToast).toHaveBeenCalledTimes(1);
		expect(emitted()['workflow:archived']).toHaveLength(1);
	});

	it('does not archive another workflow when the list reuses the card during the server lookup', async () => {
		let finishLookup = () => {};
		usageNotice.mcpServerUsageNotice.mockReturnValueOnce(
			new Promise<null>((resolve) => {
				finishLookup = () => resolve(null);
			}),
		);
		const first = createWorkflow({ id: 'wf-a', active: false, scopes: ['workflow:delete'] });
		const second = createWorkflow({ id: 'wf-b', active: true, scopes: ['workflow:delete'] });
		const { getByTestId, rerender } = renderComponent({ props: { data: first } });

		await userEvent.click(within(getByTestId('workflow-card-actions')).getByRole('button'));
		await userEvent.click(getByTestId('action-archive'));
		await rerender({ data: second });
		finishLookup();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(workflowsStore.archiveWorkflow).not.toHaveBeenCalled();
	});

	it("should confirm 'Archive' action on active workflows", async () => {
		const data = createWorkflow({
			isArchived: false,
			active: true,
			scopes: ['workflow:delete'],
		});

		const { getByTestId, emitted } = renderComponent({
			props: { data },
		});
		const cardActions = getByTestId('workflow-card-actions');
		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');
		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).toHaveTextContent('Archive');
		expect(actions).not.toHaveTextContent('Unarchive');
		expect(actions).not.toHaveTextContent('Delete');

		await userEvent.click(getByTestId('action-archive'));
		const dialog = await screen.findByTestId('workflow-archive-dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));

		await waitFor(() => expect(workflowsStore.archiveWorkflow).toHaveBeenCalledTimes(1));
		expect(workflowsStore.archiveWorkflow).toHaveBeenCalledWith(data.id);
		expect(toast.showError).not.toHaveBeenCalled();
		expect(toast.showToast).toHaveBeenCalledTimes(1);
		expect(emitted()['workflow:archived']).toHaveLength(1);
	});

	it('should show a "Delete permanently" link in the archive toast that deletes the archived workflow', async () => {
		const data = createWorkflow({
			active: false,
			isArchived: false,
			scopes: ['workflow:delete'],
		});

		const { getByTestId, emitted, rerender } = renderComponent({ props: { data } });
		await userEvent.click(within(getByTestId('workflow-card-actions')).getByRole('button'));
		await userEvent.click(getByTestId('action-archive'));

		expect(toast.showToast).toHaveBeenCalledTimes(1);
		const toastConfig = vi.mocked(toast.showToast).mock.calls[0][0];
		expect(toastConfig.message).toContain('archive-toast-delete-permanently-link');
		expect(toastConfig.onClick).toBeDefined();

		// Simulate v-for reuse: parent replaces props.data with a different workflow.
		// The toast onClick must still delete the originally archived workflow.
		await rerender({ data: createWorkflow({ id: 'different-id', name: 'Other Workflow' }) });

		const anchor = document.createElement('a');
		toastConfig.onClick?.({ target: anchor, preventDefault: vi.fn() } as unknown as MouseEvent);
		await waitFor(() => {
			expect(workflowsListStore.deleteWorkflow).toHaveBeenCalledTimes(1);
		});
		expect(workflowsListStore.deleteWorkflow).toHaveBeenCalledWith(data.id);
		expect(emitted()['workflow:deleted']).toHaveLength(1);
	});

	it('should not delete when "Delete permanently" confirmation is cancelled', async () => {
		const data = createWorkflow({
			active: false,
			isArchived: false,
			scopes: ['workflow:delete'],
		});

		const { getByTestId } = renderComponent({ props: { data } });
		await userEvent.click(within(getByTestId('workflow-card-actions')).getByRole('button'));
		await userEvent.click(getByTestId('action-archive'));

		const toastConfig = vi.mocked(toast.showToast).mock.calls[0][0];
		vi.mocked(message.confirm).mockResolvedValueOnce('cancel');

		const anchor = document.createElement('a');
		toastConfig.onClick?.({ target: anchor, preventDefault: vi.fn() } as unknown as MouseEvent);
		await waitFor(() => {
			expect(message.confirm).toHaveBeenCalled();
		});
		expect(workflowsListStore.deleteWorkflow).not.toHaveBeenCalled();
	});

	it("should have 'Unarchive' action on archived workflows", async () => {
		const data = createWorkflow({
			isArchived: true,
			scopes: ['workflow:delete'],
		});

		const { getByTestId, emitted } = renderComponent({
			props: { data },
		});
		const cardActions = getByTestId('workflow-card-actions');
		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');
		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).not.toHaveTextContent('Archive');
		expect(actions).toHaveTextContent('Unarchive');
		expect(actions).toHaveTextContent('Delete');

		await userEvent.click(getByTestId('action-unarchive'));

		expect(workflowsStore.unarchiveWorkflow).toHaveBeenCalledTimes(1);
		expect(workflowsStore.unarchiveWorkflow).toHaveBeenCalledWith(data.id);
		expect(toast.showError).not.toHaveBeenCalled();
		expect(toast.showMessage).toHaveBeenCalledTimes(1);
		expect(emitted()['workflow:unarchived']).toHaveLength(1);
	});

	it("should show 'Delete' action on archived workflows", async () => {
		const data = createWorkflow({
			isArchived: true,
			scopes: ['workflow:delete'],
		});

		const { getByTestId, emitted } = renderComponent({
			props: { data },
		});
		const cardActions = getByTestId('workflow-card-actions');
		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');
		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).not.toHaveTextContent('Archive');
		expect(actions).toHaveTextContent('Unarchive');
		expect(actions).toHaveTextContent('Delete');

		await userEvent.click(getByTestId('action-delete'));

		expect(message.confirm).toHaveBeenCalledTimes(1);
		expect(workflowsListStore.deleteWorkflow).toHaveBeenCalledTimes(1);
		expect(workflowsListStore.deleteWorkflow).toHaveBeenCalledWith(data.id);
		expect(toast.showError).not.toHaveBeenCalled();
		expect(toast.showMessage).toHaveBeenCalledTimes(1);
		expect(emitted()['workflow:deleted']).toHaveLength(1);
	});

	it('should show Read only mode', async () => {
		const data = createWorkflow();
		const { getByRole } = renderComponent({ props: { data } });

		const heading = getByRole('heading');
		expect(heading).toHaveTextContent('Read only');
	});

	it('should show MCP toggle on the card when module is enabled and user can update', () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: false,
			},
			isArchived: false,
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		const mcpToggle = getByTestId('workflow-card-mcp-toggle');
		expect(mcpToggle).toBeVisible();
		expect(mcpToggle).toHaveAttribute('aria-checked', 'false');
	});

	it('should mark MCP toggle as pressed when workflow is available in MCP', () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: true,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		const mcpToggle = getByTestId('workflow-card-mcp-toggle');
		expect(mcpToggle).toHaveAttribute('aria-checked', 'true');
	});

	it('should render the MCP toggle as off when the instance module is disabled, even if the workflow is available in MCP', () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: true,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: false,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		const mcpToggle = getByTestId('workflow-card-mcp-toggle');
		expect(mcpToggle).toHaveAttribute('aria-checked', 'false');
	});

	it('should toggle MCP access when the MCP button is clicked', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: false,
			},
		});

		mcpStore.toggleWorkflowMcpAccess.mockResolvedValue({
			updatedCount: 1,
			skippedCount: 0,
			unchangedCount: 0,
			failedCount: 0,
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		await userEvent.click(getByTestId('workflow-card-mcp-toggle'));

		expect(mcpStore.toggleWorkflowMcpAccess).toHaveBeenCalledWith(data.id, true);
	});

	it('should not include MCP actions in the dropdown menu', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: true,
			},
			isArchived: false,
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		const actionsToggle = getByTestId('workflow-card-actions');
		const toggleButton = within(actionsToggle).getByRole('button');
		const controllingId = toggleButton.getAttribute('aria-controls');

		await userEvent.click(toggleButton);

		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}

		expect(within(actions).queryByTestId('action-enableMCPAccess')).not.toBeInTheDocument();
		expect(within(actions).queryByTestId('action-removeMCPAccess')).not.toBeInTheDocument();
	});

	it('should open the MCP onboarding modal when the switch is clicked while the instance module is off', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: false,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: false,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		const mcpToggle = getByTestId('workflow-card-mcp-toggle');
		expect(mcpToggle).toBeVisible();
		expect(mcpToggle).toHaveAttribute('aria-checked', 'false');

		await userEvent.click(mcpToggle);

		expect(mcpStore.toggleWorkflowMcpAccess).not.toHaveBeenCalled();
		expect(uiStore.openModalWithData).toHaveBeenCalledWith(
			expect.objectContaining({
				name: SURFACE_MCP_ONBOARDING_MODAL_KEY,
				data: expect.objectContaining({
					surface: 'workflow_card',
					onMcpAccessEnabled: expect.any(Function),
				}),
			}),
		);
	});

	it('should enable workflow MCP access when the modal callback fires', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: false,
			},
		});

		mcpStore.toggleWorkflowMcpAccess.mockResolvedValue({
			updatedCount: 1,
			skippedCount: 0,
			unchangedCount: 0,
			failedCount: 0,
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: false,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		await userEvent.click(getByTestId('workflow-card-mcp-toggle'));

		const openCall = vi.mocked(uiStore.openModalWithData).mock.calls.at(-1)?.[0];
		const callback = (openCall?.data as { onMcpAccessEnabled?: () => void } | undefined)
			?.onMcpAccessEnabled;
		callback?.();

		await waitFor(() => {
			expect(mcpStore.toggleWorkflowMcpAccess).toHaveBeenCalledWith(data.id, true);
		});
	});

	it('should not re-toggle when the modal callback fires and the workflow is already available', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: true,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: false,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		await userEvent.click(getByTestId('workflow-card-mcp-toggle'));

		const openCall = vi.mocked(uiStore.openModalWithData).mock.calls.at(-1)?.[0];
		const callback = (openCall?.data as { onMcpAccessEnabled?: () => void } | undefined)
			?.onMcpAccessEnabled;
		callback?.();

		expect(mcpStore.toggleWorkflowMcpAccess).not.toHaveBeenCalled();
	});

	it('should leave workflow MCP off if the modal callback never fires', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: false,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: false,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		await userEvent.click(getByTestId('workflow-card-mcp-toggle'));
		await waitFor(() => {
			expect(uiStore.openModalWithData).toHaveBeenCalled();
		});

		expect(mcpStore.toggleWorkflowMcpAccess).not.toHaveBeenCalled();
	});

	it('should show MCP toggle as disabled when user cannot update but workflow is available', () => {
		const data = createWorkflow({
			settings: {
				availableInMCP: true,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		const mcpToggle = getByTestId('workflow-card-mcp-toggle');
		expect(mcpToggle).toBeVisible();
		expect(mcpToggle).toBeDisabled();
	});

	it('should hide MCP toggle when user cannot update and workflow is not available', () => {
		const data = createWorkflow({
			settings: {
				availableInMCP: false,
			},
		});

		const { queryByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		expect(queryByTestId('workflow-card-mcp-toggle')).not.toBeInTheDocument();
	});

	it('should disable the MCP toggle for non-admins when instance MCP is off', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: false,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: false,
				isMcpModuleActive: true,
				canManageInstanceMcp: false,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		const mcpToggle = getByTestId('workflow-card-mcp-toggle');
		expect(mcpToggle).toBeVisible();
		expect(mcpToggle).toBeDisabled();

		await userEvent.click(mcpToggle);
		expect(uiStore.openModalWithData).not.toHaveBeenCalled();
		expect(mcpStore.toggleWorkflowMcpAccess).not.toHaveBeenCalled();
	});

	it('should hide MCP toggle when the MCP module is not loaded on the instance', () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: true,
			},
		});

		const { queryByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: false,
				isMcpModuleActive: false,
			},
		});

		expect(queryByTestId('workflow-card-mcp-toggle')).not.toBeInTheDocument();
	});

	it('should hide the inline MCP switch when the workflow-card MCP toggle experiment is off', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: false,
			},
		});

		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: false,
			},
		});

		expect(queryByTestId('workflow-card-mcp-toggle')).not.toBeInTheDocument();

		const actionsToggle = getByTestId('workflow-card-actions');
		const toggleButton = within(actionsToggle).getByRole('button');
		const controllingId = toggleButton.getAttribute('aria-controls');

		await userEvent.click(toggleButton);

		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(within(actions).getByTestId('action-enableMCPAccess')).toBeInTheDocument();
	});

	it('should show the legacy MCP indicator in the card description when the experiment is off and the workflow is available', () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: true,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: false,
			},
		});

		expect(getByTestId('workflow-card-mcp')).toBeVisible();
	});

	it('should hide the legacy MCP indicator when the experiment is on (the inline switch replaces it)', () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: true,
			},
		});

		const { queryByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		expect(queryByTestId('workflow-card-mcp')).not.toBeVisible();
	});

	it('should show Disable MCP access in the menu when the experiment is off and workflow is available', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: true,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: false,
			},
		});

		const actionsToggle = getByTestId('workflow-card-actions');
		const toggleButton = within(actionsToggle).getByRole('button');
		const controllingId = toggleButton.getAttribute('aria-controls');

		await userEvent.click(toggleButton);

		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(within(actions).getByTestId('action-removeMCPAccess')).toBeInTheDocument();
	});

	it('should call toggleWorkflowMcpAccess from the dropdown menu item when the experiment is off', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: false,
			},
		});

		mcpStore.toggleWorkflowMcpAccess.mockResolvedValue({
			updatedCount: 1,
			skippedCount: 0,
			unchangedCount: 0,
			failedCount: 0,
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: false,
			},
		});

		const actionsToggle = getByTestId('workflow-card-actions');
		const toggleButton = within(actionsToggle).getByRole('button');
		const controllingId = toggleButton.getAttribute('aria-controls');

		await userEvent.click(toggleButton);

		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		await userEvent.click(within(actions).getByTestId('action-enableMCPAccess'));

		expect(mcpStore.toggleWorkflowMcpAccess).toHaveBeenCalledWith(data.id, true);
	});

	it('should hide MCP menu items when the experiment is off and instance MCP is disabled', async () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			settings: {
				availableInMCP: false,
			},
		});

		const { getByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: false,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: false,
			},
		});

		const actionsToggle = getByTestId('workflow-card-actions');
		const toggleButton = within(actionsToggle).getByRole('button');
		const controllingId = toggleButton.getAttribute('aria-controls');

		await userEvent.click(toggleButton);

		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(within(actions).queryByTestId('action-enableMCPAccess')).not.toBeInTheDocument();
		expect(within(actions).queryByTestId('action-removeMCPAccess')).not.toBeInTheDocument();
	});

	it('should hide MCP toggle when workflow is archived', () => {
		const data = createWorkflow({
			scopes: ['workflow:update'],
			isArchived: true,
			settings: {
				availableInMCP: false,
			},
		});

		const { queryByTestId } = renderComponent({
			props: {
				data,
				isMcpEnabled: true,
				isMcpModuleActive: true,
				canManageInstanceMcp: true,
				isWorkflowCardMcpToggleEnabled: true,
			},
		});

		expect(queryByTestId('workflow-card-mcp-toggle')).not.toBeInTheDocument();
	});

	it('should show private credential indicator when workflow has resolvable credentials', () => {
		const data = createWorkflow({
			hasResolvableCredentials: true,
		});

		const { getByTestId } = renderComponent({ props: { data } });

		const indicator = getByTestId('workflow-card-private-credential');
		expect(indicator).toBeVisible();
	});

	it('should hide private credential indicator when workflow has no resolvable credentials', () => {
		const data = createWorkflow({
			hasResolvableCredentials: false,
		});

		const { queryByTestId } = renderComponent({ props: { data } });

		const indicator = queryByTestId('workflow-card-private-credential');
		expect(indicator).toBeNull();
	});

	it('should show Archived text on archived workflows', async () => {
		const data = createWorkflow({ isArchived: true });
		const { getByTestId, queryByTestId } = renderComponent({ props: { data } });

		expect(getByTestId('workflow-card-archived')).toBeInTheDocument();
		expect(getByTestId('workflow-card-archived')).toHaveTextContent('Archived');
		expect(queryByTestId('workflow-card-activator')).not.toBeInTheDocument();
	});

	it('should not show Archived text on non archived workflows', async () => {
		const data = createWorkflow({ isArchived: false });
		const { queryByTestId } = renderComponent({ props: { data } });

		expect(queryByTestId('workflow-card-archived')).not.toBeInTheDocument();
	});

	it("should show 'Duplicate' action when user has read permission and can create workflows", async () => {
		const data = createWorkflow({
			scopes: ['workflow:read'],
			isArchived: false,
		});

		vi.spyOn(vueRouter, 'useRoute').mockReturnValueOnce({
			name: VIEWS.PROJECTS,
		} as vueRouter.RouteLocationNormalizedLoadedGeneric);

		// Mock user with global workflow create permission
		usersStore.currentUser = {
			id: '1',
			email: 'test@example.com',
			firstName: 'Test',
			lastName: 'User',
			isDefaultUser: false,
			isPendingUser: false,
			mfaEnabled: false,
			globalScopes: ['workflow:create'],
		} as IUser;

		const { getByTestId } = renderComponent({ props: { data } });
		const cardActions = getByTestId('workflow-card-actions');

		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');

		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).toHaveTextContent('Duplicate');
	});

	it("should show 'Duplicate' action when user has project-level create workflow permission", async () => {
		const projectId = 'project-123';
		const data = createWorkflow({
			scopes: ['workflow:read'],
			isArchived: false,
			homeProject: {
				id: projectId,
				name: 'Test Project',
			},
		});

		vi.spyOn(vueRouter, 'useRoute').mockReturnValueOnce({
			name: VIEWS.PROJECTS,
		} as vueRouter.RouteLocationNormalizedLoadedGeneric);

		// Mock user without global workflow create permission
		usersStore.currentUser = {
			id: '1',
			email: 'test@example.com',
			firstName: 'Test',
			lastName: 'User',
			isDefaultUser: false,
			isPendingUser: false,
			mfaEnabled: false,
			globalScopes: [],
		} as IUser;

		// Mock project with workflow create permission
		projectsStore.myProjects = [
			{
				id: projectId,
				name: 'Test Project',
				icon: null,
				type: 'team',
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				role: 'project:editor',
				scopes: ['workflow:create'],
			} as ProjectListItem,
		];

		const { getByTestId } = renderComponent({ props: { data } });
		const cardActions = getByTestId('workflow-card-actions');

		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');

		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).toHaveTextContent('Duplicate');
	});

	it("should not show 'Duplicate' action when user does not have create workflow permission", async () => {
		const data = createWorkflow({
			scopes: ['workflow:read'],
			isArchived: false,
		});

		vi.spyOn(vueRouter, 'useRoute').mockReturnValueOnce({
			name: VIEWS.PROJECTS,
		} as vueRouter.RouteLocationNormalizedLoadedGeneric);

		// Mock user without workflow create permission
		usersStore.currentUser = {
			id: '1',
			email: 'test@example.com',
			firstName: 'Test',
			lastName: 'User',
			isDefaultUser: false,
			isPendingUser: false,
			mfaEnabled: false,
			globalScopes: [],
		} as IUser;

		const { getByTestId } = renderComponent({ props: { data } });
		const cardActions = getByTestId('workflow-card-actions');

		expect(cardActions).toBeInTheDocument();

		const cardActionsOpener = within(cardActions).getByRole('button');
		expect(cardActionsOpener).toBeInTheDocument();

		const controllingId = cardActionsOpener.getAttribute('aria-controls');

		await userEvent.click(cardActionsOpener);
		const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
		if (!actions) {
			throw new Error('Actions menu not found');
		}
		expect(actions).not.toHaveTextContent('Duplicate');
	});

	describe('Unpublish functionality', () => {
		beforeEach(() => {
			// Enable draft/publish feature by default for unpublish tests
			settingsStore.isFeatureEnabled = vi.fn().mockReturnValue(true);
		});

		it('should show "Unpublish" action when workflow is published and user has permissions', async () => {
			const data = createWorkflow({
				activeVersionId: 'v1', // Published workflow
				scopes: ['workflow:unpublish'],
			});

			const { getByTestId } = renderComponent({ props: { data } });
			const cardActions = getByTestId('workflow-card-actions');
			const cardActionsOpener = within(cardActions).getByRole('button');
			const controllingId = cardActionsOpener.getAttribute('aria-controls');

			await userEvent.click(cardActionsOpener);
			const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
			if (!actions) {
				throw new Error('Actions menu not found');
			}

			expect(actions).toHaveTextContent('Unpublish');
		});

		it('should not show "Unpublish" action when workflow is not published', async () => {
			const data = createWorkflow({
				activeVersionId: null, // Not published
				scopes: ['workflow:unpublish'],
			});

			const { getByTestId } = renderComponent({ props: { data } });
			const cardActions = getByTestId('workflow-card-actions');
			const cardActionsOpener = within(cardActions).getByRole('button');
			const controllingId = cardActionsOpener.getAttribute('aria-controls');

			await userEvent.click(cardActionsOpener);
			const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
			if (!actions) {
				throw new Error('Actions menu not found');
			}

			expect(actions).not.toHaveTextContent('Unpublish');
		});

		it('should not show "Unpublish" action when user lacks unpublish permission', async () => {
			const data = createWorkflow({
				activeVersionId: 'v1',
				scopes: ['workflow:read'], // No unpublish permission
			});

			const { getByTestId } = renderComponent({ props: { data } });
			const cardActions = getByTestId('workflow-card-actions');
			const cardActionsOpener = within(cardActions).getByRole('button');
			const controllingId = cardActionsOpener.getAttribute('aria-controls');

			await userEvent.click(cardActionsOpener);
			const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
			if (!actions) {
				throw new Error('Actions menu not found');
			}

			expect(actions).not.toHaveTextContent('Unpublish');
		});

		it('should emit workflow:unpublished event when unpublish action is successful', async () => {
			const data = createWorkflow({
				activeVersionId: 'v1',
				scopes: ['workflow:unpublish'],
			});

			const { getByTestId, emitted } = renderComponent({ props: { data } });
			const cardActions = getByTestId('workflow-card-actions');
			const cardActionsOpener = within(cardActions).getByRole('button');
			const controllingId = cardActionsOpener.getAttribute('aria-controls');

			await userEvent.click(cardActionsOpener);
			const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
			if (!actions) {
				throw new Error('Actions menu not found');
			}

			// Find and click the unpublish action
			const unpublishAction = within(actions).getByTestId('action-unpublish');
			await userEvent.click(unpublishAction);

			await waitFor(() => {
				expect(emitted()['workflow:unpublished']).toBeTruthy();
				expect(emitted()['workflow:unpublished'][0]).toEqual([{ id: '1' }]);
			});
		});
	});

	describe('Publish functionality', () => {
		const openActionsMenu = async (renderResult: { getByTestId: (id: string) => HTMLElement }) => {
			const cardActions = renderResult.getByTestId('workflow-card-actions');
			const cardActionsOpener = within(cardActions).getByRole('button');
			const controllingId = cardActionsOpener.getAttribute('aria-controls');

			await userEvent.click(cardActionsOpener);
			const actions = document.querySelector<HTMLElement>(`#${controllingId}`);
			if (!actions) {
				throw new Error('Actions menu not found');
			}
			return actions;
		};

		it('should show "Publish" action when workflow is not published and user has permissions', async () => {
			const data = createWorkflow({
				activeVersionId: null, // Not published
				scopes: ['workflow:publish'],
			});

			const { getByTestId } = renderComponent({ props: { data } });
			const actions = await openActionsMenu({ getByTestId });

			expect(actions).toHaveTextContent('Publish');
		});

		it('should not show "Publish" action when workflow is already published', async () => {
			const data = createWorkflow({
				activeVersionId: 'v1', // Published
				scopes: ['workflow:publish'],
			});

			const { getByTestId } = renderComponent({ props: { data } });
			const actions = await openActionsMenu({ getByTestId });

			expect(actions).not.toHaveTextContent('Publish');
		});

		it('should not show "Publish" action when user lacks publish permission', async () => {
			const data = createWorkflow({
				activeVersionId: null,
				scopes: ['workflow:read'], // No publish permission
			});

			const { getByTestId } = renderComponent({ props: { data } });
			const actions = await openActionsMenu({ getByTestId });

			expect(actions).not.toHaveTextContent('Publish');
		});

		it('should not show "Publish" action on archived workflows', async () => {
			const data = createWorkflow({
				activeVersionId: null,
				isArchived: true,
				scopes: ['workflow:publish'],
			});

			const { getByTestId } = renderComponent({ props: { data } });
			const actions = await openActionsMenu({ getByTestId });

			expect(actions).not.toHaveTextContent('Publish');
		});

		it('should emit workflow:published event when publish action is successful', async () => {
			const { publishWorkflow } = useWorkflowActivate();
			workflowsListStore.fetchWorkflow.mockResolvedValue(
				createTestWorkflow({ id: '1', versionId: 'v2' }),
			);
			vi.mocked(publishWorkflow).mockResolvedValue({ success: true });

			const data = createWorkflow({
				activeVersionId: null,
				scopes: ['workflow:publish'],
			});

			const { getByTestId, emitted } = renderComponent({ props: { data } });
			const actions = await openActionsMenu({ getByTestId });

			await userEvent.click(within(actions).getByTestId('action-publish'));

			await waitFor(() => {
				expect(workflowsListStore.fetchWorkflow).toHaveBeenCalledWith('1');
				expect(publishWorkflow).toHaveBeenCalledWith('1', 'v2', { name: data.name });
				expect(emitted()['workflow:published']).toBeTruthy();
				expect(emitted()['workflow:published'][0]).toEqual([{ id: '1' }]);
			});
		});

		it('should warn instead of publishing when the fetched workflow has no versionId', async () => {
			const { publishWorkflow } = useWorkflowActivate();
			workflowsListStore.fetchWorkflow.mockResolvedValue(
				createTestWorkflow({ id: '1', versionId: '' }),
			);

			const data = createWorkflow({
				activeVersionId: null,
				scopes: ['workflow:publish'],
			});

			const { getByTestId } = renderComponent({ props: { data } });
			const actions = await openActionsMenu({ getByTestId });

			await userEvent.click(within(actions).getByTestId('action-publish'));

			await waitFor(() => {
				expect(toast.showMessage).toHaveBeenCalled();
			});
			expect(publishWorkflow).not.toHaveBeenCalled();
		});

		it('should not emit workflow:published when publish fails', async () => {
			const { publishWorkflow } = useWorkflowActivate();
			workflowsListStore.fetchWorkflow.mockResolvedValue(
				createTestWorkflow({ id: '1', versionId: 'v2' }),
			);
			// The composable handles errors internally and reports failure in the result
			vi.mocked(publishWorkflow).mockResolvedValue({ success: false, errorHandled: true });

			const data = createWorkflow({
				activeVersionId: null,
				scopes: ['workflow:publish'],
			});

			const { getByTestId, emitted } = renderComponent({ props: { data } });
			const actions = await openActionsMenu({ getByTestId });

			await userEvent.click(within(actions).getByTestId('action-publish'));

			await waitFor(() => {
				expect(publishWorkflow).toHaveBeenCalled();
			});
			expect(emitted()['workflow:published']).toBeUndefined();
		});
	});

	describe('metadata divider spacing (ADO-5569)', () => {
		// The metadata row (`.cardDescription`) lays its items out with
		// `display: flex; gap`. The flex `gap` only produces even spacing on both
		// sides of a "|" divider when the "|" is its OWN direct flex child. When a
		// "|" is baked into the "Last updated ..." / "Created ..." text spans it
		// gets a plain text space on one side and the flex `gap` on the other,
		// which makes the spacing around the divider visually uneven.
		it('should render each "|" divider as its own flex item so spacing is even on both sides', () => {
			const data = createWorkflow({
				scopes: ['workflow:update'],
				settings: {
					availableInMCP: true,
				},
			});

			const { getByTestId } = renderComponent({
				props: {
					data,
					isMcpEnabled: true,
					isMcpModuleActive: true,
					canManageInstanceMcp: true,
					isWorkflowCardMcpToggleEnabled: false,
				},
			});

			// The MCP indicator is a direct child of the metadata flex row.
			const metadataRow = getByTestId('workflow-card-mcp').parentElement;
			expect(metadataRow).not.toBeNull();

			// Sanity check: the row actually renders divider characters.
			expect(metadataRow!.textContent).toContain('|');

			// No content span may embed a "|"; every divider must be a dedicated
			// direct child of the flex row so the `gap` applies symmetrically.
			const embedsDivider = Array.from(metadataRow!.children).some((el) => {
				const text = el.textContent ?? '';
				return text.includes('|') && text.trim() !== '|';
			});
			expect(embedsDivider).toBe(false);
		});
	});

	// Experiment cleanup: remove with openWorkflowInAssistant.
	describe('open in assistant experiment', () => {
		let openInAssistantStore: MockedStore<typeof useOpenWorkflowInAssistantStore>;

		beforeEach(() => {
			openInAssistantStore = mockedStore(useOpenWorkflowInAssistantStore);
			openInAssistantStore.opensInAssistant = false;
		});

		it('opens the workflow in the assistant for treatment users', async () => {
			openInAssistantStore.opensInAssistant = true;
			const data = createWorkflow({
				scopes: ['workflow:update'],
				homeProject: { id: 'p1', type: 'personal', name: 'Personal' },
			});
			const { getByRole } = renderComponent({ props: { data } });

			await userEvent.click(getByRole('heading', { level: 2, name: new RegExp(data.name) }));
			await waitFor(() => {
				expect(router.push).toHaveBeenCalledWith({
					name: INSTANCE_AI_NEW_VIEW,
					query: { workflowId: data.id },
				});
			});
		});
	});

	describe('Publication status indicator', () => {
		const renderCard = (overrides: Partial<WorkflowResource> = {}) =>
			renderComponent({ props: { data: createWorkflow(overrides) } });

		it.each([
			['partial', 'Partial publish'],
			['failed', 'Failed publish'],
		] as const)('shows the %s indicator with its label and state', (status, label) => {
			const { getByTestId, getByText } = renderCard({
				publicationStatus: status,
				activeVersionId: 'v1',
			});
			const indicator = getByTestId('workflow-card-publish-indicator');
			expect(indicator).toBeVisible();
			expect(indicator).toHaveAttribute('data-state', status);
			expect(getByText(label)).toBeVisible();
			// The explanation lives in a focus-openable tooltip; the trigger must be tabbable.
			expect(indicator).toHaveAttribute('tabindex', '0');
		});

		it('lets the server status win over activeVersionId', () => {
			const { getByTestId } = renderCard({ publicationStatus: 'failed', activeVersionId: null });
			expect(getByTestId('workflow-card-publish-indicator')).toHaveAttribute(
				'data-state',
				'failed',
			);
		});

		it('falls back to the legacy "Published" indicator when publicationStatus is absent', () => {
			const { getByTestId, getByText } = renderCard({ activeVersionId: 'v1' });
			const indicator = getByTestId('workflow-card-publish-indicator');
			expect(indicator).toHaveAttribute('data-state', 'published');
			expect(getByText('Published')).toBeVisible();
			// The published state has no tooltip, so it must not be a focus stop.
			expect(indicator).not.toHaveAttribute('tabindex');
		});

		it('shows no indicator when not published and no publicationStatus', () => {
			const { queryByTestId } = renderCard({ activeVersionId: null });
			expect(queryByTestId('workflow-card-publish-indicator')).toBeNull();
		});
	});

	describe('Self-healing', () => {
		const teamHomeProject = {
			id: 'proj-team',
			name: 'Engineering',
			type: ProjectTypes.Team,
			icon: null,
		};

		const personalHomeProject = {
			id: 'proj-personal',
			name: 'Personal',
			type: ProjectTypes.Personal,
			icon: null,
		};

		async function seedStatus(workflowId: string, status?: WorkflowSelfHealingStatus) {
			vi.mocked(getWorkflowSelfHealingStatuses).mockResolvedValue(
				status ? { [workflowId]: status } : {},
			);
			await useSelfHealingStatus().fetchWorkflowStatuses([workflowId]);
		}

		async function openCardMenu(getByTestId: (id: string) => HTMLElement) {
			const toggle = within(getByTestId('workflow-card-actions')).getByRole('button');
			await userEvent.click(toggle);
			const menuId = toggle.getAttribute('aria-controls');
			const menu = menuId ? document.querySelector<HTMLElement>(`#${menuId}`) : null;
			if (!menu) throw new Error('Actions dropdown menu did not open');
			return menu;
		}

		beforeEach(() => {
			clearSelfHealingStatusCache();
			setSelfHealingAvailability();
			usersStore.currentUserId = 'user-1';
			projectsStore.myProjects = [
				{
					id: 'proj-team',
					name: 'Engineering',
					type: ProjectTypes.Team,
					scopes: ['project:read', 'project:update'],
				} as ProjectListItem,
				{
					id: 'proj-personal',
					name: 'Personal',
					type: ProjectTypes.Personal,
					role: 'project:personalOwner',
					scopes: ['project:read'],
				} as ProjectListItem,
			];
		});

		afterEach(() => {
			clearSelfHealingStatusCache();
			setSelfHealingAvailability({ setting: false });
		});

		it('shows the grey shield when self-healing covers the workflow with no open fixes', async () => {
			await seedStatus('1', {
				covered: true,
				configurationId: 7,
				openFixCount: 0,
				latestOpenFix: null,
			});

			const { getByTestId, queryByTestId } = renderComponent({
				props: { data: createWorkflow({ homeProject: teamHomeProject }) },
			});

			const shield = getByTestId('workflow-card-self-healing-shield');
			expect(shield).toBeVisible();
			expect(shield).toHaveAttribute('aria-label', 'Self-healing enabled');
			expect(shield).toHaveAttribute('tabindex', '0');
			expect(queryByTestId('workflow-card-self-healing-fixes')).not.toBeInTheDocument();
		});

		it.each([
			['1 fix to review', 1],
			['2 fixes to review', 2],
		])(
			'shows "%s" badge link instead of the shield and tracks Inbox entry on click',
			async (label, openFixCount) => {
				const latestOpenFix = {
					resultId: 'res-42',
					projectId: 'proj-team',
					workflowId: '1',
				};
				await seedStatus('1', {
					covered: true,
					configurationId: 7,
					openFixCount,
					latestOpenFix,
				});

				const { getByTestId, queryByTestId } = renderComponent({
					props: { data: createWorkflow({ homeProject: teamHomeProject }) },
				});

				expect(queryByTestId('workflow-card-self-healing-shield')).not.toBeInTheDocument();
				const badgeLink = getByTestId('workflow-card-self-healing-fixes');
				expect(badgeLink.tagName).toBe('A');
				expect(badgeLink).toHaveTextContent(label);
				expect(JSON.parse(badgeLink.getAttribute('data-to') ?? '')).toEqual({
					name: 'InboxAssistantResult',
					params: { resultId: 'res-42' },
					query: { projectId: 'proj-team', workflowId: '1' },
				});

				await userEvent.click(badgeLink);

				expect(track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
					{
						source: 'workflow_card_badge',
						action: 'view_fix',
						project_id: 'proj-team',
						workflow_id: '1',
						result_id: 'res-42',
					},
				);
				expect(router.push).not.toHaveBeenCalled();
			},
		);

		it('attributes sub-workflow fix badge clicks to the clicked card while linking to the parent result', async () => {
			await seedStatus('sub-1', {
				covered: false,
				configurationId: null,
				openFixCount: 1,
				latestOpenFix: {
					resultId: 'res-parent',
					projectId: 'proj-team',
					workflowId: 'parent-1',
				},
			});

			const { getByTestId } = renderComponent({
				props: { data: createWorkflow({ id: 'sub-1', homeProject: teamHomeProject }) },
			});

			const badgeLink = getByTestId('workflow-card-self-healing-fixes');
			expect(JSON.parse(badgeLink.getAttribute('data-to') ?? '')).toEqual({
				name: 'InboxAssistantResult',
				params: { resultId: 'res-parent' },
				query: { projectId: 'proj-team', workflowId: 'parent-1' },
			});

			await userEvent.click(badgeLink);

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'workflow_card_badge',
					action: 'view_fix',
					project_id: 'proj-team',
					workflow_id: 'sub-1',
					result_id: 'res-parent',
				},
			);
		});

		it('falls back to the Inbox root link when open fixes exist without a latest fix target', async () => {
			await seedStatus('1', {
				covered: true,
				configurationId: 7,
				openFixCount: 1,
				latestOpenFix: null,
			});

			const { getByTestId } = renderComponent({
				props: { data: createWorkflow({ homeProject: teamHomeProject }) },
			});

			const badgeLink = getByTestId('workflow-card-self-healing-fixes');
			expect(JSON.parse(badgeLink.getAttribute('data-to') ?? '')).toEqual({ name: INBOX_VIEW });
		});

		it('hides the menu action until workflow self-healing status has loaded', async () => {
			const { getByTestId } = renderComponent({
				props: { data: createWorkflow({ homeProject: teamHomeProject }) },
			});

			const menuBeforeLoad = await openCardMenu(getByTestId);
			expect(
				within(menuBeforeLoad).queryByTestId('action-configureSelfHealing'),
			).not.toBeInTheDocument();

			await seedStatus('1', {
				covered: false,
				configurationId: 7,
				openFixCount: 0,
				latestOpenFix: null,
			});

			// Close and reopen menu so the updated action list is rendered cleanly.
			await userEvent.keyboard('{Escape}');
			const menuAfterLoad = await openCardMenu(getByTestId);
			await userEvent.click(within(menuAfterLoad).getByTestId('action-configureSelfHealing'));

			expect(router.push).toHaveBeenCalledWith({
				name: SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-team', configurationId: '7' },
			});
		});

		it('opens a prefilled new configuration from the menu when no configuration selects the workflow', async () => {
			await seedStatus('1');

			const { getByTestId } = renderComponent({
				props: { data: createWorkflow({ homeProject: teamHomeProject }) },
			});

			const menu = await openCardMenu(getByTestId);
			const configureItem = within(menu).getByTestId('action-configureSelfHealing');
			expect(configureItem).toHaveTextContent('Configure self-healing');

			await userEvent.click(configureItem);

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'workflow_card_menu',
					action: 'create_configuration',
					project_id: 'proj-team',
					workflow_id: '1',
				},
			);
			expect(router.push).toHaveBeenCalledWith({
				name: SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-team', configurationId: 'new' },
				query: { scope: 'selected', workflowIds: ['1'] },
			});
		});

		it('opens the existing configuration from the menu when one already selects the workflow', async () => {
			await seedStatus('1', {
				covered: false,
				configurationId: 7,
				openFixCount: 0,
				latestOpenFix: null,
			});

			const { getByTestId } = renderComponent({
				props: { data: createWorkflow({ homeProject: teamHomeProject }) },
			});

			const menu = await openCardMenu(getByTestId);
			await userEvent.click(within(menu).getByTestId('action-configureSelfHealing'));

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'workflow_card_menu',
					action: 'edit_configuration',
					project_id: 'proj-team',
					workflow_id: '1',
					configuration_id: 7,
				},
			);
			expect(router.push).toHaveBeenCalledWith({
				name: SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-team', configurationId: '7' },
			});
		});

		it('opens the personal self-healing configuration view for a personal workflow', async () => {
			await seedStatus('1');

			const { getByTestId } = renderComponent({
				props: { data: createWorkflow({ homeProject: personalHomeProject }) },
			});

			const menu = await openCardMenu(getByTestId);
			await userEvent.click(within(menu).getByTestId('action-configureSelfHealing'));

			expect(router.push).toHaveBeenCalledWith({
				name: PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-personal', configurationId: 'new' },
				query: { scope: 'selected', workflowIds: ['1'] },
			});
		});

		it.each([
			['self-healing setting is off', () => setSelfHealingAvailability({ setting: false })],
			[
				'the instance is self-hosted Enterprise',
				() => setSelfHealingAvailability({ cloudManaged: false, plan: 'Enterprise' }),
			],
			[
				'the Cloud PostHog flag is off',
				() => setSelfHealingAvailability({ cloudManaged: true, flag: false }),
			],
		])('hides indicators and menu action when %s', async (_, disableSelfHealing) => {
			await seedStatus('1', {
				covered: true,
				configurationId: 7,
				openFixCount: 1,
				latestOpenFix: { resultId: 'res-1', projectId: 'proj-team', workflowId: '1' },
			});
			disableSelfHealing();

			const { getByTestId, queryByTestId } = renderComponent({
				props: { data: createWorkflow({ homeProject: teamHomeProject }) },
			});

			expect(queryByTestId('workflow-card-self-healing-fixes')).not.toBeInTheDocument();
			expect(queryByTestId('workflow-card-self-healing-shield')).not.toBeInTheDocument();

			const menu = await openCardMenu(getByTestId);
			expect(within(menu).queryByTestId('action-configureSelfHealing')).not.toBeInTheDocument();
		});

		it('hides the menu action for a project viewer while keeping status indicators visible', async () => {
			projectsStore.myProjects = [
				{
					id: 'proj-team',
					name: 'Engineering',
					type: ProjectTypes.Team,
					scopes: ['project:read'],
				} as ProjectListItem,
			];
			await seedStatus('1', {
				covered: true,
				configurationId: null,
				openFixCount: 0,
				latestOpenFix: null,
			});

			const { getByTestId } = renderComponent({
				props: { data: createWorkflow({ homeProject: teamHomeProject }) },
			});

			expect(getByTestId('workflow-card-self-healing-shield')).toBeVisible();
			const menu = await openCardMenu(getByTestId);
			expect(within(menu).queryByTestId('action-configureSelfHealing')).not.toBeInTheDocument();
		});

		it('hides the menu action and covered shield for an archived workflow while keeping open fixes visible', async () => {
			await seedStatus('1', {
				covered: true,
				configurationId: 7,
				openFixCount: 0,
				latestOpenFix: null,
			});

			const archivedCovered = renderComponent({
				props: { data: createWorkflow({ homeProject: teamHomeProject, isArchived: true }) },
			});
			expect(
				archivedCovered.queryByTestId('workflow-card-self-healing-shield'),
			).not.toBeInTheDocument();
			const menu = await openCardMenu(archivedCovered.getByTestId);
			expect(within(menu).queryByTestId('action-configureSelfHealing')).not.toBeInTheDocument();
			archivedCovered.unmount();

			await seedStatus('1', {
				covered: false,
				configurationId: null,
				openFixCount: 1,
				latestOpenFix: { resultId: 'res-9', projectId: 'proj-team', workflowId: '1' },
			});
			const archivedWithFix = renderComponent({
				props: { data: createWorkflow({ homeProject: teamHomeProject, isArchived: true }) },
			});
			expect(archivedWithFix.getByTestId('workflow-card-self-healing-fixes')).toHaveTextContent(
				'1 fix to review',
			);
		});
	});
});
