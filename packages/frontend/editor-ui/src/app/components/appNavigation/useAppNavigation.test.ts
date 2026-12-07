import { effectScope, reactive, ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import type { Scope } from '@n8n/permissions';
import type { DynamicTabOptions } from '@n8n/frontend-module-sdk';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { PERSONAL_SELF_HEALING_VIEW } from '@n8n/frontend-constants/self-healing';
import { INBOX_VIEW } from '@n8n/frontend-module-inbox';
import { mockedStore } from '@/__tests__/utils';
import { VIEWS } from '@/app/constants';
import { useUIStore } from '@/app/stores/ui.store';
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
	FAVORITE_ITEM_PREFIX,
	INBOX_ITEM_ID,
	OVERVIEW_ITEM_ID,
	PROJECTS_ITEM_ID,
	SETTINGS_ITEM_ID,
	projectItemId,
	useAppNavigation,
} from './useAppNavigation';
import { collapsedRailVariant, isRailExpanded, projectsNavVariant } from './projectsNavVariant';

const route = vi.hoisted(() => ({
	current: { name: '', params: {}, query: {} } as {
		name: string;
		params: Record<string, string>;
		query: Record<string, string>;
		meta?: Record<string, string>;
		matched?: Array<{ name: string }>;
	},
}));

vi.mock('vue-router', async (importOriginal) => {
	const actual = await importOriginal<typeof import('vue-router')>();
	return { ...actual, useRoute: () => route.current };
});

// The projects store loads the project of the route; the tests set it by hand.
vi.mock('@/features/collaboration/projects/projects.api', () => ({
	getProject: vi.fn(async () => ({})),
}));

const assistantAvailable = ref(true);
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiAvailable: () => assistantAvailable,
}));

