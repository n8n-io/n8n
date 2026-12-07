<script setup lang="ts">
import {
	computed,
	defineAsyncComponent,
	nextTick,
	onBeforeMount,
	onBeforeUnmount,
	onMounted,
	ref,
	useTemplateRef,
	watch,
} from 'vue';
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import { StorageSerializers, useEventListener, useLocalStorage } from '@vueuse/core';
import {
	N8nIcon,
	N8nText,
	N8nTooltip,
	isBrandIcon,
	updatedIconSet,
	useScrollEdges,
	withBrandIconStyle,
	type IconOrEmoji,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { VIEWS } from '@/app/constants';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { promotionEventBus } from '@n8n/frontend-module-promotions';
import { useUIStore } from '@/app/stores/ui.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useKeybindings } from '@/app/composables/useKeybindings';
import { useDocumentVisibility } from '@/app/composables/useDocumentVisibility';
import MainSidebarAccountMenu from '@/app/components/MainSidebarAccountMenu.vue';
import MainSidebarSourceControl from '@/app/components/MainSidebarSourceControl.vue';
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import McpDiscoveryEntry from '@/experiments/surfaceMcpToClaudeTrialUsers/McpDiscoveryEntry.vue';
// EOF Experiment cleanup
import ProjectIcon from '@/features/collaboration/projects/components/ProjectIcon.vue';
import ProjectSettingsNavSwitch from '@/features/collaboration/projects/components/settingsPrototype/ProjectSettingsNavSwitch.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { sourceControlEventBus } from '@/features/integrations/sourceControl.ee/sourceControl.eventBus';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { PROTECTED_INSTANCE_DOCS_URL } from '@/features/integrations/sourceControl.ee/sourceControl.constants';
import { useInstanceAiAvailable } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';
import { useAssistantAgentThreadsStore } from '@/features/ai/instanceAi/assistantAgent/assistantAgentThreads.store';
import { AGENT_N8N_CHAT_RECENT_THREADS_LIMIT } from '@/features/agents/constants';
import { useAgentsInChat } from '@/features/agents/composables/useAgentsN8nChatVariantC';
import { useAgentTelemetry } from '@/features/agents/composables/useAgentTelemetry';
import { useAgentN8nChatThreadsStore } from '@/features/agents/n8nChatPage/n8nChatThreads.store';
import { loadInboxNavList, useInboxStore } from '@n8n/frontend-module-inbox';
import AppNavigationPanel from './AppNavigationPanel.vue';
import ProjectsNavList from './ProjectsNavList.vue';
import ProjectSwitcher from './ProjectSwitcher.vue';
import {
	isPanelStripEnabled,
	isRailExpanded,
	isRailGrouped,
	projectsNavVariant,
} from './projectsNavVariant';
import { useCreateProjectAction } from './useCreateProjectAction';
import {
	ASSISTANT_ITEM_ID,
	INBOX_ITEM_ID,
	PROJECTS_ITEM_ID,
	projectItemId,
	useAppNavigation,
	type AppNavLink,
	type AppNavProject,
	type AppNavRailItem,
} from './useAppNavigation';
import { PEEK_EDGE_BUFFER, useNavigationPeek } from './useNavigationPeek';
import { useProjectPinDrag } from './useProjectPinDrag';

const route = useRoute();
const router = useRouter();
const i18n = useI18n();
const telemetry = useTelemetry();
const settingsStore = useSettingsStore();

// Insights has no pages of its own to list, so it is a plain link above the account menu.
const isInsightsAvailable = computed(
	() =>
		settingsStore.isModuleActive('insights') &&
		hasPermission(['rbac'], { rbac: { scope: 'insights:list' } }),
);
const isInsightsActive = computed(() => route.name === VIEWS.INSIGHTS);

const projectsStore = useProjectsStore();
const sourceControlStore = useSourceControlStore();

const {
	showCreateProject,
	createProjectDisabledReason,
	createProject: onCreateProject,
} = useCreateProjectAction('navigation_rail');

function onInsightsClick() {
	telemetry.track('User clicked insights link from side menu');
}
const uiStore = useUIStore();
const agentTelemetry = useAgentTelemetry();

const {
	railItems,
	activeItemId,
	isFullViewPage,
	sectionsFor,
	railItemById,
	projects,
	favorites,
	panelOverride,
	panelProjectFor,
	switchTarget,
} = useAppNavigation();

const isExpanded = computed(() => !(uiStore.sidebarMenuCollapsed ?? false));

// Pinning a floating panel keeps showing that item until the next navigation. A navigation
// does not close the floating panel: it stays until the pointer leaves for the page, so a
// click on the rail does not make it flash open and shut.
const pinnedItemId = ref<string | null>(null);
// A page opened from the Projects panel keeps that panel, even for a project with its own
// rail item, so the list does not change under the pointer. The panel also stays while the
// user moves inside project pages, for example into a folder. A page outside a project,
// or a click on the rail, shows the panel of its own item. A full-view page, such as a
// workflow, docks no panel.
let keepProjectsPanel = false;
watch(
	() => route.fullPath,
	() => {
		const staysInProject =
			pinnedItemId.value === PROJECTS_ITEM_ID && typeof route.params.projectId === 'string';
		pinnedItemId.value =
			!isFullViewPage.value && (keepProjectsPanel || staysInProject) ? PROJECTS_ITEM_ID : null;
		keepProjectsPanel = false;
	},
);

// A standalone page, such as Insights, docks no panel even when the panel is open. The rail
// then works as if the panel were collapsed: hovering an item floats its panel.
const dockedItemId = computed(() =>
	isExpanded.value ? (pinnedItemId.value ?? activeItemId.value) : null,
);
const isDocked = computed(() => dockedItemId.value !== null);
// A pinned item can leave the rail without a navigation, such as an unstarred project.
watch(railItems, (items) => {
	if (pinnedItemId.value !== null && !items.some((item) => item.id === pinnedItemId.value)) {
		pinnedItemId.value = null;
	}
});
const peek = useNavigationPeek({ enabled: () => !isDocked.value, carryOver: true });

// The project switcher's menu renders outside the navigation. While it is open, the floating
// panel under it stays, whatever the pointer and focus do.
const isSwitcherOpen = ref(false);
function onSwitcherOpen(open: boolean) {
	isSwitcherOpen.value = open;
	if (open) {
		peek.onPanelEnter();
		return;
	}
	// The pointer may have left for the page while the menu was open.
	void nextTick(() => {
		if (!navigationRef.value?.matches(':hover')) onNavigationLeave();
	});
}

// A pointer that slips just past the floating panel's edges keeps the panel for a while, and
// one that moves further away closes it at once.
const floatingRef = useTemplateRef<HTMLElement>('floating');
const isPointerNearPanel = ref(false);

function isNearPanel(event: MouseEvent) {
	const rect = floatingRef.value?.getBoundingClientRect();
	if (!rect) return false;
	return (
		event.clientX >= rect.left - PEEK_EDGE_BUFFER &&
		event.clientX <= rect.right + PEEK_EDGE_BUFFER &&
		event.clientY >= rect.top - PEEK_EDGE_BUFFER &&
		event.clientY <= rect.bottom + PEEK_EDGE_BUFFER
	);
}

function isOnNavigation(target: EventTarget | null) {
	return target instanceof Element && target.closest('[data-app-navigation]') !== null;
}

function onNavigationEnter() {
	isPointerNearPanel.value = false;
	peek.onPanelEnter();
}

function onNavigationLeave(event?: MouseEvent) {
	if (isSwitcherOpen.value) return;
	// The part the pointer moves to opens or keeps the panel itself.
	if (event && isOnNavigation(event.relatedTarget)) return;
	if (event && !isDocked.value && peek.peekItemId.value !== null) {
		if (!isNearPanel(event)) {
			peek.close();
			return;
		}
		isPointerNearPanel.value = true;
		peek.onLeave({ linger: true });
		return;
	}
	peek.onLeave();
}

useEventListener(
	document,
	'pointermove',
	(event: PointerEvent) => {
		if (!isPointerNearPanel.value) return;
		if (isDocked.value || peek.peekItemId.value === null) {
			isPointerNearPanel.value = false;
			return;
		}
		if (isOnNavigation(event.target) || isNearPanel(event)) return;
		isPointerNearPanel.value = false;
		peek.close();
	},
	{ passive: true },
);

// A panel that keyboard focus opened closes when focus moves to an element outside the
// navigation, or on Escape. A click on a part that takes no focus, such as the panel title,
// moves focus to no element, so the panel stays.
function onFocusOut(event: FocusEvent) {
	if (isSwitcherOpen.value) return;
	const next = event.relatedTarget;
	if (!(next instanceof Node) || navigationRef.value?.contains(next)) return;
	peek.close();
}

// Many projects scroll in the rail; a fade shows the edge where projects are cut off.
const railProjectsRef = ref<HTMLElement | null>(null);
function setRailProjects(el: unknown) {
	railProjectsRef.value = el instanceof HTMLElement ? el : null;
}
const { scrollMaskAttrs } = useScrollEdges(railProjectsRef, { axis: 'vertical' });

const panelItemId = computed(() => (isDocked.value ? dockedItemId.value : peek.peekItemId.value));
// An item without a page, such as Projects, is the selected item while its panel shows, or,
// with the panel collapsed, while the user is in the pages they opened from it. Otherwise the
// item of the open page is.
const pagelessItemId = computed(() => {
	const itemId = isDocked.value ? dockedItemId.value : pinnedItemId.value;
	const item = railItemById(itemId);
	return item !== undefined && item.to === undefined ? item.id : null;
});
const selectedItemId = computed(() => pagelessItemId.value ?? activeItemId.value);
const panelItem = computed(() => railItemById(panelItemId.value));
const panelSections = computed(() => sectionsFor(panelItem.value?.id));
/** Only the active item's panel can show another set of pages. */
const panelArea = computed(() =>
	panelItem.value?.id === activeItemId.value ? panelOverride.value : null,
);
// The grouped item's name is too long for the panel title; its sections name the favorites.
const panelTitle = computed(() => {
	if (panelArea.value) return panelArea.value.title;
	if (panelItem.value?.id === PROJECTS_ITEM_ID) return i18n.baseText('projects.menu.title');
	return panelItem.value?.label ?? '';
});
/** The rail lists every project, and in the rail variant it can show their names too. */
const isProjectsInRail = computed(() => projectsNavVariant.value === 'rail');
const showRailLabels = computed(() => isProjectsInRail.value && isRailExpanded.value);
/**
 * The project whose pages the panel shows. While the rail shows icons only, the panel title
 * names the project and switches to another one.
 */
const panelProject = computed(() =>
	isProjectsInRail.value && !isRailExpanded.value
		? panelProjectFor(panelItem.value?.id)
		: undefined,
);

/**
 * An unpinned panel on a project page can leave the project's pages beside the rail as icons.
 * The strip shows where the panel went, and hovering it opens the panel of the project's rail
 * item: its own item, or the grouped Projects item.
 */
const stripItemId = computed(() => {
	if (!isPanelStripEnabled.value || isDocked.value) return null;
	const itemId = activeItemId.value;
	return itemId === PROJECTS_ITEM_ID || panelProjectFor(itemId) ? itemId : null;
});
const stripProject = computed(() =>
	stripItemId.value === PROJECTS_ITEM_ID
		? projects.value.find((project) => project.isCurrent)
		: panelProjectFor(stripItemId.value),
);
const stripLinks = computed(() => {
	const links = stripProject.value?.links ?? [];
	return {
		pages: links.filter((link) => link.id !== VIEWS.PROJECT_SETTINGS),
		settings: links.find((link) => link.id === VIEWS.PROJECT_SETTINGS),
	};
});

function toggleRailLabels() {
	isRailExpanded.value = !isRailExpanded.value;
}

async function onSwitchProject(project: AppNavProject) {
	await router.push(switchTarget(project));
	// A floating panel follows the project to its rail item, so its pages stay in view.
	if (!isDocked.value && peek.peekItemId.value !== null && activeItemId.value) {
		peek.onItemEnter(activeItemId.value);
	}
}

async function onOpenFavorite(link: AppNavLink) {
	if (!link.to) return;
	onLinkNavigate(link);
	await router.push(link.to);
	peek.close();
}

const mainItems = computed(() => railItems.value.filter((item) => item.group === 'main'));
const favoriteItems = computed(() => railItems.value.filter((item) => item.group === 'favorite'));
const projectItems = computed(() => railItems.value.filter((item) => item.group === 'project'));

type RailSection = { id: 'main' | 'favorite' | 'project'; title?: string; items: AppNavRailItem[] };
/** The main items, then the favorites and projects, which scroll together under a divider. */
const railBlocks = computed(() => {
	const lists: RailSection[] = [];
	if (favoriteItems.value.length > 0) {
		lists.push({
			id: 'favorite',
			title: i18n.baseText('favorites.menu.title'),
			items: favoriteItems.value,
		});
	}
	const hasCreateRow = isProjectsInRail.value && showCreateProject.value;
	if (projectItems.value.length > 0 || hasCreateRow || canDropProject.value) {
		lists.push({
			id: 'project',
			title: i18n.baseText('projects.menu.title'),
			items: projectItems.value,
		});
	}
	const blocks: Array<{ id: 'main' | 'lists'; sections: RailSection[] }> = [];
	if (mainItems.value.length > 0) {
		blocks.push({ id: 'main', sections: [{ id: 'main', items: mainItems.value }] });
	}
	if (lists.length > 0) blocks.push({ id: 'lists', sections: lists });
	return blocks;
});

// An open starred page, such as a workflow, is the selected item, not the project it lives in.
const hasActiveFavoriteLink = computed(() => favoriteItems.value.some((item) => item.link?.active));
function isRailItemActive(item: AppNavRailItem) {
	if (item.link) return item.link.active;
	return item.id === selectedItemId.value && !hasActiveFavoriteLink.value;
}
// Footer items are pages, such as Settings.
const footerItems = computed(() =>
	railItems.value.filter(
		(item): item is AppNavRailItem & { to: RouteLocationRaw } =>
			item.group === 'footer' && item.to !== undefined,
	),
);

/** The active item shows the solid twin of its icon, when the icon set has one */
function railIcon(icon: IconOrEmoji, isActive: boolean): IconOrEmoji {
	if (!isActive || icon.type !== 'icon') return icon;
	// Every n8n icon from the icon picker has a filled version.
	if (isBrandIcon(icon.value)) return { ...icon, value: withBrandIconStyle(icon.value, 'filled') };
	const filled = `${icon.value}-filled`;
	return filled in updatedIconSet ? { ...icon, value: filled } : icon;
}

function toggle() {
	if (isDocked.value) {
		pinnedItemId.value = null;
		// A floating panel that docked keeps its peek, which would float again once collapsed.
		peek.close();
		uiStore.toggleSidebarMenuCollapse();
		return;
	}
	// Pin the floating panel. On a standalone page the panel setting is already open.
	pinnedItemId.value = peek.peekItemId.value;
	peek.close();
	if (!isExpanded.value) uiStore.toggleSidebarMenuCollapse();
}

function onRailItemClick(item: AppNavRailItem) {
	keepProjectsPanel = false;
	const favoriteLink = item.link && favorites.value.find((entry) => entry.id === item.id)?.link;
	if (favoriteLink) onLinkNavigate(favoriteLink);
	if (item.id === ASSISTANT_ITEM_ID) agentTelemetry.trackClickedSidebarItem({ item: 'new_chat' });
	// An item with a page shows its own panel, even when its page is already open.
	if (item.to) {
		pinnedItemId.value = null;
		return;
	}
	// An item without a page, such as Projects, shows its panel instead: docked when the
	// panel is expanded, floating when the user collapsed it. A second click keeps the panel,
	// like a second click on an item with a page.
	if (item.id === PROJECTS_ITEM_ID) openProjectsPage();
	// A collapsed panel only floats, but the item still counts as the selected one.
	if (!isExpanded.value) {
		pinnedItemId.value = item.id;
		peek.open(item.id);
		return;
	}
	if (isDocked.value && dockedItemId.value === item.id) return;
	pinnedItemId.value = item.id;
	peek.close();
}

// Like a tab, Projects returns to the last page the user opened from it. A page of a project
// with its own rail item belongs to that item, so it does not count. The page stays across
// reloads, like the open projects in the panel.
const lastProjectsPage = useLocalStorage<{ projectId: string; path: string } | null>(
	'appNavigation.lastProjectsPage',
	null,
	{ serializer: StorageSerializers.object },
);
const hasOwnRailItem = (projectId: string) => railItemById(projectItemId(projectId)) !== undefined;
watch([() => route.fullPath, selectedItemId], () => {
	const projectId = route.params.projectId;
	if (selectedItemId.value !== PROJECTS_ITEM_ID || isFullViewPage.value) return;
	if (typeof projectId !== 'string' || hasOwnRailItem(projectId)) return;
	lastProjectsPage.value = { projectId, path: route.fullPath };
});

// A saved page can go stale: its project can leave the list, or an update can remove the page,
// so the path no longer opens a page of the project.
function canReturnTo(page: { projectId: string; path: string }) {
	if (hasOwnRailItem(page.projectId)) return false;
	if (!projects.value.some((project) => project.id === page.projectId)) return false;
	return router.resolve(page.path).params.projectId === page.projectId;
}

// Projects opens its last page, or the workflows of the first project in its list. The click
// keeps the page while Projects is already the selected item, and on a full-view page, such
// as a shared workflow, so it does not move the user away.
function openProjectsPage() {
	if (selectedItemId.value === PROJECTS_ITEM_ID || isFullViewPage.value) return;
	const last = lastProjectsPage.value;
	const target = last && canReturnTo(last) ? last.path : projects.value[0]?.to;
	if (last && target !== last.path) lastProjectsPage.value = null;
	if (!target || router.resolve(target).fullPath === route.fullPath) return;
	keepProjectsPanel = true;
	void router.push(target);
}

const favoritesStore = useFavoritesStore();
const toast = useToast();

async function setProjectPinned(projectId: string, pinned: boolean) {
	if (favoritesStore.isFavorite(projectId, 'project') === pinned) return;
	// The current project gets its own rail item, which would take over the docked Projects list.
	if (dockedItemId.value === PROJECTS_ITEM_ID) pinnedItemId.value = PROJECTS_ITEM_ID;
	try {
		await favoritesStore.toggleFavorite(projectId, 'project');
	} catch (error) {
		toast.showError(error, i18n.baseText('appNavigation.projects.pinError'));
	}
}

function onTogglePin(project: AppNavProject) {
	void setProjectPinned(project.id, !project.isPinned);
}

// A project dragged from the Projects panel pins to the rail where it is dropped.
const pinDrag = useProjectPinDrag();
const isDropTarget = ref(false);
const canDropProject = computed(() => {
	const project = pinDrag.draggedProject.value;
	return project !== null && !railItems.value.some((item) => item.id === projectItemId(project.id));
});
watch(canDropProject, (canDrop) => {
	if (!canDrop) isDropTarget.value = false;
});

function onRailDragOver(event: DragEvent) {
	if (!canDropProject.value || !event.dataTransfer) return;
	event.preventDefault();
	event.dataTransfer.dropEffect = 'link';
	isDropTarget.value = true;
}

function onRailDragLeave(event: DragEvent) {
	const next = event.relatedTarget;
	if (
		next instanceof Node &&
		event.currentTarget instanceof Node &&
		event.currentTarget.contains(next)
	)
		return;
	isDropTarget.value = false;
}

function onRailDrop(event: DragEvent) {
	const projectId = pinDrag.projectIdOf(event);
	isDropTarget.value = false;
	pinDrag.endDrag();
	if (!projectId) return;
	event.preventDefault();
	void setProjectPinned(projectId, true);
}

async function onUnfavorite(link: AppNavLink) {
	if (!link.favorite) return;
	await favoritesStore.toggleFavorite(link.favorite.resourceId, link.favorite.resourceType);
}

function onLinkNavigate(link: AppNavLink, event?: Event) {
	link.action?.();
	// Only a plain click on a link to another page navigates here, and the next route change
	// clears the flag. A modifier click opens a new tab and leaves this route as it is.
	const isPlainClick =
		!(event instanceof MouseEvent) ||
		(event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey);
	keepProjectsPanel =
		isPlainClick &&
		isDocked.value &&
		panelItemId.value === PROJECTS_ITEM_ID &&
		link.to !== undefined &&
		router.resolve(link.to).fullPath !== route.fullPath;
	// A starred workflow can live in any project, so it opens without a current project.
	if (link.favorite?.resourceType === 'workflow') projectsStore.setCurrentProject(null);
	if (link.id === 'new-chat') {
		agentTelemetry.trackClickedSidebarItem({ item: 'new_chat' });
	} else if (link.chat) {
		agentTelemetry.trackClickedSidebarItem({
			item: 'chat',
			chatType: link.chat.kind === 'agent' ? 'agent' : 'assistant',
		});
	}
}

function openCommandBar(event: MouseEvent) {
	event.stopPropagation();
	void nextTick(() => {
		document.dispatchEvent(
			new KeyboardEvent('keydown', {
				key: 'k',
				code: 'KeyK',
				metaKey: true,
				bubbles: true,
				cancelable: true,
			}),
		);
	});
}

useKeybindings({ bracketleft: () => toggle() });

// Recent chats for the Assistant panel. Split so a flag turning on later only fetches
// agent threads, not the Instance AI list too.
const isAssistantAvailable = useInstanceAiAvailable();
// Variant C keeps agents out of the chat list.
const isAgentsInChat = useAgentsInChat();
const instanceAiStore = useInstanceAiStore();
const instanceAiSettingsStore = useInstanceAiSettingsStore();
const agentThreadsStore = useAgentN8nChatThreadsStore();
const assistantAgentThreadsStore = useAssistantAgentThreadsStore();

function loadChats({ threads = true }: { threads?: boolean } = {}) {
	if (!isAssistantAvailable.value) return;
	if (threads) void instanceAiStore.loadThreads();
	if (isAgentsInChat.value) void agentThreadsStore.fetchRecent(AGENT_N8N_CHAT_RECENT_THREADS_LIMIT);
	if (instanceAiSettingsStore.isAssistantAgentEnabled)
		void assistantAgentThreadsStore.fetchRecent();
}

watch(isAssistantAvailable, () => loadChats(), { immediate: true });
watch([isAgentsInChat, () => instanceAiSettingsStore.isAssistantAgentEnabled], () =>
	loadChats({ threads: false }),
);
// Another tab can start a chat; refresh the list when the user comes back to this one.
useDocumentVisibility().onDocumentVisible(() => loadChats());

// The panel shows the Inbox list itself, and the rail marks the Inbox while items are open.
const InboxNavList = defineAsyncComponent(loadInboxNavList);
const inboxStore = useInboxStore();
// The Inbox page resets the store on entry, so the count is unknown while it reloads. The dot
// keeps the last known count instead of blinking out.
const lastOpenInboxCount = ref(0);
watch(
	() => inboxStore.openCount,
	(count) => {
		if (count !== null) lastOpenInboxCount.value = count;
	},
	{ immediate: true },
);
const hasOpenInboxItems = computed(() => lastOpenInboxCount.value > 0);
function loadInboxSummary() {
	if (inboxStore.enabled) void inboxStore.fetchSummary();
}
onMounted(loadInboxSummary);
useDocumentVisibility().onDocumentVisible(loadInboxSummary);

/** A pull or an applied package can create and delete projects behind the navigation. */
async function reloadMyProjects() {
	await projectsStore.getMyProjects();
}

// The Overview panel links to "Shared with you" only when the instance has another user.
const usersStore = useUsersStore();

onBeforeMount(() => {
	void usersStore.fetchUsers({ filter: { isPending: false }, take: 2 });
	sourceControlEventBus.on('pull', reloadMyProjects);
	promotionEventBus.on('applied', reloadMyProjects);
	promotionEventBus.on('projectRemoved', reloadMyProjects);
});

// A panel carried over from the previous layout stays only while the pointer is still on the
// navigation. The new navigation mounts off screen first, so it cannot read the hover state,
// and the pointer may have moved to the page meanwhile without a leave event. The next
// pointer move tells where the pointer is.
const navigationRef = useTemplateRef<HTMLElement>('navigation');
function onFirstPointerMove(event: PointerEvent) {
	const target = event.target;
	if (!(target instanceof Node) || !navigationRef.value?.contains(target)) peek.onLeave();
}
onMounted(() => {
	if (peek.peekItemId.value === null) return;
	document.addEventListener('pointermove', onFirstPointerMove, { once: true });
});
onBeforeUnmount(() => document.removeEventListener('pointermove', onFirstPointerMove));

// A click outside the navigation closes a floating panel. A panel that keyboard focus opened
// needs this: a click on a part of the page that takes no focus sends no focus-out to close it.
// During a layout change two navigations share the panel, so a click in either one counts as
// inside.
useEventListener(
	document,
	'pointerdown',
	(event: PointerEvent) => {
		if (isDocked.value || peek.peekItemId.value === null || isSwitcherOpen.value) return;
		const target = event.target;
		if (target instanceof Element && target.closest('[data-app-navigation]')) return;
		peek.close();
	},
	{ capture: true },
);

onBeforeUnmount(() => {
	sourceControlEventBus.off('pull', reloadMyProjects);
	promotionEventBus.off('applied', reloadMyProjects);
	promotionEventBus.off('projectRemoved', reloadMyProjects);
});
</script>

<template>
	<div
		id="side-menu"
		ref="navigation"
		data-app-navigation
		:data-docked="isDocked"
		:class="[
			$style.navigation,
			{ [$style.expanded]: isExpanded, [$style.withRailLabels]: showRailLabels },
		]"
		data-test-id="app-navigation"
		@focusout="onFocusOut"
		@keydown.esc="peek.close"
	>
		<ProjectSettingsNavSwitch />
		<div
			:class="[$style.rail, { [$style.railLabeled]: showRailLabels }]"
			data-test-id="app-nav-rail"
			@mouseenter="onNavigationEnter"
			@mouseleave="onNavigationLeave"
			@dragover="onRailDragOver"
			@dragleave="onRailDragLeave"
			@drop="onRailDrop"
		>
			<!-- Lines up with the panel's header, and keeps its place whether the rail has names or not. -->
			<div v-if="isProjectsInRail" :class="$style.railHeader">
				<N8nTooltip
					:content="
						showRailLabels
							? i18n.baseText('mainSidebar.state.collapse')
							: i18n.baseText('mainSidebar.state.expand')
					"
					placement="right"
					:show-after="300"
				>
					<button
						type="button"
						:class="[$style.railItem, $style.railToggle]"
						:aria-label="
							showRailLabels
								? i18n.baseText('mainSidebar.state.collapse')
								: i18n.baseText('mainSidebar.state.expand')
						"
						:aria-expanded="showRailLabels"
						data-test-id="app-nav-rail-toggle"
						@mouseenter="peek.onLeave()"
						@click="toggleRailLabels"
					>
						<N8nIcon icon="panel-left" size="large" />
					</button>
				</N8nTooltip>
			</div>
			<template v-for="block in railBlocks" :key="block.id">
				<div v-if="block.id === 'lists'" :class="$style.divider" role="separator" />
				<div
					:ref="block.id === 'lists' ? setRailProjects : undefined"
					:class="[$style.railGroup, { [$style.railProjects]: block.id === 'lists' }]"
					v-bind="block.id === 'lists' ? scrollMaskAttrs : {}"
				>
					<template v-for="(section, index) in block.sections" :key="section.id">
						<div v-if="index > 0 && !showRailLabels" :class="$style.divider" role="separator" />
						<N8nText
							v-if="showRailLabels && section.title"
							tag="div"
							size="small"
							bold
							color="text-light"
							:class="[$style.railHeading, { [$style.railHeadingAfter]: index > 0 }]"
							:data-test-id="`app-nav-rail-heading-${section.id}`"
						>
							{{ section.title }}
						</N8nText>
						<N8nTooltip
							v-if="
								section.id === 'project' && isProjectsInRail && showCreateProject && !isRailGrouped
							"
							:content="
								createProjectDisabledReason ?? i18n.baseText('projects.menu.create.project')
							"
							placement="right"
							:disabled="showRailLabels && !createProjectDisabledReason"
							:show-after="300"
						>
							<button
								type="button"
								:class="[
									$style.railItem,
									{ [$style.railItemDisabled]: createProjectDisabledReason },
								]"
								:aria-label="i18n.baseText('projects.menu.create.project')"
								:aria-disabled="createProjectDisabledReason ? 'true' : undefined"
								data-test-id="app-nav-create-project"
								@mouseenter="onNavigationLeave()"
								@click="onCreateProject"
							>
								<ProjectIcon
									:icon="{ type: 'icon', value: 'plus' }"
									size="small"
									border-less
									color="text-dark"
								/>
								<span v-if="showRailLabels" :class="$style.railLabel">
									{{ i18n.baseText('projects.menu.create.project') }}
								</span>
							</button>
						</N8nTooltip>
						<N8nTooltip
							v-for="item in section.items"
							:key="item.id"
							:content="item.label"
							placement="right"
							:disabled="showRailLabels || (!isDocked && !item.link)"
							:show-after="300"
						>
							<!-- An item without a page, such as Projects, is a button that opens its panel. -->
							<component
								:is="item.to ? RouterLink : 'button'"
								:to="item.to"
								:type="item.to ? undefined : 'button'"
								:class="[
									$style.railItem,
									{
										[$style.railItemActive]: isRailItemActive(item),
										[$style.railItemPeeked]:
											!isRailItemActive(item) &&
											(isDocked ? item.id === dockedItemId : item.id === peek.peekItemId.value),
									},
								]"
								:aria-label="item.label"
								:aria-current="
									(item.link ? item.link.active : item.id === activeItemId) ? 'page' : undefined
								"
								:aria-expanded="item.to ? undefined : isDocked && item.id === dockedItemId"
								:data-test-id="item.testId"
								:data-item-id="item.id"
								@mouseenter="item.link ? peek.onLeave() : peek.onItemEnter(item.id)"
								@focus="item.link ? peek.close() : peek.onItemEnter(item.id)"
								@click="onRailItemClick(item)"
							>
								<ProjectIcon
									:icon="railIcon(item.icon, isRailItemActive(item))"
									size="small"
									border-less
									color="text-dark"
								/>
								<span v-if="showRailLabels" :class="$style.railLabel">{{ item.label }}</span>
								<span
									v-if="item.id === INBOX_ITEM_ID && hasOpenInboxItems"
									:class="$style.railDot"
									data-test-id="app-nav-inbox-dot"
								/>
							</component>
						</N8nTooltip>
						<!-- Shows where a project dragged from the Projects panel lands. -->
						<div
							v-if="section.id === 'project' && canDropProject && pinDrag.draggedProject.value"
							:class="[$style.railItem, $style.dropSlot, { [$style.dropSlotOver]: isDropTarget }]"
							:aria-label="i18n.baseText('appNavigation.projects.dropHint')"
							data-test-id="app-nav-drop-slot"
						>
							<ProjectIcon
								:icon="pinDrag.draggedProject.value.icon"
								size="small"
								border-less
								color="text-dark"
							/>
						</div>
					</template>
				</div>
			</template>
			<div :class="$style.account">
				<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users) -->
				<McpDiscoveryEntry
					placement="sidebar"
					:collapsed="!showRailLabels"
					@mouseenter="peek.onLeave()"
				/>
				<!-- EOF Experiment cleanup -->
				<N8nTooltip
					v-if="isInsightsAvailable"
					:content="i18n.baseText('mainSidebar.insights')"
					placement="right"
					:disabled="showRailLabels"
					:show-after="300"
				>
					<RouterLink
						:to="{ name: VIEWS.INSIGHTS }"
						:class="[
							$style.railItem,
							{ [$style.railItemActive]: isInsightsActive && pagelessItemId === null },
						]"
						:aria-label="i18n.baseText('mainSidebar.insights')"
						:aria-current="isInsightsActive ? 'page' : undefined"
						data-test-id="app-nav-insights"
						@mouseenter="peek.onLeave()"
						@click="onInsightsClick"
					>
						<ProjectIcon
							:icon="{ type: 'icon', value: 'chart-column-decreasing' }"
							size="small"
							border-less
							color="text-dark"
						/>
						<span v-if="showRailLabels" :class="$style.railLabel">
							{{ i18n.baseText('mainSidebar.insights') }}
						</span>
					</RouterLink>
				</N8nTooltip>
				<N8nTooltip
					v-for="item in footerItems"
					:key="item.id"
					:content="item.label"
					placement="right"
					:disabled="!isDocked || showRailLabels"
					:show-after="300"
				>
					<RouterLink
						:to="item.to"
						:class="[
							$style.railItem,
							{
								[$style.railItemActive]: item.id === selectedItemId,
								[$style.railItemPeeked]: !isDocked && item.id === peek.peekItemId.value,
							},
						]"
						:aria-label="item.label"
						:aria-current="item.id === activeItemId ? 'page' : undefined"
						:data-test-id="item.testId"
						:data-item-id="item.id"
						@mouseenter="peek.onItemEnter(item.id)"
						@focus="peek.onItemEnter(item.id)"
						@click="onRailItemClick(item)"
					>
						<ProjectIcon
							:icon="railIcon(item.icon, item.id === selectedItemId)"
							size="small"
							border-less
							color="text-dark"
						/>
						<span v-if="showRailLabels" :class="$style.railLabel">{{ item.label }}</span>
					</RouterLink>
				</N8nTooltip>
				<!-- The lock links to the docs, so the tooltip holds only text. -->
				<N8nTooltip
					v-if="sourceControlStore.preferences.branchReadOnly"
					:content="i18n.baseText('appNavigation.readOnly.tooltip')"
					placement="right"
					as-child
				>
					<a
						:href="PROTECTED_INSTANCE_DOCS_URL"
						target="_blank"
						rel="noopener noreferrer"
						:class="$style.readOnly"
						:aria-label="i18n.baseText('appNavigation.readOnly.tooltip')"
						data-test-id="read-only-env-icon"
						@mouseenter="peek.onLeave()"
					>
						<N8nIcon icon="lock" size="small" />
					</a>
				</N8nTooltip>
				<MainSidebarSourceControl
					:class="$style.sourceControl"
					:is-collapsed="!showRailLabels"
					@mouseenter="peek.onLeave()"
				/>
				<div :class="$style.divider" role="separator" />
				<MainSidebarAccountMenu :is-collapsed="!showRailLabels" :show-divider="false" rail />
			</div>
		</div>

		<!-- Keyboard focus stays on the strip's links, so only the pointer opens the panel from it. -->
		<nav
			v-if="stripProject"
			:class="$style.strip"
			:aria-label="
				i18n.baseText('appNavigation.strip.label', { interpolate: { project: stripProject.label } })
			"
			data-test-id="app-nav-strip"
			@mouseenter="stripItemId && peek.onItemEnter(stripItemId)"
			@mouseleave="onNavigationLeave"
		>
			<div :class="$style.stripHeader">
				<ProjectIcon :icon="stripProject.icon" size="small" />
			</div>
			<div :class="$style.railGroup">
				<RouterLink
					v-for="link in stripLinks.pages"
					:key="link.id"
					:to="link.to ?? ''"
					:class="[$style.railItem, { [$style.railItemActive]: link.active }]"
					:aria-label="link.label"
					:aria-current="link.active ? 'page' : undefined"
					data-test-id="app-nav-strip-link"
					@click="onLinkNavigate(link)"
				>
					<ProjectIcon
						:icon="railIcon({ type: 'icon', value: link.icon }, link.active)"
						size="small"
						border-less
						color="text-dark"
					/>
				</RouterLink>
			</div>
			<template v-if="stripLinks.settings">
				<div :class="$style.divider" role="separator" />
				<RouterLink
					:to="stripLinks.settings.to ?? ''"
					:class="[$style.railItem, { [$style.railItemActive]: stripLinks.settings.active }]"
					:aria-label="stripLinks.settings.label"
					:aria-current="stripLinks.settings.active ? 'page' : undefined"
					data-test-id="app-nav-strip-link"
					@click="onLinkNavigate(stripLinks.settings)"
				>
					<ProjectIcon
						:icon="
							railIcon(
								{ type: 'icon', value: stripLinks.settings.icon },
								stripLinks.settings.active,
							)
						"
						size="small"
						border-less
						color="text-dark"
					/>
				</RouterLink>
			</template>
		</nav>

		<div v-if="isDocked && panelItem" :class="$style.docked" data-test-id="app-nav-docked">
			<AppNavigationPanel
				:title="panelTitle"
				:back="panelArea?.back"
				:owner="panelItem.id"
				:show-logo="panelItem.id === ASSISTANT_ITEM_ID"
				:sections="panelSections"
				:is-expanded="true"
				:pinnable="isProjectsInRail"
				@toggle="toggle"
				@search="openCommandBar"
				@navigate="onLinkNavigate"
				@unfavorite="onUnfavorite"
			>
				<template v-if="panelProject" #title>
					<ProjectSwitcher
						:project="panelProject"
						:projects="projects"
						:favorites="favorites"
						:show-create="showCreateProject"
						:create-disabled-reason="createProjectDisabledReason"
						@select="onSwitchProject"
						@open="onOpenFavorite"
						@create="onCreateProject"
						@update:open="onSwitcherOpen"
					/>
				</template>
				<!-- A slot always counts as given, so the v-if sits on the template. -->
				<template v-if="panelItem.id === INBOX_ITEM_ID" #default>
					<InboxNavList />
				</template>
				<template v-else-if="panelItem.id === PROJECTS_ITEM_ID" #default>
					<ProjectsNavList
						:projects="projects"
						:favorites="favorites"
						:show-create="showCreateProject"
						:create-disabled-reason="createProjectDisabledReason"
						@navigate="onLinkNavigate"
						@create="onCreateProject"
						@toggle-favorite="onTogglePin"
						@unfavorite="onUnfavorite"
					/>
				</template>
			</AppNavigationPanel>
		</div>

		<Transition
			:enter-from-class="$style.floatingHidden"
			:leave-to-class="$style.floatingHidden"
			:enter-active-class="$style.floatingEntering"
			:leave-active-class="$style.floatingLeaving"
		>
			<div
				v-if="!isDocked && panelItem"
				ref="floating"
				:class="[$style.floating, { [$style.floatingFromStrip]: stripProject }]"
				data-test-id="app-nav-floating"
				@mouseenter="onNavigationEnter"
				@mouseleave="onNavigationLeave"
			>
				<AppNavigationPanel
					:title="panelTitle"
					:back="panelArea?.back"
					:owner="panelItem.id"
					:show-logo="panelItem.id === ASSISTANT_ITEM_ID"
					:sections="panelSections"
					:is-expanded="false"
					:pinnable="isProjectsInRail"
					@toggle="toggle"
					@search="openCommandBar"
					@navigate="onLinkNavigate"
					@unfavorite="onUnfavorite"
				>
					<template v-if="panelProject" #title>
						<ProjectSwitcher
							:project="panelProject"
							:projects="projects"
							:favorites="favorites"
							:show-create="showCreateProject"
							:create-disabled-reason="createProjectDisabledReason"
							@select="onSwitchProject"
							@open="onOpenFavorite"
							@create="onCreateProject"
							@update:open="onSwitcherOpen"
						/>
					</template>
					<!-- A slot always counts as given, so the v-if sits on the template. -->
					<template v-if="panelItem.id === INBOX_ITEM_ID" #default>
						<InboxNavList />
					</template>
					<template v-else-if="panelItem.id === PROJECTS_ITEM_ID" #default>
						<ProjectsNavList
							:projects="projects"
							:favorites="favorites"
							:show-create="showCreateProject"
							:create-disabled-reason="createProjectDisabledReason"
							@navigate="onLinkNavigate"
							@create="onCreateProject"
							@toggle-favorite="onTogglePin"
							@unfavorite="onUnfavorite"
						/>
					</template>
				</AppNavigationPanel>
			</div>
		</Transition>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/mixins';

