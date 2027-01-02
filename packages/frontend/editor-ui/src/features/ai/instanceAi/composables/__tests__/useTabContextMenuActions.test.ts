import { defineComponent } from 'vue';
import { mount } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { IWorkflowDb } from '@/Interface';
import {
	DUPLICATE_MODAL_KEY,
	MODAL_CONFIRM,
	WORKFLOW_DESCRIPTION_MODAL_KEY,
	WORKFLOW_MENU_ACTIONS,
	WORKFLOW_SETTINGS_MODAL_KEY,
	WORKFLOW_SHARE_MODAL_KEY,
} from '@/app/constants';
import { nodeViewEventBus } from '@/app/event-bus';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { agentsEventBus } from '@/features/agents/agents.eventBus';
import {
	AGENT_DESCRIPTION_MODAL_KEY,
	AGENT_JSON_IMPORT_MODAL_KEY,
} from '@/features/agents/constants';
import type { AgentResource } from '@/features/agents/types';
import { useTabContextMenuActions } from '@/features/ai/instanceAi/composables/useTabContextMenuActions';
import type { ArtifactTab, BrowserTab } from '@/features/ai/instanceAi/useCanvasPreview';
import { VIEWS } from '@n8n/frontend-constants/views';

const mockRouterPush = vi.hoisted(() => vi.fn());
const mockConfirm = vi.hoisted(() => vi.fn());
const mockShowMessage = vi.hoisted(() => vi.fn());
const mockShowToast = vi.hoisted(() => vi.fn(() => ({ close: vi.fn() })));
const mockShowError = vi.hoisted(() => vi.fn());
const mockGetAgent = vi.hoisted(() => vi.fn());
const mockGetAgentConfig = vi.hoisted(() => vi.fn());
const mockUpdateAgentConfig = vi.hoisted(() => vi.fn());
const mockDeleteAgent = vi.hoisted(() => vi.fn());
const mockArchiveAgent = vi.hoisted(() => vi.fn());
const mockUnarchiveAgent = vi.hoisted(() => vi.fn());
const mockOpenAgentConfirmationModal = vi.hoisted(() => vi.fn());

vi.mock('vue-router', () => ({
	useRouter: () => ({
		push: mockRouterPush,
		resolve: vi.fn((r: unknown) => ({ href: String(r) })),
	}),
	useRoute: () => ({ name: 'InstanceAiThread', query: {} }),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: mockConfirm }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showMessage: mockShowMessage,
		showToast: mockShowToast,
		showError: mockShowError,
	}),
}));

vi.mock('@/features/agents/composables/useAgentApi', () => ({
	getAgent: mockGetAgent,
	getAgentConfig: mockGetAgentConfig,
	updateAgentConfig: mockUpdateAgentConfig,
	deleteAgent: mockDeleteAgent,
	archiveAgent: mockArchiveAgent,
	unarchiveAgent: mockUnarchiveAgent,
}));

vi.mock('@/features/agents/composables/useAgentConfirmationModal', () => ({
	useAgentConfirmationModal: () => ({
		openAgentConfirmationModal: mockOpenAgentConfirmationModal,
	}),
}));

vi.mock('@/app/composables/useDependencies', () => ({
	useDependencies: () => ({
		getDependencies: () => undefined,
		fetchDependencies: vi.fn(),
		fetchDependencyCounts: vi.fn(),
		hasDependencies: () => false,
	}),
}));

const workflowTab: ArtifactTab = {
	id: 'wf-1',
	type: 'workflow',
	name: 'My Workflow',
	icon: 'workflow',
};

const agentTab: ArtifactTab = {
	id: 'agent-1',
	type: 'agent',
	name: 'Support Agent',
	icon: 'robot',
	projectId: 'proj-1',
};

const baseWorkflow = {
	id: 'wf-1',
	name: 'My Workflow',
	active: false,
	isArchived: false,
	description: 'Handles support',
	tags: [{ id: 'tag-1', name: 'Support' }],
	scopes: ['workflow:read', 'workflow:update', 'workflow:delete', 'workflow:share'],
	parentFolder: { id: 'folder-1', name: 'Ops', parentFolderId: null },
} as unknown as IWorkflowDb;

const baseAgent = {
	id: 'agent-1',
	name: 'Support Agent',
	projectId: 'proj-1',
	parentFolderId: null,
	isArchived: false,
	activeVersionId: null,
} as unknown as AgentResource;

function mountComposable(opts: { activeTabId?: string; projectId?: string } = {}) {
	const onCloseTab = vi.fn();
	const refreshSummaries = vi.fn().mockResolvedValue(undefined);
	let api!: ReturnType<typeof useTabContextMenuActions>;

	const Host = defineComponent({
		setup() {
			api = useTabContextMenuActions({
				activeTabId: () => opts.activeTabId,
				defaultProjectId: () => opts.projectId,
				getSummary: () => undefined,
				displayName: (tab) => tab.name,
				refreshSummaries,
				onCloseTab,
			});
			return () => null;
		},
	});

	const wrapper = mount(Host);
	return { api, wrapper, onCloseTab, refreshSummaries };
}

