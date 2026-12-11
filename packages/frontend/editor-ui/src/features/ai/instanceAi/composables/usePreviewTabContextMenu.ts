import { computed, onBeforeUnmount, reactive, ref, shallowRef } from 'vue';
import type { ContextMenuGroup, ContextMenuNode } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useClipboard } from '@n8n/composables/useClipboard';
import { useToast } from '@n8n/composables/useToast';
import { nodeViewEventBus } from '@/app/event-bus';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import {
	createWorkflowDocumentId,
	useExistingWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import {
	useWorkflowMenuActions,
	type WorkflowMenuTarget,
} from '@/app/composables/useWorkflowMenuActions';
import type { FolderShortInfo } from '@/features/core/folders/folders.types';
import { agentsEventBus, type AgentUpdatedEvent } from '@/features/agents/agents.eventBus';
import type { AgentFolderAction } from '@/features/agents/components/AgentFolderDialog.vue';
import { getAgent } from '@/features/agents/composables/useAgentApi';
import { useAgentArchive } from '@/features/agents/composables/useAgentArchive';
import {
	useAgentMenuActions,
	type AgentMenuTarget,
} from '@/features/agents/composables/useAgentMenuActions';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import type { AgentResource } from '@/features/agents/types';
import { useArtifactLinks } from '@/features/ai/instanceAi/artifactLinks';
import type { ArtifactTabSummaryEntry } from '@/features/ai/instanceAi/useArtifactTabSummaries';
import {
	isArtifactTab,
	type ArtifactTab,
	type PreviewTab,
} from '@/features/ai/instanceAi/useCanvasPreview';

const TAB_CONTEXT_ACTIONS = {
	OPEN_IN_EDITOR: 'tab:open-in-editor',
	COPY_LINK: 'tab:copy-link',
} as const;

export interface PreviewTabFolderMoveState {
	projectId: string;
	action: AgentFolderAction;
}

interface UsePreviewTabContextMenuOptions {
	tabs: () => PreviewTab[];
	activeTabId: () => string | undefined;
	projectId: () => string | undefined;
	tabName: (tab: PreviewTab) => string;
	getSummary: (tab: PreviewTab) => ArtifactTabSummaryEntry | undefined;
	refreshSummaries: (tabs: ArtifactTab[]) => Promise<void>;
	onCloseTab: (tabId: string) => void;
}

/**
 * Builds and handles the `N8nContextMenu` items for `InstanceAiPreviewTabBar`.
 * Combines the tab-level actions (`Open in editor`, `Copy link`) with shared
 * workflow and agent menu actions for workflow and agent artifact tabs.
 */
export function usePreviewTabContextMenu(options: UsePreviewTabContextMenuOptions) {
	const i18n = useI18n();
	const clipboard = useClipboard();
	const toast = useToast();
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();
	const workflowsListStore = useWorkflowsListStore();
	const { artifactHref, artifactUrl, openArtifactInNewTab } = useArtifactLinks();
	const { archive: archiveAgentResource } = useAgentArchive();

	const contextMenuTabId = ref<string | null>(null);
	const loadedAgents = reactive(new Map<string, AgentResource>());
	const folderMoveState = shallowRef<PreviewTabFolderMoveState | null>(null);
	let suppressNextCloseAutoFocus = false;

	const contextMenuTab = computed(() =>
		contextMenuTabId.value
			? (options.tabs().find((tab) => tab.id === contextMenuTabId.value) ?? null)
			: null,
	);

	const contextMenuWorkflowTab = computed(() => {
		const tab = contextMenuTab.value;
		return tab && isArtifactTab(tab) && tab.type === 'workflow' && !tab.draft ? tab : null;
	});

	const existingWorkflowDocStore = computed(() => {
		const tab = contextMenuWorkflowTab.value;
		return tab ? useExistingWorkflowDocumentStore(createWorkflowDocumentId(tab.id)) : undefined;
	});

	const isActiveWorkflowTab = computed(
		() =>
			contextMenuWorkflowTab.value !== null &&
			contextMenuWorkflowTab.value.id === options.activeTabId() &&
			Boolean(existingWorkflowDocStore.value),
	);

	const workflowMenuTarget = computed<WorkflowMenuTarget | null>(() => {
		const tab = contextMenuWorkflowTab.value;
		if (!tab) return null;

		const docStore = existingWorkflowDocStore.value;
		const cachedWorkflow = workflowsListStore.getWorkflowById?.(tab.id);
		const summary = options.getSummary(tab);

		const scopes = docStore?.scopes ?? cachedWorkflow?.scopes ?? [];
		const workflowPermissions = getResourcePermissions(scopes).workflow;

		const docFolder = docStore?.parentFolder;
		const currentFolder: FolderShortInfo | undefined = docFolder
			? {
					id: docFolder.id,
					name: docFolder.name,
					parentFolder: docFolder.parentFolderId ?? undefined,
				}
			: cachedWorkflow?.parentFolder;

		const isArchived =
			docStore?.isArchived ??
			cachedWorkflow?.isArchived ??
			(summary?.type === 'workflow' ? summary.isArchived : false);

		const isActive =
			docStore?.active ??
			cachedWorkflow?.active ??
			(summary?.type === 'workflow' ? summary.published : false);

		return {
			id: tab.id,
			name: docStore?.name || cachedWorkflow?.name || options.tabName(tab),
			tags: docStore?.tags ?? cachedWorkflow?.tags ?? [],
			isArchived,
			isNewWorkflow: false,
			workflowPermissions,
			currentFolder,
			description: docStore?.description ?? cachedWorkflow?.description ?? undefined,
			isActive,
		};
	});

	const workflowMenu = useWorkflowMenuActions({
		target: workflowMenuTarget,
		canRename: () => isActiveWorkflowTab.value && !settingsStore.isCanvasOnly,
		canImportFromFile: () => isActiveWorkflowTab.value && !settingsStore.isCanvasOnly,
		canOpenSettings: () => isActiveWorkflowTab.value,
		prefetchDependencies: false,
		getWorkflowDocumentStore: () => existingWorkflowDocStore.value,
		onRename: () => {
			suppressNextCloseAutoFocus = true;
			nodeViewEventBus.emit('renameWorkflow');
		},
		onImportFromFile: () => nodeViewEventBus.emit('importWorkflowFromFile'),
		onArchived: () => {
			const tab = contextMenuWorkflowTab.value;
			if (tab) void options.refreshSummaries([tab]);
		},
		onUnarchived: () => {
			const tab = contextMenuWorkflowTab.value;
			if (tab) void options.refreshSummaries([tab]);
		},
		onDeleted: (workflowId) => {
			options.onCloseTab(workflowId);
		},
	});

	const contextMenuAgentTab = computed(() => {
		const tab = contextMenuTab.value;
		return tab && isArtifactTab(tab) && tab.type === 'agent' && !tab.pending ? tab : null;
	});

	const contextMenuAgentProjectId = computed(
		() => contextMenuAgentTab.value?.projectId ?? options.projectId(),
	);

	const agentPermissions = useAgentPermissions(contextMenuAgentProjectId);

	const agentMenuTarget = computed<AgentMenuTarget | null>(() => {
		const tab = contextMenuAgentTab.value;
		const projectId = contextMenuAgentProjectId.value;
		if (!tab || !projectId) return null;

		const cached = loadedAgents.get(tab.id);
		return {
			id: tab.id,
			projectId,
			name: cached?.name ?? tab.name,
			parentFolderId: cached?.parentFolderId ?? null,
			isArchived: cached?.isArchived ?? false,
			activeVersionId: cached?.activeVersionId ?? null,
		};
	});

	const canEditAgent = computed(() => {
		const tab = contextMenuAgentTab.value;
		const target = agentMenuTarget.value;
		if (!tab || !target) return false;
		return agentPermissions.canUpdate.value && !target.isArchived && !tab.building;
	});

	const isAgentVersionHistoryDisabled = computed(
		() =>
			contextMenuAgentTab.value === null || contextMenuAgentTab.value.id !== options.activeTabId(),
	);

	async function loadAgent(projectId: string, agentId: string): Promise<AgentResource | null> {
		try {
			const fetched = await getAgent(rootStore.restApiContext, projectId, agentId);
			loadedAgents.set(agentId, fetched);
			return fetched;
		} catch {
			return null;
		}
	}

	const agentMenu = useAgentMenuActions({
		agent: agentMenuTarget,
		canEdit: canEditAgent,
		canDelete: agentPermissions.canDelete,
		isVersionHistoryDisabled: isAgentVersionHistoryDisabled,
		onMoveFolder: (target) => {
			folderMoveState.value = {
				projectId: target.projectId,
				action: {
					mode: 'moveAgent',
					id: target.id,
					name: target.name,
					parentFolderId: target.parentFolderId,
				},
			};
		},
		onOpenVersionHistory: (target) => {
			agentsEventBus.emit('openVersionHistory', {
				agentId: target.id,
				projectId: target.projectId,
			});
		},
		onArchive: async (target) => {
			const fresh = loadedAgents.get(target.id) ?? (await loadAgent(target.projectId, target.id));
			const updated = await archiveAgentResource(fresh ?? target);
			if (!updated) return;
			loadedAgents.set(updated.id, updated);
			agentsEventBus.emit('agentUpdated', { agentId: updated.id, source: 'tab-context-menu' });
		},
		onUnarchived: (updated) => {
			loadedAgents.set(updated.id, updated);
		},
		onDeleted: (agentId) => {
			loadedAgents.delete(agentId);
			options.onCloseTab(agentId);
		},
	});

	function onExternalAgentUpdated(event?: AgentUpdatedEvent) {
		if (!event?.agentId) {
			loadedAgents.clear();
			return;
		}
		if (event.source === 'tab-context-menu') return;
		loadedAgents.delete(event.agentId);
	}

	agentsEventBus.on('agentUpdated', onExternalAgentUpdated);
	onBeforeUnmount(() => {
		agentsEventBus.off('agentUpdated', onExternalAgentUpdated);
	});

	/** A browser tab has no page of its own, so it has no link. */
	function tabHref(tab: PreviewTab): string | undefined {
		return isArtifactTab(tab) ? artifactHref(tab.type, tab.id, tab.projectId) : undefined;
	}

	function handleOpenInEditor(tab: PreviewTab) {
		if (!isArtifactTab(tab)) return;
		openArtifactInNewTab(tab.type, tab.id, tab.projectId);
	}

	async function handleCopyLink(tab: PreviewTab) {
		if (!isArtifactTab(tab)) return;
		const url = artifactUrl(tab.type, tab.id, tab.projectId);
		if (!url) return;
		await clipboard.copy(url);
		toast.showMessage({ title: i18n.baseText('generic.copiedToClipboard'), type: 'success' });
	}

	function prepareTab(tab: PreviewTab) {
		contextMenuTabId.value = tab.id;
	}

	function onOpenChange(tab: PreviewTab, open: boolean) {
		if (!open) return;
		contextMenuTabId.value = tab.id;

		if (!isArtifactTab(tab)) return;

		if (tab.type === 'workflow' && !tab.draft) {
			workflowMenu.onWorkflowMenuToggle(true);
			const hasDocStore = Boolean(
				useExistingWorkflowDocumentStore(createWorkflowDocumentId(tab.id)),
			);
			const cachedScopes = workflowsListStore.getWorkflowById?.(tab.id)?.scopes;
			if (!hasDocStore && !cachedScopes) {
				void workflowsListStore.fetchWorkflow?.(tab.id).catch(() => {});
			}
			return;
		}

		if (tab.type === 'agent' && !tab.pending) {
			const agentProjectId = tab.projectId ?? options.projectId();
			if (agentProjectId) {
				void loadAgent(agentProjectId, tab.id);
			}
		}
	}

	function getItems(tab: PreviewTab): Array<ContextMenuNode<string>> {
		if (tab.id !== contextMenuTabId.value) return [];

		const href = tabHref(tab);
		const baseGroup: ContextMenuGroup<string> = {
			type: 'group',
			id: 'tab-actions',
			children: [
				{
					type: 'item',
					id: TAB_CONTEXT_ACTIONS.OPEN_IN_EDITOR,
					label: i18n.baseText(
						tab.type === 'skill'
							? 'instanceAi.previewTabBar.openInSkillHub'
							: 'instanceAi.previewTabBar.openInEditor',
					),
					icon: { type: 'icon', value: 'external-link' },
					disabled: !href,
				},
				{
					type: 'item',
					id: TAB_CONTEXT_ACTIONS.COPY_LINK,
					label: i18n.baseText('instanceAi.previewTabBar.copyLink'),
					icon: { type: 'icon', value: 'link' },
					disabled: !href,
				},
			],
		};

		if (!isArtifactTab(tab)) {
			return [baseGroup];
		}

		if (tab.type === 'workflow' && !tab.draft) {
			return [baseGroup, ...workflowMenu.workflowContextMenuNodes.value];
		}

		if (tab.type === 'agent' && !tab.pending && (tab.projectId ?? options.projectId())) {
			return [baseGroup, ...agentMenu.contextMenuNodes.value];
		}

		return [baseGroup];
	}

	async function onSelect(tab: PreviewTab, action: string) {
		if (action === TAB_CONTEXT_ACTIONS.OPEN_IN_EDITOR) {
			handleOpenInEditor(tab);
			return;
		}
		if (action === TAB_CONTEXT_ACTIONS.COPY_LINK) {
			await handleCopyLink(tab);
			return;
		}

		if (!isArtifactTab(tab)) return;
		contextMenuTabId.value = tab.id;

		if (tab.type === 'workflow' && !tab.draft) {
			await workflowMenu.onWorkflowMenuSelect(action);
			return;
		}

		if (tab.type === 'agent' && !tab.pending) {
			await agentMenu.onAgentMenuSelect(action);
		}
	}

	function onCloseAutoFocus(event: Event) {
		if (!suppressNextCloseAutoFocus) return;
		event.preventDefault();
		suppressNextCloseAutoFocus = false;
	}

	function onFolderMoveSaved() {
		const movedAgentId = folderMoveState.value?.action.id;
		const movedProjectId = folderMoveState.value?.projectId;
		if (movedAgentId) {
			loadedAgents.delete(movedAgentId);
			if (movedProjectId) {
				void loadAgent(movedProjectId, movedAgentId);
			}
			agentsEventBus.emit('agentUpdated', { agentId: movedAgentId, source: 'tab-context-menu' });
		}
	}

	function closeFolderMoveDialog() {
		folderMoveState.value = null;
	}

	return {
		folderMoveState,
		prepareTab,
		getItems,
		onOpenChange,
		onSelect,
		onCloseAutoFocus,
		onFolderMoveSaved,
		closeFolderMoveDialog,
	};
}