// Match the constants in `appNavigation.constants.ts`.
$rail-width: 52px;
$rail-width-labeled: 200px;
$panel-width: 240px;
// The floating panel opens on hover many times a day, so it lands faster than `snappy`
// and closes faster still: closing is the app's response, not something to watch.
$peek-enter-duration: calc(var(--duration--snappy) * 0.75);
$peek-exit-duration: calc(var(--duration--snappy) * 0.5);
$peek-easing: var(--easing--ease-out-quint);

.navigation {
	--app-nav--rail-width: #{$rail-width};

	position: relative;
	// The rail color shows behind the rounded corners of the docked panel, on every layout.
	background-color: var(--app-shell--rail--color--background);
	display: flex;
	height: 100%;
}

.rail {
	// The account avatar rings its unread dot with the menu background.
	--menu--color--background: var(--app-shell--rail--color--background);

	background-color: var(--app-shell--rail--color--background);
	display: flex;
	flex-direction: column;
	align-items: center;
	width: $rail-width;
	flex: none;
	padding-top: var(--spacing--2xs);
}

// The floating panel opens next to the wider rail.
.withRailLabels {
	--app-nav--rail-width: #{$rail-width-labeled};
}

// The rail with names: each item keeps its icon where it was and gains its name after it.
.railLabeled {
	width: $rail-width-labeled;
	align-items: stretch;
	padding-inline: calc((#{$rail-width} - var(--spacing--xl)) / 2);

	.railGroup,
	.account {
		align-items: stretch;
	}

	.railItem {
		width: 100%;
		justify-content: flex-start;
		gap: var(--spacing--3xs);
		padding-inline: var(--spacing--4xs);
	}

	.railDot {
		inset-inline-start: calc(var(--spacing--xl) - var(--spacing--3xs) - var(--spacing--2xs));
		inset-inline-end: auto;
	}

	.divider {
		width: auto;
		margin-inline: var(--spacing--4xs);
	}

	.readOnly {
		align-self: center;
	}
}

// Names the favorites and the projects while the rail shows names, as the panel names its sections.
.railHeading {
	padding: var(--spacing--4xs);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.railHeadingAfter {
	margin-top: var(--spacing--xs);
}

// As tall as the panel's header, which the rail's padding would otherwise push down.
.railHeader {
	display: flex;
	align-items: center;
	flex: none;
	height: var(--spacing--2xl);
	margin-top: calc(var(--spacing--2xs) * -1);

	> span {
		display: flex;
	}
}

.railToggle {
	color: var(--text-color--subtler);

	// A square button, not a full-width row like the items with names.
	.railLabeled & {
		width: var(--spacing--xl);
		justify-content: center;
		padding-inline: 0;
	}

	&:hover,
	&:focus-visible {
		color: var(--text-color);
	}
}

.railLabel {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	text-align: start;
	color: var(--text-color);
	font-size: var(--font-size--sm);
}

.railItemDisabled {
	opacity: 0.5;
	cursor: not-allowed;
}

.railGroup {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--4xs);

	// Tooltips wrap each item in a span.
	> span {
		display: flex;
	}
}

// Many projects scroll inside the rail; the account menu stays at the bottom.
.railProjects {
	flex: 0 1 auto;
	min-height: 0;
	overflow-y: auto;
	scrollbar-width: none;
	padding-bottom: var(--spacing--2xs);
	@include mixins.scroll-mask-when-y;
}

.railItem {
	position: relative;
	display: flex;
	padding: 0;
	border: none;
	// A button sets its own font; the icons size themselves from the font.
	font: inherit;
	cursor: pointer;
	align-items: center;
	justify-content: center;
	width: var(--spacing--xl);
	height: var(--spacing--xl);
	border-radius: var(--radius);
	color: var(--text-color--subtle);

	// A rail item is a link, and the app-wide link style colors a pressed link. An icon
	// without a usable color would take that color.
	&:active {
		color: var(--text-color--subtle);
	}

	// The state color tints the item, and the dot's ring repeats it to match the item.
	--rail-item--state-color: transparent;
	background-color: var(--rail-item--state-color);

	&:hover,
	&.railItemPeeked {
		--rail-item--state-color: var(--background--hover);
	}

	&.railItemActive {
		--rail-item--state-color: var(--background--active);
	}

	@include focus.focus-visible-ring-offset;
}

// Marks the Inbox while it has open items. The ring cuts it out of the icon.
.railDot {
	position: absolute;
	top: var(--spacing--3xs);
	inset-inline-end: var(--spacing--3xs);
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	border-radius: 50%;
	background-color: var(--color--pink-600);
	// The state colors are see-through, so the ring lays the item's tint over the rail color.
	box-shadow:
		0 0 0 var(--border-width, 1px) var(--rail-item--state-color),
		0 0 0 var(--border-width, 1px) var(--app-shell--rail--color--background);
	transition: box-shadow var(--duration--snappy) var(--easing--ease-out);
	pointer-events: none;
}

// Matches the lock on the logo of the old sidebar: the instance is read-only.
.readOnly {
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--md);
	height: var(--spacing--md);
	margin: var(--spacing--4xs) 0;
	border-radius: var(--radius--sm);
	color: var(--icon-color--warning);
	background-color: var(--background--warning);
	border: var(--border-width) solid var(--border-color--warning);

	@include focus.focus-visible-ring-offset;
}

// The branch and the pull and push buttons stack in the rail width.
.sourceControl {
	width: 100%;
}

// The place a dragged project takes in the rail
.dropSlot {
	border: var(--border-width, 1px) dashed var(--border-color);
	opacity: 0.6;
	transition:
		opacity var(--duration--snappy) var(--easing--ease-out),
		border-color var(--duration--snappy) var(--easing--ease-out);
}

.dropSlotOver {
	--rail-item--state-color: var(--background--hover);
	border-color: var(--border-color--strong);
	opacity: 1;
}

.divider {
	flex: none;
	width: var(--spacing--md);
	height: var(--border-width);
	margin: var(--spacing--2xs) 0;
	background-color: var(--border-color);
}

.account {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--4xs);
	margin-top: auto;
	padding-top: var(--spacing--2xs);
	// The same room under the avatar as above the first item.
	padding-bottom: var(--spacing--2xs);
}

