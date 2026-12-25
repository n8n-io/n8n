import { onBeforeUnmount, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { ContextMenuGroup } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast, type NotificationHandle } from '@n8n/composables/useToast';
import { VIEWS } from '@n8n/frontend-constants/views';
import { createEventBus } from '@n8n/utils/event-bus';
import type { IWorkflowDb } from '@/Interface';
import { useMessage } from '@/app/composables/useMessage';
import {
	useWorkflowMenuItems,
	type WorkflowMenuItemId,
} from '@/app/composables/useWorkflowMenuItems';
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
import {
	createWorkflowDocumentId,
	useExistingWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useMoveResourceToProjectToast } from '@/features/collaboration/projects/composables/useMoveResourceToProjectToast';
import { ResourceType } from '@/features/collaboration/projects/projects.utils';
import type { WorkflowListEventMap } from '@/features/core/folders/folders.types';
import { agentsEventBus, type AgentUpdatedEvent } from '@/features/agents/agents.eventBus';
import type { AgentFolderAction } from '@/features/agents/components/AgentFolderDialog.vue';
import {
	deleteAgent,
	getAgent,
	getAgentConfig,
	updateAgentConfig,
} from '@/features/agents/composables/useAgentApi';
import { useAgentArchive } from '@/features/agents/composables/useAgentArchive';
import { useAgentConfirmationModal } from '@/features/agents/composables/useAgentConfirmationModal';
import {
	downloadAgentConfigJson,
	useAgentMenuItems,
	type AgentMenuAction,
} from '@/features/agents/composables/useAgentMenuItems';
import { useAgentPermissionsResolver } from '@/features/agents/composables/useAgentPermissions';
import { removeProjectAgentFromListCache } from '@/features/agents/composables/useProjectAgentsList';
import {
	AGENT_DESCRIPTION_MODAL_KEY,
	AGENT_JSON_IMPORT_MODAL_KEY,
} from '@/features/agents/constants';
import type { AgentJsonConfig, AgentResource } from '@/features/agents/types';
import type { ArtifactTabSummaryEntry } from '@/features/ai/instanceAi/useArtifactTabSummaries';
import {
	isArtifactTab,
	type ArtifactTab,
	type PreviewTab,
} from '@/features/ai/instanceAi/useCanvasPreview';

export type ArtifactContextMenuAction = WorkflowMenuItemId | AgentMenuAction;

export interface AgentFolderMoveState {
	projectId: string;
	action: AgentFolderAction;
}

export interface UseTabContextMenuActionsOptions {
	activeTabId: () => string | undefined;
	defaultProjectId: () => string | undefined;
	getSummary: (tab: PreviewTab) => ArtifactTabSummaryEntry | undefined;
	displayName: (tab: ArtifactTab) => string;
	refreshSummaries: (tabs: ArtifactTab[]) => Promise<void>;
	onCloseTab: (tabId: string) => void;
}

function normalizeWorkflowTagIds(
	tags: IWorkflowDb['tags'] | readonly string[] | undefined,
): string[] {
	if (!tags) return [];
	return tags.map((tag) => (typeof tag === 'string' ? tag : tag.id));
}

