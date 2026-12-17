import { computed } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import type { IconName, IconOrEmoji, IMenuItem, TabOptions } from '@n8n/design-system';
import { isIconOrEmoji } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { INBOX_VIEW, isInboxRoute } from '@n8n/frontend-module-inbox';
import { VIEWS } from '@n8n/frontend-constants/views';
import { CHAT_VIEW } from '@/features/ai/chatHub/constants';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { useUIStore } from '@/app/stores/ui.store';
import { useSettingsItems } from '@/app/composables/useSettingsItems';
import { processDynamicTabs } from '@/app/utils/modules/tabUtils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import type { FavoriteResourceType } from '@/app/api/favorites';
import {
	useFavoriteNavItems,
	type FavoriteGroupItem,
} from '@/features/collaboration/projects/composables/useFavoriteNavItems';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { hasProjectSettings } from '@/features/collaboration/projects/projects.utils';
import type { Scope } from '@n8n/permissions';
import { DEFAULT_PROJECT_ICON } from '@/features/collaboration/projects/projects.constants';
import {
	useProjectSettingsPages,
	type ProjectSettingsPage,
} from '@/features/collaboration/projects/composables/useProjectSettingsPages';
import {
	INSTANCE_AI_THREADS_VIEW,
	INSTANCE_AI_THREAD_VIEW,
	INSTANCE_AI_VIEW,
} from '@/features/ai/instanceAi/constants';
import { useInstanceAiAvailable } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import {
	AGENT_BUILDER_VIEW,
	AGENT_N8N_CHAT_VIEW,
	AGENT_PREVIEW_VIEW,
	AGENT_SESSION_DETAIL_VIEW,
	AGENT_SESSIONS_LIST_VIEW,
	AGENT_VIEW,
	AGENTS_LIST_VIEW,
	ASSISTANT_THREAD_PARAM,
	PROJECT_AGENTS,
} from '@/features/agents/constants';
import {
	DATA_TABLE_DETAILS,
	DATA_TABLE_VIEW,
	PROJECT_DATA_TABLES,
} from '@/features/core/dataTable/constants';
import { useRecentChats } from '@/features/agents/n8nChatPage/useRecentChats';
import {
	chatItemRoute,
	chatItemTitle,
	type RecentChatItem,
} from '@/features/agents/n8nChatPage/mergeRecentChats';

export type AppNavRailItem = {
	id: string;
	label: string;
	icon: IconOrEmoji;
	/** Where the item goes */
	to: RouteLocationRaw;
	/** `main` items sit above the divider and `project` items below it. */
	group: 'main' | 'project';
	testId: string;
};

export type AppNavLink = {
	id: string;
	label: string;
	/** Left out on recent chats, which show their titles alone. Settings links from modules can
	 * carry an emoji or a colored icon. */
	icon?: IMenuItem['icon'];
	/** Where the link goes */
	to?: RouteLocationRaw;
	active: boolean;
	/** Shows a Preview tag after the label */
	preview?: boolean;
	/** Marks a project page as a preview. Its page title shows the tag, so the link does not. */
	pagePreview?: boolean;
	/** Set on recent chats, so a click can report which kind of chat opened. */
	chat?: RecentChatItem;
	/** Set on favorites, so the panel can offer to unstar them. */
	favorite?: { resourceId: string; resourceType: FavoriteResourceType };
	/** The link opens a set of pages that slides over the panel, so it shows a chevron. */
	drillIn?: boolean;
	/** Shows a credit balance after the label, such as on the Gateway credits settings link */
	creditsTag?: string;
	/** Badge color of `creditsTag`, such as a warning when the balance is low */
	creditsTagVariant?: IMenuItem['creditsTagVariant'];
};

export type AppNavSection = {
	id: string;
	title?: string;
	viewAll?: { label: string; to: RouteLocationRaw };
	links: AppNavLink[];
	/** Shown in place of the links while the section has none. */
	emptyText?: string;
};

/**
 * The settings pages, which the panel always shows while one is open. No rail item owns them:
 * the account menu opens them.
 */
export type AppNavSettingsPanel = {
	title: string;
	sections: AppNavSection[];
};

/**
 * While a team project's settings are open, the panel that shows the project shows the
 * settings pages instead, behind a row that leads back to the project.
 */
