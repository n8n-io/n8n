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
import { useFavoriteNavItems } from '@/features/collaboration/projects/composables/useFavoriteNavItems';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import {
	canConfigureSelfHealing,
	selfHealingLocation,
} from '@/features/collaboration/projects/projects.utils';
import { PERSONAL_SELF_HEALING_VIEW } from '@n8n/frontend-constants/self-healing';
import type { Scope } from '@n8n/permissions';
import { DEFAULT_PROJECT_ICON } from '@/features/collaboration/projects/projects.constants';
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
import {
	projectSettingsNavVariant,
	useProjectSettingsPages,
	type ProjectSettingsPage,
} from '@/features/collaboration/projects/composables/useProjectSettingsPages';
import { isRailGrouped, projectsNavVariant } from './projectsNavVariant';

export type AppNavRailItem = {
	id: string;
	label: string;
	icon: IconOrEmoji;
	/** Where the item goes. An item without a route opens its panel instead. */
	to?: RouteLocationRaw;
	/**
	 * `main` items sit above the divider, `favorite` and `project` items below it, and `footer`
	 * items at the bottom of the rail, above the account menu.
	 */
	group: 'main' | 'favorite' | 'project' | 'footer';
	testId: string;
	/** A starred page, such as a workflow: a plain link without a panel, active while open */
	link?: { active: boolean };
};

/** A starred project or page, in the rail variant's Favorites */
export type AppNavFavorite = {
	/** The rail item's id; a starred project keeps the id of its project item. */
	id: string;
	label: string;
	icon: IconOrEmoji;
	to: RouteLocationRaw;
	/** Set for a starred project, which opens with its pages */
	projectId?: string;
	/** Set for a starred page, such as a workflow */
	link?: AppNavLink;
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
	/** The link opens a set of pages that replaces the panel, so it shows a chevron. */
	drillIn?: boolean;
};

export type AppNavSection = {
	id: string;
	title?: string;
	viewAll?: { label: string; to: RouteLocationRaw };
	links: AppNavLink[];
	/** Shown in place of the links while the section has none. */
	emptyText?: string;
	/** A row under the links that opens in place to list more sections. */
	disclosure?: { label: string; icon: IconName; open: boolean; sections: AppNavSection[] };
};

/** The panel of the active rail item shows another set of pages, behind a back row. */
export type AppNavPanelOverride = {
	back: { label: string; to: RouteLocationRaw };
	title: string;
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
	/** The pages as the project's panel groups them, with the settings pages under a disclosure */
	sections: AppNavSection[];
};

