<script setup lang="ts">
import {
	computed,
	nextTick,
	onBeforeMount,
	onBeforeUnmount,
	onMounted,
	ref,
	useTemplateRef,
	watch,
} from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { StorageSerializers, useEventListener, useLocalStorage } from '@vueuse/core';
import {
	N8nIcon,
	N8nResizeWrapper,
	N8nTooltip,
	isBrandIcon,
	updatedIconSet,
	withBrandIconStyle,
	type IconOrEmoji,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { VIEWS } from '@n8n/frontend-constants/views';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { useGlobalEntityCreation } from '@/app/composables/useGlobalEntityCreation';
import { promotionEventBus } from '@n8n/frontend-module-promotions';
import { useUIStore } from '@/app/stores/ui.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { useKeybindings } from '@/app/composables/useKeybindings';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { useDocumentVisibility } from '@/app/composables/useDocumentVisibility';
import MainSidebarAccountMenu from '@/app/components/MainSidebarAccountMenu.vue';
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import McpDiscoveryEntry from '@/experiments/surfaceMcpToClaudeTrialUsers/McpDiscoveryEntry.vue';
// EOF Experiment cleanup
import ProjectIcon from '@/features/collaboration/projects/components/ProjectIcon.vue';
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
import { useInboxStore } from '@n8n/frontend-module-inbox';
import AppNavigationPanel from './AppNavigationPanel.vue';
import AppNavigationSidebar from './AppNavigationSidebar.vue';
import {
	APP_NAV_LABELED_RAIL_WIDTH,
	APP_NAV_OVERLAY_CLOSE_DELAY,
	APP_NAV_PANEL_WIDTH,
	APP_NAV_RAIL_WIDTH,
	APP_NAV_SIDEBAR_COLLAPSE_DISTANCE,
	APP_NAV_SIDEBAR_MAX_WIDTH,
	APP_NAV_SIDEBAR_MIN_WIDTH,
} from './appNavigation.constants';
import SourceControlRailButton from './SourceControlRailButton.vue';
import {
	ASSISTANT_ITEM_ID,
	INBOX_ITEM_ID,
	OVERVIEW_ITEM_ID,
	PROJECTS_ITEM_ID,
	projectItemId,
	useAppNavigation,
	type AppNavLink,
	type AppNavRailItem,
} from './useAppNavigation';
import { useNavigationPeek } from './useNavigationPeek';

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

// Creating a project opens its settings, as the create menu of the old sidebar did.
const globalEntityCreation = useGlobalEntityCreation();
const pageRedirectionHelper = usePageRedirectionHelper();
const showCreateProject = computed(() => projectsStore.isTeamProjectFeatureEnabled);
// Only the project quota sends the user to the upgrade page. Without permission, or on a
// protected instance, the create row is disabled and says why.
const createProjectDisabledReason = computed(() => {
	if (!projectsStore.hasPermissionToCreateProjects) {
		return i18n.baseText('projects.create.permissionDenied');
	}
	if (sourceControlStore.preferences.branchReadOnly) {
		return i18n.baseText('readOnlyEnv.cantAdd.project');
	}
	return undefined;
});
function onCreateProject() {
	if (createProjectDisabledReason.value) return;
	if (!projectsStore.hasTeamProjectQuota) {
		void pageRedirectionHelper.goToUpgrade('rbac', 'upgrade-rbac');
		return;
	}
	void globalEntityCreation.createProject('navigation_rail');
}

function onInsightsClick() {
	telemetry.track('User clicked insights link from side menu');
}
const uiStore = useUIStore();
const agentTelemetry = useAgentTelemetry();

const {
	railItems,
	activeItemId,
	isSolo,
	isFullViewPage,
	sectionsFor,
	railItemById,
	projects,
	panelOverride,
	settingsPanel,
	selectSettingsLink,
} = useAppNavigation();

// The settings list has no rail item, so it docks under its own id.
const SETTINGS_PANEL_ID = 'settings';

const isExpanded = computed(() => !(uiStore.sidebarMenuCollapsed ?? false));
// The collapsed rail shows icons only. Its names show as tooltips.
const railLabelsShown = computed(() => false);
const railLargeIcons = computed(() => uiStore.railLargeIcons);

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

// One sidebar lists every item and the pages of the open item. Collapsed, it leaves only the
// rail of icons, and hovering an item floats its panel. A settings page always shows the
// whole sidebar with the settings pages, whatever the collapse setting.
const isDocked = computed(() => settingsPanel.value !== null || isExpanded.value);
// The settings pages lead back out to the home page.
const homeBack = computed(() => ({
	label: i18n.baseText('appNavigation.back.home'),
	to: { name: VIEWS.HOMEPAGE },
}));
// A pinned item can leave the rail without a navigation, such as an unstarred project.
watch(railItems, (items) => {
	if (pinnedItemId.value !== null && !items.some((item) => item.id === pinnedItemId.value)) {
		pinnedItemId.value = null;
	}
});
const peek = useNavigationPeek({
	enabled: () => !isDocked.value,
	carryOver: true,
	closeDelay: APP_NAV_OVERLAY_CLOSE_DELAY,
});

// Collapsed, hovering the rail floats the whole sidebar over the page. It is the same sidebar
// as the docked one, so it has the same rows and actions. It uses the peek with one id.
const SIDEBAR_OVERLAY_ID = 'sidebar';
const isOverlayOpen = computed(
	() => !isDocked.value && peek.peekItemId.value === SIDEBAR_OVERLAY_ID,
);
const overlayRef = ref<HTMLElement | null>(null);
const OVERLAY_POPUP_SELECTOR = '[role="menu"], [role="dialog"], [data-reka-popper-content-wrapper]';

// The overlay covers the rail. When Escape closes it, the pointer is on the rail again, and
// the rail must not open it again until the pointer leaves.
let isRailOpenSuppressed = false;

function onRailEnter(event: MouseEvent) {
	// A drag that crosses the rail, for example on the canvas, opens nothing.
	if (event.buttons !== 0 || isRailOpenSuppressed) return;
	// The sidebar floats over the page at once: a delay made the rail feel unresponsive.
	peek.open(SIDEBAR_OVERLAY_ID);
}

function onRailLeave() {
	isRailOpenSuppressed = false;
	peek.onLeave();
}

function closeOverlay() {
	isRailOpenSuppressed = overlayRef.value?.matches(':hover') ?? false;
	peek.close();
}

// A menu that opened from the overlay, such as the account menu, renders outside it.
const hasOpenOverlayMenu = () =>
	Boolean(overlayRef.value?.querySelector('[aria-haspopup][aria-expanded="true"]'));

function onOverlayLeave() {
	// The overlay stays open while a menu from it is open.
	if (hasOpenOverlayMenu()) return;
	peek.onLeave();
}

// A panel that keyboard focus opened closes when focus moves to an element outside the
// navigation, or on Escape. A click on a part that takes no focus, such as the panel title,
// moves focus to no element, so the panel stays.
function onFocusOut(event: FocusEvent) {
	const next = event.relatedTarget;
	if (!(next instanceof Node) || navigationRef.value?.contains(next)) return;
	// Focus moves into a menu that opened from the overlay, such as the account menu.
	if (next instanceof Element && next.closest(OVERLAY_POPUP_SELECTOR)) return;
	peek.close();
}

// Only the collapsed rail floats a panel. The sidebar lists the pages itself.
const panelItemId = computed(() => (isDocked.value ? null : peek.peekItemId.value));
// In the rail, an item without a page, such as Projects, is the selected item while the user
// is in the pages they opened from it. Otherwise the item of the open page is.
const pagelessItemId = computed(() => {
	if (isDocked.value) return null;
	const item = railItemById(pinnedItemId.value);
	return item !== undefined && item.to === undefined ? item.id : null;
});
const selectedItemId = computed(() => pagelessItemId.value ?? activeItemId.value);
// Insights is current on its page, unless a rail item without a page of its own is selected.
const isInsightsSelected = computed(() => isInsightsActive.value && pagelessItemId.value === null);
const panelItem = computed(() => railItemById(panelItemId.value));
const showsSettings = computed(() => settingsPanel.value !== null);
const panelSections = computed(() => sectionsFor(panelItem.value?.id));
// A team project's settings slide over the panel that shows the project: the Projects panel,
// or the project's own panel.
const panelSettings = computed(() => {
	const override = panelOverride.value;
	const itemId = panelItem.value?.id;
	if (!override || !itemId) return null;
	return itemId === PROJECTS_ITEM_ID || itemId === projectItemId(override.projectId)
		? override
		: null;
});

const mainItems = computed(() => railItems.value.filter((item) => item.group === 'main'));
// The rail keeps only the fixed places. Projects, favorites and chats are in the overlay.
const railMainItems = computed(() =>
	mainItems.value.filter((item) => item.id !== PROJECTS_ITEM_ID),
);
// The sidebar lists the projects under their own heading, so Projects is no top item there.
const sidebarItems = computed(() => mainItems.value.filter((item) => item.id !== PROJECTS_ITEM_ID));
// The recent chats show in their own section on every page, as in the old sidebar.
const chatsSection = computed(() =>
	sectionsFor(ASSISTANT_ITEM_ID).find((section) => section.id === 'assistant-chats'),
);
// "Shared with you" is now the "Shared with me" filter on Home, so the sidebar has no row for it.
// A solo user has no Personal row: Home is their Personal project, so Home stays selected.
const sidebarSelectedId = computed(() => {
	// Only one row is highlighted. An open chat thread or favorite is that row, so the top item
	// of its page, such as New chat, is not.
	const sectionLinks = [...(chatsSection.value?.links ?? []), ...favoritesSection.value.links];
	if (sectionLinks.some((link) => link.active)) return null;
	const personalId = projectsStore.personalProject?.id;
	if (isSolo.value && personalId && activeItemId.value === projectItemId(personalId)) {
		return OVERVIEW_ITEM_ID;
	}
	return activeItemId.value;
});
const favoritesSection = computed(
	() =>
		sectionsFor(OVERVIEW_ITEM_ID).find((section) => section.id === 'overview-favorites') ?? {
			id: 'overview-favorites',
			links: [],
		},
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
	// The settings list stays open, so the collapse setting has nothing to change there.
	if (settingsPanel.value) return;
	pinnedItemId.value = null;
	peek.close();
	uiStore.toggleSidebarMenuCollapse();
}

// The user drags the edge of the sidebar to set its width. A stored width can be stale or
// edited outside the app, so it is clamped on read.
const sidebarWidth = computed(() => {
	const width = uiStore.navigationWidth;
	if (!Number.isFinite(width)) return APP_NAV_PANEL_WIDTH;
	return Math.min(Math.max(width, APP_NAV_SIDEBAR_MIN_WIDTH), APP_NAV_SIDEBAR_MAX_WIDTH);
});
const isResizing = ref(false);

function onSidebarResize(event: { width: number; x: number }) {
	// The sidebar stops at its narrowest width. A drag well past that collapses it to the rail,
	// except on a settings page, where the sidebar always stays open.
	const left = navigationRef.value?.getBoundingClientRect().left ?? 0;
	const pointerWidth = event.x - left;
	if (
		!settingsPanel.value &&
		pointerWidth < APP_NAV_SIDEBAR_MIN_WIDTH - APP_NAV_SIDEBAR_COLLAPSE_DISTANCE
	) {
		isResizing.value = false;
		toggle();
		return;
	}
	uiStore.navigationWidth = event.width;
}

// Matches `$rail-width` and `$labeled-rail-width` below.
const railWidth = computed(() =>
	railLabelsShown.value ? APP_NAV_LABELED_RAIL_WIDTH : APP_NAV_RAIL_WIDTH,
);

// A drag out from the rail expands the sidebar once the pointer passes the point where a drag
// in collapses it. The sidebar opens at the drag's width, or at its narrowest width.
function onRailResize(event: { x: number }) {
	const left = navigationRef.value?.getBoundingClientRect().left ?? 0;
	const pointerWidth = event.x - left;
	if (pointerWidth < APP_NAV_SIDEBAR_MIN_WIDTH - APP_NAV_SIDEBAR_COLLAPSE_DISTANCE) return;
	uiStore.navigationWidth = Math.min(
		Math.max(pointerWidth, APP_NAV_SIDEBAR_MIN_WIDTH),
		APP_NAV_SIDEBAR_MAX_WIDTH,
	);
	isResizing.value = false;
	toggle();
}

function onSidebarItemClick(item: AppNavRailItem) {
	keepProjectsPanel = false;
	pinnedItemId.value = null;
	if (item.id === ASSISTANT_ITEM_ID) agentTelemetry.trackClickedSidebarItem({ item: 'new_chat' });
}

function onRailItemClick(item: AppNavRailItem) {
	keepProjectsPanel = false;
	if (item.id === ASSISTANT_ITEM_ID) agentTelemetry.trackClickedSidebarItem({ item: 'new_chat' });
	// An item with a page shows its own panel, even when its page is already open.
	if (item.to) {
		pinnedItemId.value = null;
		return;
	}
	// An item without a page, such as Projects, floats its panel instead, and the item counts
	// as the selected one.
	if (item.id === PROJECTS_ITEM_ID) openProjectsPage();
	pinnedItemId.value = item.id;
	peek.open(item.id);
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
	if (isFullViewPage.value) return;
	// In a project's settings, the click leads back out to the project, and the list shows again.
	if (selectedItemId.value === PROJECTS_ITEM_ID && panelSettings.value) {
		keepProjectsPanel = true;
		void router.push(panelSettings.value.back.to);
		return;
	}
	if (selectedItemId.value === PROJECTS_ITEM_ID) return;
	const last = lastProjectsPage.value;
	const target = last && canReturnTo(last) ? last.path : projects.value[0]?.to;
	if (last && target !== last.path) lastProjectsPage.value = null;
	if (!target || router.resolve(target).fullPath === route.fullPath) return;
	keepProjectsPanel = true;
	void router.push(target);
}

const favoritesStore = useFavoritesStore();

async function onUnfavorite(link: AppNavLink) {
	if (!link.favorite) return;
	await favoritesStore.toggleFavorite(link.favorite.resourceId, link.favorite.resourceType);
}

function onLinkNavigate(link: AppNavLink, event?: Event) {
	// Only a plain click on a link to another page navigates here, and the next route change
	// clears the flag. A modifier click opens a new tab and leaves this route as it is.
	const isPlainClick =
		!(event instanceof MouseEvent) ||
		(event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey);
	keepProjectsPanel =
		isPlainClick &&
		panelItemId.value === PROJECTS_ITEM_ID &&
		link.to !== undefined &&
		router.resolve(link.to).fullPath !== route.fullPath;
	// A settings link can run its own action, such as the Gateway credits top-up.
	if (showsSettings.value) void selectSettingsLink(link.id);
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

// The rail marks the Inbox while items are open.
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

onBeforeMount(() => {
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
		if (isDocked.value || peek.peekItemId.value === null) return;
		const target = event.target;
		if (target instanceof Element && target.closest('[data-app-navigation]')) return;
		// A menu that opened from the overlay renders outside the navigation. A click in it
		// must reach the menu item, so the overlay stays until the menu closes.
		if (isOverlayOpen.value && target instanceof Element && target.closest(OVERLAY_POPUP_SELECTOR))
			return;
		peek.close();
	},
	{ capture: true },
);

// Escape closes the overlay also when focus is outside the navigation, as after a hover.
useEventListener(document, 'keydown', (event: KeyboardEvent) => {
	// The first Escape closes an open menu, the next one closes the overlay.
	if (event.key !== 'Escape' || !isOverlayOpen.value || hasOpenOverlayMenu()) return;
	closeOverlay();
});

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
			{
				[$style.expanded]: isExpanded,
				[$style.railLabeled]: railLabelsShown,
				[$style.railLargeIcons]: railLargeIcons,
			},
		]"
		data-test-id="app-navigation"
		@focusout="onFocusOut"
		@keydown.esc="closeOverlay"
	>
		<!-- A drag on the rail's edge expands the sidebar again. -->
		<N8nResizeWrapper
			v-if="!isDocked"
			:class="[$style.rail, { [$style.resizing]: isResizing }]"
			:width="railWidth"
			:min-width="railWidth"
			:max-width="APP_NAV_SIDEBAR_MAX_WIDTH"
			:supported-directions="['right']"
			:grid-size="1"
			:show-tooltip="false"
			data-test-id="app-nav-rail"
			@resizestart="isResizing = true"
			@resize="onRailResize"
			@resizeend="isResizing = false"
			@mouseenter="onRailEnter"
			@mouseleave="onRailLeave"
		>
			<N8nTooltip
				:content="i18n.baseText('mainSidebar.state.expand')"
				placement="right"
				:show-after="300"
			>
				<button
					type="button"
					:class="[$style.railItem, $style.railToggle]"
					:aria-label="i18n.baseText('mainSidebar.state.expand')"
					data-test-id="app-nav-expand"
					@click="toggle"
				>
					<span :class="$style.railIcon">
						<N8nIcon icon="panel-left" size="large" />
					</span>
				</button>
			</N8nTooltip>
			<div :class="$style.railGroup">
				<N8nTooltip
					v-for="item in railMainItems"
					:key="item.id"
					:content="item.label"
					placement="right"
					:disabled="false"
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
								[$style.railItemActive]: item.id === selectedItemId,
								[$style.railItemPeeked]:
									item.id !== selectedItemId && item.id === peek.peekItemId.value,
							},
						]"
						:aria-label="item.label"
						:aria-current="item.id === activeItemId ? 'page' : undefined"
						:aria-expanded="item.to ? undefined : item.id === peek.peekItemId.value"
						:data-test-id="item.testId"
						:data-item-id="item.id"
						@click="onRailItemClick(item)"
					>
						<span :class="$style.railIcon">
							<ProjectIcon
								:icon="railIcon(item.icon, item.id === selectedItemId)"
								size="small"
								border-less
								:color="item.id === selectedItemId ? 'text-dark' : 'text-light'"
							/>
							<span
								v-if="item.id === INBOX_ITEM_ID && hasOpenInboxItems"
								:class="$style.railDot"
								data-test-id="app-nav-inbox-dot"
							/>
						</span>
						<span v-if="railLabelsShown" :class="$style.railLabel" aria-hidden="true">
							{{ item.label }}
						</span>
					</component>
				</N8nTooltip>
			</div>
			<div :class="$style.account">
				<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users) -->
				<McpDiscoveryEntry placement="sidebar" collapsed @mouseenter="peek.onLeave" />
				<!-- EOF Experiment cleanup -->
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
						@mouseenter="peek.onLeave"
					>
						<N8nIcon icon="lock" size="small" />
					</a>
				</N8nTooltip>
				<SourceControlRailButton />
				<div :class="$style.divider" role="separator" />
				<MainSidebarAccountMenu :is-collapsed="true" :show-divider="false" />
			</div>
		</N8nResizeWrapper>

		<N8nResizeWrapper
			v-if="isDocked"
			:class="[$style.docked, { [$style.resizing]: isResizing }]"
			:style="{ width: `${sidebarWidth}px` }"
			:width="sidebarWidth"
			:min-width="APP_NAV_SIDEBAR_MIN_WIDTH"
			:max-width="APP_NAV_SIDEBAR_MAX_WIDTH"
			:supported-directions="['right']"
			:grid-size="1"
			:show-tooltip="false"
			data-test-id="app-nav-docked"
			@resizestart="isResizing = true"
			@resize="onSidebarResize"
			@resizeend="isResizing = false"
		>
			<AppNavigationSidebar
				:items="sidebarItems"
				:selected-item-id="sidebarSelectedId"
				:selected-sections="[]"
				:chats="chatsSection"
				:favorites="favoritesSection"
				:show-projects-heading="projectsStore.isTeamProjectFeatureEnabled && !isSolo"
				:projects="isSolo ? [] : projects"
				:show-create-project="showCreateProject"
				:create-project-disabled-reason="createProjectDisabledReason"
				:has-open-inbox-items="hasOpenInboxItems"
				:is-insights-available="isInsightsAvailable"
				:is-insights-selected="isInsightsSelected"
				@toggle="toggle"
				@search="openCommandBar"
				@item-click="onSidebarItemClick"
				@navigate="onLinkNavigate"
				@unfavorite="onUnfavorite"
				@create-project="onCreateProject"
				@insights-click="onInsightsClick"
			>
				<!-- A slot always counts as given, so the v-if sits on the template. -->
				<template v-if="showsSettings && settingsPanel" #panel>
					<AppNavigationPanel
						:title="settingsPanel.title"
						:sections="settingsPanel.sections"
						:back="homeBack"
						:owner="SETTINGS_PANEL_ID"
						:is-expanded="true"
						fixed
						@search="openCommandBar"
						@navigate="onLinkNavigate"
					/>
				</template>
			</AppNavigationSidebar>
		</N8nResizeWrapper>

		<!-- Collapsed: the whole sidebar floats over the page while the pointer is on the rail or on it. -->
		<Transition
			:enter-from-class="$style.overlayHidden"
			:leave-to-class="$style.overlayHidden"
			:enter-active-class="$style.overlayEntering"
			:leave-active-class="$style.overlayLeaving"
		>
			<div
				v-if="isOverlayOpen"
				ref="overlayRef"
				:class="$style.overlay"
				:style="{ width: `${sidebarWidth}px` }"
				data-test-id="app-nav-overlay"
				@mouseenter="peek.onPanelEnter"
				@mouseleave="onOverlayLeave"
			>
				<AppNavigationSidebar
					:items="sidebarItems"
					:selected-item-id="sidebarSelectedId"
					:selected-sections="[]"
					:chats="chatsSection"
					:favorites="favoritesSection"
					:show-projects-heading="projectsStore.isTeamProjectFeatureEnabled && !isSolo"
					:projects="isSolo ? [] : projects"
					:show-create-project="showCreateProject"
					:create-project-disabled-reason="createProjectDisabledReason"
					:has-open-inbox-items="hasOpenInboxItems"
					:is-insights-available="isInsightsAvailable"
					:is-insights-selected="isInsightsSelected"
					is-overlay
					@toggle="toggle"
					@search="openCommandBar"
					@item-click="onSidebarItemClick"
					@navigate="onLinkNavigate"
					@unfavorite="onUnfavorite"
					@create-project="onCreateProject"
					@insights-click="onInsightsClick"
				/>
			</div>
		</Transition>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

