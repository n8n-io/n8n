import { computed } from 'vue';
import { useRoute, type RouteLocationRaw } from 'vue-router';
import type { IconName, IconOrEmoji, TabOptions } from '@n8n/design-system';
import { isIconOrEmoji } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { INBOX_VIEW, isInboxRoute } from '@n8n/frontend-module-inbox';
import { VIEWS } from '@/app/constants';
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
import {
	canConfigureSelfHealing,
	selfHealingLocation,
} from '@/features/collaboration/projects/projects.utils';
import { PERSONAL_SELF_HEALING_VIEW } from '@n8n/frontend-constants/self-healing';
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
	/** Where the item goes. An item without a route opens its panel instead. */
	to?: RouteLocationRaw;
	/**
	 * `main` items sit above the divider, `project` items below it, and `footer` items at the
	 * bottom of the rail, above the account menu.
	 */
	group: 'main' | 'project' | 'footer';
	testId: string;
};

export type AppNavLink = {
	id: string;
	label: string;
	icon: IconName | (string & {});
	/** Where the link goes. A link without a route runs `action` instead. */
	to?: RouteLocationRaw;
	/** Runs on click, for a row that opens a flow instead of a page. */
	action?: () => void;
	active: boolean;
	/** Shows a Preview tag after the label */
	preview?: boolean;
	/** Marks a project page as a preview. Its page title shows the tag, so the link does not. */
	pagePreview?: boolean;
	/** A short status after the label, such as the Gateway credits balance. */
	badge?: string;
	/** Set on recent chats, so the panel can show the chat's own icon. */
	chat?: RecentChatItem;
	/** Set on favorites, so the panel can offer to unstar them. */
	favorite?: { resourceId: string; resourceType: FavoriteResourceType };
	/** The link opens a set of pages that slides over the panel, so it shows a chevron. */
	drillIn?: boolean;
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
	/** The project has an item of its own in the rail. */
	isPinned: boolean;
	/** The current page belongs to the project. */
	isCurrent: boolean;
	/** The workflows of the project, the page that opens the project */
	to: RouteLocationRaw;
	links: AppNavLink[];
};

export const ASSISTANT_ITEM_ID = 'assistant';
export const OVERVIEW_ITEM_ID = 'overview';
export const INBOX_ITEM_ID = 'inbox';
export const SETTINGS_ITEM_ID = 'settings';
export const PROJECTS_ITEM_ID = 'projects';
export const PROJECT_ITEM_PREFIX = 'project:';

type SettingsItemIcon = ReturnType<
	typeof useSettingsItems
>['settingsItems']['value'][number]['icon'];