export type AppNavPanelOverride = {
	projectId: string;
	back: { label: string; to: RouteLocationRaw };
	title: string;
	sections: AppNavSection[];
};

type NavProject = { id: string; type?: string; scopes?: Scope[] };

/** A project in the Projects panel, with its pages */
export type AppNavProject = {
	id: string;
	label: string;
	icon: IconOrEmoji;
	isPersonal: boolean;
	/** The current page belongs to the project. */
	isCurrent: boolean;
	/** The workflows of the project, the page that opens the project */
	to: RouteLocationRaw;
	links: AppNavLink[];
};

export const ASSISTANT_ITEM_ID = 'assistant';
export const OVERVIEW_ITEM_ID = 'overview';
export const INBOX_ITEM_ID = 'inbox';
export const CHAT_HUB_ITEM_ID = 'chat-hub';
/**
 * The active item of a team project that has no rail item of its own. The rail has no item for
 * it: the sidebar lists the project under the projects heading.
 */
export const PROJECTS_ITEM_ID = 'projects';
export const PROJECT_ITEM_PREFIX = 'project:';

const ASSISTANT_ROUTES = new Set<string>([
	INSTANCE_AI_VIEW,
	INSTANCE_AI_THREAD_VIEW,
	INSTANCE_AI_THREADS_VIEW,
	AGENT_N8N_CHAT_VIEW,
]);

/**
 * Pages that stand on their own, such as Insights. They have no pages to list, so no rail item
 * is active and no panel shows on them.
 */
const STANDALONE_ROUTES = new Set<string>([VIEWS.INSIGHTS]);

/**
 * Pages that open one workflow, Agent or data table in full view. Like a standalone page, no
 * rail item is active and no panel docks on them. Every page of the workflow layout is one.
 */
const FULL_VIEW_ROUTES = new Set<string>([
	VIEWS.WORKFLOW,
	VIEWS.NEW_WORKFLOW,
	VIEWS.WORKFLOW_HISTORY,
	AGENT_VIEW,
	AGENT_BUILDER_VIEW,
	AGENT_PREVIEW_VIEW,
	AGENT_SESSIONS_LIST_VIEW,
	AGENT_SESSION_DETAIL_VIEW,
	DATA_TABLE_DETAILS,
]);

/** The pages of the items that other users shared with the user */
const SHARED_ROUTES = new Set<string>([
	VIEWS.SHARED_WITH_ME,
	VIEWS.SHARED_WORKFLOWS,
	VIEWS.SHARED_CREDENTIALS,
]);

/** List pages without a project id belong to Overview, even if a project is still loaded. */
const OVERVIEW_ROUTES = new Set<string>([
	VIEWS.HOMEPAGE,
	...SHARED_ROUTES,
	VIEWS.WORKFLOWS,
	VIEWS.FOLDERS,
	VIEWS.CREDENTIALS,
	VIEWS.EXECUTIONS,
	VIEWS.HOME_VARIABLES,
	AGENTS_LIST_VIEW,
	ASSISTANT_THREAD_PARAM,
	DATA_TABLE_VIEW,
]);

/** Routes that show the same page as a tab, so the tab's link stays active on them. */
const ROUTE_ALIASES: Record<string, string> = {
	[VIEWS.HOMEPAGE]: VIEWS.WORKFLOWS,
	[VIEWS.FOLDERS]: VIEWS.WORKFLOWS,
	[VIEWS.PROJECTS_FOLDERS]: VIEWS.PROJECTS_WORKFLOWS,
};

const PAGE_ICONS: Record<string, IconName> = {
	[VIEWS.WORKFLOWS]: 'workflow',
	[VIEWS.PROJECTS_WORKFLOWS]: 'workflow',
	[VIEWS.CREDENTIALS]: 'key-round',
	[VIEWS.PROJECTS_CREDENTIALS]: 'key-round',
	[VIEWS.EXECUTIONS]: 'history',
	[VIEWS.PROJECTS_EXECUTIONS]: 'history',
	[VIEWS.HOME_VARIABLES]: 'variable',
	[VIEWS.PROJECTS_VARIABLES]: 'variable',
	[VIEWS.PROJECT_SETTINGS]: 'settings',
	[AGENTS_LIST_VIEW]: 'bot',
	[PROJECT_AGENTS]: 'bot',
	[DATA_TABLE_VIEW]: 'table',
	[PROJECT_DATA_TABLES]: 'table',
};
const DEFAULT_PAGE_ICON: IconName = 'layers';