type SettingsSectionsMock = Array<{
	id: string;
	title?: string;
	items: Array<{
		id: string;
		label: string;
		icon?: string;
		route?: { to: { name: string } };
		creditsTag?: string;
	}>;
}>;
const settingsSections = ref<SettingsSectionsMock>([]);
const handleSettingsItemSelect = vi.fn();
vi.mock('@/app/composables/useSettingsItems', () => ({
	useSettingsItems: () => ({ settingsSections, handleSettingsItemSelect }),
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
		projectsNavVariant.value = 'panel';
		createTestingPinia();
		route.current = reactive({ name: VIEWS.WORKFLOWS, params: {}, query: {} });
		assistantAvailable.value = true;
		recentChats.value = [];
		settingsSections.value = [];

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
		it('lists Assistant, Overview, Inbox, Projects, then Personal', () => {
			const { nav } = setup();

			expect(nav.railItems.value.map((item) => item.id)).toEqual([
				ASSISTANT_ITEM_ID,
				OVERVIEW_ITEM_ID,
				INBOX_ITEM_ID,
				PROJECTS_ITEM_ID,
				projectItemId('personal-1'),
			]);
			expect(nav.railItems.value.map((item) => item.group)).toEqual([
				'main',
				'main',
				'main',
				'main',
				'project',
			]);
			// Projects has no page of its own: it opens its panel.
			expect(nav.railItemById(PROJECTS_ITEM_ID)?.to).toBeUndefined();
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

		describe('with the projects in the rail', () => {
			beforeEach(() => {
				projectsNavVariant.value = 'rail';
				// The server lists the newest favorite first.
				mockedStore(useFavoritesStore).favorites = [
					favorite('wf-1', 'workflow', 'Lead scoring'),
					favorite('team-b', 'project', 'Beta'),
				];
			});

			it('lists the favorites above the projects, in the order they were starred', () => {
				const { nav } = setup();
				const ids = (group: string) =>
					nav.railItems.value.filter((item) => item.group === group).map((item) => item.id);

				expect(ids('favorite')).toEqual([
					projectItemId('team-b'),
					`${FAVORITE_ITEM_PREFIX}favorite-workflow-wf-1`,
				]);
				// A starred project moves up, so it is listed once.
				expect(ids('project')).toEqual([projectItemId('personal-1'), projectItemId('team-a')]);
				expect(nav.favorites.value.map((entry) => entry.label)).toEqual(['Beta', 'Lead scoring']);
			});

			it('leaves the favorites out of the Overview panel', () => {
				const { nav } = setup();

				expect(nav.sectionsFor(OVERVIEW_ITEM_ID).map((section) => section.id)).toEqual([
					'overview-pages',
				]);
			});

			it('marks a starred page while it is open', () => {
				route.current.name = VIEWS.WORKFLOW;
				route.current.params = { workflowId: 'wf-1' };
				const { nav } = setup();

				expect(nav.railItemById(`${FAVORITE_ITEM_PREFIX}favorite-workflow-wf-1`)?.link).toEqual({
					active: true,
				});
			});

			describe('grouped while the rail shows no names', () => {
				beforeEach(() => {
					collapsedRailVariant.value = 'grouped';
					isRailExpanded.value = false;
				});

				afterEach(() => {
					collapsedRailVariant.value = 'icons';
					isRailExpanded.value = true;
				});

				it('folds the favorites and projects into one item under the divider', () => {
					const { nav } = setup();

					expect(nav.railItems.value.map((item) => item.id)).toEqual([
						ASSISTANT_ITEM_ID,
						OVERVIEW_ITEM_ID,
						INBOX_ITEM_ID,
						PROJECTS_ITEM_ID,
					]);
					const grouped = nav.railItemById(PROJECTS_ITEM_ID);
					expect(grouped?.group).toBe('project');
					expect(grouped?.label).toBe('Favorites and projects');
					expect(grouped?.icon).toEqual({ type: 'icon', value: 'box' });
					// It opens its panel, which still lists the favorites.
					expect(grouped?.to).toBeUndefined();
					expect(nav.favorites.value.map((entry) => entry.label)).toEqual(['Beta', 'Lead scoring']);
				});

				it.each([
					['a team project', 'team-b'],
					['the personal project', 'personal-1'],
				])('selects the grouped item on a page of %s', (_, projectId) => {
					route.current.name = VIEWS.PROJECTS_WORKFLOWS;
					route.current.params = { projectId };
					expect(setup().nav.activeItemId.value).toBe(PROJECTS_ITEM_ID);
				});

				it('lists the rail with names as before', () => {
					isRailExpanded.value = true;
					const { nav } = setup();

					expect(nav.railItemById(PROJECTS_ITEM_ID)).toBeUndefined();
					expect(nav.railItemById(projectItemId('team-a'))).toBeDefined();
				});
			});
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

		it('leaves out Projects and team projects without the team projects feature', () => {
			projectsStore.isTeamProjectFeatureEnabled = false;
			mockedStore(useFavoritesStore).favorites = [favorite('team-b', 'project', 'Beta')];
			const { nav } = setup();

			expect(nav.railItems.value.filter((item) => item.group === 'project')).toHaveLength(1);
			expect(nav.railItemById(PROJECTS_ITEM_ID)).toBeUndefined();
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

		it('links to the shared items when the instance has another user', () => {
			mockedStore(useUsersStore).allUsers = [user('u1'), user('u2')];
			route.current.name = VIEWS.SHARED_WORKFLOWS;
			const { nav } = setup();

			const [pages] = nav.sectionsFor(OVERVIEW_ITEM_ID);
			const shared = pages.links.find((link) => link.id === VIEWS.SHARED_WITH_ME);
			expect(shared).toMatchObject({ to: { name: VIEWS.SHARED_WITH_ME }, active: true });
			// The shared pages belong to Overview.
			expect(nav.activeItemId.value).toBe(OVERVIEW_ITEM_ID);
		});

		it('leaves the link out while the user is alone on the instance', () => {
			mockedStore(useUsersStore).allUsers = [user('u1'), user('u2', true)];
			const [pages] = setup().nav.sectionsFor(OVERVIEW_ITEM_ID);

			expect(pages.links.map((link) => link.id)).not.toContain(VIEWS.SHARED_WITH_ME);
		});
	});

	describe('projects', () => {
		it('lists Personal, then every team project by name, with their pages', () => {
			mockedStore(useFavoritesStore).favorites = [favorite('team-b', 'project', 'Beta')];
			route.current.name = VIEWS.PROJECTS_CREDENTIALS;
			route.current.params = { projectId: 'team-a' };
			const { nav } = setup();

			expect(
				nav.projects.value.map(({ id, label, isPersonal, isPinned, isCurrent }) => ({
					id,
					label,
					isPersonal,
					isPinned,
					isCurrent,
				})),
			).toEqual([
				{ id: 'personal-1', label: 'Personal', isPersonal: true, isPinned: true, isCurrent: false },
				{ id: 'team-a', label: 'alpha', isPersonal: false, isPinned: false, isCurrent: true },
				{ id: 'team-b', label: 'Beta', isPersonal: false, isPinned: true, isCurrent: false },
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
				pages: nav.projects.value.find((project) => project.id === 'team-b')?.links,
				project: expect.objectContaining({ id: 'team-b' }),
			});
		});

		it('gives the title path the rail item of any other page', () => {
			route.current.name = VIEWS.CREDENTIALS;
			const { nav } = setup();

			expect(nav.currentLocation.value).toEqual({
				rootTo: { name: VIEWS.HOMEPAGE },
				page: expect.objectContaining({ id: VIEWS.CREDENTIALS }),
				pages: nav.sectionsFor(OVERVIEW_ITEM_ID)[0].links,
				project: undefined,
			});
		});

		it('lets the title path switch between the pages of the project in the rail', () => {
			projectsNavVariant.value = 'rail';
			route.current.name = VIEWS.PROJECTS_CREDENTIALS;
			route.current.params = { projectId: 'team-b' };
			const { nav } = setup();

			const location = nav.currentLocation.value;
			expect(location?.project?.id).toBe('team-b');
			expect(location?.pages.map((link) => link.id)).toContain(VIEWS.PROJECTS_WORKFLOWS);
			expect(location?.pages.find((link) => link.active)?.id).toBe(VIEWS.PROJECTS_CREDENTIALS);
		});

		it('gives the Projects panel no links, because it shows its own list', () => {
			expect(setup().nav.sectionsFor(PROJECTS_ITEM_ID)).toEqual([]);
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
			]);
			expect(managed.links[1].to).toEqual({
				name: PROJECT_AGENTS,
				params: { projectId: 'team-a' },
			});
			// The settings pages open in place under one row.
			expect(managed.disclosure?.sections[0].links[0].to).toEqual({
				name: VIEWS.PROJECT_SETTINGS,
				params: { projectId: 'team-a', section: 'general' },
			});
			expect(other.links.map((link) => link.id)).not.toContain(VIEWS.PROJECT_SETTINGS);
			expect(other.disclosure).toBeUndefined();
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

		it('adds Self-healing to the Personal project when the owner can configure it', () => {
			projectsStore.personalProject = {
				...personal,
				relations: [{ id: 'user-1', role: 'project:personalOwner' }],
			} as Project;
			mockedStore(useUsersStore).currentUserId = 'user-1';
			settingsStore.moduleSettings = {
				'instance-ai': { workflowSuggestionsEnabled: true },
			} as typeof settingsStore.moduleSettings;

			const [section] = setup().nav.sectionsFor(projectItemId('personal-1'));

			expect(section.links.at(-1)).toMatchObject({
				id: PERSONAL_SELF_HEALING_VIEW,
				to: { name: PERSONAL_SELF_HEALING_VIEW, params: { projectId: 'personal-1' } },
				// The page title shows the Preview tag, so the link does not
				pagePreview: true,
			});
			expect(section.links.at(-1)?.preview).toBeUndefined();
			const [teamSection] = setup().nav.sectionsFor(projectItemId('team-a'));
			expect(teamSection.links.map((link) => link.id)).not.toContain(PERSONAL_SELF_HEALING_VIEW);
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

		it('lists the starred items under Overview in starred order, without projects', () => {
			mockedStore(useFavoritesStore).favorites = [
				favorite('agent-1', 'agent', 'Support bot', 'team-a'),
				favorite('team-a', 'project', 'alpha'),
				favorite('wf-1', 'workflow', 'Sync orders'),
			];
			route.current.name = VIEWS.WORKFLOW;
			route.current.params = { workflowId: 'wf-1' };

			const [, favorites] = setup().nav.sectionsFor(OVERVIEW_ITEM_ID);

			expect(favorites.id).toBe('overview-favorites');
			expect(favorites.links.map(({ label, icon, active }) => ({ label, icon, active }))).toEqual([
				{ label: 'Support bot', icon: 'bot', active: false },
				{ label: 'Sync orders', icon: 'workflow', active: true },
			]);
			expect(favorites.links[1].favorite).toEqual({ resourceId: 'wf-1', resourceType: 'workflow' });
		});

		it('keeps an empty Favorites section with a hint when nothing is starred', () => {
			const [, favorites] = setup().nav.sectionsFor(OVERVIEW_ITEM_ID);

			expect(favorites.links).toEqual([]);
			expect(favorites.emptyText).toBeTruthy();
		});

		it('lists the settings pages under their headings, and marks the current one', () => {
			settingsSections.value = [
				{
					id: 'people',
					title: 'People',
					items: [
						{
							id: 'users',
							label: 'Users',
							icon: 'user-round',
							route: { to: { name: VIEWS.USERS_SETTINGS } },
						},
						// A row without a route opens a flow, such as the credits top-up.
						{ id: 'credits', label: 'Credits', icon: 'circles', creditsTag: '$5.00 left' },
					],
				},
			];
			route.current = reactive({
				name: VIEWS.USERS_SETTINGS,
				params: {},
				query: {},
				meta: { layout: 'settings' },
				matched: [{ name: VIEWS.SETTINGS }, { name: VIEWS.USERS_SETTINGS }],
			});
			const { nav } = setup();

			expect(nav.activeItemId.value).toBe(SETTINGS_ITEM_ID);
			expect(nav.railItems.value.at(-1)).toMatchObject({ id: SETTINGS_ITEM_ID, group: 'footer' });
			expect(nav.sectionsFor(SETTINGS_ITEM_ID)).toEqual([
				{
					id: 'settings-people',
					title: 'People',
					links: [
						expect.objectContaining({
							id: 'users',
							to: { name: VIEWS.USERS_SETTINGS },
							active: true,
						}),
						expect.objectContaining({
							id: 'credits',
							to: undefined,
							active: false,
							badge: '$5.00 left',
						}),
					],
				},
			]);

			nav.sectionsFor(SETTINGS_ITEM_ID)[0].links[1].action?.();
			expect(handleSettingsItemSelect).toHaveBeenCalledWith('credits');
		});

		it('gives the Inbox no links, because its panel shows the Inbox list', () => {
			expect(setup().nav.sectionsFor(INBOX_ITEM_ID)).toEqual([]);
		});
	});
});