// Match the constants in `appNavigation.constants.ts`.
$rail-width: 48px;
$labeled-rail-width: 64px;
$panel-width: 240px;

.navigation {
	--rail-width: #{$rail-width};

	position: relative;
	// The frame color shows behind the rounded corners of the content, on every layout.
	background-color: var(--app-shell--color--background);
	display: flex;
	height: 100%;
}

.rail {
	// The account avatar rings its unread dot with the menu background.
	--menu--color--background: var(--app-shell--color--background);

	// Collapsed, the rail is what is left of the sidebar, so it shows the frame through. Like the
	// docked sidebar, an opaque fill here would hide the content's shadow.
	background-color: transparent;
	display: flex;
	flex-direction: column;
	align-items: center;
	width: var(--rail-width);
	flex: none;
	padding-top: var(--spacing--2xs);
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

.railToggle {
	// Some room between the toggle and the places below it.
	margin-block-end: var(--spacing--2xs);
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

// Without names, the item is the icon box. With names, the box holds the icon only, and
// the name sits under it.
.railIcon {
	display: flex;
	align-items: center;
	justify-content: center;
}

.railLabel {
	display: none;
}

// The names stack under the icons, so the rail grows wider. The state color moves from the
// item to the icon box, and the name stays on the rail.
.railLabeled {
	--rail-width: #{$labeled-rail-width};

	.railGroup,
	.account {
		gap: var(--spacing--3xs);
	}

	.railItem {
		flex-direction: column;
		gap: var(--spacing--5xs);
		width: calc(var(--rail-width) - var(--spacing--3xs) * 2);
		height: auto;
		padding-bottom: var(--spacing--5xs);
		background-color: transparent;
	}

	// Carries the Inbox dot, which then marks the icon box and not the whole item.
	.railIcon {
		position: relative;
		width: var(--spacing--xl);
		height: var(--spacing--xl);
		flex: none;
		border-radius: var(--radius);
		background-color: var(--rail-item--state-color);
	}

	.railLabel {
		display: block;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--font-size--3xs);
		line-height: var(--line-height--md);
		color: var(--text-color--subtle);
	}

	.railItemActive .railLabel {
		color: var(--text-color);
		font-weight: var(--font-weight--medium);
	}
}

// The icons size themselves from the font, so a larger font gives 20px icons. The box that
// shows the hover and selected state grows with them: the item without names, the icon box
// with names.
.railLargeIcons {
	.railIcon {
		font-size: var(--font-size--xl);
		// An emoji project icon sets its own size, so it scales through this variable.
		--project-icon--emoji--font-size: var(--font-size--md);
	}

	&:not(.railLabeled) .railItem,
	&.railLabeled .railIcon {
		width: var(--height--xl);
		height: var(--height--xl);
	}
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
		0 0 0 var(--border-width, 1px) var(--app-shell--color--background);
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
	// Some room under the avatar, so it does not sit on the window's edge.
	padding-bottom: var(--spacing--3xs);
}

.docked {
	// The account avatar rings its unread dot with the menu background.
	--menu--color--background: var(--app-shell--color--background);

	// The width comes from the user's drag, as an inline style.
	flex: none;
	min-height: 0;
	// The sidebar sits on the frame, so it shows the frame through. The resize handle keeps the
	// sidebar above the content, and an opaque fill here would hide the content's shadow.
	background-color: transparent;
}

// The resize indicator is a hairline on the sidebar edge. The grab area stays wider than the
// line, so the edge is still easy to catch. The extra class wins over the wrapper's own values.
.navigation .docked {
	--resizer--size: var(--spacing--2xs);
	--resizer--indicator--thickness: var(--border-width, 1px);
	--resizer--indicator--color: var(--border-color--strong);
}

// The resize wrapper fills its parent, so the rail keeps its own width with the extra class.
.navigation .rail {
	width: var(--rail-width);
	height: 100%;
	--resizer--size: var(--spacing--2xs);
	--resizer--indicator--thickness: var(--border-width, 1px);
	--resizer--indicator--color: var(--border-color--strong);
}

// While the user drags the edge, the text does not get selected and the cursor stays the same.
.resizing {
	user-select: none;
	cursor: col-resize;
}

// Collapsed: the sidebar floats over the page from the window edge, on top of the rail. It is
// the frame color, so it reads as the sidebar that slid back in, with a shadow on the page.
.overlay {
	position: absolute;
	// Above the content, which sits above the rail to cast its shadow.
	z-index: 3;
	top: 0;
	bottom: 0;
	inset-inline-start: 0;
	display: flex;
	background-color: var(--app-shell--color--background);
	border-start-end-radius: var(--app-shell--surface--radius);
	border-end-end-radius: var(--app-shell--surface--radius);
	box-shadow: var(--shadow--md);
	overflow: hidden;

	> * {
		flex: 1;
		min-width: 0;
	}
}

// Opens on hover, so the motion stays short and small. It closes faster than it opens.
.overlayEntering {
	transition:
		opacity var(--duration--snappy) var(--easing--ease-out-quint),
		transform var(--duration--snappy) var(--easing--ease-out-quint);
}

.overlayLeaving {
	transition:
		opacity calc(var(--duration--snappy) * 0.6) var(--easing--ease-out-quint),
		transform calc(var(--duration--snappy) * 0.6) var(--easing--ease-out-quint);
}

.overlayHidden {
	--overlay--offset: calc(var(--spacing--xs) * -1);
	opacity: 0;
	transform: translateX(var(--overlay--offset));

	[dir='rtl'] & {
		--overlay--offset: var(--spacing--xs);
	}
}

@media (prefers-reduced-motion: reduce) {
	.railItem,
	.railDot {
		transition: none;
	}

	// Keeps the fade, which tells that the sidebar opens, and drops the movement.
	.overlayHidden {
		transform: none;
	}
}
</style>
