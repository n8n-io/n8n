import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { ref } from 'vue';
import type { ContextMenuGroup, ContextMenuItem } from '@n8n/design-system';
import { MODAL_CONFIRM } from '@/app/constants';
import { mockedStore } from '@/__tests__/utils';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { agentsEventBus } from '@/features/agents/agents.eventBus';
import {
	AGENT_DESCRIPTION_MODAL_KEY,
	AGENT_JSON_IMPORT_MODAL_KEY,
} from '@/features/agents/constants';
import * as agentApi from '@/features/agents/composables/useAgentApi';
import { useAgentMenuActions, type AgentMenuTarget } from './useAgentMenuActions';

const openConfirmationModalMock = vi.hoisted(() => vi.fn());
const archiveMock = vi.hoisted(() => vi.fn());
const unarchiveMock = vi.hoisted(() => vi.fn());

vi.mock('@/features/agents/composables/useAgentApi', () => ({
	getAgentConfig: vi.fn(),
	updateAgentConfig: vi.fn(),
	deleteAgent: vi.fn(),
}));

vi.mock('@/features/agents/composables/useAgentArchive', () => ({
	useAgentArchive: () => ({ archive: archiveMock, unarchive: unarchiveMock }),
}));

vi.mock('@/features/agents/composables/useAgentConfirmationModal', () => ({
	useAgentConfirmationModal: () => ({ openAgentConfirmationModal: openConfirmationModalMock }),
}));

vi.mock('@/features/agents/composables/useProjectAgentsList', () => ({
	removeProjectAgentFromListCache: vi.fn(),
}));

function createAgentTarget(overrides: Partial<AgentMenuTarget> = {}): AgentMenuTarget {
	return {
		id: 'agent-1',
		projectId: 'proj-1',
		name: 'Support Agent',
		parentFolderId: null,
		isArchived: false,
		activeVersionId: null,
		...overrides,
	};
}

