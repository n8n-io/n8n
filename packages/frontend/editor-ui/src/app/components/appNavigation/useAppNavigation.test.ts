import { effectScope, reactive, ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import type { Scope } from '@n8n/permissions';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { INBOX_VIEW } from '@n8n/frontend-module-inbox';
import { CHAT_VIEW } from '@/features/ai/chatHub/constants';
import { mockedStore } from '@/__tests__/utils';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { SettingsSectionGroup } from '@/app/composables/useSettingsItems';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import type { UserFavorite } from '@/app/api/favorites';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project, ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { INSTANCE_AI_THREAD_VIEW, INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import { DATA_TABLE_DETAILS } from '@/features/core/dataTable/constants';
import type { RecentChatItem } from '@/features/agents/n8nChatPage/mergeRecentChats';
import {
	ASSISTANT_ITEM_ID,
	CHAT_HUB_ITEM_ID,
	INBOX_ITEM_ID,
	OVERVIEW_ITEM_ID,
	useAppNavigation,
} from './useAppNavigation';

const route = vi.hoisted(() => ({
	current: { name: '', params: {}, query: {} } as {
		name: string;
		params: Record<string, string>;
		query: Record<string, string>;
		meta?: Record<string, string>;
		matched?: Array<{ name: string }>;
		path?: string;
	},
}));

vi.mock('vue-router', async (importOriginal) => {
	const actual = await importOriginal<typeof import('vue-router')>();
	return {
		...actual,
		useRoute: () => route.current,
		useRouter: () => ({ resolve: (to: { path: string }) => ({ path: to.path }) }),
	};
});

// The settings pages depend on many stores. The tests give the list by hand.
const settingsSections = ref<SettingsSectionGroup[]>([]);
const handleSettingsItemSelect = vi.fn();
const chatHubPermission = vi.hoisted(() => ({ granted: true }));
vi.mock('@/app/utils/rbac/permissions', () => ({
	hasPermission: vi.fn(() => chatHubPermission.granted),
}));

vi.mock('@/app/composables/useSettingsItems', () => ({
	useSettingsItems: () => ({ settingsSections, handleSettingsItemSelect }),
}));

// The projects store loads the project of the route; the tests set it by hand.
vi.mock('@/features/collaboration/projects/projects.api', () => ({
	getProject: vi.fn(async () => ({})),
}));

const assistantAvailable = ref(true);
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiAvailable: () => assistantAvailable,
}));

const recentChats = ref<RecentChatItem[]>([]);
vi.mock('@/features/agents/n8nChatPage/useRecentChats', () => ({
	useRecentChats: () => ({ recentChats }),
}));

const personal = { id: 'personal-1', type: 'personal', name: 'Jane' } as Project;
const teamProject = (id: string, name: string, scopes: Scope[] = []): ProjectListItem =>
	({ id, name, type: 'team', role: 'project:editor', scopes }) as ProjectListItem;

const favorite = (
	resourceId: string,
	resourceType: UserFavorite['resourceType'],
	resourceName: string,
	resourceProjectId?: string,
): UserFavorite => ({
	id: 1,
	userId: 'u1',
	resourceId,
	resourceType,
	resourceName,
	resourceProjectId,
});

function setup() {
	const scope = effectScope();
	const nav = scope.run(() => useAppNavigation())!;
	return { nav, scope };
}

const railItem = (nav: ReturnType<typeof useAppNavigation>, id: string) =>
	nav.railItems.value.find((item) => item.id === id);

