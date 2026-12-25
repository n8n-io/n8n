import { computed } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import type { IconName, IconOrEmoji, IMenuItem } from '@n8n/design-system';
import { isIconOrEmoji } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { INBOX_VIEW, isInboxRoute } from '@n8n/frontend-module-inbox';
import { VIEWS } from '@n8n/frontend-constants/views';
import { CHAT_VIEW } from '@/features/ai/chatHub/constants';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { useSettingsItems } from '@/app/composables/useSettingsItems';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import type { FavoriteResourceType } from '@/app/api/favorites';
import {
	useFavoriteNavItems,
	type FavoriteGroupItem,
} from '@/features/collaboration/projects/composables/useFavoriteNavItems';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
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
	ASSISTANT_THREAD_PARAM,
} from '@/features/agents/constants';
import { DATA_TABLE_DETAILS, DATA_TABLE_VIEW } from '@/features/core/dataTable/constants';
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
	/** Set on recent chats, so a click can report which kind of chat opened. */
	chat?: RecentChatItem;
	/** Set on favorites, so a click can tell which kind of item opened. */
	favorite?: { resourceId: string; resourceType: FavoriteResourceType };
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
};

/**
 * The settings pages, which the panel always shows while one is open. No rail item owns them:
 * the account menu opens them.
 */
export type AppNavSettingsPanel = {
	title: string;
	sections: AppNavSection[];
};

/** A project in the sidebar's projects list */
export type AppNavProject = {
	id: string;
	label: string;
	icon: IconOrEmoji;
	isPersonal: boolean;
	/** The current page belongs to the project. */
	isCurrent: boolean;
	/** The workflows of the project, the page that opens the project */
	to: RouteLocationRaw;
};

export const ASSISTANT_ITEM_ID = 'assistant';
export const OVERVIEW_ITEM_ID = 'overview';
export const INBOX_ITEM_ID = 'inbox';
export const CHAT_HUB_ITEM_ID = 'chat-hub';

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

const FAVORITE_ICONS: Partial<Record<FavoriteResourceType, IconName>> = {
	workflow: 'workflow',
	agent: 'bot',
	dataTable: 'table',
	folder: 'folder',
};
const DEFAULT_FAVORITE_ICON: IconName = 'layers';

/**
 * The navigation: the top items, the item that owns the current route, the projects, the
 * favorites, the recent chats and the settings pages.
 */
export function useAppNavigation() {
	const i18n = useI18n();
	const route = useRoute();
	const router = useRouter();
	const settingsStore = useSettingsStore();
	const { settingsSections, handleSettingsItemSelect } = useSettingsItems();
	const projectsStore = useProjectsStore();
	const isAssistantAvailable = useInstanceAiAvailable();
	const { recentChats } = useRecentChats();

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
				testId: 'app-nav-assistant',
			});
		}
		items.push({
			id: OVERVIEW_ITEM_ID,
			label: i18n.baseText('projects.menu.overview'),
			icon: { type: 'icon', value: 'house' },
			to: { name: VIEWS.HOMEPAGE },
			testId: 'app-nav-overview',
		});
		if (isInboxVisible.value) {
			items.push({
				id: INBOX_ITEM_ID,
				label: i18n.baseText('inbox.title'),
				icon: { type: 'icon', value: 'inbox' },
				to: { name: INBOX_VIEW },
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
				testId: 'app-nav-chat-hub',
			});
		}
		return items;
	});

	const routeName = computed(() => (typeof route.name === 'string' ? route.name : ''));
	const routeProjectId = computed(() =>
		typeof route.params?.projectId === 'string' ? route.params.projectId : undefined,
	);

	/** A page outside the lists belongs to the project it lives in. */
	const currentProjectId = computed(() => {
		if (routeProjectId.value) return routeProjectId.value;
		return OVERVIEW_ROUTES.has(routeName.value) ? undefined : projectsStore.currentProject?.id;
	});

	/** A workflow, Agent or data table open in full view */
	const isFullViewPage = computed(
		() => route.meta?.layout === 'workflow' || FULL_VIEW_ROUTES.has(routeName.value),
	);

	/**
	 * `null` on a standalone, settings or full-view page, and on a project page: the projects
	 * list highlights the project instead.
	 */
	const activeItemId = computed<string | null>(() => {
		const name = routeName.value;
		if (STANDALONE_ROUTES.has(name) || isFullViewPage.value) return null;
		// The account menu opens the settings, so no rail item owns them.
		if (route.meta?.layout === 'settings') return null;
		if (ASSISTANT_ROUTES.has(name)) return ASSISTANT_ITEM_ID;
		if (isInboxRoute(route)) return INBOX_ITEM_ID;

		// A solo user has no projects list: Home is their Personal project.
		const projectId = currentProjectId.value;
		if (!projectId || isSolo.value) return OVERVIEW_ITEM_ID;
		const isListed =
			projectId === projectsStore.personalProject?.id ||
			teamProjects.value.some((project) => project.id === projectId);
		return isListed ? null : OVERVIEW_ITEM_ID;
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

	/** The recent chats, left out while there are none */
	const chats = computed<AppNavSection | undefined>(() => {
		if (recentChats.value.length === 0) return undefined;
		return {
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
		};
	});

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
	const favorites = computed<AppNavSection>(() => {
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
							: (FAVORITE_ICONS[entry.resourceType] ?? DEFAULT_FAVORITE_ICON),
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
		};
	});

	/** An open favorite is the one highlighted row, so its project row is not highlighted too. */
	const isFavoriteOpen = computed(() => favorites.value.links.some((link) => link.active));
	const highlightedProjectId = computed(() =>
		isFavoriteOpen.value ? undefined : currentProjectId.value,
	);

	/** Every project of the user, Personal first, then the team projects by name */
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
			});
		}
		return entries;
	});

	return {
		railItems,
		activeItemId,
		isSolo,
		isFullViewPage,
		chats,
		favorites,
		projects,
		settingsPanel,
		selectSettingsLink: handleSettingsItemSelect,
	};
}