export const ASSISTANT_ITEM_ID = 'assistant';
export const OVERVIEW_ITEM_ID = 'overview';
export const INBOX_ITEM_ID = 'inbox';
export const SETTINGS_ITEM_ID = 'settings';
export const PROJECTS_ITEM_ID = 'projects';
export const PROJECT_ITEM_PREFIX = 'project:';
export const FAVORITE_ITEM_PREFIX = 'favorite:';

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

	/** The starred workflows, agents, data tables and folders, by `type:id` */
	const favoriteResourceLinks = computed(() => {
		const links = new Map<string, AppNavLink>();
		for (const entry of [
			...favoriteNavItems.favoriteWorkflowItems.value,
			...favoriteNavItems.favoriteAgentItems.value,
			...favoriteNavItems.favoriteDataTableItems.value,
			...favoriteNavItems.favoriteFolderItems.value,
		]) {
			const to = entry.menuItem.route?.to;
			if (!to) continue;
			links.set(`${entry.resourceType}:${entry.resourceId}`, {
				id: entry.menuItem.id,
				label: entry.menuItem.label,
				icon: FAVORITE_ICONS[entry.resourceType] ?? DEFAULT_PAGE_ICON,
				to,
				active: isFavoriteActive(to),
				favorite: { resourceId: entry.resourceId, resourceType: entry.resourceType },
			});
		}
		return links;
	});

	/**
	 * The rail variant's Favorites: starred projects and pages in the order the user starred
	 * them, so a new star goes to the end. The server lists the newest favorite first.
	 */
	const favorites = computed<AppNavFavorite[]>(() => {
		if (projectsNavVariant.value !== 'rail') return [];
		const teamById = new Map(teamProjects.value.map((project) => [project.id, project]));
		return [...favoritesStore.favorites].reverse().flatMap<AppNavFavorite>((favorite) => {
			if (favorite.resourceType === 'project') {
				const project = teamById.get(favorite.resourceId);
				if (!project) return [];
				return [
					{
						id: projectItemId(project.id),
						label: project.name ?? '',
						icon: projectIcon(project.icon),
						to: projectRoute(project.id),
						projectId: project.id,
					},
				];
			}
			const link = favoriteResourceLinks.value.get(
				`${favorite.resourceType}:${favorite.resourceId}`,
			);
			if (!link?.to) return [];
			return [
				{
					id: `${FAVORITE_ITEM_PREFIX}${link.id}`,
					label: link.label,
					icon: { type: 'icon', value: FAVORITE_ICONS[favorite.resourceType] ?? DEFAULT_PAGE_ICON },
					to: link.to,
					link,
				},
			];
		});
	});

	const railItems = computed<AppNavRailItem[]>(() => {
		const items: AppNavRailItem[] = [];
		if (isAssistantAvailable.value) {
			items.push({
				id: ASSISTANT_ITEM_ID,
				label: i18n.baseText('projects.menu.instanceAi'),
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
		// Lists every project by name. Without team projects, Personal is the only project. The
		// rail variant lists every project in the rail instead.
		if (projectsStore.isTeamProjectFeatureEnabled && projectsNavVariant.value === 'panel') {
			items.push({
				id: PROJECTS_ITEM_ID,
				label: i18n.baseText('projects.menu.title'),
				icon: { type: 'icon', value: 'box' },
				group: 'main',
				testId: 'app-nav-projects',
			});
		}

		// Without names, one item under the divider stands for every favorite and project.
		if (isRailGrouped.value) {
			items.push({
				id: PROJECTS_ITEM_ID,
				label: i18n.baseText('appNavigation.favoritesAndProjects'),
				icon: { type: 'icon', value: 'box' },
				group: 'project',
				testId: 'app-nav-projects',
			});
			return [...items, ...footerItems()];
		}

		for (const favorite of favorites.value) {
			items.push({
				id: favorite.id,
				label: favorite.label,
				icon: favorite.icon,
				to: favorite.to,
				group: 'favorite',
				testId: favorite.projectId ? 'app-nav-project' : 'app-nav-favorite',
				link: favorite.link ? { active: favorite.link.active } : undefined,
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
		// A starred project moves up to Favorites.
		const starred = new Set(favorites.value.flatMap((favorite) => favorite.projectId ?? []));
		const railProjects =
			projectsNavVariant.value === 'rail'
				? teamProjects.value.filter((project) => !starred.has(project.id))
				: pinnedProjects.value;
		for (const project of railProjects) {
			items.push({
				id: projectItemId(project.id),
				label: project.name ?? '',
				icon: projectIcon(project.icon),
				to: projectRoute(project.id),
				group: 'project',
				testId: 'app-nav-project',
			});
		}
		return [...items, ...footerItems()];
	});

	function footerItems(): AppNavRailItem[] {
		if (settingsSections.value.length === 0) return [];
		return [
			{
				id: SETTINGS_ITEM_ID,
				label: i18n.baseText('mainSidebar.settings'),
				icon: { type: 'icon', value: 'settings' },
				// `/settings` itself opens the usage page when the user can see it.
				to: { name: VIEWS.PERSONAL_SETTINGS },
				group: 'footer',
				testId: 'app-nav-settings',
			},
		];
	}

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
			const isOwnProject =
				projectId === projectsStore.personalProject?.id ||
				teamProjects.value.some((project) => project.id === projectId);
			if (isOwnProject && railItems.value.some((item) => item.id === PROJECTS_ITEM_ID)) {
				return PROJECTS_ITEM_ID;
			}
		}
		return OVERVIEW_ITEM_ID;
	});

	const isInProjectSettings = (projectId: string) =>
		routeName.value === VIEWS.PROJECT_SETTINGS && routeProjectId.value === projectId;

	/** In the slide variant, the project's settings pages take over the panel. */
	const panelOverride = computed<AppNavPanelOverride | null>(() => {
		const projectId = routeProjectId.value;
		if (projectSettingsNavVariant.value !== 'slide' || !projectId) return null;
		if (!isInProjectSettings(projectId)) return null;
		// The Projects panel shows its own list.
		if (activeItemId.value === PROJECTS_ITEM_ID) return null;
		const project = projectsStore.myProjects.find((p) => p.id === projectId);
		if (project?.type !== ProjectTypes.Team) return null;
		return {
			back: { label: i18n.baseText('appNavigation.back.project'), to: projectRoute(projectId) },
			title: project.name ?? '',
		};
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

		return pages.flatMap<AppNavLink>((page) =>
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
	}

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
		const links = favoritesStore.favorites.flatMap<AppNavLink>((favorite) => {
			const link = favoriteResourceLinks.value.get(
				`${favorite.resourceType}:${favorite.resourceId}`,
			);
			return link ? [link] : [];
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
			const overview: AppNavSection = { id: 'overview-pages', links: pages };
			// The rail variant lists the favorites in the rail, above the projects.
			return projectsNavVariant.value === 'rail' ? [overview] : [overview, favoritesSection()];
		}
		// The Inbox and Projects panels show their own lists instead of links.
		if (itemId === INBOX_ITEM_ID || itemId === PROJECTS_ITEM_ID) return [];
		if (itemId.startsWith(PROJECT_ITEM_PREFIX)) {
			const project = findProject(itemId.slice(PROJECT_ITEM_PREFIX.length));
			if (!project) return [];
			return projectSections(itemId, project);
		}
		return [];
	}

	/** One project's pages, or its settings pages while they take over the panel */
	function projectSections(itemId: string, project: NavProject): AppNavSection[] {
		if (panelOverride.value && routeProjectId.value === project.id) {
			return settingsGroupsFor(project).map((group) => ({
				id: `${itemId}-settings-${group.id}`,
				title: group.title,
				links: settingsPageLinks(project, group.pages),
			}));
		}
		const links = pageLinks('project', project);
		if (project.type === ProjectTypes.Team) return teamProjectSections(itemId, project, links);
		return [{ id: `${itemId}-pages`, links }];
	}

	/** The settings pages of a project, or some of them, as panel links. */
	function settingsPageLinks(
		project: NavProject,
		pages: ProjectSettingsPage[] = settingsPagesFor(project),
	): AppNavLink[] {
		const allPages = settingsPagesFor(project);
		const inSettings = isInProjectSettings(project.id);
		const openPageId =
			allPages.find((page) => page.id === route.params.section)?.id ?? allPages[0]?.id;
		return pages.map((page) => ({
			id: `project-settings-${page.id}`,
			label: page.label,
			icon: page.icon,
			to: page.to,
			active: inSettings && page.id === openPageId,
		}));
	}

	/** A team project's pages, with "Project settings" shaped by the navigation variant. */
	function teamProjectSections(
		itemId: string,
		project: NavProject,
		links: AppNavLink[],
	): AppNavSection[] {
		const settingsLink = links.find((link) => link.id === VIEWS.PROJECT_SETTINGS);
		const settingsLinks = settingsPageLinks(project);
		if (!settingsLink || settingsLinks.length === 0) return [{ id: `${itemId}-pages`, links }];

		const resources = links.filter((link) => link !== settingsLink);
		if (projectSettingsNavVariant.value === 'expand') {
			return [
				{
					id: `${itemId}-pages`,
					links: resources,
					disclosure: {
						label: settingsLink.label,
						icon: 'settings',
						open: isInProjectSettings(project.id),
						sections: [{ id: `${itemId}-settings`, links: settingsLinks }],
					},
				},
			];
		}
		return [
			{
				id: `${itemId}-pages`,
				links: [...resources, { ...settingsLink, to: settingsLinks[0].to, drillIn: true }],
			},
		];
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
				sections: projectSections(projectItemId(personal.id), personal),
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
				sections: projectSections(projectItemId(project.id), project),
			});
		}
		return entries;
	});

	/**
	 * The open page and the page its title path starts from: the rail item, or the project
	 * for a project without a rail item of its own. `pages` are the pages the title can switch
	 * to: a project's pages, or the pages listed with the open one.
	 */
	const currentLocation = computed<
		| { rootTo: RouteLocationRaw; page: AppNavLink; pages: AppNavLink[]; project?: AppNavProject }
		| undefined
	>(() => {
		const itemId = activeItemId.value;
		if (itemId === PROJECTS_ITEM_ID) {
			const project = projects.value.find((entry) => entry.isCurrent);
			const page = project?.links.find((link) => link.active);
			return project && page
				? { rootTo: projectRoute(project.id), page, pages: project.links, project }
				: undefined;
		}
		const rootTo = railItemById(itemId)?.to;
		const linkSets = sectionsFor(itemId).flatMap((section) => [
			section.links,
			...(section.disclosure?.sections.map((nested) => nested.links) ?? []),
		]);
		const openSet = linkSets.find((links) => links.some((link) => link.active));
		const page = openSet?.find((link) => link.active);
		if (!rootTo || !openSet || !page) return undefined;
		const project = panelProjectFor(itemId);
		return { rootTo, page, pages: project?.links ?? openSet, project };
	});

	/** The one project a rail item's panel shows, which its title can switch */
	function panelProjectFor(itemId: string | null | undefined): AppNavProject | undefined {
		if (!itemId?.startsWith(PROJECT_ITEM_PREFIX)) return undefined;
		const projectId = itemId.slice(PROJECT_ITEM_PREFIX.length);
		return projects.value.find((project) => project.id === projectId);
	}

	/** Another project opens on the page the user is on, when it has that page too. */
	function switchTarget(project: AppNavProject): RouteLocationRaw {
		const target = findProject(project.id);
		if (routeName.value === VIEWS.PROJECT_SETTINGS && target?.type === ProjectTypes.Team) {
			const settings = settingsPagesFor(target);
			const section = settings.find((page) => page.id === route.params.section);
			if (section) return section.to;
		}
		const pageId = ROUTE_ALIASES[routeName.value] ?? routeName.value;
		const samePage = project.links.find((link) => link.id === pageId);
		return samePage?.to ?? project.links[0]?.to ?? projectRoute(project.id);
	}

	return {
		railItems,
		activeItemId,
		isFullViewPage,
		sectionsFor,
		railItemById,
		projects,
		favorites,
		currentLocation,
		panelOverride,
		panelProjectFor,
		switchTarget,
	};
}