describe('useAppNavigation', () => {
	let projectsStore: ReturnType<typeof mockedStore<typeof useProjectsStore>>;
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;

	beforeEach(() => {
		createTestingPinia();
		route.current = reactive({ name: VIEWS.WORKFLOWS, params: {}, query: {} });
		assistantAvailable.value = true;
		recentChats.value = [];
		chatHubPermission.granted = true;

		projectsStore = mockedStore(useProjectsStore);
		projectsStore.isTeamProjectFeatureEnabled = true;
		projectsStore.personalProject = personal;
		projectsStore.myProjects = [
			teamProject('team-b', 'Beta'),
			teamProject('team-a', 'alpha', ['project:update']),
		];
		projectsStore.currentProject = null;

		settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings = {
			...settingsStore.settings,
			inbox: { enabled: true, availableTypes: [], failedTypes: [] },
		};
	});

	describe('rail items', () => {
		it('lists Assistant, Overview and Inbox, and no projects', () => {
			mockedStore(useFavoritesStore).favorites = [favorite('team-b', 'project', 'Beta')];
			const { nav } = setup();

			// The sidebar lists the projects under their own heading, so the rail has none.
			expect(nav.railItems.value.map((item) => item.id)).toEqual([
				ASSISTANT_ITEM_ID,
				OVERVIEW_ITEM_ID,
				INBOX_ITEM_ID,
			]);
		});

		it('is solo only when the license has neither team projects nor folders', () => {
			const { nav } = setup();
			settingsStore.isFoldersFeatureEnabled = false;
			expect(nav.isSolo.value).toBe(false);

			// No team projects yet is not solo: the user can create one.
			projectsStore.myProjects = [];
			expect(nav.isSolo.value).toBe(false);

			projectsStore.isTeamProjectFeatureEnabled = false;
			expect(nav.isSolo.value).toBe(true);

			// Folders live in Personal, so Personal stays.
			settingsStore.isFoldersFeatureEnabled = true;
			expect(nav.isSolo.value).toBe(false);
		});

		it('names Assistant "Chat" in the rail', () => {
			const { nav } = setup();

			expect(railItem(nav, ASSISTANT_ITEM_ID)?.label).toBe('New chat');
			expect(railItem(nav, OVERVIEW_ITEM_ID)?.label).toBe('Home');
		});

		it('leaves out the Assistant and Inbox when they are not available', () => {
			assistantAvailable.value = false;
			settingsStore.settings = {
				...settingsStore.settings,
				inbox: { enabled: false, availableTypes: [], failedTypes: [] },
			};
			const { nav } = setup();

			const ids = nav.railItems.value.map((item) => item.id);
			expect(ids).not.toContain(ASSISTANT_ITEM_ID);
			expect(ids).not.toContain(INBOX_ITEM_ID);
		});

		it('adds Chat Hub after the Inbox when its feature and permission are there', () => {
			settingsStore.isChatFeatureEnabled = true;
			const { nav } = setup();

			const ids = nav.railItems.value.map((item) => item.id);
			expect(ids.indexOf(CHAT_HUB_ITEM_ID)).toBe(ids.indexOf(INBOX_ITEM_ID) + 1);
			expect(railItem(nav, CHAT_HUB_ITEM_ID)?.to).toEqual({ name: CHAT_VIEW });
			// The Assistant does not replace Chat Hub: each has its own check.
			assistantAvailable.value = false;
			expect(railItem(nav, CHAT_HUB_ITEM_ID)).toBeDefined();
		});

		it('leaves out Chat Hub without its feature or its permission', () => {
			settingsStore.isChatFeatureEnabled = false;
			const { nav } = setup();
			expect(railItem(nav, CHAT_HUB_ITEM_ID)).toBeUndefined();

			settingsStore.isChatFeatureEnabled = true;
			chatHubPermission.granted = false;
			expect(railItem(setup().nav, CHAT_HUB_ITEM_ID)).toBeUndefined();
		});
	});

	describe('active item', () => {
		it('is the Assistant on a chat thread', () => {
			route.current.name = INSTANCE_AI_THREAD_VIEW;
			expect(setup().nav.activeItemId.value).toBe(ASSISTANT_ITEM_ID);
		});

		it('is none on Insights, which stands on its own', () => {
			route.current.name = VIEWS.INSIGHTS;
			const { nav } = setup();

			expect(nav.activeItemId.value).toBeNull();
		});

		it('is the Inbox on the inbox page', () => {
			route.current.name = INBOX_VIEW;
			expect(setup().nav.activeItemId.value).toBe(INBOX_ITEM_ID);
		});

		it.each([
			{ project: 'a team project', projectId: 'team-b' },
			{ project: 'the personal project', projectId: 'personal-1' },
		])('is none on $project, which the projects list highlights', ({ projectId }) => {
			route.current.name = VIEWS.PROJECTS_CREDENTIALS;
			route.current.params = { projectId };
			expect(setup().nav.activeItemId.value).toBeNull();
		});

		it('is Overview on the personal project of a solo user, who has no projects list', () => {
			projectsStore.isTeamProjectFeatureEnabled = false;
			settingsStore.isFoldersFeatureEnabled = false;
			route.current.name = VIEWS.PROJECTS_WORKFLOWS;
			route.current.params = { projectId: 'personal-1' };
			expect(setup().nav.activeItemId.value).toBe(OVERVIEW_ITEM_ID);
		});

		it('is Overview on an overview list, even if a project is still loaded', () => {
			projectsStore.currentProject = { ...personal, id: 'team-a' } as Project;
			expect(setup().nav.activeItemId.value).toBe(OVERVIEW_ITEM_ID);
		});

		it.each([
			{ page: 'a workflow', name: VIEWS.WORKFLOW },
			{ page: 'a workflow page of the workflow layout', name: 'Other', layout: 'workflow' },
			{ page: 'an Agent', name: AGENT_BUILDER_VIEW, projectId: 'team-a' },
			{ page: 'a data table', name: DATA_TABLE_DETAILS, projectId: 'team-a' },
		])('is none on $page, which opens in full view', ({ name, layout, projectId }) => {
			mockedStore(useFavoritesStore).favorites = [favorite('team-a', 'project', 'alpha')];
			route.current.name = name;
			route.current.params = projectId ? { projectId } : {};
			if (layout) route.current.meta = { layout };
			projectsStore.currentProject = { ...personal, id: 'team-a' } as Project;
			const { nav } = setup();

			expect(nav.activeItemId.value).toBeNull();
			expect(nav.isFullViewPage.value).toBe(true);
		});

		it('follows the route', () => {
			const { nav } = setup();
			expect(nav.activeItemId.value).toBe(OVERVIEW_ITEM_ID);

			route.current.name = INSTANCE_AI_VIEW;
			expect(nav.activeItemId.value).toBe(ASSISTANT_ITEM_ID);
		});
	});

	describe('shared with you', () => {
		it('gives the shared pages to Overview, which has a "Shared with me" filter', () => {
			route.current.name = VIEWS.SHARED_CREDENTIALS;
			expect(setup().nav.activeItemId.value).toBe(OVERVIEW_ITEM_ID);
		});
	});

	describe('projects', () => {
		it('lists Personal, then every team project by name, and marks the current one', () => {
			mockedStore(useFavoritesStore).favorites = [favorite('team-b', 'project', 'Beta')];
			route.current.name = VIEWS.PROJECTS_CREDENTIALS;
			route.current.params = { projectId: 'team-a' };
			const { nav } = setup();

			expect(
				nav.projects.value.map(({ id, label, isPersonal, isCurrent, to }) => ({
					id,
					label,
					isPersonal,
					isCurrent,
					to,
				})),
			).toEqual([
				{
					id: 'personal-1',
					label: 'Personal',
					isPersonal: true,
					isCurrent: false,
					to: { name: VIEWS.PROJECTS_WORKFLOWS, params: { projectId: 'personal-1' } },
				},
				{
					id: 'team-a',
					label: 'alpha',
					isPersonal: false,
					isCurrent: true,
					to: { name: VIEWS.PROJECTS_WORKFLOWS, params: { projectId: 'team-a' } },
				},
				{
					id: 'team-b',
					label: 'Beta',
					isPersonal: false,
					isCurrent: false,
					to: { name: VIEWS.PROJECTS_WORKFLOWS, params: { projectId: 'team-b' } },
				},
			]);
		});

		it('leaves out team projects without the team projects feature', () => {
			projectsStore.isTeamProjectFeatureEnabled = false;
			const { nav } = setup();

			expect(nav.projects.value.map((project) => project.id)).toEqual(['personal-1']);
		});
	});

	describe('sections', () => {
		it('lists the recent chats and marks the open one', () => {
			recentChats.value = [
				{
					kind: 'assistant',
					thread: { id: 't1', title: 'Sync invoices' },
				} as RecentChatItem,
			];
			route.current.name = INSTANCE_AI_THREAD_VIEW;
			route.current.params = { threadId: 't1' };

			const chats = setup().nav.chats.value;

			expect(chats?.viewAll).toBeDefined();
			expect(chats?.links).toHaveLength(1);
			expect(chats?.links[0]).toMatchObject({ label: 'Sync invoices', active: true });
		});

		it('leaves out the Chats section when there are no chats', () => {
			expect(setup().nav.chats.value).toBeUndefined();
		});

		it('lists the starred items under Overview in starred order, with projects', () => {
			// The server lists the newest favorite first.
			mockedStore(useFavoritesStore).favorites = [
				favorite('wf-1', 'workflow', 'Sync orders'),
				favorite('team-a', 'project', 'alpha'),
				favorite('agent-1', 'agent', 'Support bot', 'team-a'),
			];
			route.current.name = VIEWS.WORKFLOW;
			route.current.params = { workflowId: 'wf-1' };

			const { nav } = setup();
			const favorites = nav.favorites.value;
			const projectIcon = nav.projects.value.find((project) => project.id === 'team-a')?.icon;

			expect(favorites.id).toBe('overview-favorites');
			expect(favorites.links.map(({ label, icon, active }) => ({ label, icon, active }))).toEqual([
				{ label: 'Support bot', icon: 'bot', active: false },
				// A starred project shows its own icon, as in the projects list.
				{ label: 'alpha', icon: projectIcon, active: false },
				{ label: 'Sync orders', icon: 'workflow', active: true },
			]);
			expect(favorites.links[1].to).toEqual({
				name: VIEWS.PROJECTS_WORKFLOWS,
				params: { projectId: 'team-a' },
			});
			expect(favorites.links[2].favorite).toEqual({ resourceId: 'wf-1', resourceType: 'workflow' });
		});

		it('highlights an open favorite workflow, not also the project it lives in', () => {
			mockedStore(useFavoritesStore).favorites = [favorite('wf-1', 'workflow', 'Sync orders')];
			projectsStore.currentProject = { id: 'team-a', type: 'team' } as Project;
			route.current.name = VIEWS.WORKFLOW;
			route.current.params = { workflowId: 'wf-1' };
			const { nav } = setup();

			expect(nav.favorites.value.links[0].active).toBe(true);
			expect(nav.projects.value.some((project) => project.isCurrent)).toBe(false);

			// The same workflow opened another way, not starred, still marks its project.
			mockedStore(useFavoritesStore).favorites = [];
			expect(nav.projects.value.find((project) => project.isCurrent)?.id).toBe('team-a');
		});

		it('has no favorite links when nothing is starred', () => {
			expect(setup().nav.favorites.value.links).toEqual([]);
		});

		it('gives the settings pages no rail item, because the account menu opens them', () => {
			route.current = reactive({
				name: VIEWS.USERS_SETTINGS,
				params: {},
				query: {},
				meta: { layout: 'settings' },
				matched: [{ name: VIEWS.SETTINGS }, { name: VIEWS.USERS_SETTINGS }],
			});
			const { nav } = setup();

			expect(nav.activeItemId.value).toBeNull();
			expect(nav.railItems.value.map((item) => item.id)).not.toContain('settings');
		});

		it('lists the settings pages on a settings page and marks the open one', () => {
			settingsSections.value = [
				{
					id: 'general',
					items: [
						{
							id: 'personal',
							label: 'Personal',
							icon: 'circle-user-round',
							route: { to: { path: '/settings/personal' } },
						},
						{
							id: 'users',
							label: 'Users',
							icon: 'user-round',
							preview: true,
							route: { to: { path: '/settings/users' } },
						},
						{
							id: 'module-page',
							label: 'Module page',
							icon: { type: 'emoji', value: '🧩' },
							route: { to: { path: '/settings/module-page' } },
						},
					],
				} as SettingsSectionGroup,
			];
			route.current = reactive({
				name: 'workflows',
				params: {},
				query: {},
				path: '/home/workflows',
			});
			const { nav } = setup();
			expect(nav.settingsPanel.value).toBeNull();

			route.current.name = VIEWS.USERS_SETTINGS;
			route.current.meta = { layout: 'settings' };
			route.current.path = '/settings/users/invite';
			const panel = nav.settingsPanel.value;

			expect(panel?.title).toBe('Settings');
			expect(panel?.sections[0].links.map(({ id, active }) => ({ id, active }))).toEqual([
				{ id: 'personal', active: false },
				{ id: 'users', active: true },
				{ id: 'module-page', active: false },
			]);
			// A module's emoji icon reaches the link as it is.
			expect(panel?.sections[0].links[2].icon).toEqual({ type: 'emoji', value: '🧩' });
		});
	});
});
