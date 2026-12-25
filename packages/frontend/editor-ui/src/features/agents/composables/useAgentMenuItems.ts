import type { ActionDropdownItem, ContextMenuGroup } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import type { AgentJsonConfig } from '@/features/agents/types';

export type AgentMenuAction =
	| 'move-folder'
	| 'edit-description'
	| 'toggleFavorite'
	| 'export-json'
	| 'import-json'
	| 'version-history'
	| 'archive'
	| 'unarchive'
	| 'delete';

export interface AgentMenuItem extends ActionDropdownItem<AgentMenuAction> {
	destructive?: boolean;
}

export interface AgentMenuGroup {
	id: string;
	items: AgentMenuItem[];
}

export interface AgentMenuItemsOptions {
	hasAgent: boolean;
	isUnsaved: boolean;
	canEdit: boolean;
	canDelete: boolean;
	isArchived: boolean;
	isFavorite: boolean;
	versionHistoryDisabled?: boolean;
}

/** Downloads an agent JSON config as a sanitized `.json` file. */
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
 * Shared agent menu items builder used by both `AgentBuilderHeader` (`•••` dropdown)
 * and agent tab context menus (`InstanceAiPreviewTabBar`).
 */
export function useAgentMenuItems() {
	const locale = useI18n();
	const settingsStore = useSettingsStore();

	function buildAgentMenuGroups(options: AgentMenuItemsOptions): AgentMenuGroup[] {
		const metadata: AgentMenuItem[] = [];

		if (
			options.hasAgent &&
			!options.isUnsaved &&
			options.canEdit &&
			settingsStore.isFoldersFeatureEnabled
		) {
			metadata.push({
				id: 'move-folder',
				label: locale.baseText('agents.folders.move'),
				icon: 'folder',
			});
		}

		// Same order as the workflow menu: description and favorite first, then import/export.
		if (options.canEdit) {
			metadata.push({
				id: 'edit-description',
				label: locale.baseText('agents.builder.editDescription'),
				icon: 'tags',
			});
		}

		if (options.hasAgent) {
			metadata.push({
				id: 'toggleFavorite',
				label: options.isFavorite
					? locale.baseText('favorites.remove')
					: locale.baseText('favorites.add'),
				icon: options.isFavorite ? 'star-filled' : 'star',
			});
		}

		const importExport: AgentMenuItem[] = [
			{
				id: 'export-json',
				label: locale.baseText('agents.builder.exportJson' as BaseTextKey),
				icon: 'arrow-block-up',
			},
		];

		if (options.canEdit) {
			importExport.push({
				id: 'import-json',
				label: locale.baseText('agents.builder.importJson' as BaseTextKey),
				icon: 'arrow-block-down',
			});
		}

		const history: AgentMenuItem[] = [
			{
				id: 'version-history',
				label: locale.baseText('menuActions.versionHistory'),
				icon: 'history',
				disabled: !options.hasAgent || options.isUnsaved || Boolean(options.versionHistoryDisabled),
			},
		];

		const lifecycle: AgentMenuItem[] = [];

		if (options.canDelete && !options.isUnsaved) {
			if (!options.isArchived) {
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

		return [
			{ id: 'metadata', items: metadata },
			{ id: 'importExport', items: importExport },
			{ id: 'history', items: history },
			{ id: 'lifecycle', items: lifecycle },
		].filter((group) => group.items.length > 0);
	}

	function buildAgentHeaderActions(
		options: AgentMenuItemsOptions,
	): Array<ActionDropdownItem<AgentMenuAction>> {
		const groups = buildAgentMenuGroups(options);
		return groups.flatMap((group, index) =>
			group.items.map(({ destructive: _destructive, ...item }, itemIndex) =>
				index > 0 && itemIndex === 0 ? { ...item, divided: true } : item,
			),
		);
	}

	function buildAgentContextMenuNodes(
		options: AgentMenuItemsOptions,
	): Array<ContextMenuGroup<AgentMenuAction | `agent-${string}`>> {
		return buildAgentMenuGroups(options).map((group) => ({
			type: 'group',
			id: `agent-${group.id}`,
			children: group.items.map((item) => ({
				type: 'item',
				id: item.id,
				label: item.label,
				icon: item.icon ? { type: 'icon', value: item.icon } : undefined,
				disabled: item.disabled,
				variant: item.destructive ? 'destructive' : undefined,
			})),
		}));
	}

	return {
		buildAgentMenuGroups,
		buildAgentHeaderActions,
		buildAgentContextMenuNodes,
	};
}