.docked {
	width: $panel-width;
	flex: none;
	min-height: 0;
	background-color: var(--app-shell--nav-panel--color--background);
	// With the content, the panel forms one surface above the rail.
	border-start-start-radius: var(--app-shell--surface--radius);
	border-end-start-radius: var(--app-shell--surface--radius);
	box-shadow: var(--app-shell--surface--shadow);
	// A hairline between the panel and the content, which differ only slightly in tone.
	border-inline-end: var(--border-width, 1px) solid var(--border-color--subtle);
}

// The unpinned panel folded to the rail's width. It forms one surface with the content, as the
// docked panel does.
.strip {
	display: flex;
	flex-direction: column;
	align-items: center;
	width: $rail-width;
	flex: none;
	min-height: 0;
	overflow-y: auto;
	scrollbar-width: none;
	// Balances the hairline on the trailing side, so the icons sit in the middle of the strip.
	padding-inline-start: var(--border-width, 1px);
	padding-bottom: var(--spacing--2xs);
	background-color: var(--app-shell--nav-panel--color--background);
	border-start-start-radius: var(--app-shell--surface--radius);
	border-end-start-radius: var(--app-shell--surface--radius);
	box-shadow: var(--app-shell--surface--shadow);
	border-inline-end: var(--border-width, 1px) solid var(--border-color--subtle);
}

