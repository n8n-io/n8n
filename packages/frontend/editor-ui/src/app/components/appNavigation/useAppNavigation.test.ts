import { effectScope, reactive, ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import type { Scope } from '@n8n/permissions';
import type { DynamicTabOptions } from '@n8n/frontend-module-sdk';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { PERSONAL_SELF_HEALING_VIEW } from '@n8n/frontend-constants/self-healing';
import { INBOX_VIEW } from '@n8n/frontend-module-inbox';
import { CHAT_VIEW } from '@/features/ai/chatHub/constants';
import { mockedStore } from '@/__tests__/utils';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useUIStore } from '@/app/stores/ui.store';
import type { SettingsSectionGroup } from '@/app/composables/useSettingsItems';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import type { UserFavorite } from '@/app/api/favorites';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project, ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { INSTANCE_AI_THREAD_VIEW, INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import { AGENT_BUILDER_VIEW, AGENTS_LIST_VIEW, PROJECT_AGENTS } from '@/features/agents/constants';
import { DATA_TABLE_DETAILS } from '@/features/core/dataTable/constants';
import type { RecentChatItem } from '@/features/agents/n8nChatPage/mergeRecentChats';
import {
	ASSISTANT_ITEM_ID,
	CHAT_HUB_ITEM_ID,
	INBOX_ITEM_ID,
	OVERVIEW_ITEM_ID,
	PROJECTS_ITEM_ID,
	projectItemId,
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
		settingsStore.isModuleActive = vi.fn(() => true);
		settingsStore.isAgentsEnabled = true;

		const agentsTab = (tab: DynamicTabOptions) => tab;
		mockedStore(useUIStore).moduleTabs = {
			overview: {
				agents: [
					agentsTab({
						label: 'Agents',
						value: AGENTS_LIST_VIEW,
						insertAfter: VIEWS.WORKFLOWS,
						to: { name: AGENTS_LIST_VIEW },
					}),
				],
			},
			project: {
				agents: [
					agentsTab({
						label: 'Agents',
						value: PROJECT_AGENTS,
						insertAfter: VIEWS.PROJECTS_WORKFLOWS,
						dynamicRoute: { name: PROJECT_AGENTS, includeProjectId: true },
					}),
				],
			},
			shared: {},
		};
	});

	describe('rail items', () => {
		it('lists Assistant, Overview, Inbox, then Personal', () => {
			const { nav } = setup();

			expect(nav.railItems.value.map((item) => item.id)).toEqual([
				ASSISTANT_ITEM_ID,
				OVERVIEW_ITEM_ID,
				INBOX_ITEM_ID,
				projectItemId('personal-1'),
			]);
			expect(nav.railItems.value.map((item) => item.group)).toEqual([
				'main',
				'main',
				'main',
				'project',
			]);
			// The sidebar lists the projects under their own heading, so no rail item opens them.
			expect(nav.railItemById(PROJECTS_ITEM_ID)).toBeUndefined();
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

			expect(nav.railItemById(ASSISTANT_ITEM_ID)?.label).toBe('New chat');
			expect(nav.railItemById(OVERVIEW_ITEM_ID)?.label).toBe('Home');
		});

		it('adds the pinned team projects after Personal, in the order they were pinned', () => {
			// The server lists the newest favorite first.
			mockedStore(useFavoritesStore).favorites = [
				favorite('team-b', 'project', 'Beta'),
				favorite('team-a', 'project', 'alpha'),
				favorite('gone', 'project', 'Removed project'),
			];
			const { nav } = setup();

			expect(
				nav.railItems.value.filter((item) => item.group === 'project').map((i) => i.id),
			).toEqual([projectItemId('personal-1'), projectItemId('team-a'), projectItemId('team-b')]);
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
			expect(nav.railItemById(CHAT_HUB_ITEM_ID)?.to).toEqual({ name: CHAT_VIEW });
			// The Assistant does not replace Chat Hub: each has its own check.
			assistantAvailable.value = false;
			expect(nav.railItemById(CHAT_HUB_ITEM_ID)).toBeDefined();
		});

		it('leaves out Chat Hub without its feature or its permission', () => {
			settingsStore.isChatFeatureEnabled = false;
			const { nav } = setup();
			expect(nav.railItemById(CHAT_HUB_ITEM_ID)).toBeUndefined();

			settingsStore.isChatFeatureEnabled = true;
			chatHubPermission.granted = false;
			expect(setup().nav.railItemById(CHAT_HUB_ITEM_ID)).toBeUndefined();
		});

		it('leaves out team projects without the team projects feature', () => {
			projectsStore.isTeamProjectFeatureEnabled = false;
			mockedStore(useFavoritesStore).favorites = [favorite('team-b', 'project', 'Beta')];
			const { nav } = setup();

			expect(nav.railItems.value.filter((item) => item.group === 'project')).toHaveLength(1);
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
			expect(nav.sectionsFor(nav.activeItemId.value)).toEqual([]);
		});

		it('is the Inbox on the inbox page', () => {
			route.current.name = INBOX_VIEW;
			expect(setup().nav.activeItemId.value).toBe(INBOX_ITEM_ID);
		});

		it('is the pinned project of the route', () => {
			mockedStore(useFavoritesStore).favorites = [favorite('team-b', 'project', 'Beta')];
			route.current.name = VIEWS.PROJECTS_CREDENTIALS;
			route.current.params = { projectId: 'team-b' };
			expect(setup().nav.activeItemId.value).toBe(projectItemId('team-b'));
		});

		it('is Projects for a project that is not pinned', () => {
			route.current.name = VIEWS.PROJECTS_CREDENTIALS;
			route.current.params = { projectId: 'team-b' };
			expect(setup().nav.activeItemId.value).toBe(PROJECTS_ITEM_ID);
		});

		it('is Personal for the personal project, which is always in the rail', () => {
			route.current.name = VIEWS.PROJECTS_WORKFLOWS;
			route.current.params = { projectId: 'personal-1' };
			expect(setup().nav.activeItemId.value).toBe(projectItemId('personal-1'));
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
		const user = (id: string, isPendingUser = false) =>
			({ id, isPendingUser }) as ReturnType<typeof useUsersStore>['allUsers'][number];

		it('has no "Shared with you" link, because Overview has a "Shared with me" filter', () => {
			mockedStore(useUsersStore).allUsers = [user('u1'), user('u2')];
			route.current.name = VIEWS.SHARED_CREDENTIALS;
			const { nav } = setup();

			const [pages] = nav.sectionsFor(OVERVIEW_ITEM_ID);
			expect(pages.links.map((link) => link.id)).not.toContain(VIEWS.SHARED_WITH_ME);
			// The shared pages belong to Overview.
			expect(nav.activeItemId.value).toBe(OVERVIEW_ITEM_ID);
		});
	});

	describe('projects', () => {
		it('lists Personal, then every team project by name, with their pages', () => {
			mockedStore(useFavoritesStore).favorites = [favorite('team-b', 'project', 'Beta')];
			route.current.name = VIEWS.PROJECTS_CREDENTIALS;
			route.current.params = { projectId: 'team-a' };
			const { nav } = setup();

			expect(
				nav.projects.value.map(({ id, label, isPersonal, isCurrent }) => ({
					id,
					label,
					isPersonal,
					isCurrent,
				})),
			).toEqual([
				{ id: 'personal-1', label: 'Personal', isPersonal: true, isCurrent: false },
				{ id: 'team-a', label: 'alpha', isPersonal: false, isCurrent: true },
				{ id: 'team-b', label: 'Beta', isPersonal: false, isCurrent: false },
			]);
			const current = nav.projects.value[1].links.find((link) => link.active);
			expect(current?.id).toBe(VIEWS.PROJECTS_CREDENTIALS);
			expect(nav.projects.value[2].links.some((link) => link.active)).toBe(false);
		});

		it('gives the title path the project of an unpinned project page', () => {
			route.current.name = VIEWS.PROJECTS_CREDENTIALS;
			route.current.params = { projectId: 'team-b' };
			const { nav } = setup();

			expect(nav.currentLocation.value).toEqual({
				rootTo: { name: VIEWS.PROJECTS_WORKFLOWS, params: { projectId: 'team-b' } },
				page: expect.objectContaining({ id: VIEWS.PROJECTS_CREDENTIALS }),
			});
		});

		it('gives the title path the rail item of any other page', () => {
			route.current.name = VIEWS.CREDENTIALS;
			const { nav } = setup();

			expect(nav.currentLocation.value).toEqual({
				rootTo: { name: VIEWS.HOMEPAGE },
				page: expect.objectContaining({ id: VIEWS.CREDENTIALS }),
			});
		});
	});

	describe('sections', () => {
		it('lists the overview pages with module tabs in place and marks the current one', () => {
			route.current.name = VIEWS.CREDENTIALS;
			const [section] = setup().nav.sectionsFor(OVERVIEW_ITEM_ID);

			expect(section.links.map((link) => link.id)).toEqual([
				VIEWS.WORKFLOWS,
				AGENTS_LIST_VIEW,
				VIEWS.CREDENTIALS,
				VIEWS.EXECUTIONS,
				VIEWS.HOME_VARIABLES,
			]);
			expect(section.links.filter((link) => link.active).map((link) => link.id)).toEqual([
				VIEWS.CREDENTIALS,
			]);
		});

		it('marks Workflows active on the home page', () => {
			route.current.name = VIEWS.HOMEPAGE;
			const [section] = setup().nav.sectionsFor(OVERVIEW_ITEM_ID);

			expect(section.links.find((link) => link.active)?.id).toBe(VIEWS.WORKFLOWS);
		});

		it('leaves out module tabs of inactive modules', () => {
			settingsStore.isModuleActive = vi.fn(() => false);
			const [section] = setup().nav.sectionsFor(OVERVIEW_ITEM_ID);

			expect(section.links.map((link) => link.id)).not.toContain(AGENTS_LIST_VIEW);
		});

		it('links project pages to the project and adds Settings for managers', () => {
			const { nav } = setup();
			const [managed] = nav.sectionsFor(projectItemId('team-a'));
			const [other] = nav.sectionsFor(projectItemId('team-b'));

			expect(managed.links.map((link) => link.id)).toEqual([
				VIEWS.PROJECTS_WORKFLOWS,
				PROJECT_AGENTS,
				VIEWS.PROJECTS_CREDENTIALS,
				VIEWS.PROJECTS_EXECUTIONS,
				VIEWS.PROJECTS_VARIABLES,
				VIEWS.PROJECT_SETTINGS,
			]);
			expect(managed.links[1].to).toEqual({
				name: PROJECT_AGENTS,
				params: { projectId: 'team-a' },
			});
			expect(other.links.map((link) => link.id)).not.toContain(VIEWS.PROJECT_SETTINGS);
		});

		it('opens the first settings page from the Settings link of a team project', () => {
			const [managed] = setup().nav.sectionsFor(projectItemId('team-a'));
			const settings = managed.links.find((link) => link.id === VIEWS.PROJECT_SETTINGS);

			expect(settings?.drillIn).toBe(true);
			expect(settings?.to).toEqual({
				name: VIEWS.PROJECT_SETTINGS,
				params: { projectId: 'team-a', section: 'general' },
			});
		});

		it("shows a team project's settings pages behind a back row while they are open", () => {
			route.current.name = VIEWS.PROJECT_SETTINGS;
			route.current.params = { projectId: 'team-a', section: 'members' };
			const { nav } = setup();

			const override = nav.panelOverride.value;
			expect(override?.title).toBe('alpha');
			expect(override?.back.to).toEqual({
				name: VIEWS.PROJECTS_WORKFLOWS,
				params: { projectId: 'team-a' },
			});
			const links = override?.sections.flatMap((section) => section.links) ?? [];
			expect(links.find((link) => link.active)?.id).toBe('project-settings-members');
			expect(nav.sectionsFor(projectItemId('team-a'))).toEqual(override?.sections);
			expect(nav.currentLocation.value?.page.id).toBe('project-settings-members');
		});

		it('keeps the project pages outside the settings', () => {
			route.current.name = VIEWS.PROJECTS_WORKFLOWS;
			route.current.params = { projectId: 'team-a' };

			expect(setup().nav.panelOverride.value).toBeNull();
		});

		it('marks a project page active only in its own project', () => {
			route.current.name = VIEWS.PROJECTS_FOLDERS;
			route.current.params = { projectId: 'team-a' };
			const { nav } = setup();

			expect(
				nav.sectionsFor(projectItemId('team-a'))[0].links.find((link) => link.active)?.id,
			).toBe(VIEWS.PROJECTS_WORKFLOWS);
			expect(nav.sectionsFor(projectItemId('team-b'))[0].links.some((link) => link.active)).toBe(
				false,
			);
		});

		it('gives the Personal project its pages without Settings', () => {
			const [section] = setup().nav.sectionsFor(projectItemId('personal-1'));

			expect(section.links.map((link) => link.id)).not.toContain(VIEWS.PROJECT_SETTINGS);
			expect(section.links[0].to).toEqual({
				name: VIEWS.PROJECTS_WORKFLOWS,
				params: { projectId: 'personal-1' },
			});
		});

		it('adds Project settings to the Personal project when the owner can configure self-healing', () => {
			projectsStore.myProjects = [
				...projectsStore.myProjects,
				{ ...personal, role: 'project:personalOwner', scopes: [] } as unknown as ProjectListItem,
			];
			settingsStore.moduleSettings = {
				'instance-ai': { workflowSuggestionsEnabled: true },
			} as typeof settingsStore.moduleSettings;

			const [section] = setup().nav.sectionsFor(projectItemId('personal-1'));
			const links = section.links.map((link) => link.id);

			expect(links).toContain(VIEWS.PROJECT_SETTINGS);
			expect(links).not.toContain(PERSONAL_SELF_HEALING_VIEW);
		});

		it('leaves Project settings out of the Personal project when self-healing is off', () => {
			projectsStore.myProjects = [
				...projectsStore.myProjects,
				{ ...personal, role: 'project:personalOwner', scopes: [] } as unknown as ProjectListItem,
			];

			const [section] = setup().nav.sectionsFor(projectItemId('personal-1'));

			expect(section.links.map((link) => link.id)).not.toContain(VIEWS.PROJECT_SETTINGS);
		});

		it('gives the Assistant a New chat link and the recent chats', () => {
			recentChats.value = [
				{
					kind: 'assistant',
					thread: { id: 't1', title: 'Sync invoices' },
				} as RecentChatItem,
			];
			route.current.name = INSTANCE_AI_THREAD_VIEW;
			route.current.params = { threadId: 't1' };

			const [actions, chats] = setup().nav.sectionsFor(ASSISTANT_ITEM_ID);

			expect(actions.links.map((link) => link.id)).toEqual(['new-chat']);
			expect(actions.links[0].active).toBe(false);
			expect(chats.viewAll).toBeDefined();
			expect(chats.links).toHaveLength(1);
			expect(chats.links[0]).toMatchObject({ label: 'Sync invoices', active: true });
		});

		it('leaves out the Chats section when there are no chats', () => {
			expect(setup().nav.sectionsFor(ASSISTANT_ITEM_ID)).toHaveLength(1);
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
			const [, favorites] = nav.sectionsFor(OVERVIEW_ITEM_ID);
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

			const [, favorites] = nav.sectionsFor(OVERVIEW_ITEM_ID);
			expect(favorites.links[0].active).toBe(true);
			expect(nav.projects.value.some((project) => project.isCurrent)).toBe(false);

			// The same workflow opened another way, not starred, still marks its project.
			mockedStore(useFavoritesStore).favorites = [];
			expect(nav.projects.value.find((project) => project.isCurrent)?.id).toBe('team-a');
		});

		it('keeps an empty Favorites section with a hint when nothing is starred', () => {
			const [, favorites] = setup().nav.sectionsFor(OVERVIEW_ITEM_ID);

			expect(favorites.links).toEqual([]);
			expect(favorites.emptyText).toBeTruthy();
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
			// The settings page itself shows the Preview tag, so the link does not.
			expect(panel?.sections[0].links[1].preview).toBeUndefined();
		});

		it('gives the Inbox no links, because its page lists its own items', () => {
			expect(setup().nav.sectionsFor(INBOX_ITEM_ID)).toEqual([]);
		});
	});
});
