import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { ref } from 'vue';
import type { ContextMenuGroup, ContextMenuItem } from '@n8n/design-system';
import {
	DUPLICATE_MODAL_KEY,
	EnterpriseEditionFeature,
	MODAL_CONFIRM,
	WORKFLOW_MENU_ACTIONS,
	WORKFLOW_SHARE_MODAL_KEY,
} from '@/app/constants';
import { STORES } from '@n8n/stores';
import { mockedStore } from '@/__tests__/utils';
import { createTestWorkflow } from '@/__tests__/mocks';
import { useWorkflowMenuActions, type WorkflowMenuTarget } from './useWorkflowMenuActions';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useMessage } from '@/app/composables/useMessage';
import { useToast } from '@n8n/composables/useToast';

const routerPushMock = vi.fn();
const saveAsMock = vi.hoisted(() => vi.fn());
const mcpGateMock = vi.hoisted(() => vi.fn((_surface: string, fn: () => void) => fn()));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRoute: () => ({ name: 'Workflow', params: {}, query: {} }),
	useRouter: () => ({ push: routerPushMock, resolve: (to: unknown) => ({ href: String(to) }) }),
}));

vi.mock('file-saver', () => ({
	default: saveAsMock,
	saveAs: saveAsMock,
}));

vi.mock('@/experiments/mcpJsonNudge/composables/useMcpJsonNudgeTrigger', () => ({
	useMcpJsonNudgeTrigger: () => ({ gate: mcpGateMock }),
}));

vi.mock('@/app/composables/useDependencies', () => ({
	useDependencies: () => ({
		getDependencies: () => undefined,
		fetchDependencies: vi.fn(),
		fetchDependencyCounts: vi.fn(),
		hasDependencies: () => false,
	}),
}));

vi.mock('@/app/composables/useMessage', () => {
	const confirm = vi.fn(async () => MODAL_CONFIRM);
	return { useMessage: () => ({ confirm }) };
});

vi.mock('@n8n/composables/useToast', () => {
	const showError = vi.fn();
	const showMessage = vi.fn();
	const showToast = vi.fn(() => ({ close: vi.fn() }));
	return { useToast: () => ({ showError, showMessage, showToast }) };
});

function createTarget(overrides: Partial<WorkflowMenuTarget> = {}): WorkflowMenuTarget {
	return {
		id: 'wf-1',
		name: 'Test Workflow',
		tags: ['tag-1'],
		isArchived: false,
		isNewWorkflow: false,
		workflowPermissions: {
			update: true,
			delete: true,
			share: true,
			move: true,
		},
		...overrides,
	};
}

