import { computed, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { ContextMenuGroup, ContextMenuNode, DropdownMenuItemProps } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useToast, type NotificationHandle } from '@n8n/composables/useToast';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { createEventBus } from '@n8n/utils/event-bus';
import { sanitizeFilename } from '@n8n/utils/files/sanitize-filename';
import type { PermissionsRecord } from '@n8n/permissions';
import type { ITag } from '@n8n/rest-api-client/api/tags';
import type { WorkflowDataUpdate } from '@n8n/rest-api-client/api/workflows';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import saveAs from 'file-saver';
import {
	WORKFLOW_MENU_ACTIONS,
	DUPLICATE_MODAL_KEY,
	WORKFLOW_SETTINGS_MODAL_KEY,
	WORKFLOW_SHARE_MODAL_KEY,
	EnterpriseEditionFeature,
	WORKFLOW_DESCRIPTION_MODAL_KEY,
	MODAL_CONFIRM,
} from '@/app/constants';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { usePromotionsEnabled } from '@/features/shared/promotions/usePromotionsEnabled';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useTagsStore } from '@/features/shared/tags/tags.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useMessage } from '@/app/composables/useMessage';
import { useDependencies } from '@/app/composables/useDependencies';
import { useDependencyMenu } from '@/app/composables/useDependencyMenu';
import { useMcpJsonNudgeTrigger } from '@/experiments/mcpJsonNudge/composables/useMcpJsonNudgeTrigger';
import { useEmptyCanvasGroupsFlag } from '@/features/workflows/canvas/composables/useEmptyCanvasGroupsFlag';
import { removeEmptyCanvasGroupsFromWorkflowData } from '@/features/workflows/canvas/emptyGroup.utils';
import { useMoveResourceToProjectToast } from '@/features/collaboration/projects/composables/useMoveResourceToProjectToast';
import { ResourceType } from '@/features/collaboration/projects/projects.utils';
import { telemetry } from '@/app/plugins/telemetry';
import { getWorkflowId } from '@/app/components/MainHeader/utils';
import type { WorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import type { IWorkflowDb, IWorkflowToShare } from '@/Interface';
import type { FolderShortInfo, WorkflowListEventMap } from '@/features/core/folders/folders.types';

// Dependency submenu ids (`<type>:<id>`) share the menu with the fixed actions.
export type WorkflowMenuItem = DropdownMenuItemProps<WORKFLOW_MENU_ACTIONS | string>;

export interface WorkflowMenuTarget {
	id: IWorkflowDb['id'];
	name: IWorkflowDb['name'];
	tags: ReadonlyArray<string | ITag>;
	isArchived: boolean;
	isNewWorkflow: boolean;
	workflowPermissions: PermissionsRecord['workflow'];
	currentFolder?: FolderShortInfo;
	description?: string;
	isActive?: boolean;
}

export interface UseWorkflowMenuActionsOptions {
	target: MaybeRefOrGetter<WorkflowMenuTarget | null>;
	/** Whether the inline rename action is available (requires an active WorkflowDetails header). */
	canRename?: MaybeRefOrGetter<boolean>;
	/** Whether the import-from-file action is available (requires an active workflow canvas). */
	canImportFromFile?: MaybeRefOrGetter<boolean>;
	/** Whether the workflow settings modal targets this workflow. */
	canOpenSettings?: MaybeRefOrGetter<boolean>;
	/** Whether the workflow editor is currently on the executions tab. */
	onExecutionsTab?: MaybeRefOrGetter<boolean>;
	/** Whether the production checklist has actions to display. */
	hasProductionChecklistActions?: MaybeRefOrGetter<boolean>;
	/** Only the workflow editor can hand off its current workflow to the Assistant. */
	showReviewWithAssistant?: MaybeRefOrGetter<boolean>;
	onReviewWithAssistant?: () => Promise<void>;
	/** Prefetch lightweight dependency counts whenever the target workflow changes. Defaults to true. */
	prefetchDependencies?: boolean;
	/** Optional document store accessor for serializing or syncing live workflow state. */
	getWorkflowDocumentStore?: () => WorkflowDocumentStore | null | undefined;
	/** Called when the user selects Rename. */
	onRename?: () => void;
	/** Called when the user selects Import JSON. */
	onImportFromFile?: () => void;
	/** Called when the user selects Production Checklist. */
	onOpenProductionChecklist?: () => void;
	/** Optional override for Archive (used by MainHeader to delegate to WorkflowDetails). */
	onArchive?: () => void;
	/** Optional override for Unarchive (used by MainHeader to delegate to WorkflowDetails). */
	onUnarchive?: () => void;
	/** Optional override for Delete (used by MainHeader to delegate to WorkflowDetails). */
	onDelete?: () => void;
	/** Called after the default Archive handler completes. */
	onArchived?: (workflowId: string) => void;
	/** Called after the default Unarchive handler completes. */
	onUnarchived?: (workflowId: string) => void;
	/** Called after the default Delete handler completes. */
	onDeleted?: (workflowId: string) => void;
	/** Called after a workflow transfer completes, before showing the confirmation toast. */
	onTransferred?: () => Promise<void> | void;
}

interface WorkflowMenuGroup {
	id: string;
	items: WorkflowMenuItem[];
}

function normalizeTagIds(tags: ReadonlyArray<string | ITag> | undefined): string[] {
	return (tags ?? []).map((tag) => (typeof tag === 'string' ? tag : tag.id));
}

function addWorkflowMenuTestIds(item: WorkflowMenuItem): WorkflowMenuItem {
	return {
		...item,
		testId: `workflow-menu-item-${item.id}`,
		class: [item.class, item.disabled ? 'disabled' : undefined],
		children: item.children?.map(addWorkflowMenuTestIds),
	};
}

function dropdownItemsToContextMenuNodes(
	items: WorkflowMenuItem[],
	groupPrefix: string,
): Array<ContextMenuNode<string>> {
	const groups: WorkflowMenuItem[][] = [];
	for (const item of items) {
		if (item.divided && groups.length > 0) {
			groups.push([item]);
		} else if (groups.length === 0) {
			groups.push([item]);
		} else {
			groups[groups.length - 1].push(item);
		}
	}

	const toLeaf = (item: WorkflowMenuItem): ContextMenuNode<string> => {
		if (item.children) {
			return {
				type: 'submenu',
				id: String(item.id),
				label: item.label,
				icon: item.icon,
				disabled: item.disabled,
				children: dropdownItemsToContextMenuNodes(item.children, `${groupPrefix}-${item.id}`),
			};
		}
		return {
			type: 'item',
			id: String(item.id),
			label: item.label,
			icon: item.icon,
			disabled: item.disabled,
			variant: item.destructive ? 'destructive' : 'default',
		};
	};

	if (groups.length <= 1) {
		return (groups[0] ?? []).map(toLeaf);
	}

	return groups.map(
		(groupItems, index): ContextMenuGroup<string> => ({
			type: 'group',
			id: `${groupPrefix}-group-${index}`,
			children: groupItems.map(toLeaf),
		}),
	);
}

/**
 * Shared workflow menu actions used by the editor header (`ActionsDropdownMenu`)
 * and the Instance AI preview tab context menu (`InstanceAiPreviewTabBar`).
 */
export function useWorkflowMenuActions(options: UseWorkflowMenuActionsOptions) {
	const toast = useToast();
	const message = useMessage();
	const locale = useI18n();
	const route = useRoute();
	const router = useRouter();
	const projectsStore = useProjectsStore();
	const sourceControlStore = useSourceControlStore();
	const { isEnabled: isPromotionsEnabled } = usePromotionsEnabled();
	const collaborationStore = useCollaborationStore();
	const workflowsStore = useWorkflowsStore();
	const workflowsListStore = useWorkflowsListStore();
	const uiStore = useUIStore();
	const rootStore = useRootStore();
	const tagsStore = useTagsStore();
	const settingsStore = useSettingsStore();
	const usersStore = useUsersStore();
	const moveWorkflowEventBus = createEventBus<WorkflowListEventMap>();
	const { showMoveToProjectToast } = useMoveResourceToProjectToast();
	const workflowTelemetry = useTelemetry();
	const favoritesStore = useFavoritesStore();
	const mcpJsonNudgeTrigger = useMcpJsonNudgeTrigger();
	const { getDependencies, fetchDependencies, fetchDependencyCounts, hasDependencies } =
		useDependencies();
	const { buildDependencyMenuItems, resolveDependencyMenuId, openDependency } = useDependencyMenu();
	const emptyCanvasGroupsEnabled = useEmptyCanvasGroupsFlag();

	const target = computed(() => toValue(options.target));
	const canRename = computed(() => toValue(options.canRename) ?? true);
	const canImportFromFile = computed(() => toValue(options.canImportFromFile) ?? true);
	const canOpenSettings = computed(() => toValue(options.canOpenSettings) ?? true);
	const onExecutionsTab = computed(() => toValue(options.onExecutionsTab) ?? false);
	const hasProductionChecklistActions = computed(
		() => toValue(options.hasProductionChecklistActions) ?? false,
	);

	// Prefetch the lightweight counts so the menu knows whether to show the entry.
	if (options.prefetchDependencies !== false) {
		watch(
			() => target.value?.id,
			(id) => {
				if (!id || target.value?.isNewWorkflow) return;
				void fetchDependencyCounts([id], 'workflow');
			},
			{ immediate: true },
		);
	}

	const dependencyMenuChildren = computed<WorkflowMenuItem[]>(() => {
		const current = target.value;
		if (!current) return [];
		const result = getDependencies(current.id, 'workflow');
		const items: WorkflowMenuItem[] = buildDependencyMenuItems(result?.dependencies ?? []);
		if (result && result.inaccessibleCount > 0) {
			items.push({
				id: 'dependency-inaccessible',
				label: locale.baseText('workflows.dependencies.hiddenNotice', {
					adjustToNumber: result.inaccessibleCount,
					interpolate: { count: String(result.inaccessibleCount) },
				}),
				disabled: true,
				divided: items.length > 0,
			});
		}
		// Details load when the menu opens; show a placeholder until they arrive
		if (items.length === 0) {
			items.push({
				id: 'dependency-loading',
				label: locale.baseText('generic.loading'),
				disabled: true,
			});
		}
		return items;
	});

	const collaborationReadOnly = computed(() => collaborationStore.shouldBeReadOnly);

	const isSharingEnabled = computed(
		() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Sharing],
	);

	const workflowMenuGroups = computed<WorkflowMenuGroup[]>(() => {
		const current = target.value;
		if (!current) return [];

		const canEdit =
			(current.workflowPermissions.update === true &&
				!collaborationReadOnly.value &&
				!current.isArchived &&
				!sourceControlStore.preferences.branchReadOnly) ||
			current.isNewWorkflow;

		const nameAndMetadata: WorkflowMenuItem[] = [];

		if (
			canRename.value &&
			!collaborationReadOnly.value &&
			!current.isArchived &&
			!sourceControlStore.preferences.branchReadOnly
		) {
			nameAndMetadata.push({
				id: WORKFLOW_MENU_ACTIONS.RENAME,
				label: locale.baseText('generic.rename'),
				icon: { type: 'icon', value: 'pencil' },
				disabled: current.workflowPermissions.update !== true,
				// Focus moves to the name input; returning it to the trigger blurs and ends the edit.
				suppressCloseAutoFocus: true,
			});
		}

		if (canEdit) {
			nameAndMetadata.push({
				id: WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION,
				label: locale.baseText('menuActions.editDescriptionAndTags'),
				icon: { type: 'icon', value: 'tags' },
				disabled: !current.id,
			});
		}

		nameAndMetadata.push({
			id: WORKFLOW_MENU_ACTIONS.FAVORITE,
			label: favoritesStore.isFavorite(current.id, 'workflow')
				? locale.baseText('favorites.remove')
				: locale.baseText('favorites.add'),
			icon: { type: 'icon', value: 'star' },
			disabled: current.isNewWorkflow,
		});

		if (!current.isNewWorkflow && hasDependencies(current.id, 'workflow')) {
			nameAndMetadata.push({
				id: WORKFLOW_MENU_ACTIONS.DEPENDENCIES,
				label: locale.baseText('menuActions.dependencies'),
				icon: { type: 'icon', value: 'graph' },
				children: dependencyMenuChildren.value,
			});
		}

		const organization: WorkflowMenuItem[] = [];

		if (current.workflowPermissions.move && projectsStore.isTeamProjectFeatureEnabled) {
			organization.push({
				id: WORKFLOW_MENU_ACTIONS.CHANGE_OWNER,
				label: locale.baseText('workflows.item.changeOwner'),
				icon: { type: 'icon', value: 'corner-down-right' },
				disabled: current.isNewWorkflow,
			});
		}

		if (canEdit) {
			organization.push({
				id: WORKFLOW_MENU_ACTIONS.DUPLICATE,
				label: locale.baseText('menuActions.duplicate'),
				icon: { type: 'icon', value: 'copy' },
				disabled: !current.id,
			});
		}

		if (isSharingEnabled.value && current.workflowPermissions.share) {
			organization.push({
				id: WORKFLOW_MENU_ACTIONS.SHARE,
				label: locale.baseText('workflowDetails.share'),
				icon: { type: 'icon', value: 'share' },
			});
		}

		const importExport: WorkflowMenuItem[] = [
			{
				id: WORKFLOW_MENU_ACTIONS.DOWNLOAD,
				label: locale.baseText('menuActions.exportJson'),
				icon: { type: 'icon', value: 'arrow-block-up' },
			},
		];

		if (canEdit && canImportFromFile.value) {
			importExport.push({
				id: WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE,
				label: locale.baseText('menuActions.importJson'),
				icon: { type: 'icon', value: 'arrow-block-down' },
				disabled: onExecutionsTab.value,
			});
		}

		if (
			!isPromotionsEnabled.value &&
			hasPermission(['rbac'], { rbac: { scope: 'sourceControl:push' } })
		) {
			importExport.push({
				id: WORKFLOW_MENU_ACTIONS.PUSH,
				label: locale.baseText('menuActions.push'),
				icon: { type: 'icon', value: 'git-branch' },
				disabled:
					!sourceControlStore.isEnterpriseSourceControlEnabled ||
					onExecutionsTab.value ||
					sourceControlStore.preferences.branchReadOnly,
			});
		}

		const workflowTools: WorkflowMenuItem[] = [
			{
				id: WORKFLOW_MENU_ACTIONS.VERSION_HISTORY,
				label: locale.baseText('menuActions.versionHistory'),
				icon: { type: 'icon', value: 'history' },
				disabled: current.isNewWorkflow,
			},
		];

		if (toValue(options.showReviewWithAssistant)) {
			workflowTools.unshift({
				id: WORKFLOW_MENU_ACTIONS.REVIEW_WITH_ASSISTANT,
				label: locale.baseText('menuActions.reviewWithAssistant'),
				icon: { type: 'icon', value: 'n8n-assistant' },
				disabled: current.isNewWorkflow,
			});
		}

		if (canOpenSettings.value) {
			workflowTools.push({
				id: WORKFLOW_MENU_ACTIONS.SETTINGS,
				label: locale.baseText('generic.settings'),
				icon: { type: 'icon', value: 'settings' },
				disabled: current.isNewWorkflow,
			});
		}

		if (!current.isNewWorkflow && hasProductionChecklistActions.value) {
			workflowTools.push({
				id: WORKFLOW_MENU_ACTIONS.PRODUCTION_CHECKLIST,
				label: locale.baseText('menuActions.productionChecklist'),
				icon: { type: 'icon', value: 'list-checks' },
				suppressCloseAutoFocus: true,
			});
		}

		const lifecycle: WorkflowMenuItem[] = [];

		if (
			(current.workflowPermissions.delete === true &&
				!collaborationReadOnly.value &&
				!sourceControlStore.preferences.branchReadOnly) ||
			current.isNewWorkflow
		) {
			if (current.isArchived) {
				lifecycle.push({
					id: WORKFLOW_MENU_ACTIONS.UNARCHIVE,
					label: locale.baseText('menuActions.unarchive'),
					icon: { type: 'icon', value: 'archive-restore' },
					disabled: current.isNewWorkflow,
				});
				lifecycle.push({
					id: WORKFLOW_MENU_ACTIONS.DELETE,
					label: locale.baseText('menuActions.delete'),
					icon: { type: 'icon', value: 'trash-2' },
					disabled: current.isNewWorkflow,
					destructive: true,
				});
			} else {
				lifecycle.push({
					id: WORKFLOW_MENU_ACTIONS.ARCHIVE,
					label: locale.baseText('menuActions.archive'),
					icon: { type: 'icon', value: 'archive' },
					disabled: current.isNewWorkflow,
					destructive: true,
				});
			}
		}

		const allGroups: WorkflowMenuGroup[] = [
			{ id: 'workflow-metadata', items: nameAndMetadata },
			{ id: 'workflow-organization', items: organization },
			{ id: 'workflow-import-export', items: importExport },
			{ id: 'workflow-tools', items: workflowTools },
			{ id: 'workflow-lifecycle', items: lifecycle },
		];

		return allGroups.filter((group) => group.items.length > 0);
	});

	const workflowMenuItems = computed<WorkflowMenuItem[]>(() =>
		workflowMenuGroups.value
			.flatMap((group, index) =>
				index === 0
					? group.items
					: group.items.map((item, i) => (i === 0 ? { ...item, divided: true } : item)),
			)
			.map(addWorkflowMenuTestIds),
	);

	const workflowContextMenuNodes = computed<Array<ContextMenuNode<string>>>(() =>
		workflowMenuGroups.value.map(
			(group): ContextMenuGroup<string> => ({
				type: 'group',
				id: group.id,
				children: dropdownItemsToContextMenuNodes(group.items, group.id),
			}),
		),
	);

	function openDescriptionAndTagsModal(): void {
		const current = target.value;
		if (!current) return;

		const workflowId = getWorkflowId(current.id, route.params.workflowId);
		if (!workflowId) return;

		const docStore = options.getWorkflowDocumentStore?.();
		const workflowDescription =
			current.description ??
			docStore?.description ??
			workflowsListStore.getWorkflowById?.(workflowId)?.description;

		uiStore.openModalWithData({
			name: WORKFLOW_DESCRIPTION_MODAL_KEY,
			data: {
				workflowId,
				workflowName: current.name,
				workflowDescription,
				workflowTags: normalizeTagIds(current.tags),
				isNewWorkflow: current.isNewWorkflow,
			},
		});
	}

	async function deleteArchivedWorkflow(
		id: IWorkflowDb['id'],
		name: IWorkflowDb['name'],
		archiveToast: NotificationHandle,
	) {
		const deleteConfirmed = await message.confirm(
			locale.baseText('mainSidebar.confirmMessage.workflowDelete.message', {
				interpolate: { workflowName: name },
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

		if (deleteConfirmed !== MODAL_CONFIRM) {
			return;
		}

		try {
			await workflowsListStore.deleteWorkflow(id);
		} catch (error) {
			toast.showError(error, locale.baseText('generic.deleteWorkflowError'));
			return;
		}

		archiveToast.close();

		toast.showMessage({
			title: locale.baseText('mainSidebar.showMessage.handleSelect1.title', {
				interpolate: { workflowName: name },
			}),
			type: 'success',
		});
		options.onDeleted?.(id);
	}

	async function archiveWorkflowDirect(current: WorkflowMenuTarget): Promise<void> {
		const docStore = options.getWorkflowDocumentStore?.();
		const isActive = current.isActive ?? docStore?.active ?? false;
		if (isActive) {
			const archiveConfirmed = await message.confirm(
				locale.baseText('mainSidebar.confirmMessage.workflowArchive.message', {
					interpolate: { workflowName: current.name },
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

			if (archiveConfirmed !== MODAL_CONFIRM) {
				return;
			}
		}

		try {
			const expectedChecksum = docStore?.checksum;
			await workflowsStore.archiveWorkflow(current.id, expectedChecksum);
			docStore?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});
		} catch (error) {
			toast.showError(error, locale.baseText('generic.archiveWorkflowError'));
			return;
		}

		const archivedWorkflowId = current.id;
		const archivedWorkflowName = current.name;
		const archiveToast = toast.showToast({
			title: locale.baseText('mainSidebar.showMessage.handleArchive.title', {
				interpolate: { workflowName: archivedWorkflowName },
			}),
			message: `<a href="#" data-test-id="archive-toast-delete-permanently-link">${locale.baseText('mainSidebar.showMessage.handleArchive.message')}</a>`,
			onClick: (event) => {
				if (event?.target instanceof HTMLAnchorElement) {
					event.preventDefault();
					void deleteArchivedWorkflow(archivedWorkflowId, archivedWorkflowName, archiveToast);
				}
			},
			type: 'success',
		});

		options.onArchived?.(archivedWorkflowId);
	}

	async function unarchiveWorkflowDirect(current: WorkflowMenuTarget): Promise<void> {
		try {
			await workflowsStore.unarchiveWorkflow(current.id);
		} catch (error) {
			toast.showError(error, locale.baseText('generic.unarchiveWorkflowError'));
			return;
		}

		toast.showMessage({
			title: locale.baseText('mainSidebar.showMessage.handleUnarchive.title', {
				interpolate: { workflowName: current.name },
			}),
			type: 'success',
		});
		options.onUnarchived?.(current.id);
	}

	async function deleteWorkflowDirect(current: WorkflowMenuTarget): Promise<void> {
		const deleteConfirmed = await message.confirm(
			locale.baseText('mainSidebar.confirmMessage.workflowDelete.message', {
				interpolate: { workflowName: current.name },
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

		if (deleteConfirmed !== MODAL_CONFIRM) {
			return;
		}

		try {
			await workflowsListStore.deleteWorkflow(current.id);
		} catch (error) {
			toast.showError(error, locale.baseText('generic.deleteWorkflowError'));
			return;
		}

		toast.showMessage({
			title: locale.baseText('mainSidebar.showMessage.handleSelect1.title', {
				interpolate: { workflowName: current.name },
			}),
			type: 'success',
		});
		options.onDeleted?.(current.id);
	}

	// Always refetch on open — cached entries may be stale (e.g. a credential
	// deleted since the last fetch)
	function onWorkflowMenuToggle(open: boolean): void {
		const current = target.value;
		if (!open || !current?.id || current.isNewWorkflow) return;
		if (options.prefetchDependencies === false) {
			void fetchDependencyCounts([current.id], 'workflow');
		}
		void fetchDependencies([current.id], 'workflow');
	}

	async function onWorkflowMenuSelect(action: WORKFLOW_MENU_ACTIONS | string): Promise<void> {
		const current = target.value;
		if (!current) return;

		const dependency = resolveDependencyMenuId(
			getDependencies(current.id, 'workflow')?.dependencies ?? [],
			action,
		);
		if (dependency) {
			workflowTelemetry.track('User clicked dependency pill item', {
				source: 'workflow_menu',
				dependency_type: dependency.type,
			});
			openDependency(dependency);
			return;
		}

		switch (action) {
			case WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION: {
				openDescriptionAndTagsModal();
				break;
			}
			case WORKFLOW_MENU_ACTIONS.DUPLICATE: {
				uiStore.openModalWithData({
					name: DUPLICATE_MODAL_KEY,
					data: {
						id: current.id,
						name: current.name,
						tags: normalizeTagIds(current.tags),
						parentFolderId: current.currentFolder?.id,
					},
				});
				break;
			}
			case WORKFLOW_MENU_ACTIONS.RENAME: {
				options.onRename?.();
				break;
			}
			case WORKFLOW_MENU_ACTIONS.PRODUCTION_CHECKLIST: {
				options.onOpenProductionChecklist?.();
				break;
			}
			case WORKFLOW_MENU_ACTIONS.REVIEW_WITH_ASSISTANT: {
				await options.onReviewWithAssistant?.();
				break;
			}
			case WORKFLOW_MENU_ACTIONS.VERSION_HISTORY: {
				void router.push({
					name: VIEWS.WORKFLOW_HISTORY,
					params: { workflowId: current.id },
				});
				break;
			}
			case WORKFLOW_MENU_ACTIONS.DOWNLOAD: {
				const docStore = options.getWorkflowDocumentStore?.();
				let exportBase: Omit<WorkflowDataUpdate, 'tags'>;
				let rawTags: Array<string | ITag> | undefined;

				if (docStore) {
					const { tags, ...serialized } = docStore.serialize();
					exportBase = serialized;
					rawTags = tags;
				} else if (current.id) {
					const fetched = await workflowsListStore.fetchWorkflow(current.id);
					exportBase = {
						id: fetched.id,
						name: fetched.name,
						nodes: fetched.nodes,
						pinData: fetched.pinData,
						connections: fetched.connections,
						active: fetched.active,
						settings: fetched.settings,
						versionId: fetched.versionId,
						meta: fetched.meta,
						nodeGroups: fetched.nodeGroups,
					};
					rawTags = fetched.tags;
				} else {
					throw new Error('Cannot download workflow: workflow document store is unavailable');
				}

				const resolvedTags = (rawTags ?? [])
					.map((tagOrId) => {
						const tag = typeof tagOrId === 'string' ? tagsStore.tagsById[tagOrId] : tagOrId;
						if (!tag) return null;
						const { usageCount, ...rest } = tag;
						return rest;
					})
					.filter((tag): tag is Omit<ITag, 'usageCount'> => tag !== null);

				const exportData: IWorkflowToShare = {
					...exportBase,
					meta: {
						...exportBase.meta,
						instanceId: rootStore.instanceId,
					},
					tags: resolvedTags,
				};
				if (!emptyCanvasGroupsEnabled.value) {
					removeEmptyCanvasGroupsFromWorkflowData(exportData);
				}

				const blob = new Blob([JSON.stringify(exportData, null, 2)], {
					type: 'application/json;charset=utf-8',
				});

				let name = current.name || 'unsaved_workflow';
				name = sanitizeFilename(name);

				// Inside the gate: an export abandoned via "Connect n8n" must not count as exported.
				await mcpJsonNudgeTrigger.gate('export', () => {
					telemetry.track('User exported workflow', { workflow_id: exportBase.id });
					saveAs(blob, name + '.json');
				});
				break;
			}
			case WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE: {
				options.onImportFromFile?.();
				break;
			}
			case WORKFLOW_MENU_ACTIONS.PUSH: {
				try {
					// Navigate to route with sourceControl param - modal will handle data loading and loading states
					void router.push({
						query: {
							...route.query,
							sourceControl: 'push',
						},
					});
				} catch (error) {
					const errorMessage = error instanceof Error ? error.message : '';
					switch (errorMessage) {
						case 'source_control_not_connected':
							toast.showError(
								{ ...(error instanceof Error ? error : {}), message: '' },
								locale.baseText('settings.sourceControl.error.not.connected.title'),
								{ message: locale.baseText('settings.sourceControl.error.not.connected.message') },
							);
							break;
						default:
							toast.showError(error, locale.baseText('error'));
					}
				}

				break;
			}
			case WORKFLOW_MENU_ACTIONS.SETTINGS: {
				uiStore.openModal(WORKFLOW_SETTINGS_MODAL_KEY);
				break;
			}
			case WORKFLOW_MENU_ACTIONS.SHARE: {
				uiStore.openModalWithData({
					name: WORKFLOW_SHARE_MODAL_KEY,
					data: { id: current.id },
				});

				workflowTelemetry.track('User opened sharing modal', {
					workflow_id: current.id,
					user_id_sharer: usersStore.currentUser?.id,
					sub_view: route.name === VIEWS.WORKFLOWS ? 'Workflows listing' : 'Workflow editor',
				});
				break;
			}
			case WORKFLOW_MENU_ACTIONS.ARCHIVE: {
				if (options.onArchive) {
					options.onArchive();
				} else {
					await archiveWorkflowDirect(current);
				}
				break;
			}
			case WORKFLOW_MENU_ACTIONS.UNARCHIVE: {
				if (options.onUnarchive) {
					options.onUnarchive();
				} else {
					await unarchiveWorkflowDirect(current);
				}
				break;
			}
			case WORKFLOW_MENU_ACTIONS.DELETE: {
				if (options.onDelete) {
					options.onDelete();
				} else {
					await deleteWorkflowDirect(current);
				}
				break;
			}
			case WORKFLOW_MENU_ACTIONS.FAVORITE: {
				await favoritesStore.toggleFavorite(current.id, 'workflow');
				break;
			}
			case WORKFLOW_MENU_ACTIONS.CHANGE_OWNER: {
				const workflowId = getWorkflowId(current.id, route.params.workflowId);
				if (!workflowId) {
					return;
				}
				const workflow =
					workflowsListStore.workflowsById?.[workflowId] ??
					(await workflowsListStore.fetchWorkflow(workflowId));
				if (!workflow) {
					return;
				}

				moveWorkflowEventBus.once('workflow-transferred', async (event) => {
					await options.onTransferred?.();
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
						parentFolderId: current.currentFolder?.id ?? workflow.parentFolder?.id,
						sharedWithProjects: workflow.sharedWithProjects,
						homeProjectId: workflow.homeProject?.id,
					},
					moveWorkflowEventBus,
				);
				break;
			}
			default:
				break;
		}
	}

	return {
		workflowMenuItems,
		workflowContextMenuNodes,
		openDescriptionAndTagsModal,
		onWorkflowMenuToggle,
		onWorkflowMenuSelect,
	};
}
