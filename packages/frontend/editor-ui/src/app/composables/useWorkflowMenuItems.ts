import saveAs from 'file-saver';
import type {
	ContextMenuGroup,
	ContextMenuItem,
	ContextMenuNode,
	ContextMenuSubmenu,
	DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { PermissionsRecord } from '@n8n/permissions';
import type { WorkflowDataUpdate } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { sanitizeFilename } from '@n8n/utils/files/sanitize-filename';
import type { IWorkflowToShare } from '@/Interface';
import { useDependencies } from '@/app/composables/useDependencies';
import { useDependencyMenu } from '@/app/composables/useDependencyMenu';
import { EnterpriseEditionFeature, WORKFLOW_MENU_ACTIONS } from '@/app/constants';
import { telemetry } from '@/app/plugins/telemetry';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { usePromotionsEnabled } from '@/features/shared/promotions/usePromotionsEnabled';
import { useTagsStore } from '@/features/shared/tags/tags.store';
import { useEmptyCanvasGroupsFlag } from '@/features/workflows/canvas/composables/useEmptyCanvasGroupsFlag';
import { removeEmptyCanvasGroupsFromWorkflowData } from '@/features/workflows/canvas/emptyGroup.utils';
import { useMcpJsonNudgeTrigger } from '@/experiments/mcpJsonNudge/composables/useMcpJsonNudgeTrigger';
import { hasPermission } from '@/app/utils/rbac/permissions';

// Dependency submenu ids (`<type>:<id>`) share the menu with the fixed actions.
export type WorkflowMenuItemId = WORKFLOW_MENU_ACTIONS | string;
export type WorkflowMenuItem = DropdownMenuItemProps<WorkflowMenuItemId>;

export interface WorkflowMenuGroup {
	id: string;
	items: WorkflowMenuItem[];
}

export interface WorkflowMenuItemsOptions {
	id: string;
	workflowPermissions: PermissionsRecord['workflow'];
	isNewWorkflow: boolean;
	isArchived: boolean;
	onExecutionsTab?: boolean;
	showReviewWithAssistant?: boolean;
	hasProductionChecklistActions?: boolean;
	/** False when the workflow canvas/header is not active (e.g. an inactive preview tab). */
	isCanvasActive?: boolean;
}

function toContextMenuLeaf(
	item: WorkflowMenuItem,
): ContextMenuItem<WorkflowMenuItemId> | ContextMenuSubmenu<WorkflowMenuItemId> {
	if (item.children?.length) {
		return {
			type: 'submenu',
			id: item.id,
			label: item.label,
			icon: item.icon,
			disabled: item.disabled,
			children: dropdownItemsToContextMenuNodes(item.children),
		};
	}

	return {
		type: 'item',
		id: item.id,
		label: item.label,
		icon: item.icon,
		disabled: item.disabled,
		variant: item.destructive ? 'destructive' : undefined,
	};
}

/**
 * Converts a flat dropdown item list (where dividers are marked via `divided: true`)
 * into `N8nContextMenu` nodes, using groups to render dividers between sections.
 */
function dropdownItemsToContextMenuNodes(
	items: WorkflowMenuItem[],
): Array<ContextMenuNode<WorkflowMenuItemId>> {
	if (!items.some((item) => item.divided)) {
		return items.map(toContextMenuLeaf);
	}

	const chunks: WorkflowMenuItem[][] = [];
	for (const item of items) {
		if (item.divided || chunks.length === 0) {
			chunks.push([item]);
		} else {
			chunks[chunks.length - 1].push(item);
		}
	}

	return chunks.map((chunk) => ({
		type: 'group',
		id: `submenu-group-${chunk[0].id}`,
		children: chunk.map(toContextMenuLeaf),
	}));
}

/**
 * Shared workflow menu items builder used by both the editor header `•••` dropdown
 * (`ActionsDropdownMenu`) and workflow tab context menus (`InstanceAiPreviewTabBar`).
 */
export function useWorkflowMenuItems() {
	const locale = useI18n();
	const rootStore = useRootStore();
	const projectsStore = useProjectsStore();
	const sourceControlStore = useSourceControlStore();
	const { isEnabled: isPromotionsEnabled } = usePromotionsEnabled();
	const collaborationStore = useCollaborationStore();
	const settingsStore = useSettingsStore();
	const favoritesStore = useFavoritesStore();
	const tagsStore = useTagsStore();
	const mcpJsonNudgeTrigger = useMcpJsonNudgeTrigger();
	const emptyCanvasGroupsEnabled = useEmptyCanvasGroupsFlag();
	const { getDependencies, fetchDependencies, fetchDependencyCounts, hasDependencies } =
		useDependencies();
	const { buildDependencyMenuItems, resolveDependencyMenuId, openDependency } = useDependencyMenu();

	function buildDependencyChildren(workflowId: string): WorkflowMenuItem[] {
		const result = getDependencies(workflowId, 'workflow');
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
	}

	function buildWorkflowMenuGroups(options: WorkflowMenuItemsOptions): WorkflowMenuGroup[] {
		const collaborationReadOnly = collaborationStore.shouldBeReadOnly;
		const branchReadOnly = sourceControlStore.preferences.branchReadOnly;
		const isSharingEnabled =
			settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Sharing];
		const isCanvasActive = options.isCanvasActive ?? true;
		const onExecutionsTab = options.onExecutionsTab ?? false;

		const canEdit =
			(options.workflowPermissions.update === true &&
				!collaborationReadOnly &&
				!options.isArchived &&
				!branchReadOnly) ||
			options.isNewWorkflow;

		const nameAndMetadata: WorkflowMenuItem[] = [];

		if (!collaborationReadOnly && !options.isArchived && !branchReadOnly) {
			nameAndMetadata.push({
				id: WORKFLOW_MENU_ACTIONS.RENAME,
				label: locale.baseText('generic.rename'),
				icon: { type: 'icon', value: 'pencil' },
				disabled: options.workflowPermissions.update !== true || !isCanvasActive,
				// Focus moves to the name input; returning it to the trigger blurs and ends the edit.
				suppressCloseAutoFocus: true,
			});
		}

		if (canEdit) {
			nameAndMetadata.push({
				id: WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION,
				label: locale.baseText('menuActions.editDescriptionAndTags'),
				icon: { type: 'icon', value: 'tags' },
				disabled: !options.id,
			});
		}

		nameAndMetadata.push({
			id: WORKFLOW_MENU_ACTIONS.FAVORITE,
			label: favoritesStore.isFavorite(options.id, 'workflow')
				? locale.baseText('favorites.remove')
				: locale.baseText('favorites.add'),
			icon: { type: 'icon', value: 'star' },
			disabled: options.isNewWorkflow,
		});

		if (!options.isNewWorkflow && hasDependencies(options.id, 'workflow')) {
			nameAndMetadata.push({
				id: WORKFLOW_MENU_ACTIONS.DEPENDENCIES,
				label: locale.baseText('menuActions.dependencies'),
				icon: { type: 'icon', value: 'graph' },
				children: buildDependencyChildren(options.id),
			});
		}

		const organization: WorkflowMenuItem[] = [];

		if (options.workflowPermissions.move && projectsStore.isTeamProjectFeatureEnabled) {
			organization.push({
				id: WORKFLOW_MENU_ACTIONS.CHANGE_OWNER,
				label: locale.baseText('workflows.item.changeOwner'),
				icon: { type: 'icon', value: 'corner-down-right' },
				disabled: options.isNewWorkflow,
			});
		}

		if (canEdit) {
			organization.push({
				id: WORKFLOW_MENU_ACTIONS.DUPLICATE,
				label: locale.baseText('menuActions.duplicate'),
				icon: { type: 'icon', value: 'copy' },
				disabled: !options.id,
			});
		}

		if (isSharingEnabled && options.workflowPermissions.share) {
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

		if (canEdit) {
			importExport.push({
				id: WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE,
				label: locale.baseText('menuActions.importJson'),
				icon: { type: 'icon', value: 'arrow-block-down' },
				disabled: onExecutionsTab || !isCanvasActive,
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
					!sourceControlStore.isEnterpriseSourceControlEnabled || onExecutionsTab || branchReadOnly,
			});
		}

		const workflowTools: WorkflowMenuItem[] = [
			{
				id: WORKFLOW_MENU_ACTIONS.VERSION_HISTORY,
				label: locale.baseText('menuActions.versionHistory'),
				icon: { type: 'icon', value: 'history' },
				disabled: options.isNewWorkflow,
			},
			{
				id: WORKFLOW_MENU_ACTIONS.SETTINGS,
				label: locale.baseText('generic.settings'),
				icon: { type: 'icon', value: 'settings' },
				disabled: options.isNewWorkflow || !isCanvasActive,
			},
		];

		if (options.showReviewWithAssistant) {
			workflowTools.unshift({
				id: WORKFLOW_MENU_ACTIONS.REVIEW_WITH_ASSISTANT,
				label: locale.baseText('menuActions.reviewWithAssistant'),
				icon: { type: 'icon', value: 'n8n-assistant' },
				disabled: options.isNewWorkflow,
			});
		}

		if (!options.isNewWorkflow && options.hasProductionChecklistActions) {
			workflowTools.push({
				id: WORKFLOW_MENU_ACTIONS.PRODUCTION_CHECKLIST,
				label: locale.baseText('menuActions.productionChecklist'),
				icon: { type: 'icon', value: 'list-checks' },
				suppressCloseAutoFocus: true,
			});
		}

		const lifecycle: WorkflowMenuItem[] = [];

		if (
			(options.workflowPermissions.delete === true && !collaborationReadOnly && !branchReadOnly) ||
			options.isNewWorkflow
		) {
			if (options.isArchived) {
				lifecycle.push({
					id: WORKFLOW_MENU_ACTIONS.UNARCHIVE,
					label: locale.baseText('menuActions.unarchive'),
					icon: { type: 'icon', value: 'archive-restore' },
					disabled: options.isNewWorkflow,
				});
				lifecycle.push({
					id: WORKFLOW_MENU_ACTIONS.DELETE,
					label: locale.baseText('menuActions.delete'),
					icon: { type: 'icon', value: 'trash-2' },
					disabled: options.isNewWorkflow,
					destructive: true,
				});
			} else {
				lifecycle.push({
					id: WORKFLOW_MENU_ACTIONS.ARCHIVE,
					label: locale.baseText('menuActions.archive'),
					icon: { type: 'icon', value: 'archive' },
					disabled: options.isNewWorkflow,
					destructive: true,
				});
			}
		}

		return [
			{ id: 'nameAndMetadata', items: nameAndMetadata },
			{ id: 'organization', items: organization },
			{ id: 'importExport', items: importExport },
			{ id: 'workflowTools', items: workflowTools },
			{ id: 'lifecycle', items: lifecycle },
		].filter((group) => group.items.length > 0);
	}

	function buildWorkflowDropdownMenuItems(options: WorkflowMenuItemsOptions): WorkflowMenuItem[] {
		const groups = buildWorkflowMenuGroups(options);
		// A separator above the first item of every group but the first.
		return groups.flatMap((group, index) =>
			index === 0
				? group.items
				: group.items.map((item, i) => (i === 0 ? { ...item, divided: true } : item)),
		);
	}

	function buildWorkflowContextMenuNodes(
		options: WorkflowMenuItemsOptions,
	): Array<ContextMenuGroup<WorkflowMenuItemId>> {
		return buildWorkflowMenuGroups(options).map((group) => ({
			type: 'group',
			id: `workflow-${group.id}`,
			children: group.items.map(toContextMenuLeaf),
		}));
	}

	async function exportWorkflowJson(
		workflowData: WorkflowDataUpdate,
		fallbackName?: string,
	): Promise<void> {
		const exportData: IWorkflowToShare = {
			id: workflowData.id,
			name: workflowData.name,
			nodes: workflowData.nodes,
			pinData: workflowData.pinData,
			connections: workflowData.connections,
			active: workflowData.active,
			settings: workflowData.settings,
			versionId: workflowData.versionId,
			nodeGroups: workflowData.nodeGroups,
			meta: {
				...workflowData.meta,
				instanceId: rootStore.instanceId,
			},
			tags: (workflowData.tags ?? []).flatMap((tag) => {
				if (typeof tag === 'string') {
					const stored = tagsStore.tagsById[tag];
					if (!stored) return [];
					const { usageCount: _usageCount, ...rest } = stored;
					return [rest];
				}
				return [tag];
			}),
		};
		if (!emptyCanvasGroupsEnabled.value) {
			removeEmptyCanvasGroupsFromWorkflowData(exportData);
		}

		const blob = new Blob([JSON.stringify(exportData, null, 2)], {
			type: 'application/json;charset=utf-8',
		});

		const name = sanitizeFilename(fallbackName || workflowData.name || 'unsaved_workflow');

		// Inside the gate: an export abandoned via "Connect n8n" must not count as exported.
		await mcpJsonNudgeTrigger.gate('export', () => {
			telemetry.track('User exported workflow', { workflow_id: workflowData.id });
			saveAs(blob, name + '.json');
		});
	}

	return {
		buildWorkflowMenuGroups,
		buildWorkflowDropdownMenuItems,
		buildWorkflowContextMenuNodes,
		exportWorkflowJson,
		getDependencies,
		fetchDependencies,
		fetchDependencyCounts,
		resolveDependencyMenuId,
		openDependency,
	};
}