describe('useWorkflowMenuActions', () => {
	let workflowsStore: ReturnType<typeof mockedStore<typeof useWorkflowsStore>>;
	let workflowsListStore: ReturnType<typeof mockedStore<typeof useWorkflowsListStore>>;
	let favoritesStore: ReturnType<typeof mockedStore<typeof useFavoritesStore>>;
	let uiStore: ReturnType<typeof useUIStore>;

	beforeEach(() => {
		const pinia = createTestingPinia({
			initialState: {
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							[EnterpriseEditionFeature.Sharing]: true,
							projects: { team: { limit: -1 } },
						},
					},
				},
				[STORES.TAGS]: {
					tagsById: {
						'tag-1': { id: 'tag-1', name: 'Ops', usageCount: 2 },
					},
				},
			},
		});
		setActivePinia(pinia);

		workflowsStore = mockedStore(useWorkflowsStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		favoritesStore = mockedStore(useFavoritesStore);
		uiStore = useUIStore();

		vi.clearAllMocks();
		vi.mocked(useMessage().confirm).mockResolvedValue(MODAL_CONFIRM);
	});

	it('omits editor-only items when canRename, canImportFromFile, and canOpenSettings are false', () => {
		const { workflowContextMenuNodes } = useWorkflowMenuActions({
			target: () => createTarget(),
			canRename: false,
			canImportFromFile: false,
			canOpenSettings: false,
			prefetchDependencies: false,
		});

		const ids = workflowContextMenuNodes.value.flatMap((node) =>
			node.type === 'group' ? node.children.map((child) => child.id) : [node.id],
		);

		expect(ids).not.toContain(WORKFLOW_MENU_ACTIONS.RENAME);
		expect(ids).not.toContain(WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE);
		expect(ids).not.toContain(WORKFLOW_MENU_ACTIONS.SETTINGS);
		expect(ids).toEqual([
			WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION,
			WORKFLOW_MENU_ACTIONS.FAVORITE,
			WORKFLOW_MENU_ACTIONS.CHANGE_OWNER,
			WORKFLOW_MENU_ACTIONS.DUPLICATE,
			WORKFLOW_MENU_ACTIONS.SHARE,
			WORKFLOW_MENU_ACTIONS.DOWNLOAD,
			WORKFLOW_MENU_ACTIONS.VERSION_HISTORY,
			WORKFLOW_MENU_ACTIONS.ARCHIVE,
		]);
	});

	it('marks archive and delete items as destructive in context menu nodes', () => {
		const target = ref(createTarget({ isArchived: false }));
		const { workflowContextMenuNodes } = useWorkflowMenuActions({
			target,
			prefetchDependencies: false,
		});

		const lifecycleGroup = workflowContextMenuNodes.value.at(-1) as ContextMenuGroup<string>;
		expect(lifecycleGroup.children).toEqual([
			expect.objectContaining<Partial<ContextMenuItem<string>>>({
				id: WORKFLOW_MENU_ACTIONS.ARCHIVE,
				variant: 'destructive',
			}),
		]);

		target.value = createTarget({ isArchived: true });
		const archivedGroup = workflowContextMenuNodes.value.at(-1) as ContextMenuGroup<string>;
		expect(archivedGroup.children).toEqual([
			expect.objectContaining<Partial<ContextMenuItem<string>>>({
				id: WORKFLOW_MENU_ACTIONS.UNARCHIVE,
				variant: 'default',
			}),
			expect.objectContaining<Partial<ContextMenuItem<string>>>({
				id: WORKFLOW_MENU_ACTIONS.DELETE,
				variant: 'destructive',
			}),
		]);
	});

	it('asks for confirmation before archiving an active workflow and notifies onArchived', async () => {
		const onArchived = vi.fn();
		workflowsStore.archiveWorkflow.mockResolvedValue(undefined);

		const { onWorkflowMenuSelect } = useWorkflowMenuActions({
			target: () => createTarget({ isActive: true }),
			prefetchDependencies: false,
			onArchived,
		});

		await onWorkflowMenuSelect(WORKFLOW_MENU_ACTIONS.ARCHIVE);

		expect(useMessage().confirm).toHaveBeenCalledTimes(1);
		expect(workflowsStore.archiveWorkflow).toHaveBeenCalledWith('wf-1', undefined);
		expect(useToast().showToast).toHaveBeenCalledTimes(1);
		expect(onArchived).toHaveBeenCalledWith('wf-1');
	});

	it('does not archive when the user cancels confirmation on an active workflow', async () => {
		const onArchived = vi.fn();
		vi.mocked(useMessage().confirm).mockResolvedValue('cancel');

		const { onWorkflowMenuSelect } = useWorkflowMenuActions({
			target: () => createTarget({ isActive: true }),
			prefetchDependencies: false,
			onArchived,
		});

		await onWorkflowMenuSelect(WORKFLOW_MENU_ACTIONS.ARCHIVE);

		expect(workflowsStore.archiveWorkflow).not.toHaveBeenCalled();
		expect(onArchived).not.toHaveBeenCalled();
	});

	it('deletes the workflow after confirmation and notifies onDeleted', async () => {
		const onDeleted = vi.fn();
		workflowsListStore.deleteWorkflow.mockResolvedValue(undefined);

		const { onWorkflowMenuSelect } = useWorkflowMenuActions({
			target: () => createTarget({ isArchived: true }),
			prefetchDependencies: false,
			onDeleted,
		});

		await onWorkflowMenuSelect(WORKFLOW_MENU_ACTIONS.DELETE);

		expect(useMessage().confirm).toHaveBeenCalledTimes(1);
		expect(workflowsListStore.deleteWorkflow).toHaveBeenCalledWith('wf-1');
		expect(onDeleted).toHaveBeenCalledWith('wf-1');
	});

	it('fetches workflow data and strips internal fields when downloading without a document store', async () => {
		const fetched = createTestWorkflow({
			id: 'wf-1',
			name: 'Export Me',
			scopes: ['workflow:read'],
			tags: [{ id: 'tag-1', name: 'Ops', usageCount: 2 }],
		});
		workflowsListStore.fetchWorkflow.mockResolvedValue(fetched);

		const { onWorkflowMenuSelect } = useWorkflowMenuActions({
			target: () => createTarget({ name: 'Export Me' }),
			prefetchDependencies: false,
		});

		await onWorkflowMenuSelect(WORKFLOW_MENU_ACTIONS.DOWNLOAD);

		expect(workflowsListStore.fetchWorkflow).toHaveBeenCalledWith('wf-1');
		expect(saveAsMock).toHaveBeenCalledTimes(1);
		const [blob, filename] = saveAsMock.mock.calls[0] as [Blob, string];
		expect(filename).toBe('Export Me.json');
		const blobText = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result));
			reader.onerror = () => reject(reader.error);
			reader.readAsText(blob);
		});
		const exported = JSON.parse(blobText) as Record<string, unknown>;
		expect(exported).not.toHaveProperty('scopes');
		expect(exported).not.toHaveProperty('homeProject');
		expect(exported.tags).toEqual([{ id: 'tag-1', name: 'Ops' }]);
	});

	it('toggles favorite and opens duplicate and share modals', async () => {
		const openModalSpy = vi.spyOn(uiStore, 'openModalWithData');
		const { onWorkflowMenuSelect } = useWorkflowMenuActions({
			target: () => createTarget(),
			prefetchDependencies: false,
		});

		await onWorkflowMenuSelect(WORKFLOW_MENU_ACTIONS.FAVORITE);
		expect(favoritesStore.toggleFavorite).toHaveBeenCalledWith('wf-1', 'workflow');

		await onWorkflowMenuSelect(WORKFLOW_MENU_ACTIONS.DUPLICATE);
		expect(openModalSpy).toHaveBeenCalledWith({
			name: DUPLICATE_MODAL_KEY,
			data: { id: 'wf-1', name: 'Test Workflow', tags: ['tag-1'], parentFolderId: undefined },
		});

		await onWorkflowMenuSelect(WORKFLOW_MENU_ACTIONS.SHARE);
		expect(openModalSpy).toHaveBeenCalledWith({
			name: WORKFLOW_SHARE_MODAL_KEY,
			data: { id: 'wf-1' },
		});
	});
});