// As tall as the panel's header, so the page icons line up with the rail items beside them.
.stripHeader {
	display: flex;
	align-items: center;
	justify-content: center;
	flex: none;
	height: var(--spacing--2xl);
}

.floating {
	position: absolute;
	// Above the content, which sits above the rail to cast its shadow.
	z-index: 3;
	// The same gap on the top, bottom and rail side, so the panel floats evenly.
	--floating-panel--gap: var(--spacing--3xs);
	top: var(--floating-panel--gap);
	bottom: var(--floating-panel--gap);
	inset-inline-start: calc(var(--app-nav--rail-width) + var(--floating-panel--gap));
	width: $panel-width;
	border: 0.5px solid var(--app-shell--panel--border-color);
	border-radius: var(--radius--sm);
	background-color: var(--app-shell--nav-panel--color--background);
	box-shadow: var(--shadow--md);
	overflow: hidden;
}

.floatingEntering {
	transition:
		opacity $peek-enter-duration $peek-easing,
		transform $peek-enter-duration $peek-easing;
}

.floatingLeaving {
	transition:
		opacity $peek-exit-duration $peek-easing,
		transform $peek-exit-duration $peek-easing;
}

.floatingHidden {
	--floating--offset: calc(var(--spacing--3xs) * -1);
	opacity: 0;
	transform: translateX(var(--floating--offset));

	// The panel sits at the inline start, so in a right-to-left layout it slides in from the right.
	// Only the offset changes here, so the reduced-motion rule below still drops the movement.
	[dir='rtl'] & {
		--floating--offset: var(--spacing--3xs);
	}
}

