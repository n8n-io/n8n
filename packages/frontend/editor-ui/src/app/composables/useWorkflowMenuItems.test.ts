import { createPinia, setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import type { ContextMenuGroup, ContextMenuItem, ContextMenuSubmenu } from '@n8n/design-system';
import type { ResolvedDependenciesResult } from '@n8n/api-types';
import { createMockEnterpriseSettings } from '@/__tests__/mocks';
import {
	useWorkflowMenuItems,
	type WorkflowMenuItemId,
} from '@/app/composables/useWorkflowMenuItems';
import { WORKFLOW_MENU_ACTIONS } from '@/app/constants';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';

const mockDependencies = vi.hoisted(() => ({
	byId: new Map<string, ResolvedDependenciesResult>(),
}));

const saveAs = vi.hoisted(() => vi.fn<(blob: Blob, name: string) => void>());
vi.mock('file-saver', () => ({ default: saveAs }));

vi.mock('vue-router', () => ({
	useRouter: () => ({ resolve: vi.fn((r: unknown) => ({ href: String(r) })) }),
	useRoute: () => ({ params: {}, query: {} }),
}));

vi.mock('@/app/composables/useDependencies', () => ({
	useDependencies: () => ({
		getDependencies: (id: string) => mockDependencies.byId.get(id),
		fetchDependencies: vi.fn(),
		fetchDependencyCounts: vi.fn(),
		hasDependencies: (id: string) => {
			const result = mockDependencies.byId.get(id);
			return Boolean(result && result.dependencies.length + result.inaccessibleCount > 0);
		},
	}),
}));

vi.mock('@/features/shared/promotions/usePromotionsEnabled', () => ({
	usePromotionsEnabled: () => ({ isEnabled: { value: true } }),
}));

vi.mock('@/experiments/mcpJsonNudge/composables/useMcpJsonNudgeTrigger', () => ({
	useMcpJsonNudgeTrigger: () => ({ gate: vi.fn((_source: string, cb: () => void) => cb()) }),
}));

vi.mock('@/features/workflows/canvas/composables/useEmptyCanvasGroupsFlag', () => ({
	useEmptyCanvasGroupsFlag: () => ({ value: true }),
}));

function flattenContextMenuItems(
	groups: Array<ContextMenuGroup<WorkflowMenuItemId>>,
): Array<ContextMenuItem<WorkflowMenuItemId> | ContextMenuSubmenu<WorkflowMenuItemId>> {
	return groups.flatMap(
		(group) =>
			group.children as Array<
				ContextMenuItem<WorkflowMenuItemId> | ContextMenuSubmenu<WorkflowMenuItemId>
			>,
	);
}

describe('useWorkflowMenuItems', () => {
	beforeEach(() => {
		mockDependencies.byId.clear();
		const pinia = createTestingPinia({ stubActions: false });
		setActivePinia(pinia);
		const settingsStore = useSettingsStore();
		vi.spyOn(settingsStore, 'isEnterpriseFeatureEnabled', 'get').mockReturnValue(
			createMockEnterpriseSettings({ sharing: true }),
		);
		const projectsStore = useProjectsStore();
		vi.spyOn(projectsStore, 'isTeamProjectFeatureEnabled', 'get').mockReturnValue(true);
		const collaborationStore = useCollaborationStore();
		vi.spyOn(collaborationStore, 'shouldBeReadOnly', 'get').mockReturnValue(false);
		const sourceControlStore = useSourceControlStore();
		sourceControlStore.preferences.branchReadOnly = false;
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('exports a fetched workflow without its API-only fields', async () => {
		useRootStore().setInstanceId('instance-1');
		const workflow = {
			id: 'wf-1',
			name: 'Support',
			nodes: [],
			connections: {},
			tags: [{ id: 'tag-1', name: 'Ops' }],
			scopes: ['workflow:read'],
			checksum: 'checksum',
		};

		await useWorkflowMenuItems().exportWorkflowJson(workflow);

		const [blob, name] = saveAs.mock.lastCall!;
		expect(name).toBe('Support.json');
		const text = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(reader.result as string);
			reader.onerror = () => reject(new Error('Could not read the exported workflow'));
			reader.readAsText(blob);
		});
		expect(JSON.parse(text)).toEqual({
			id: 'wf-1',
			name: 'Support',
			nodes: [],
			connections: {},
			tags: [{ id: 'tag-1', name: 'Ops' }],
			meta: { instanceId: 'instance-1' },
		});
	});

	it('orders workflow groups consistently with destructive archive at the bottom', () => {
		const { buildWorkflowContextMenuNodes, buildWorkflowDropdownMenuItems } =
			useWorkflowMenuItems();
		const options = {
			id: 'wf-1',
			workflowPermissions: {
				update: true,
				move: true,
				share: true,
				delete: true,
			},
			isNewWorkflow: false,
			isArchived: false,
		};

		const contextGroups = buildWorkflowContextMenuNodes(options);
		expect(contextGroups.map((group) => group.id)).toEqual([
			'workflow-nameAndMetadata',
			'workflow-organization',
			'workflow-importExport',
			'workflow-workflowTools',
			'workflow-lifecycle',
		]);

		const contextIds = flattenContextMenuItems(contextGroups).map((item) => item.id);
		expect(contextIds).toEqual([
			WORKFLOW_MENU_ACTIONS.RENAME,
			WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION,
			WORKFLOW_MENU_ACTIONS.FAVORITE,
			WORKFLOW_MENU_ACTIONS.CHANGE_OWNER,
			WORKFLOW_MENU_ACTIONS.DUPLICATE,
			WORKFLOW_MENU_ACTIONS.SHARE,
			WORKFLOW_MENU_ACTIONS.DOWNLOAD,
			WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE,
			WORKFLOW_MENU_ACTIONS.VERSION_HISTORY,
			WORKFLOW_MENU_ACTIONS.SETTINGS,
			WORKFLOW_MENU_ACTIONS.ARCHIVE,
		]);

		const lastGroup = contextGroups.at(-1)!;
		const archiveItem = lastGroup.children[0] as ContextMenuItem<WorkflowMenuItemId>;
		expect(archiveItem.id).toBe(WORKFLOW_MENU_ACTIONS.ARCHIVE);
		expect(archiveItem.variant).toBe('destructive');

		// Dropdown menu shares the exact same order and divides every group after the first.
		const dropdownItems = buildWorkflowDropdownMenuItems(options);
		expect(dropdownItems.map((item) => item.id)).toEqual(contextIds);
		expect(dropdownItems.filter((item) => item.divided).map((item) => item.id)).toEqual([
			WORKFLOW_MENU_ACTIONS.CHANGE_OWNER,
			WORKFLOW_MENU_ACTIONS.DOWNLOAD,
			WORKFLOW_MENU_ACTIONS.VERSION_HISTORY,
			WORKFLOW_MENU_ACTIONS.ARCHIVE,
		]);
	});

	it('places unarchive before destructive delete at the bottom and hides edit items when archived', () => {
		const { buildWorkflowContextMenuNodes } = useWorkflowMenuItems();

		const groups = buildWorkflowContextMenuNodes({
			id: 'wf-1',
			workflowPermissions: { update: true, delete: true, share: true },
			isNewWorkflow: false,
			isArchived: true,
		});

		const items = flattenContextMenuItems(groups);
		expect(items.map((item) => item.id)).toEqual([
			WORKFLOW_MENU_ACTIONS.FAVORITE,
			WORKFLOW_MENU_ACTIONS.SHARE,
			WORKFLOW_MENU_ACTIONS.DOWNLOAD,
			WORKFLOW_MENU_ACTIONS.VERSION_HISTORY,
			WORKFLOW_MENU_ACTIONS.SETTINGS,
			WORKFLOW_MENU_ACTIONS.UNARCHIVE,
			WORKFLOW_MENU_ACTIONS.DELETE,
		]);

		const lifecycle = groups.at(-1)!.children as Array<ContextMenuItem<WorkflowMenuItemId>>;
		expect(lifecycle[0]).toMatchObject({ id: WORKFLOW_MENU_ACTIONS.UNARCHIVE, variant: undefined });
		expect(lifecycle[1]).toMatchObject({
			id: WORKFLOW_MENU_ACTIONS.DELETE,
			variant: 'destructive',
		});
	});

	it('disables canvas-bound actions when the workflow canvas is inactive', () => {
		const { buildWorkflowContextMenuNodes } = useWorkflowMenuItems();

		const items = flattenContextMenuItems(
			buildWorkflowContextMenuNodes({
				id: 'wf-1',
				workflowPermissions: { update: true, delete: true },
				isNewWorkflow: false,
				isArchived: false,
				isCanvasActive: false,
			}),
		);

		const byId = new Map(items.map((item) => [item.id, item]));
		expect(byId.get(WORKFLOW_MENU_ACTIONS.RENAME)?.disabled).toBe(true);
		expect(byId.get(WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE)?.disabled).toBe(true);
		expect(byId.get(WORKFLOW_MENU_ACTIONS.SETTINGS)?.disabled).toBe(true);
		expect(byId.get(WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION)?.disabled).toBe(false);
		expect(byId.get(WORKFLOW_MENU_ACTIONS.DUPLICATE)?.disabled).toBe(false);
		expect(byId.get(WORKFLOW_MENU_ACTIONS.DOWNLOAD)?.disabled).toBeUndefined();
		expect(byId.get(WORKFLOW_MENU_ACTIONS.VERSION_HISTORY)?.disabled).toBe(false);
		expect(byId.get(WORKFLOW_MENU_ACTIONS.ARCHIVE)?.disabled).toBe(false);
	});

	it('maps workflow dependencies into a context menu submenu grouped by type', () => {
		mockDependencies.byId.set('wf-1', {
			dependencies: [
				{ type: 'credentialId', id: 'cred-1', name: 'Slack API' },
				{ type: 'workflowCall', id: 'wf-2', name: 'Child Flow' },
			],
			inaccessibleCount: 1,
		});

		const { buildWorkflowContextMenuNodes } = useWorkflowMenuItems();
		const groups = buildWorkflowContextMenuNodes({
			id: 'wf-1',
			workflowPermissions: { update: true },
			isNewWorkflow: false,
			isArchived: false,
		});

		const dependenciesNode = flattenContextMenuItems(groups).find(
			(item) => item.id === WORKFLOW_MENU_ACTIONS.DEPENDENCIES,
		) as ContextMenuSubmenu<WorkflowMenuItemId>;

		expect(dependenciesNode.type).toBe('submenu');
		expect(dependenciesNode.children).toHaveLength(3);
		expect(dependenciesNode.children[0]).toMatchObject({
			type: 'group',
			children: [
				expect.objectContaining({ id: 'header-credentialId', disabled: true }),
				expect.objectContaining({ id: 'credentialId:cred-1', label: 'Slack API' }),
			],
		});
		expect(dependenciesNode.children[1]).toMatchObject({
			type: 'group',
			children: [
				expect.objectContaining({ id: 'header-workflowCall', disabled: true }),
				expect.objectContaining({ id: 'workflowCall:wf-2', label: 'Child Flow' }),
			],
		});
		expect(dependenciesNode.children[2]).toMatchObject({
			type: 'group',
			children: [expect.objectContaining({ id: 'dependency-inaccessible', disabled: true })],
		});
	});

	it('reflects favorite state and hides lifecycle actions when delete permission is absent or read-only', () => {
		setActivePinia(createPinia());
		const favoritesStore = useFavoritesStore();
		favoritesStore.favorites = [
			{
				id: 1,
				userId: 'user-1',
				resourceId: 'wf-1',
				resourceType: 'workflow',
				resourceName: 'Support',
			},
		];
		const sourceControlStore = useSourceControlStore();
		sourceControlStore.preferences.branchReadOnly = true;

		const { buildWorkflowContextMenuNodes } = useWorkflowMenuItems();
		const items = flattenContextMenuItems(
			buildWorkflowContextMenuNodes({
				id: 'wf-1',
				workflowPermissions: { update: true, delete: true },
				isNewWorkflow: false,
				isArchived: false,
			}),
		);

		const favoriteItem = items.find((item) => item.id === WORKFLOW_MENU_ACTIONS.FAVORITE);
		expect(favoriteItem?.label).toBe('Unfavorite');
		expect(items.some((item) => item.id === WORKFLOW_MENU_ACTIONS.ARCHIVE)).toBe(false);
		expect(items.some((item) => item.id === WORKFLOW_MENU_ACTIONS.RENAME)).toBe(false);
	});
});