const FAVORITE_ICONS: Partial<Record<FavoriteResourceType, IconName>> = {
	workflow: 'workflow',
	agent: 'bot',
	dataTable: 'table',
	folder: 'folder',
};

export const projectItemId = (projectId: string) => `${PROJECT_ITEM_PREFIX}${projectId}`;

/**
 * The two-level navigation: the rail items, the rail item that owns the current route,
 * and the sections of the panel for any rail item.
 */
export function useAppNavigation() {
	const i18n = useI18n();
	const route = useRoute();
	const router = useRouter();
	const uiStore = useUIStore();
	const settingsStore = useSettingsStore();
	const { settingsSections, handleSettingsItemSelect } = useSettingsItems();
	const projectsStore = useProjectsStore();
	const isAssistantAvailable = useInstanceAiAvailable();
	const { recentChats } = useRecentChats();
	const { pagesFor: settingsPagesFor, groupsFor: settingsGroupsFor } = useProjectSettingsPages();

	const isInboxVisible = computed(() => settingsStore.settings.inbox?.enabled === true);
	// Chat Hub has its own license and permission, separate from the Assistant.
	const isChatHubAvailable = computed(
		() =>
			settingsStore.isChatFeatureEnabled &&
			hasPermission(['rbac'], { rbac: { scope: 'chatHub:message' } }),
	);

	const favoritesStore = useFavoritesStore();
	const favoriteNavItems = useFavoriteNavItems();

	const teamProjects = computed(() => {
		if (!projectsStore.isTeamProjectFeatureEnabled) return [];
		return projectsStore.myProjects
			.filter((project) => project.type === ProjectTypes.Team)
			.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
	});

	/**
	 * Without team projects and without folders, Home shows the same items as Personal, so the
	 * sidebar lists no projects. Folders live only in projects, so with folders Personal stays.
	 * The same rule as the sidebar on master: the license decides, not the number of projects.
	 */
	const isSolo = computed(
		() => !projectsStore.isTeamProjectFeatureEnabled && !settingsStore.isFoldersFeatureEnabled,
	);

	// A starred project is pinned to the rail, in the order the user pinned it, so a new pin
	// goes to the end. The server lists the newest favorite first.
	const pinnedProjects = computed(() => {
		const byId = new Map(teamProjects.value.map((project) => [project.id, project]));
		return [...favoritesStore.projectFavoriteIds].reverse().flatMap((id) => {
			const project = byId.get(id);
			return project ? [project] : [];
		});
	});

	const projectIcon = (icon: unknown): IconOrEmoji =>
		isIconOrEmoji(icon) ? icon : DEFAULT_PROJECT_ICON;

	const projectRoute = (projectId: string): RouteLocationRaw => ({
		name: VIEWS.PROJECTS_WORKFLOWS,
		params: { projectId },
	});

	const railItems = computed<AppNavRailItem[]>(() => {
		const items: AppNavRailItem[] = [];
		if (isAssistantAvailable.value) {
			items.push({
				id: ASSISTANT_ITEM_ID,
				label: i18n.baseText('appNavigation.chat'),
				icon: { type: 'icon', value: 'message-circle-plus' },
				to: { name: INSTANCE_AI_VIEW },
				group: 'main',
				testId: 'app-nav-assistant',
			});
		}
		items.push({
			id: OVERVIEW_ITEM_ID,
			label: i18n.baseText('projects.menu.overview'),
			icon: { type: 'icon', value: 'house' },
			to: { name: VIEWS.HOMEPAGE },
			group: 'main',
			testId: 'app-nav-overview',
		});
		if (isInboxVisible.value) {
			items.push({
				id: INBOX_ITEM_ID,
				label: i18n.baseText('inbox.title'),
				icon: { type: 'icon', value: 'inbox' },
				to: { name: INBOX_VIEW },
				group: 'main',
				testId: 'app-nav-inbox',
			});
		}
		// Chat Hub pages use their own layout and sidebar, so the item only links to them.
		if (isChatHubAvailable.value) {
			items.push({
				id: CHAT_HUB_ITEM_ID,
				label: i18n.baseText('projects.menu.chat'),
				icon: { type: 'icon', value: 'message-circle' },
				to: { name: CHAT_VIEW },
				group: 'main',
				testId: 'app-nav-chat-hub',
			});
		}
		const personalId = projectsStore.personalProject?.id;
		if (personalId) {
			items.push({
				id: projectItemId(personalId),
				label: i18n.baseText('projects.menu.personal'),
				icon: { type: 'icon', value: 'user' },
				to: projectRoute(personalId),
				group: 'project',
				testId: 'app-nav-personal',
			});
		}
		for (const project of pinnedProjects.value) {
			items.push({
				id: projectItemId(project.id),
				label: project.name ?? '',
				icon: projectIcon(project.icon),
				to: projectRoute(project.id),
				group: 'project',
				testId: 'app-nav-project',
			});
		}
		return items;
	});

	const routeName = computed(() => (typeof route.name === 'string' ? route.name : ''));
	const routeProjectId = computed(() =>
		typeof route.params?.projectId === 'string' ? route.params.projectId : undefined,
	);

	/** A workflow, Agent or data table open in full view */
	const isFullViewPage = computed(
		() => route.meta?.layout === 'workflow' || FULL_VIEW_ROUTES.has(routeName.value),
	);

	/** `null` on a standalone, settings or full-view page, which no rail item owns */
	const activeItemId = computed<string | null>(() => {
		const name = routeName.value;
		if (STANDALONE_ROUTES.has(name) || isFullViewPage.value) return null;
		// The account menu opens the settings, so no rail item owns them.
		if (route.meta?.layout === 'settings') return null;
		if (ASSISTANT_ROUTES.has(name)) return ASSISTANT_ITEM_ID;
		if (isInboxRoute(route)) return INBOX_ITEM_ID;

		// Another page outside the lists belongs to the project it lives in.
		const projectId =
			routeProjectId.value ??
			(OVERVIEW_ROUTES.has(name) ? undefined : projectsStore.currentProject?.id);
		if (projectId) {
			const id = projectItemId(projectId);
			if (railItems.value.some((item) => item.id === id)) return id;
			// A team project without a rail item of its own shows only in the projects list.
			if (teamProjects.value.some((project) => project.id === projectId)) {
				return PROJECTS_ITEM_ID;
			}
		}
		return OVERVIEW_ITEM_ID;
	});

	const isLinkActive = (value: string, projectId?: string) =>
		(ROUTE_ALIASES[routeName.value] ?? routeName.value) === value &&
		routeProjectId.value === projectId;

	/** The tabs of the project header, as panel links. */
	function pageLinks(pageType: 'overview' | 'project', project?: NavProject) {
		const projectId = project?.id;
		// Module tabs and the self-healing page mark a preview page with `hasPreviewBadge`.
		const pages: Array<TabOptions<string> & { hasPreviewBadge?: boolean }> = projectId
			? [
					{
						value: VIEWS.PROJECTS_WORKFLOWS,
						label: i18n.baseText('mainSidebar.workflows'),
						to: { name: VIEWS.PROJECTS_WORKFLOWS, params: { projectId } },
					},
					{
						value: VIEWS.PROJECTS_CREDENTIALS,
						label: i18n.baseText('mainSidebar.credentials'),
						to: { name: VIEWS.PROJECTS_CREDENTIALS, params: { projectId } },
					},
					{
						value: VIEWS.PROJECTS_EXECUTIONS,
						label: i18n.baseText('mainSidebar.executions'),
						to: { name: VIEWS.PROJECTS_EXECUTIONS, params: { projectId } },
					},
					{
						value: VIEWS.PROJECTS_VARIABLES,
						label: i18n.baseText('mainSidebar.variables'),
						to: { name: VIEWS.PROJECTS_VARIABLES, params: { projectId } },
					},
				]
			: [
					{
						value: VIEWS.WORKFLOWS,
						label: i18n.baseText('mainSidebar.workflows'),
						to: { name: VIEWS.WORKFLOWS },
					},
					{
						value: VIEWS.CREDENTIALS,
						label: i18n.baseText('mainSidebar.credentials'),
						to: { name: VIEWS.CREDENTIALS },
					},
					{
						value: VIEWS.EXECUTIONS,
						label: i18n.baseText('mainSidebar.executions'),
						to: { name: VIEWS.EXECUTIONS },
					},
					{
						value: VIEWS.HOME_VARIABLES,
						label: i18n.baseText('mainSidebar.variables'),
						to: { name: VIEWS.HOME_VARIABLES },
					},
				];

		// Same rules as the module tabs in the project header.
		const moduleTabs = uiStore.moduleTabs[pageType];
		const activeModuleTabs = Object.keys(moduleTabs)
			.filter(
				(module) =>
					settingsStore.isModuleActive(module) &&
					(module !== 'agents' || settingsStore.isAgentsEnabled),
			)
			.flatMap((module) => moduleTabs[module]);
		for (const processed of processDynamicTabs(activeModuleTabs, projectId)) {
			const { insertAfter, ...tab } = processed;
			const anchorIndex = insertAfter ? pages.findIndex((page) => page.value === insertAfter) : -1;
			if (anchorIndex !== -1) pages.splice(anchorIndex + 1, 0, tab);
			else pages.push(tab);
		}

		// Variables is the last page, after the module pages. Same order as the project tabs.
		const variablesIndex = pages.findIndex(
			(page) => page.value === VIEWS.PROJECTS_VARIABLES || page.value === VIEWS.HOME_VARIABLES,
		);
		if (variablesIndex !== -1) pages.push(...pages.splice(variablesIndex, 1));

		// The personal project has a settings page too, with only the self-healing section.
		const settingsProject = projectId
			? projectsStore.myProjects.find((entry) => entry.id === projectId)
			: undefined;
		if (projectId && hasProjectSettings(settingsProject)) {
			pages.push({
				value: VIEWS.PROJECT_SETTINGS,
				label: i18n.baseText('projects.settings'),
				to: { name: VIEWS.PROJECT_SETTINGS, params: { projectId } },
			});
		}

		const links = pages.flatMap<AppNavLink>((page) =>
			page.to && page.label
				? [
						{
							id: page.value,
							label: page.label,
							icon: PAGE_ICONS[page.value] ?? DEFAULT_PAGE_ICON,
							to: page.to,
							active: isLinkActive(page.value, projectId),
							pagePreview: page.hasPreviewBadge,
						},
					]
				: [],
		);

		// "Project settings" opens the first settings page, which slides over the project's pages.
		const settingsLink = links.find((link) => link.id === VIEWS.PROJECT_SETTINGS);
		const firstSettingsPage =
			settingsProject && settingsLink ? settingsPagesFor(settingsProject)[0] : undefined;
		if (settingsLink && firstSettingsPage) {
			settingsLink.to = firstSettingsPage.to;
			settingsLink.drillIn = true;
		}
		return links;
	}

	/** The settings pages of a project, as panel links */
	function settingsPageLinks(
		pages: ProjectSettingsPage[],
		openPageId: string | undefined,
	): AppNavLink[] {
		return pages.map((page) => ({
			id: `project-settings-${page.id}`,
			label: page.label,
			icon: page.icon,
			to: page.to,
			active: page.id === openPageId,
		}));
	}

	const panelOverride = computed<AppNavPanelOverride | null>(() => {
		const projectId = routeProjectId.value;
		if (routeName.value !== VIEWS.PROJECT_SETTINGS || !projectId) return null;
		const project = projectsStore.myProjects.find((entry) => entry.id === projectId);
		if (!project || !hasProjectSettings(project)) return null;
		const allPages = settingsPagesFor(project);
		if (allPages.length === 0) return null;
		const openPageId =
			allPages.find((page) => page.id === route.params.section)?.id ?? allPages[0].id;
		return {
			projectId,
			back: { label: i18n.baseText('appNavigation.back.project'), to: projectRoute(projectId) },
			title:
				project.type === ProjectTypes.Personal
					? i18n.baseText('projects.menu.personal')
					: (project.name ?? ''),
			sections: settingsGroupsFor(project).map((group) => ({
				id: `project-settings-${group.id}`,
				title: group.title,
				links: settingsPageLinks(group.pages, openPageId),
			})),
		};
	});

	const isSettingsPage = computed(() => route.meta?.layout === 'settings');

	/** A settings link is current on its page and on the pages under it. */
	function isSettingsLinkActive(to: RouteLocationRaw | undefined): boolean {
		if (!to) return false;
		const { path } = router.resolve(to);
		return route.path === path || route.path.startsWith(`${path}/`);
	}

	const settingsPanel = computed<AppNavSettingsPanel | null>(() => {
		if (!isSettingsPage.value) return null;
		return {
			title: i18n.baseText('settings'),
			sections: settingsSections.value.map((section) => ({
				id: `settings-${section.id}`,
				title: section.title,
				links: section.items.map((item) => ({
					id: item.id,
					label: item.label,
					icon: item.icon,
					to: item.route?.to,
					active: isSettingsLinkActive(item.route?.to),
					creditsTag: item.creditsTag,
					creditsTagVariant: item.creditsTagVariant,
				})),
			})),
		};
	});

	const openThreadId = computed(() => {
		if (routeName.value === INSTANCE_AI_THREAD_VIEW) return route.params.threadId;
		if (routeName.value === AGENT_N8N_CHAT_VIEW) return route.params.agentThreadId;
		// A thread that builds an agent opens in the agent builder, with the thread in the query.
		const assistantThread = route.query[ASSISTANT_THREAD_PARAM];
		if (typeof assistantThread === 'string') return assistantThread;
		return undefined;
	});

	function assistantSections(): AppNavSection[] {
		const sections: AppNavSection[] = [
			{
				id: 'assistant-actions',
				links: [
					{
						id: 'new-chat',
						label: i18n.baseText('instanceAi.thread.new'),
						icon: 'message-circle-plus',
						to: { name: INSTANCE_AI_VIEW },
						active: routeName.value === INSTANCE_AI_VIEW,
					},
				],
			},
		];
		if (recentChats.value.length > 0) {
			sections.push({
				id: 'assistant-chats',
				title: i18n.baseText('instanceAi.threads.chats'),
				viewAll: {
					label: i18n.baseText('instanceAi.threads.viewAll'),
					to: { name: INSTANCE_AI_THREADS_VIEW },
				},
				links: recentChats.value.map((chat) => ({
					id: `chat-${chat.kind}-${chat.thread.id}`,
					label: chatItemTitle(chat, i18n),
					to: chatItemRoute(chat),
					active: openThreadId.value === chat.thread.id,
					chat,
				})),
			});
		}
		return sections;
	}

	function findProject(projectId: string): NavProject | undefined {
		if (projectsStore.personalProject?.id === projectId) return projectsStore.personalProject;
		return projectsStore.myProjects.find((project) => project.id === projectId);
	}

	/** The panel sections of one rail item. */
	/** The open page is the favorite: same route, and the same ids in its params and query */
	function isFavoriteActive(to: RouteLocationRaw) {
		if (typeof to === 'string' || !('name' in to) || to.name !== routeName.value) return false;
		const params = 'params' in to && to.params ? to.params : {};
		const query = 'query' in to && to.query ? to.query : {};
		return (
			Object.entries(params).every(([key, value]) => route.params[key] === value) &&
			Object.entries(query).every(([key, value]) => route.query[key] === value)
		);
	}

	/**
	 * The starred projects, workflows, agents, data tables and folders, in the order the user
	 * starred them. A project shows its own icon, as in the projects list.
	 */
	function favoritesSection(): AppNavSection {
		const entries = new Map<string, FavoriteGroupItem>(
			[
				...favoriteNavItems.favoriteProjectItems.value,
				...favoriteNavItems.favoriteWorkflowItems.value,
				...favoriteNavItems.favoriteAgentItems.value,
				...favoriteNavItems.favoriteDataTableItems.value,
				...favoriteNavItems.favoriteFolderItems.value,
			].map((entry) => [`${entry.resourceType}:${entry.resourceId}`, entry]),
		);
		// The server lists the newest favorite first.
		const links = [...favoritesStore.favorites].reverse().flatMap<AppNavLink>((favorite) => {
			const entry = entries.get(`${favorite.resourceType}:${favorite.resourceId}`);
			const to = entry?.menuItem.route?.to;
			if (!entry || !to) return [];
			return [
				{
					id: entry.menuItem.id,
					label: entry.menuItem.label,
					icon:
						entry.resourceType === 'project'
							? projectIcon(
									projectsStore.myProjects.find((project) => project.id === entry.resourceId)?.icon,
								)
							: (FAVORITE_ICONS[entry.resourceType] ?? DEFAULT_PAGE_ICON),
					to,
					active: isFavoriteActive(to),
					favorite: { resourceId: entry.resourceId, resourceType: entry.resourceType },
				},
			];
		});
		return {
			id: 'overview-favorites',
			title: i18n.baseText('favorites.menu.title'),
			links,
			emptyText: i18n.baseText('appNavigation.favorites.empty'),
		};
	}

	function sectionsFor(itemId: string | null | undefined): AppNavSection[] {
		if (!itemId) return [];
		if (itemId === ASSISTANT_ITEM_ID) return assistantSections();
		if (itemId === OVERVIEW_ITEM_ID) {
			const pages = pageLinks('overview');
			// "Shared with you" is the "Shared with me" filter on Overview, so it has no link here.
			return [{ id: 'overview-pages', links: pages }, favoritesSection()];
		}
		if (itemId.startsWith(PROJECT_ITEM_PREFIX)) {
			const project = findProject(itemId.slice(PROJECT_ITEM_PREFIX.length));
			if (!project) return [];
			if (panelOverride.value?.projectId === project.id) return panelOverride.value.sections;
			return [{ id: `${itemId}-pages`, links: pageLinks('project', project) }];
		}
		return [];
	}

	const railItemById = (itemId: string | null | undefined) =>
		railItems.value.find((item) => item.id === itemId);

	const currentProjectId = computed(() => {
		if (routeProjectId.value) return routeProjectId.value;
		return OVERVIEW_ROUTES.has(routeName.value) ? undefined : projectsStore.currentProject?.id;
	});

	/** An open favorite is the one highlighted row, so its project row is not highlighted too. */
	const isFavoriteOpen = computed(() => favoritesSection().links.some((link) => link.active));
	const highlightedProjectId = computed(() =>
		isFavoriteOpen.value ? undefined : currentProjectId.value,
	);

	/** Every project of the user, Personal first, each with its pages */
	const projects = computed<AppNavProject[]>(() => {
		const entries: AppNavProject[] = [];
		const personal = projectsStore.personalProject;
		if (personal) {
			entries.push({
				id: personal.id,
				label: i18n.baseText('projects.menu.personal'),
				icon: { type: 'icon', value: 'user' },
				isPersonal: true,
				isCurrent: highlightedProjectId.value === personal.id,
				to: projectRoute(personal.id),
				links: pageLinks('project', personal),
			});
		}
		for (const project of teamProjects.value) {
			entries.push({
				id: project.id,
				label: project.name ?? '',
				icon: projectIcon(project.icon),
				isPersonal: false,
				isCurrent: highlightedProjectId.value === project.id,
				to: projectRoute(project.id),
				links: pageLinks('project', project),
			});
		}
		return entries;
	});

	/**
	 * The open page and the page its title path starts from: the rail item, or the project
	 * for a project without a rail item of its own.
	 */
	const currentLocation = computed<{ rootTo: RouteLocationRaw; page: AppNavLink } | undefined>(
		() => {
			// The settings pages replace the project's pages in either panel.
			const override = panelOverride.value;
			if (override) {
				const page = override.sections
					.flatMap((section) => section.links)
					.find((link) => link.active);
				return page ? { rootTo: projectRoute(override.projectId), page } : undefined;
			}
			const itemId = activeItemId.value;
			if (itemId === PROJECTS_ITEM_ID) {
				const project = projects.value.find((entry) => entry.isCurrent);
				const page = project?.links.find((link) => link.active);
				return project && page ? { rootTo: projectRoute(project.id), page } : undefined;
			}
			const rootTo = railItemById(itemId)?.to;
			const page = sectionsFor(itemId)
				.flatMap((section) => section.links)
				.find((link) => link.active);
			return rootTo && page ? { rootTo, page } : undefined;
		},
	);

	return {
		railItems,
		activeItemId,
		isSolo,
		isFullViewPage,
		sectionsFor,
		railItemById,
		projects,
		currentLocation,
		panelOverride,
		settingsPanel,
		selectSettingsLink: handleSettingsItemSelect,
	};
}