// Over the strip, the panel takes the strip's place and widens out of it.
.floatingFromStrip {
	top: 0;
	bottom: 0;
	inset-inline-start: var(--app-nav--rail-width);
	border: none;
	border-radius: 0;
	border-start-start-radius: var(--app-shell--surface--radius);
	border-end-start-radius: var(--app-shell--surface--radius);
	border-inline-end: var(--border-width, 1px) solid var(--border-color--subtle);
	// Leaves room on the trailing side for the shadow.
	clip-path: inset(0 calc(var(--spacing--2xl) * -1) 0 0);

	&.floatingEntering {
		transition: clip-path $peek-enter-duration $peek-easing;
	}

	&.floatingLeaving {
		transition: clip-path $peek-exit-duration $peek-easing;
	}

	&.floatingHidden {
		opacity: 1;
		transform: none;
		clip-path: inset(0 calc(100% - #{$rail-width}) 0 0);
	}
}

@media (prefers-reduced-motion: reduce) {
	.railItem,
	.railDot,
	.dropSlot {
		transition: none;
	}

	// Keeps the fade, which tells that the panel opens, and drops the movement.
	.floatingHidden {
		transform: none;
	}

	.floatingFromStrip {
		&.floatingEntering {
			transition: opacity $peek-enter-duration $peek-easing;
		}

		&.floatingLeaving {
			transition: opacity $peek-exit-duration $peek-easing;
		}

		&.floatingHidden {
			opacity: 0;
			clip-path: inset(0 calc(var(--spacing--2xl) * -1) 0 0);
		}
	}
}
</style>