describe('useAgentMenuActions', () => {
	let favoritesStore: ReturnType<typeof mockedStore<typeof useFavoritesStore>>;
	let uiStore: ReturnType<typeof useUIStore>;

	beforeEach(() => {
		const pinia = createTestingPinia();
		setActivePinia(pinia);

		favoritesStore = mockedStore(useFavoritesStore);
		uiStore = useUIStore();
		const settingsStore = useSettingsStore(pinia);
		vi.spyOn(settingsStore, 'isFoldersFeatureEnabled', 'get').mockReturnValue(true);

		vi.clearAllMocks();
		openConfirmationModalMock.mockResolvedValue(MODAL_CONFIRM);
	});

	it('builds grouped context menu nodes and divided header actions for an editable agent', () => {
		const { headerActions, contextMenuNodes } = useAgentMenuActions({
			agent: () => createAgentTarget(),
			canEdit: true,
			canDelete: true,
		});

		expect(headerActions.value.map((item) => ({ id: item.id, divided: item.divided }))).toEqual([
			{ id: 'move-folder', divided: undefined },
			{ id: 'edit-description', divided: undefined },
			{ id: 'toggleFavorite', divided: undefined },
			{ id: 'export-json', divided: true },
			{ id: 'import-json', divided: undefined },
			{ id: 'version-history', divided: true },
			{ id: 'archive', divided: true },
		]);

		expect(contextMenuNodes.value).toHaveLength(4);
		expect(
			contextMenuNodes.value.map((group) =>
				group.type === 'group' ? group.children.map((child) => child.id) : [],
			),
		).toEqual([
			['move-folder', 'edit-description', 'toggleFavorite'],
			['export-json', 'import-json'],
			['version-history'],
			['archive'],
		]);
	});

	it('shows unarchive and destructive delete for an archived agent', () => {
		const agent = ref(createAgentTarget({ isArchived: true }));
		const { contextMenuNodes } = useAgentMenuActions({
			agent,
			canEdit: false,
			canDelete: true,
		});

		const lifecycleGroup = contextMenuNodes.value.at(-1) as ContextMenuGroup<string>;
		expect(lifecycleGroup.children).toEqual([
			expect.objectContaining<Partial<ContextMenuItem<string>>>({
				id: 'unarchive',
				variant: 'default',
			}),
			expect.objectContaining<Partial<ContextMenuItem<string>>>({
				id: 'delete',
				variant: 'destructive',
			}),
		]);
	});

	it('disables version history when isVersionHistoryDisabled is true', () => {
		const { headerActions, contextMenuNodes } = useAgentMenuActions({
			agent: () => createAgentTarget(),
			canEdit: true,
			canDelete: false,
			isVersionHistoryDisabled: true,
		});

		expect(headerActions.value.find((item) => item.id === 'version-history')?.disabled).toBe(true);
		const historyGroup = contextMenuNodes.value.find((node) => node.id === 'agent-history') as
			| ContextMenuGroup<string>
			| undefined;
		expect(historyGroup?.children[0]).toEqual(
			expect.objectContaining({ id: 'version-history', disabled: true }),
		);
	});

	it('fetches config, opens description modal, and saves updated description on confirm', async () => {
		vi.mocked(agentApi.getAgentConfig).mockResolvedValue({
			config: { name: 'Support Agent', description: 'Old', model: 'gpt-4', instructions: '' },
			configHash: 'hash-1',
		});
		vi.mocked(agentApi.updateAgentConfig).mockResolvedValue({
			config: { name: 'Support Agent', description: 'New', model: 'gpt-4', instructions: '' },
			configHash: 'hash-2',
			updatedAt: '2026-12-11T00:00:00.000Z',
			versionId: null,
		});
		const openModalSpy = vi.spyOn(uiStore, 'openModalWithData');
		const emitSpy = vi.spyOn(agentsEventBus, 'emit');

		const { onAgentMenuSelect } = useAgentMenuActions({
			agent: () => createAgentTarget(),
			canEdit: true,
			canDelete: true,
		});

		await onAgentMenuSelect('edit-description');

		expect(openModalSpy).toHaveBeenCalledWith({
			name: AGENT_DESCRIPTION_MODAL_KEY,
			data: expect.objectContaining({
				agentName: 'Support Agent',
				description: 'Old',
				onConfirm: expect.any(Function),
			}),
		});

		const { onConfirm } = openModalSpy.mock.calls[0][0].data as {
			onConfirm: (description: string) => Promise<void>;
		};
		await onConfirm('New');

		expect(agentApi.updateAgentConfig).toHaveBeenCalledWith(
			expect.anything(),
			'proj-1',
			'agent-1',
			expect.objectContaining({ description: 'New' }),
			'hash-1',
		);
		expect(emitSpy).toHaveBeenCalledWith('agentUpdated', {
			agentId: 'agent-1',
			source: 'tab-context-menu',
		});
	});

	it('opens JSON import modal and saves imported config with latest hash on confirm', async () => {
		vi.mocked(agentApi.getAgentConfig).mockResolvedValue({
			config: { name: 'Support Agent', model: 'gpt-4', instructions: '' },
			configHash: 'hash-9',
		});
		vi.mocked(agentApi.updateAgentConfig).mockResolvedValue({
			config: { name: 'Imported Agent', model: 'gpt-4', instructions: 'Be helpful' },
			configHash: 'hash-10',
			updatedAt: '2026-12-11T00:00:00.000Z',
			versionId: null,
		});
		const openModalSpy = vi.spyOn(uiStore, 'openModalWithData');

		const { onAgentMenuSelect } = useAgentMenuActions({
			agent: () => createAgentTarget(),
			canEdit: true,
			canDelete: true,
		});

		await onAgentMenuSelect('import-json');

		expect(openModalSpy).toHaveBeenCalledWith({
			name: AGENT_JSON_IMPORT_MODAL_KEY,
			data: { onConfirm: expect.any(Function) },
		});

		const { onConfirm } = openModalSpy.mock.calls[0][0].data as {
			onConfirm: (config: { name: string; model: string; instructions: string }) => Promise<void>;
		};
		await onConfirm({ name: 'Imported Agent', model: 'gpt-4', instructions: 'Be helpful' });

		expect(agentApi.updateAgentConfig).toHaveBeenCalledWith(
			expect.anything(),
			'proj-1',
			'agent-1',
			{ name: 'Imported Agent', model: 'gpt-4', instructions: 'Be helpful' },
			'hash-9',
		);
	});

	it('deletes the agent after confirmation, removes favorite, and invokes onDeleted', async () => {
		const onDeleted = vi.fn();
		vi.mocked(agentApi.deleteAgent).mockResolvedValue(undefined);
		const emitSpy = vi.spyOn(agentsEventBus, 'emit');

		const { onAgentMenuSelect } = useAgentMenuActions({
			agent: () => createAgentTarget({ isArchived: true }),
			canEdit: false,
			canDelete: true,
			onDeleted,
		});

		await onAgentMenuSelect('delete');

		expect(agentApi.deleteAgent).toHaveBeenCalledWith(expect.anything(), 'proj-1', 'agent-1');
		expect(favoritesStore.removeFavoriteLocally).toHaveBeenCalledWith('agent-1', 'agent');
		expect(emitSpy).toHaveBeenCalledWith('agentUpdated', {
			agentId: 'agent-1',
			source: 'tab-context-menu',
		});
		expect(onDeleted).toHaveBeenCalledWith('agent-1');
	});

	it('does not delete when confirmation is cancelled', async () => {
		openConfirmationModalMock.mockResolvedValue('cancel');
		const onDeleted = vi.fn();

		const { onAgentMenuSelect } = useAgentMenuActions({
			agent: () => createAgentTarget({ isArchived: true }),
			canEdit: false,
			canDelete: true,
			onDeleted,
		});

		await onAgentMenuSelect('delete');

		expect(agentApi.deleteAgent).not.toHaveBeenCalled();
		expect(onDeleted).not.toHaveBeenCalled();
	});

	it('toggles favorite in the favorites store', async () => {
		const { onAgentMenuSelect } = useAgentMenuActions({
			agent: () => createAgentTarget(),
			canEdit: true,
			canDelete: true,
		});

		await onAgentMenuSelect('toggleFavorite');

		expect(favoritesStore.toggleFavorite).toHaveBeenCalledWith('agent-1', 'agent');
	});
});
