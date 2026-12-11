import { computed, toValue, type MaybeRefOrGetter } from 'vue';
import type {
	ActionDropdownItem,
	ContextMenuGroup,
	ContextMenuItem,
	ContextMenuNode,
	IconName,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { MODAL_CONFIRM } from '@/app/constants';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useUIStore } from '@/app/stores/ui.store';
import { agentsEventBus } from '@/features/agents/agents.eventBus';
import {
	AGENT_DESCRIPTION_MODAL_KEY,
	AGENT_JSON_IMPORT_MODAL_KEY,
} from '@/features/agents/constants';
import {
	deleteAgent,
	getAgentConfig,
	updateAgentConfig,
} from '@/features/agents/composables/useAgentApi';
import { useAgentArchive } from '@/features/agents/composables/useAgentArchive';
import { useAgentConfirmationModal } from '@/features/agents/composables/useAgentConfirmationModal';
import { removeProjectAgentFromListCache } from '@/features/agents/composables/useProjectAgentsList';
import type { AgentJsonConfig, AgentResource } from '@/features/agents/types';

export type AgentMenuActionId =
	| 'move-folder'
	| 'edit-description'
	| 'toggleFavorite'
	| 'export-json'
	| 'import-json'
	| 'version-history'
	| 'archive'
	| 'unarchive'
	| 'delete';

export interface AgentMenuTarget {
	id: string;
	projectId: string;
	name: string;
	parentFolderId?: string | null;
	isArchived: boolean;
	activeVersionId: string | null;
}

export interface UseAgentMenuActionsOptions {
	agent: MaybeRefOrGetter<AgentMenuTarget | null>;
	isUnsaved?: MaybeRefOrGetter<boolean>;
	canEdit: MaybeRefOrGetter<boolean>;
	canDelete: MaybeRefOrGetter<boolean>;
	isVersionHistoryDisabled?: MaybeRefOrGetter<boolean>;
	/** Optional overrides for editor-owned flows (e.g. flushing autosave in AgentBuilderView). */
	onMoveFolder?: (agent: AgentMenuTarget) => void;
	onEditDescription?: (agent: AgentMenuTarget) => void;
	onExportJson?: (agent: AgentMenuTarget) => Promise<void> | void;
	onImportJson?: (agent: AgentMenuTarget) => void;
	onOpenVersionHistory?: (agent: AgentMenuTarget) => void;
	onArchive?: (agent: AgentMenuTarget) => Promise<void> | void;
	onUnarchive?: (agent: AgentMenuTarget) => Promise<void> | void;
	onDelete?: (agent: AgentMenuTarget) => Promise<void> | void;
	/** Callbacks fired by the default handlers after mutations complete. */
	onArchived?: (updated: AgentResource) => void;
	onUnarchived?: (updated: AgentResource) => void;
	onDeleted?: (agentId: string) => void;
}

interface AgentMenuActionSpec {
	id: AgentMenuActionId;
	label: string;
	icon: IconName;
	disabled?: boolean;
	destructive?: boolean;
}

interface AgentMenuGroup {
	id: string;
	items: AgentMenuActionSpec[];
}