describe('useTabContextMenuActions', () => {
	beforeEach(() => {
		const pinia = createTestingPinia({ stubActions: false });
		setActivePinia(pinia);
		const settingsStore = useSettingsStore();
		settingsStore.settings.folders = { enabled: true };
		const projectsStore = useProjectsStore();
		projectsStore.myProjects = [
			{
				id: 'proj-1',
				name: 'Team Project',
				scopes: ['agent:read', 'agent:update', 'agent:delete'],
			} as (typeof projectsStore.myProjects)[number],
		];

		mockRouterPush.mockReset();
		mockConfirm.mockReset();
		mockShowMessage.mockReset();
		mockShowToast.mockReset().mockReturnValue({ close: vi.fn() });
		mockShowError.mockReset();
		mockGetAgent.mockReset().mockResolvedValue(baseAgent);
		mockGetAgentConfig.mockReset().mockResolvedValue({
			config: { name: 'Support Agent', description: 'Old desc', model: 'gpt-4o', instructions: '' },
			configHash: 'hash-1',
		});
		mockUpdateAgentConfig.mockReset().mockResolvedValue({});
		mockDeleteAgent.mockReset().mockResolvedValue(undefined);
		mockArchiveAgent.mockReset().mockResolvedValue({ ...baseAgent, isArchived: true });
		mockUnarchiveAgent.mockReset().mockResolvedValue({ ...baseAgent, isArchived: false });
		mockOpenAgentConfirmationModal.mockReset().mockResolvedValue(MODAL_CONFIRM);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('returns no artifact actions for non-workflow/non-agent, draft, pending, or projectless agent tabs', () => {
		const { api, wrapper } = mountComposable({ activeTabId: 'wf-draft' });

		const draftWorkflow: ArtifactTab = { ...workflowTab, id: 'wf-draft', draft: true };
		const pendingAgent: ArtifactTab = { ...agentTab, id: 'agent-pending', pending: true };
		const projectlessAgent: ArtifactTab = {
			...agentTab,
			id: 'agent-no-proj',
			projectId: undefined,
		};
		const dataTable: ArtifactTab = {
			id: 'dt-1',
			type: 'data-table',
			name: 'Table',
			icon: 'table',
			projectId: 'proj-1',
		};
		const browser: BrowserTab = {
			id: 'browser:1',
			type: 'browser',
			name: 'Browser',
			icon: 'globe',
			taskId: '1',
		};

		expect(api.getArtifactContextMenuNodes(draftWorkflow)).toEqual([]);
		expect(api.getArtifactContextMenuNodes(pendingAgent)).toEqual([]);
		expect(api.getArtifactContextMenuNodes(projectlessAgent)).toEqual([]);
		expect(api.getArtifactContextMenuNodes(dataTable)).toEqual([]);
		expect(api.getArtifactContextMenuNodes(browser)).toEqual([]);

		wrapper.unmount();
	});

	describe('workflow actions', () => {
		it('runs rename with close-auto-focus suppression on active tab, and ignores canvas-bound actions on inactive tabs', async () => {
			const renameSpy = vi.fn();
			const importSpy = vi.fn();
			nodeViewEventBus.on('renameWorkflow', renameSpy);
			nodeViewEventBus.on('importWorkflowFromFile', importSpy);

			try {
				const uiStore = useUIStore();
				const openModalSpy = vi.spyOn(uiStore, 'openModal');

				const inactive = mountComposable({ activeTabId: 'other-tab' });
				await inactive.api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.RENAME);
				await inactive.api.handleArtifactAction(
					workflowTab,
					WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE,
				);
				await inactive.api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.SETTINGS);
				expect(renameSpy).not.toHaveBeenCalled();
				expect(importSpy).not.toHaveBeenCalled();
				expect(openModalSpy).not.toHaveBeenCalled();
				inactive.wrapper.unmount();

				const active = mountComposable({ activeTabId: 'wf-1' });
				await active.api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.RENAME);
				expect(renameSpy).toHaveBeenCalledTimes(1);

				const focusEvent = new Event('focus', { cancelable: true });
				active.api.handleCloseAutoFocus(focusEvent);
				expect(focusEvent.defaultPrevented).toBe(true);

				await active.api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE);
				expect(importSpy).toHaveBeenCalledTimes(1);

				await active.api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.SETTINGS);
				expect(openModalSpy).toHaveBeenCalledWith(WORKFLOW_SETTINGS_MODAL_KEY);
				active.wrapper.unmount();
			} finally {
				nodeViewEventBus.off('renameWorkflow', renameSpy);
				nodeViewEventBus.off('importWorkflowFromFile', importSpy);
			}
		});

		it('opens workflow modals, toggles favorites, and routes to version history', async () => {
			const workflowsListStore = useWorkflowsListStore();
			workflowsListStore.addWorkflow(baseWorkflow);
			const uiStore = useUIStore();
			const openModalWithDataSpy = vi.spyOn(uiStore, 'openModalWithData');
			const favoritesStore = useFavoritesStore();
			const toggleFavoriteSpy = vi
				.spyOn(favoritesStore, 'toggleFavorite')
				.mockResolvedValue(undefined);

			const { api, wrapper } = mountComposable({ activeTabId: 'other-tab' });

			await api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION);
			expect(openModalWithDataSpy).toHaveBeenCalledWith({
				name: WORKFLOW_DESCRIPTION_MODAL_KEY,
				data: {
					workflowId: 'wf-1',
					workflowName: 'My Workflow',
					workflowDescription: 'Handles support',
					workflowTags: ['tag-1'],
					isNewWorkflow: false,
				},
			});

			await api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.DUPLICATE);
			expect(openModalWithDataSpy).toHaveBeenCalledWith({
				name: DUPLICATE_MODAL_KEY,
				data: {
					id: 'wf-1',
					name: 'My Workflow',
					tags: ['tag-1'],
					parentFolderId: 'folder-1',
				},
			});

			await api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.SHARE);
			expect(openModalWithDataSpy).toHaveBeenCalledWith({
				name: WORKFLOW_SHARE_MODAL_KEY,
				data: { id: 'wf-1' },
			});

			await api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.FAVORITE);
			expect(toggleFavoriteSpy).toHaveBeenCalledWith('wf-1', 'workflow');

			await api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.VERSION_HISTORY);
			expect(mockRouterPush).toHaveBeenCalledWith({
				name: VIEWS.WORKFLOW_HISTORY,
				params: { workflowId: 'wf-1' },
			});

			wrapper.unmount();
		});

		it('archives, unarchives, and deletes a workflow while closing the tab on delete', async () => {
			const workflowsListStore = useWorkflowsListStore();
			workflowsListStore.addWorkflow(baseWorkflow);
			const deleteWorkflowSpy = vi
				.spyOn(workflowsListStore, 'deleteWorkflow')
				.mockResolvedValue(undefined);
			const workflowsStore = useWorkflowsStore();
			const archiveSpy = vi.spyOn(workflowsStore, 'archiveWorkflow').mockResolvedValue(undefined);
			const unarchiveSpy = vi
				.spyOn(workflowsStore, 'unarchiveWorkflow')
				.mockResolvedValue(undefined);
			mockConfirm.mockResolvedValue(MODAL_CONFIRM);

			const { api, wrapper, onCloseTab, refreshSummaries } = mountComposable({
				activeTabId: 'wf-1',
			});

			await api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.ARCHIVE);
			expect(archiveSpy).toHaveBeenCalledWith('wf-1', undefined);
			expect(refreshSummaries).toHaveBeenCalledWith([workflowTab]);
			expect(mockRouterPush).not.toHaveBeenCalled();

			await api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.UNARCHIVE);
			expect(unarchiveSpy).toHaveBeenCalledWith('wf-1');

			await api.handleArtifactAction(workflowTab, WORKFLOW_MENU_ACTIONS.DELETE);
			expect(deleteWorkflowSpy).toHaveBeenCalledWith('wf-1');
			expect(onCloseTab).toHaveBeenCalledWith('wf-1');

			wrapper.unmount();
		});
	});

	describe('agent actions', () => {
		it('opens move-folder dialog state and notifies agentsEventBus when saved', async () => {
			const agentUpdatedSpy = vi.fn();
			agentsEventBus.on('agentUpdated', agentUpdatedSpy);

			try {
				const { api, wrapper } = mountComposable({ activeTabId: 'agent-1' });

				await api.handleArtifactAction(agentTab, 'move-folder');
				expect(api.agentFolderMoveState.value).toEqual({
					projectId: 'proj-1',
					action: {
						mode: 'moveAgent',
						id: 'agent-1',
						name: 'Support Agent',
						parentFolderId: null,
					},
				});

				api.onAgentFolderMoved();
				expect(agentUpdatedSpy).toHaveBeenCalledWith({
					agentId: 'agent-1',
					source: 'tab-context-menu',
				});
				wrapper.unmount();
			} finally {
				agentsEventBus.off('agentUpdated', agentUpdatedSpy);
			}
		});

		it('opens description and import modals and saves updates back to the agent config', async () => {
			const uiStore = useUIStore();
			const openModalWithDataSpy = vi.spyOn(uiStore, 'openModalWithData');
			const agentUpdatedSpy = vi.fn();
			agentsEventBus.on('agentUpdated', agentUpdatedSpy);

			try {
				const { api, wrapper } = mountComposable({ activeTabId: 'agent-1' });

				await api.handleArtifactAction(agentTab, 'edit-description');
				const descCall = openModalWithDataSpy.mock.calls.find(
					([arg]) => arg.name === AGENT_DESCRIPTION_MODAL_KEY,
				);
				expect(descCall).toBeDefined();
				await (descCall?.[0].data as { onConfirm: (d: string) => Promise<void> }).onConfirm(
					'Updated desc',
				);
				expect(mockUpdateAgentConfig).toHaveBeenCalledWith(
					expect.anything(),
					'proj-1',
					'agent-1',
					expect.objectContaining({ description: 'Updated desc' }),
					'hash-1',
				);
				expect(agentUpdatedSpy).toHaveBeenCalledWith({
					agentId: 'agent-1',
					source: 'tab-context-menu',
				});

				await api.handleArtifactAction(agentTab, 'import-json');
				const importCall = openModalWithDataSpy.mock.calls.find(
					([arg]) => arg.name === AGENT_JSON_IMPORT_MODAL_KEY,
				);
				expect(importCall).toBeDefined();
				const imported = { name: 'Imported', model: 'gpt-4o', instructions: 'Hi' };
				await (
					importCall?.[0].data as { onConfirm: (cfg: typeof imported) => Promise<void> }
				).onConfirm(imported);
				expect(mockUpdateAgentConfig).toHaveBeenCalledWith(
					expect.anything(),
					'proj-1',
					'agent-1',
					imported,
					'hash-1',
				);
				wrapper.unmount();
			} finally {
				agentsEventBus.off('agentUpdated', agentUpdatedSpy);
			}
		});

		it('emits openVersionHistory only when the agent tab is active', async () => {
			const openVersionHistorySpy = vi.fn();
			agentsEventBus.on('openVersionHistory', openVersionHistorySpy);

			try {
				const inactive = mountComposable({ activeTabId: 'other-tab' });
				await inactive.api.handleArtifactAction(agentTab, 'version-history');
				expect(openVersionHistorySpy).not.toHaveBeenCalled();
				inactive.wrapper.unmount();

				const active = mountComposable({ activeTabId: 'agent-1' });
				await active.api.handleArtifactAction(agentTab, 'version-history');
				expect(openVersionHistorySpy).toHaveBeenCalledWith({ agentId: 'agent-1' });
				active.wrapper.unmount();
			} finally {
				agentsEventBus.off('openVersionHistory', openVersionHistorySpy);
			}
		});

		it('archives, unarchives, and deletes an agent while closing the tab on delete', async () => {
			const favoritesStore = useFavoritesStore();
			const removeFavoriteSpy = vi.spyOn(favoritesStore, 'removeFavoriteLocally');

			const { api, wrapper, onCloseTab } = mountComposable({ activeTabId: 'agent-1' });

			await api.handleArtifactAction(agentTab, 'archive');
			expect(mockArchiveAgent).toHaveBeenCalledWith(expect.anything(), 'proj-1', 'agent-1');

			await api.handleArtifactAction(agentTab, 'unarchive');
			expect(mockUnarchiveAgent).toHaveBeenCalledWith(expect.anything(), 'proj-1', 'agent-1');

			await api.handleArtifactAction(agentTab, 'delete');
			expect(mockDeleteAgent).toHaveBeenCalledWith(expect.anything(), 'proj-1', 'agent-1');
			expect(removeFavoriteSpy).toHaveBeenCalledWith('agent-1', 'agent');
			expect(onCloseTab).toHaveBeenCalledWith('agent-1');

			wrapper.unmount();
		});

		it('stops handling external agentUpdated events after unmount', async () => {
			mockGetAgent.mockResolvedValueOnce({ ...baseAgent, isArchived: true });
			const { api, wrapper } = mountComposable({ activeTabId: 'agent-1' });

			api.onContextMenuOpen(agentTab, true);
			await vi.waitFor(() => {
				const ids = api
					.getArtifactContextMenuNodes(agentTab)
					.flatMap((group) => group.children.map((item) => item.id));
				expect(ids).toContain('delete');
			});

			wrapper.unmount();

			// After unmount, an external agentUpdated event must not evict the cached archived entry.
			agentsEventBus.emit('agentUpdated', { agentId: 'agent-1', source: 'external' });
			const idsAfterUnmount = api
				.getArtifactContextMenuNodes(agentTab)
				.flatMap((group) => group.children.map((item) => item.id));
			expect(idsAfterUnmount).toContain('delete');
		});
	});
});