/** The panel shows icons only, so an emoji or a missing icon falls back to the settings icon. */
function settingsIcon(icon: SettingsItemIcon): string {
	if (typeof icon === 'string') return icon;
	return icon?.type === 'icon' ? icon.value : 'settings';
}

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
	[PERSONAL_SELF_HEALING_VIEW]: 'wrench',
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
	const uiStore = useUIStore();
	const settingsStore = useSettingsStore();
	const { settingsSections, handleSettingsItemSelect } = useSettingsItems();
	const projectsStore = useProjectsStore();
	const isAssistantAvailable = useInstanceAiAvailable();
	const { recentChats } = useRecentChats();
	const { pagesFor: settingsPagesFor, groupsFor: settingsGroupsFor } = useProjectSettingsPages();

	const isInboxVisible = computed(() => settingsStore.settings.inbox?.enabled === true);

	// As in the old sidebar: something can be shared only with another user, in a project or folder.
	const usersStore = useUsersStore();
	const isSharedVisible = computed(
		() =>
			(projectsStore.isTeamProjectFeatureEnabled || settingsStore.isFoldersFeatureEnabled) &&
			usersStore.allUsers.filter((user) => !user.isPendingUser).length > 1,
	);

	const favoritesStore = useFavoritesStore();
	const favoriteNavItems = useFavoriteNavItems();

	const teamProjects = computed(() => {
		if (!projectsStore.isTeamProjectFeatureEnabled) return [];
		return projectsStore.myProjects
			.filter((project) => project.type === ProjectTypes.Team)
			.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
	});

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
				icon: { type: 'icon', value: 'n8n-assistant' },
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
		// Lists every project by name. Without team projects, Personal is the only project.
		if (projectsStore.isTeamProjectFeatureEnabled) {
			items.push({
				id: PROJECTS_ITEM_ID,
				label: i18n.baseText('projects.menu.title'),
				icon: { type: 'icon', value: 'box' },
				group: 'main',
				testId: 'app-nav-projects',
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
		if (settingsSections.value.length > 0) {
			items.push({
				id: SETTINGS_ITEM_ID,
				label: i18n.baseText('mainSidebar.settings'),
				icon: { type: 'icon', value: 'settings' },
				// `/settings` itself opens the usage page when the user can see it.
				to: { name: VIEWS.PERSONAL_SETTINGS },
				group: 'footer',
				testId: 'app-nav-settings',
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

	/** `null` on a standalone or full-view page, which no rail item owns */
	const activeItemId = computed<string | null>(() => {
		const name = routeName.value;
		if (STANDALONE_ROUTES.has(name) || isFullViewPage.value) return null;
		if (route.meta?.layout === 'settings') return SETTINGS_ITEM_ID;
		if (ASSISTANT_ROUTES.has(name)) return ASSISTANT_ITEM_ID;
		if (isInboxRoute(route)) return INBOX_ITEM_ID;

		// Another page outside the lists belongs to the project it lives in.
		const projectId =
			routeProjectId.value ??
			(OVERVIEW_ROUTES.has(name) ? undefined : projectsStore.currentProject?.id);
		if (projectId) {
			const id = projectItemId(projectId);
			if (railItems.value.some((item) => item.id === id)) return id;
			// A project without a rail item of its own belongs to the Projects item.
			if (
				teamProjects.value.some((project) => project.id === projectId) &&
				railItems.value.some((item) => item.id === PROJECTS_ITEM_ID)
			) {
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
		const pages: Array<TabOptions<string>> = projectId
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

		if (project?.type === ProjectTypes.Team) {
			const permissions = getResourcePermissions(project.scopes);
			if (
				permissions.project.update ||
				permissions.project.manageMembers ||
				permissions.externalSecretsProvider.read
			) {
				pages.push({
					value: VIEWS.PROJECT_SETTINGS,
					label: i18n.baseText('projects.settings'),
					to: { name: VIEWS.PROJECT_SETTINGS, params: { projectId } },
				});
			}
		}

		// The header showed this page as a tab of the personal project only.
		const personalProject = projectsStore.personalProject;
		if (
			projectId &&
			projectId === personalProject?.id &&
			selfHealingLocation(personalProject) === 'personalTab' &&
			canConfigureSelfHealing(personalProject)
		) {
			pages.push({
				value: PERSONAL_SELF_HEALING_VIEW,
				label: i18n.baseText('selfHealing.config.heading'),
				preview: true,
				to: { name: PERSONAL_SELF_HEALING_VIEW, params: { projectId } },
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
							pagePreview: page.preview,
						},
					]
				: [],
		);

		// "Project settings" opens the first settings page, which slides over the project's pages.
		const settingsLink = links.find((link) => link.id === VIEWS.PROJECT_SETTINGS);
		const firstSettingsPage = project && settingsLink ? settingsPagesFor(project)[0] : undefined;
		if (settingsLink && firstSettingsPage) {
			settingsLink.to = firstSettingsPage.to;
			settingsLink.drillIn = true;
		}
		return links;
	}

	/** The settings pages of a project, as panel links */
	function settingsPageLinks(
		project: NavProject,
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
		if (project?.type !== ProjectTypes.Team) return null;
		const allPages = settingsPagesFor(project);
		if (allPages.length === 0) return null;
		const openPageId =
			allPages.find((page) => page.id === route.params.section)?.id ?? allPages[0].id;
		return {
			projectId,
			back: { label: i18n.baseText('appNavigation.back.project'), to: projectRoute(projectId) },
			title: project.name ?? '',
			sections: settingsGroupsFor(project).map((group) => ({
				id: `project-settings-${group.id}`,
				title: group.title,
				links: settingsPageLinks(project, group.pages, openPageId),
			})),
		};
	});

	const openThreadId = computed(() => {
		if (routeName.value === INSTANCE_AI_THREAD_VIEW) return route.params.threadId;
		if (routeName.value === AGENT_N8N_CHAT_VIEW) return route.params.agentThreadId;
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
					icon: 'message-circle',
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
	 * The starred workflows, agents, data tables and folders, in the order the user starred
	 * them. Starred projects are not listed: they come first in the rail instead.
	 */
	function favoritesSection(): AppNavSection {
		const entries = new Map<string, FavoriteGroupItem>(
			[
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
					icon: FAVORITE_ICONS[entry.resourceType] ?? DEFAULT_PAGE_ICON,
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
		if (itemId === SETTINGS_ITEM_ID) return settingsPanelSections();
		if (itemId === OVERVIEW_ITEM_ID) {
			const pages = pageLinks('overview');
			if (isSharedVisible.value) {
				pages.push({
					id: VIEWS.SHARED_WITH_ME,
					label: i18n.baseText('projects.menu.shared'),
					icon: 'share',
					to: { name: VIEWS.SHARED_WITH_ME },
					active: SHARED_ROUTES.has(routeName.value),
				});
			}
			return [{ id: 'overview-pages', links: pages }, favoritesSection()];
		}
		// The Inbox and Projects panels show their own lists instead of links.
		if (itemId === INBOX_ITEM_ID || itemId === PROJECTS_ITEM_ID) return [];
		if (itemId.startsWith(PROJECT_ITEM_PREFIX)) {
			const project = findProject(itemId.slice(PROJECT_ITEM_PREFIX.length));
			if (!project) return [];
			if (panelOverride.value?.projectId === project.id) return panelOverride.value.sections;
			return [{ id: `${itemId}-pages`, links: pageLinks('project', project) }];
		}
		return [];
	}

	/** The settings pages, under the headings of the settings sidebar */
	function settingsPanelSections(): AppNavSection[] {
		const matchedNames = new Set(route.matched.map((match) => match.name));
		return settingsSections.value.map((section) => ({
			id: `settings-${section.id}`,
			title: section.title,
			links: section.items.map((item) => {
				const to = item.route?.to;
				const name = to && typeof to === 'object' && 'name' in to ? to.name : undefined;
				return {
					id: item.id,
					label: item.label,
					icon: settingsIcon(item.icon),
					to,
					// A row without a route, such as the cloud credits top-up, opens its flow.
					action: to
						? undefined
						: () => {
								void handleSettingsItemSelect(item.id);
							},
					active: name !== undefined && matchedNames.has(name),
					preview: item.preview,
					badge: item.creditsTag,
				};
			}),
		}));
	}

	const railItemById = (itemId: string | null | undefined) =>
		railItems.value.find((item) => item.id === itemId);

	const currentProjectId = computed(() => {
		if (routeProjectId.value) return routeProjectId.value;
		return OVERVIEW_ROUTES.has(routeName.value) ? undefined : projectsStore.currentProject?.id;
	});

	/** Every project of the user, Personal first, each with its pages */
	const projects = computed<AppNavProject[]>(() => {
		const pinned = new Set(favoritesStore.projectFavoriteIds);
		const entries: AppNavProject[] = [];
		const personal = projectsStore.personalProject;
		if (personal) {
			entries.push({
				id: personal.id,
				label: i18n.baseText('projects.menu.personal'),
				icon: { type: 'icon', value: 'user' },
				isPersonal: true,
				isPinned: true,
				isCurrent: currentProjectId.value === personal.id,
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
				isPinned: pinned.has(project.id),
				isCurrent: currentProjectId.value === project.id,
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
		isFullViewPage,
		sectionsFor,
		railItemById,
		projects,
		currentLocation,
		panelOverride,
	};
}