export function downloadAgentConfigJson(config: AgentJsonConfig): void {
	const blob = new Blob([`${JSON.stringify(config, null, 2)}\n`], {
		type: 'application/json',
	});
	const url = URL.createObjectURL(blob);
	const name = config.name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'agent';
	const link = Object.assign(document.createElement('a'), {
		href: url,
		download: `${name}.json`,
	});
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

/**
 * Shared agent menu actions used by the builder header (`AgentBuilderHeader` via
 * `AgentBuilderView`) and the Instance AI preview tab context menu (`InstanceAiPreviewTabBar`).
 */
export function useAgentMenuActions(options: UseAgentMenuActionsOptions) {
	const locale = useI18n();
	const toast = useToast();
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();
	const favoritesStore = useFavoritesStore();
	const uiStore = useUIStore();
	const { archive, unarchive } = useAgentArchive();
	const { openAgentConfirmationModal } = useAgentConfirmationModal();

	const agent = computed(() => toValue(options.agent));
	const isUnsaved = computed(() => toValue(options.isUnsaved) ?? false);
	const canEdit = computed(() => toValue(options.canEdit));
	const canDelete = computed(() => toValue(options.canDelete));
	const isVersionHistoryDisabled = computed(
		() => toValue(options.isVersionHistoryDisabled) ?? false,
	);

	const isFavorite = computed(() =>
		agent.value ? favoritesStore.isFavorite(agent.value.id, 'agent') : false,
	);

	const menuGroups = computed<AgentMenuGroup[]>(() => {
		const current = agent.value;
		const metadata: AgentMenuActionSpec[] = [];

		if (current && !isUnsaved.value && canEdit.value && settingsStore.isFoldersFeatureEnabled) {
			metadata.push({
				id: 'move-folder',
				label: locale.baseText('agents.folders.move'),
				icon: 'folder',
			});
		}

		// Same order as the workflow menu: description and favorite first, then import/export.
		if (canEdit.value) {
			metadata.push({
				id: 'edit-description',
				label: locale.baseText('agents.builder.editDescription'),
				icon: 'tags',
			});
		}

		if (current) {
			metadata.push({
				id: 'toggleFavorite',
				label: isFavorite.value
					? locale.baseText('favorites.remove')
					: locale.baseText('favorites.add'),
				icon: isFavorite.value ? 'star-filled' : 'star',
			});
		}

		const importExport: AgentMenuActionSpec[] = [
			{
				id: 'export-json',
				label: locale.baseText('agents.builder.exportJson' as BaseTextKey),
				icon: 'arrow-block-up',
			},
		];

		if (canEdit.value) {
			importExport.push({
				id: 'import-json',
				label: locale.baseText('agents.builder.importJson' as BaseTextKey),
				icon: 'arrow-block-down',
			});
		}

		const history: AgentMenuActionSpec[] = [
			{
				id: 'version-history',
				label: locale.baseText('menuActions.versionHistory'),
				icon: 'history',
				disabled: !current || isUnsaved.value || isVersionHistoryDisabled.value,
			},
		];

		const lifecycle: AgentMenuActionSpec[] = [];
		if (canDelete.value && !isUnsaved.value) {
			if (!current?.isArchived) {
				lifecycle.push({
					id: 'archive',
					label: locale.baseText('menuActions.archive'),
					icon: 'archive',
				});
			} else {
				lifecycle.push({
					id: 'unarchive',
					label: locale.baseText('menuActions.unarchive'),
					icon: 'archive-restore',
				});
				lifecycle.push({
					id: 'delete',
					label: locale.baseText('agents.builder.deleteAgent'),
					icon: 'trash-2',
					destructive: true,
				});
			}
		}

		const groups: AgentMenuGroup[] = [
			{ id: 'agent-metadata', items: metadata },
			{ id: 'agent-import-export', items: importExport },
			{ id: 'agent-history', items: history },
			{ id: 'agent-lifecycle', items: lifecycle },
		];

		return groups.filter((group) => group.items.length > 0);
	});

	const headerActions = computed<Array<ActionDropdownItem<string>>>(() =>
		menuGroups.value.flatMap((group, groupIndex) =>
			group.items.map(
				(item, itemIndex): ActionDropdownItem<string> => ({
					id: item.id,
					label: item.label,
					icon: item.icon,
					...(item.disabled !== undefined ? { disabled: item.disabled } : {}),
					...(groupIndex > 0 && itemIndex === 0 ? { divided: true } : {}),
				}),
			),
		),
	);

	const contextMenuNodes = computed<Array<ContextMenuNode<string>>>(() =>
		menuGroups.value.map(
			(group): ContextMenuGroup<string> => ({
				type: 'group',
				id: group.id,
				children: group.items.map(
					(item): ContextMenuItem<string> => ({
						type: 'item',
						id: item.id,
						label: item.label,
						icon: { type: 'icon', value: item.icon },
						disabled: item.disabled,
						variant: item.destructive ? 'destructive' : 'default',
					}),
				),
			}),
		),
	);

	async function editDescriptionDirect(current: AgentMenuTarget): Promise<void> {
		let config: AgentJsonConfig;
		let configHash: string;
		try {
			const response = await getAgentConfig(
				rootStore.restApiContext,
				current.projectId,
				current.id,
			);
			config = response.config;
			configHash = response.configHash;
		} catch (error) {
			toast.showError(error, locale.baseText('generic.unknownError'));
			return;
		}

		uiStore.openModalWithData({
			name: AGENT_DESCRIPTION_MODAL_KEY,
			data: {
				agentName: config.name,
				description: config.description ?? '',
				onConfirm: async (description: string) => {
					try {
						await updateAgentConfig(
							rootStore.restApiContext,
							current.projectId,
							current.id,
							{ ...config, description },
							configHash,
						);
						agentsEventBus.emit('agentUpdated', {
							agentId: current.id,
							source: 'tab-context-menu',
						});
					} catch (error) {
						toast.showError(error, locale.baseText('generic.unknownError'));
					}
				},
			},
		});
	}

	async function exportJsonDirect(current: AgentMenuTarget): Promise<void> {
		try {
			const { config } = await getAgentConfig(
				rootStore.restApiContext,
				current.projectId,
				current.id,
			);
			downloadAgentConfigJson(config);
		} catch (error) {
			toast.showError(error, locale.baseText('generic.unknownError'));
		}
	}

	function importJsonDirect(current: AgentMenuTarget): void {
		if (!canEdit.value) return;

		uiStore.openModalWithData({
			name: AGENT_JSON_IMPORT_MODAL_KEY,
			data: {
				onConfirm: async (importedConfig: AgentJsonConfig) => {
					try {
						const { configHash } = await getAgentConfig(
							rootStore.restApiContext,
							current.projectId,
							current.id,
						);
						await updateAgentConfig(
							rootStore.restApiContext,
							current.projectId,
							current.id,
							importedConfig,
							configHash,
						);
						agentsEventBus.emit('agentUpdated', {
							agentId: current.id,
							source: 'tab-context-menu',
						});
					} catch (error) {
						toast.showError(error, locale.baseText('generic.unknownError'));
						throw error;
					}
				},
			},
		});
	}

	async function archiveDirect(current: AgentMenuTarget): Promise<void> {
		const updated = await archive(current);
		if (!updated) return;
		agentsEventBus.emit('agentUpdated', { agentId: current.id, source: 'tab-context-menu' });
		options.onArchived?.(updated);
	}

	async function unarchiveDirect(current: AgentMenuTarget): Promise<void> {
		const updated = await unarchive(current);
		if (!updated) return;
		agentsEventBus.emit('agentUpdated', { agentId: current.id, source: 'tab-context-menu' });
		options.onUnarchived?.(updated);
	}

	async function deleteDirect(current: AgentMenuTarget): Promise<void> {
		const confirmed = await openAgentConfirmationModal({
			title: locale.baseText('agents.delete.modal.title', {
				interpolate: { name: current.name },
			}),
			description: locale.baseText('agents.delete.modal.description', {
				interpolate: { name: current.name },
			}),
			isDestructive: true,
			confirmButtonText: locale.baseText('agents.delete.modal.button.delete'),
			cancelButtonText: locale.baseText('generic.cancel'),
		});
		if (confirmed !== MODAL_CONFIRM) return;

		try {
			await deleteAgent(rootStore.restApiContext, current.projectId, current.id);
			removeProjectAgentFromListCache(current.projectId, current.id);
			favoritesStore.removeFavoriteLocally(current.id, 'agent');
		} catch (error) {
			toast.showError(error, locale.baseText('agents.builder.deleteError'));
			return;
		}

		agentsEventBus.emit('agentUpdated', { agentId: current.id, source: 'tab-context-menu' });
		options.onDeleted?.(current.id);
	}

	async function onAgentMenuSelect(action: AgentMenuActionId | string): Promise<void> {
		const current = agent.value;
		if (!current) return;

		switch (action) {
			case 'move-folder':
				if (isUnsaved.value) return;
				options.onMoveFolder?.(current);
				break;
			case 'edit-description':
				if (options.onEditDescription) {
					options.onEditDescription(current);
				} else {
					await editDescriptionDirect(current);
				}
				break;
			case 'toggleFavorite':
				await favoritesStore.toggleFavorite(current.id, 'agent');
				break;
			case 'export-json':
				if (options.onExportJson) {
					await options.onExportJson(current);
				} else {
					await exportJsonDirect(current);
				}
				break;
			case 'import-json':
				if (options.onImportJson) {
					options.onImportJson(current);
				} else {
					importJsonDirect(current);
				}
				break;
			case 'version-history':
				options.onOpenVersionHistory?.(current);
				break;
			case 'archive':
				if (options.onArchive) {
					await options.onArchive(current);
				} else {
					await archiveDirect(current);
				}
				break;
			case 'unarchive':
				if (options.onUnarchive) {
					await options.onUnarchive(current);
				} else {
					await unarchiveDirect(current);
				}
				break;
			case 'delete':
				if (options.onDelete) {
					await options.onDelete(current);
				} else {
					await deleteDirect(current);
				}
				break;
			default:
				break;
		}
	}

	return {
		headerActions,
		contextMenuNodes,
		onAgentMenuSelect,
	};
}
