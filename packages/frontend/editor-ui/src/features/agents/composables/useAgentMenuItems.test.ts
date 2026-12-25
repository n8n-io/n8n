import { createPinia, setActivePinia } from 'pinia';
import type { ContextMenuItem } from '@n8n/design-system';
import { useSettingsStore } from '@n8n/stores/settings.store';
import {
	useAgentMenuItems,
	type AgentMenuAction,
} from '@/features/agents/composables/useAgentMenuItems';

describe('useAgentMenuItems', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		const settingsStore = useSettingsStore();
		vi.spyOn(settingsStore, 'isFoldersFeatureEnabled', 'get').mockReturnValue(true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('orders agent menu groups consistently with archive at the bottom', () => {
		const { buildAgentHeaderActions, buildAgentContextMenuNodes } = useAgentMenuItems();
		const options = {
			hasAgent: true,
			isUnsaved: false,
			canEdit: true,
			canDelete: true,
			isArchived: false,
			isFavorite: false,
		};

		const contextGroups = buildAgentContextMenuNodes(options);
		expect(contextGroups.map((group) => group.id)).toEqual([
			'agent-metadata',
			'agent-importExport',
			'agent-history',
			'agent-lifecycle',
		]);

		const contextIds = contextGroups.flatMap((group) => group.children.map((item) => item.id));
		expect(contextIds).toEqual([
			'move-folder',
			'edit-description',
			'toggleFavorite',
			'export-json',
			'import-json',
			'version-history',
			'archive',
		]);

		const headerActions = buildAgentHeaderActions(options);
		expect(headerActions.map((item) => item.id)).toEqual(contextIds);
		expect(headerActions.filter((item) => item.divided).map((item) => item.id)).toEqual([
			'export-json',
			'version-history',
			'archive',
		]);
	});

	it('places unarchive before destructive delete at the bottom when archived', () => {
		const { buildAgentContextMenuNodes } = useAgentMenuItems();

		const groups = buildAgentContextMenuNodes({
			hasAgent: true,
			isUnsaved: false,
			canEdit: false,
			canDelete: true,
			isArchived: true,
			isFavorite: true,
		});

		const items = groups.flatMap(
			(group) => group.children as Array<ContextMenuItem<AgentMenuAction>>,
		);
		expect(items.map((item) => item.id)).toEqual([
			'toggleFavorite',
			'export-json',
			'version-history',
			'unarchive',
			'delete',
		]);
		expect(items[0]).toMatchObject({
			id: 'toggleFavorite',
			label: 'Unfavorite',
			icon: { type: 'icon', value: 'star-filled' },
		});
		expect(items[3]).toMatchObject({ id: 'unarchive', variant: undefined });
		expect(items[4]).toMatchObject({ id: 'delete', variant: 'destructive' });
	});

	it('omits move-folder when folders are disabled and disables version history when requested', () => {
		const settingsStore = useSettingsStore();
		vi.spyOn(settingsStore, 'isFoldersFeatureEnabled', 'get').mockReturnValue(false);

		const { buildAgentContextMenuNodes } = useAgentMenuItems();
		const groups = buildAgentContextMenuNodes({
			hasAgent: true,
			isUnsaved: false,
			canEdit: true,
			canDelete: false,
			isArchived: false,
			isFavorite: false,
			versionHistoryDisabled: true,
		});

		const items = groups.flatMap(
			(group) => group.children as Array<ContextMenuItem<AgentMenuAction>>,
		);
		expect(items.map((item) => item.id)).toEqual([
			'edit-description',
			'toggleFavorite',
			'export-json',
			'import-json',
			'version-history',
		]);
		expect(items.find((item) => item.id === 'version-history')?.disabled).toBe(true);
	});
});