export function useTabContextMenuActions(options: UseTabContextMenuActionsOptions) {
	const locale = useI18n();
	const router = useRouter();
	const route = useRoute();
	const rootStore = useRootStore();
	const usersStore = useUsersStore();
	const uiStore = useUIStore();
	const workflowsStore = useWorkflowsStore();
	const workflowsListStore = useWorkflowsListStore();
	const favoritesStore = useFavoritesStore();
	const toast = useToast();
	const message = useMessage();
	const telemetry = useTelemetry();
	const { showMoveToProjectToast } = useMoveResourceToProjectToast();
	const moveWorkflowEventBus = createEventBus<WorkflowListEventMap>();

	const {
		buildWorkflowContextMenuNodes,
		exportWorkflowJson,
		getDependencies,
		fetchDependencies,
		resolveDependencyMenuId,
		openDependency,
	} = useWorkflowMenuItems();
	const { buildAgentContextMenuNodes } = useAgentMenuItems();
	const { getPermissions: getAgentPermissions } = useAgentPermissionsResolver();
	const { archive: archiveAgentResource, unarchive: unarchiveAgentResource } = useAgentArchive();
	const { openAgentConfirmationModal } = useAgentConfirmationModal();

	const agentsById = reactive(new Map<string, AgentResource>());
	const agentFolderMoveState = ref<AgentFolderMoveState | null>(null);
	let suppressNextCloseAutoFocus = false;

	function onExternalAgentUpdated(event?: AgentUpdatedEvent) {
		if (!event?.agentId || event.source === 'tab-context-menu') return;
		agentsById.delete(event.agentId);
	}

	agentsEventBus.on('agentUpdated', onExternalAgentUpdated);
	onBeforeUnmount(() => {
		agentsEventBus.off('agentUpdated', onExternalAgentUpdated);
	});

	function getAgentProjectId(tab: ArtifactTab): string | undefined {
		return tab.projectId ?? options.defaultProjectId();
	}

	async function loadAgent(projectId: string, agentId: string): Promise<AgentResource | null> {
		try {
			const agent = await getAgent(rootStore.restApiContext, projectId, agentId);
			agentsById.set(agentId, agent);
			return agent;
		} catch {
			return null;
		}
	}

	function getWorkflowDocumentStore(workflowId: string) {
		const store = useExistingWorkflowDocumentStore(createWorkflowDocumentId(workflowId));
		return store?.hydrated ? store : undefined;
	}

	function getArtifactContextMenuNodes(
		tab: PreviewTab,
	): Array<ContextMenuGroup<ArtifactContextMenuAction>> {
		if (!isArtifactTab(tab)) return [];

		if (tab.type === 'workflow' && !tab.draft) {
			const documentStore = getWorkflowDocumentStore(tab.id);
			const cachedWorkflow = workflowsListStore.getWorkflowById?.(tab.id);
			const summary = options.getSummary(tab);
			const scopes = documentStore?.scopes ?? cachedWorkflow?.scopes;
			const workflowPermissions = getResourcePermissions(scopes).workflow;
			const isArchived =
				documentStore?.isArchived ??
				cachedWorkflow?.isArchived ??
				(summary?.type === 'workflow' ? summary.isArchived : false);

			return buildWorkflowContextMenuNodes({
				id: tab.id,
				workflowPermissions,
				isNewWorkflow: false,
				isArchived,
				onExecutionsTab: false,
				showReviewWithAssistant: false,
				hasProductionChecklistActions: false,
				isCanvasActive: tab.id === options.activeTabId(),
			});
		}

		if (tab.type === 'agent' && !tab.pending) {
			const projectId = getAgentProjectId(tab);
			if (!projectId) return [];

			const permissions = getAgentPermissions(projectId);
			const cachedAgent = agentsById.get(tab.id);
			const isArchived = cachedAgent?.isArchived ?? false;
			const canEdit = permissions.canUpdate && !isArchived && !tab.building;

			return buildAgentContextMenuNodes({
				hasAgent: true,
				isUnsaved: false,
				canEdit,
				canDelete: permissions.canDelete,
				isArchived,
				isFavorite: favoritesStore.isFavorite(tab.id, 'agent'),
				versionHistoryDisabled: tab.id !== options.activeTabId(),
			});
		}

		return [];
	}

	function onContextMenuOpen(tab: PreviewTab, open: boolean): void {
		if (!open || !isArtifactTab(tab)) return;

		if (tab.type === 'workflow' && !tab.draft) {
			void fetchDependencies([tab.id], 'workflow');
			const documentStore = getWorkflowDocumentStore(tab.id);
			const cachedWorkflow = workflowsListStore.getWorkflowById?.(tab.id);
			if (!documentStore && !cachedWorkflow?.scopes) {
				void workflowsListStore.fetchWorkflow?.(tab.id)?.catch(() => undefined);
			}
			return;
		}

		if (tab.type === 'agent' && !tab.pending) {
			const projectId = getAgentProjectId(tab);
			if (projectId) {
				void loadAgent(projectId, tab.id);
			}
		}
	}

	function handleCloseAutoFocus(event: Event): void {
		if (!suppressNextCloseAutoFocus) return;
		suppressNextCloseAutoFocus = false;
		event.preventDefault();
	}

	async function resolveWorkflow(workflowId: string): Promise<IWorkflowDb | undefined> {
		const cached = workflowsListStore.getWorkflowById?.(workflowId);
		if (cached) return cached;
		try {
			return await workflowsListStore.fetchWorkflow?.(workflowId);
		} catch (error) {
			toast.showError(error, locale.baseText('error'));
			return undefined;
		}
	}

	async function deleteWorkflowWithConfirmation(
		tab: ArtifactTab,
		workflowName: string,
		archiveToast?: NotificationHandle,
	): Promise<void> {
		const deleteConfirmed = await message.confirm(
			locale.baseText('mainSidebar.confirmMessage.workflowDelete.message', {
				interpolate: { workflowName },
			}),
			locale.baseText('mainSidebar.confirmMessage.workflowDelete.headline'),
			{
				type: 'warning',
				confirmButtonText: locale.baseText(
					'mainSidebar.confirmMessage.workflowDelete.confirmButtonText',
				),
				cancelButtonText: locale.baseText(
					'mainSidebar.confirmMessage.workflowDelete.cancelButtonText',
				),
			},
		);

		if (deleteConfirmed !== MODAL_CONFIRM) return;

		try {
			await workflowsListStore.deleteWorkflow(tab.id);
		} catch (error) {
			toast.showError(error, locale.baseText('generic.deleteWorkflowError'));
			return;
		}

		archiveToast?.close();
		toast.showMessage({
			title: locale.baseText('mainSidebar.showMessage.handleSelect1.title', {
				interpolate: { workflowName },
			}),
			type: 'success',
		});
		options.onCloseTab(tab.id);
	}

	async function handleWorkflowAction(tab: ArtifactTab, action: string): Promise<void> {
		const dependency = resolveDependencyMenuId(
			getDependencies(tab.id, 'workflow')?.dependencies ?? [],
			action,
		);
		if (dependency) {
			telemetry.track('User clicked dependency pill item', {
				source: 'workflow_menu',
				dependency_type: dependency.type,
			});
			openDependency(dependency);
			return;
		}

		const isActiveTab = tab.id === options.activeTabId();
		const documentStore = getWorkflowDocumentStore(tab.id);
		const cachedWorkflow = workflowsListStore.getWorkflowById?.(tab.id);
		const workflowName = documentStore?.name ?? cachedWorkflow?.name ?? options.displayName(tab);

		switch (action) {
			case WORKFLOW_MENU_ACTIONS.RENAME: {
				if (!isActiveTab) return;
				suppressNextCloseAutoFocus = true;
				nodeViewEventBus.emit('renameWorkflow');
				break;
			}
			case WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION: {
				const workflow = documentStore ? undefined : await resolveWorkflow(tab.id);
				const workflowDescription = documentStore?.description ?? workflow?.description;
				const workflowTags = normalizeWorkflowTagIds(documentStore?.tags ?? workflow?.tags);
				uiStore.openModalWithData({
					name: WORKFLOW_DESCRIPTION_MODAL_KEY,
					data: {
						workflowId: tab.id,
						workflowName: documentStore?.name ?? workflow?.name ?? workflowName,
						workflowDescription,
						workflowTags,
						isNewWorkflow: false,
					},
				});
				break;
			}
			case WORKFLOW_MENU_ACTIONS.FAVORITE: {
				await favoritesStore.toggleFavorite(tab.id, 'workflow');
				break;
			}
			case WORKFLOW_MENU_ACTIONS.CHANGE_OWNER: {
				const workflow = await resolveWorkflow(tab.id);
				if (!workflow) return;
				moveWorkflowEventBus.once('workflow-transferred', (event) => {
					showMoveToProjectToast({
						resourceType: ResourceType.Workflow,
						resourceTypeLabel: locale.baseText('generic.workflow').toLowerCase(),
						resourceName: event.source.workflow.name,
						targetProject: event.toast.targetProject,
						targetProjectName: event.toast.targetProjectName,
						destinationFolderId: event.destination.parentFolder.id,
						shareUsedCredentials: event.toast.shareUsedCredentials,
						areAllUsedCredentialsShareable: event.toast.areAllUsedCredentialsShareable,
					});
				});
				uiStore.openMoveToFolderModal(
					'workflow',
					{
						id: workflow.id,
						name: workflow.name,
						parentFolderId: documentStore?.parentFolder?.id ?? workflow.parentFolder?.id,
						sharedWithProjects: workflow.sharedWithProjects,
						homeProjectId: workflow.homeProject?.id,
					},
					moveWorkflowEventBus,
				);
				break;
			}
			case WORKFLOW_MENU_ACTIONS.DUPLICATE: {
				const workflow = documentStore ? undefined : await resolveWorkflow(tab.id);
				uiStore.openModalWithData({
					name: DUPLICATE_MODAL_KEY,
					data: {
						id: tab.id,
						name: documentStore?.name ?? workflow?.name ?? workflowName,
						tags: normalizeWorkflowTagIds(documentStore?.tags ?? workflow?.tags),
						parentFolderId: documentStore?.parentFolder?.id ?? workflow?.parentFolder?.id,
					},
				});
				break;
			}
			case WORKFLOW_MENU_ACTIONS.SHARE: {
				uiStore.openModalWithData({
					name: WORKFLOW_SHARE_MODAL_KEY,
					data: { id: tab.id },
				});
				telemetry.track('User opened sharing modal', {
					workflow_id: tab.id,
					user_id_sharer: usersStore.currentUser?.id,
					sub_view: route.name === VIEWS.WORKFLOWS ? 'Workflows listing' : 'Workflow editor',
				});
				break;
			}
			case WORKFLOW_MENU_ACTIONS.DOWNLOAD: {
				if (documentStore) {
					await exportWorkflowJson(documentStore.serialize(), workflowName);
					break;
				}
				const workflow = await resolveWorkflow(tab.id);
				if (!workflow) return;
				await exportWorkflowJson(workflow, workflow.name || workflowName);
				break;
			}
			case WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE: {
				if (!isActiveTab) return;
				nodeViewEventBus.emit('importWorkflowFromFile');
				break;
			}
			case WORKFLOW_MENU_ACTIONS.PUSH: {
				try {
					void router.push({
						query: {
							...route.query,
							sourceControl: 'push',
						},
					});
				} catch (error) {
					const errorMessage = error instanceof Error ? error.message : '';
					if (errorMessage === 'source_control_not_connected') {
						toast.showError(
							{ ...(error as object), message: '' },
							locale.baseText('settings.sourceControl.error.not.connected.title'),
							{
								message: locale.baseText('settings.sourceControl.error.not.connected.message'),
							},
						);
					} else {
						toast.showError(error, locale.baseText('error'));
					}
				}
				break;
			}
			case WORKFLOW_MENU_ACTIONS.VERSION_HISTORY: {
				void router.push({
					name: VIEWS.WORKFLOW_HISTORY,
					params: { workflowId: tab.id },
				});
				break;
			}
			case WORKFLOW_MENU_ACTIONS.SETTINGS: {
				if (!isActiveTab) return;
				uiStore.openModal(WORKFLOW_SETTINGS_MODAL_KEY);
				break;
			}
			case WORKFLOW_MENU_ACTIONS.ARCHIVE: {
				const summary = options.getSummary(tab);
				const isWorkflowActive =
					documentStore?.active ??
					cachedWorkflow?.active ??
					(summary?.type === 'workflow' && summary.published);
				if (isWorkflowActive) {
					const archiveConfirmed = await message.confirm(
						locale.baseText('mainSidebar.confirmMessage.workflowArchive.message', {
							interpolate: { workflowName },
						}),
						locale.baseText('mainSidebar.confirmMessage.workflowArchive.headline'),
						{
							type: 'warning',
							confirmButtonText: locale.baseText(
								'mainSidebar.confirmMessage.workflowArchive.confirmButtonText',
							),
							cancelButtonText: locale.baseText(
								'mainSidebar.confirmMessage.workflowArchive.cancelButtonText',
							),
						},
					);
					if (archiveConfirmed !== MODAL_CONFIRM) return;
				}

				try {
					await workflowsStore.archiveWorkflow(tab.id, documentStore?.checksum);
					documentStore?.setActiveState({
						activeVersionId: null,
						activeVersion: null,
					});
				} catch (error) {
					toast.showError(error, locale.baseText('generic.archiveWorkflowError'));
					return;
				}

				const archiveToast = toast.showToast({
					title: locale.baseText('mainSidebar.showMessage.handleArchive.title', {
						interpolate: { workflowName },
					}),
					message: `<a href="#" data-test-id="archive-toast-delete-permanently-link">${locale.baseText('mainSidebar.showMessage.handleArchive.message')}</a>`,
					onClick: (event) => {
						if (event?.target instanceof HTMLAnchorElement) {
							event.preventDefault();
							void deleteWorkflowWithConfirmation(tab, workflowName, archiveToast);
						}
					},
					type: 'success',
				});
				void options.refreshSummaries([tab]);
				break;
			}
			case WORKFLOW_MENU_ACTIONS.UNARCHIVE: {
				try {
					await workflowsStore.unarchiveWorkflow(tab.id);
				} catch (error) {
					toast.showError(error, locale.baseText('generic.unarchiveWorkflowError'));
					return;
				}
				toast.showMessage({
					title: locale.baseText('mainSidebar.showMessage.handleUnarchive.title', {
						interpolate: { workflowName },
					}),
					type: 'success',
				});
				void options.refreshSummaries([tab]);
				break;
			}
			case WORKFLOW_MENU_ACTIONS.DELETE: {
				await deleteWorkflowWithConfirmation(tab, workflowName);
				break;
			}
			default:
				break;
		}
	}

	async function handleAgentAction(tab: ArtifactTab, action: string): Promise<void> {
		const projectId = getAgentProjectId(tab);
		if (!projectId) return;

		switch (action) {
			case 'move-folder': {
				const agent = agentsById.get(tab.id) ?? (await loadAgent(projectId, tab.id));
				agentFolderMoveState.value = {
					projectId,
					action: {
						mode: 'moveAgent',
						id: tab.id,
						name: agent?.name ?? tab.name,
						parentFolderId: agent?.parentFolderId ?? null,
					},
				};
				break;
			}
			case 'edit-description': {
				let configResponse;
				try {
					configResponse = await getAgentConfig(rootStore.restApiContext, projectId, tab.id);
				} catch (error) {
					toast.showError(error, locale.baseText('error'));
					return;
				}
				uiStore.openModalWithData({
					name: AGENT_DESCRIPTION_MODAL_KEY,
					data: {
						agentName: configResponse.config.name,
						description: configResponse.config.description ?? '',
						onConfirm: async (description: string) => {
							try {
								await updateAgentConfig(
									rootStore.restApiContext,
									projectId,
									tab.id,
									{ ...configResponse.config, description },
									configResponse.configHash,
								);
								agentsEventBus.emit('agentUpdated', {
									agentId: tab.id,
									source: 'tab-context-menu',
								});
							} catch (error) {
								toast.showError(error, locale.baseText('error'));
							}
						},
					},
				});
				break;
			}
			case 'toggleFavorite': {
				await favoritesStore.toggleFavorite(tab.id, 'agent');
				break;
			}
			case 'export-json': {
				try {
					const { config } = await getAgentConfig(rootStore.restApiContext, projectId, tab.id);
					downloadAgentConfigJson(config);
				} catch (error) {
					toast.showError(error, locale.baseText('error'));
				}
				break;
			}
			case 'import-json': {
				uiStore.openModalWithData({
					name: AGENT_JSON_IMPORT_MODAL_KEY,
					data: {
						onConfirm: async (nextConfig: AgentJsonConfig) => {
							try {
								const { configHash } = await getAgentConfig(
									rootStore.restApiContext,
									projectId,
									tab.id,
								);
								await updateAgentConfig(
									rootStore.restApiContext,
									projectId,
									tab.id,
									nextConfig,
									configHash,
								);
								agentsEventBus.emit('agentUpdated', {
									agentId: tab.id,
									source: 'tab-context-menu',
								});
							} catch (error) {
								toast.showError(error, locale.baseText('error'));
							}
						},
					},
				});
				break;
			}
			case 'version-history': {
				if (tab.id !== options.activeTabId()) return;
				agentsEventBus.emit('openVersionHistory', { agentId: tab.id });
				break;
			}
			case 'archive': {
				const agent = agentsById.get(tab.id) ?? (await loadAgent(projectId, tab.id));
				if (!agent) return;
				const updated = await archiveAgentResource(agent);
				if (updated) {
					agentsById.set(tab.id, updated);
					agentsEventBus.emit('agentUpdated', { agentId: tab.id, source: 'tab-context-menu' });
				}
				break;
			}
			case 'unarchive': {
				const agent = agentsById.get(tab.id) ?? (await loadAgent(projectId, tab.id));
				if (!agent) return;
				const updated = await unarchiveAgentResource(agent);
				if (updated) {
					agentsById.set(tab.id, updated);
					agentsEventBus.emit('agentUpdated', { agentId: tab.id, source: 'tab-context-menu' });
				}
				break;
			}
			case 'delete': {
				const agentName = agentsById.get(tab.id)?.name ?? tab.name;
				const confirmed = await openAgentConfirmationModal({
					title: locale.baseText('agents.delete.modal.title', {
						interpolate: { name: agentName },
					}),
					description: locale.baseText('agents.delete.modal.description', {
						interpolate: { name: agentName },
					}),
					isDestructive: true,
					confirmButtonText: locale.baseText('agents.delete.modal.button.delete'),
					cancelButtonText: locale.baseText('generic.cancel'),
				});
				if (confirmed !== MODAL_CONFIRM) return;

				try {
					await deleteAgent(rootStore.restApiContext, projectId, tab.id);
					removeProjectAgentFromListCache(projectId, tab.id);
					favoritesStore.removeFavoriteLocally(tab.id, 'agent');
					agentsById.delete(tab.id);
				} catch (error) {
					toast.showError(error, locale.baseText('agents.builder.deleteError'));
					return;
				}

				options.onCloseTab(tab.id);
				agentsEventBus.emit('agentUpdated', { agentId: tab.id, source: 'agent-builder' });
				break;
			}
			default:
				break;
		}
	}

	async function handleArtifactAction(tab: PreviewTab, action: string): Promise<void> {
		if (!isArtifactTab(tab)) return;
		if (tab.type === 'workflow' && !tab.draft) {
			await handleWorkflowAction(tab, action);
			return;
		}
		if (tab.type === 'agent' && !tab.pending) {
			await handleAgentAction(tab, action);
		}
	}

	function onAgentFolderMoved(): void {
		const state = agentFolderMoveState.value;
		if (!state?.action.id) return;
		const agentId = state.action.id;
		void loadAgent(state.projectId, agentId);
		agentsEventBus.emit('agentUpdated', { agentId, source: 'tab-context-menu' });
	}

	return {
		getArtifactContextMenuNodes,
		onContextMenuOpen,
		handleArtifactAction,
		handleCloseAutoFocus,
		agentFolderMoveState,
		onAgentFolderMoved,
	};
}
