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
import MainSidebarSourceControl from '@/app/components/MainSidebarSourceControl.vue';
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
import ProjectsNavList from './ProjectsNavList.vue';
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
import { useNavigationPeek } from './useNavigationPeek';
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
const railLabelsShown = computed(() => uiStore.railLabelsShown);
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

// A standalone page, such as Insights or the Inbox, docks no panel even when the panel is open.
// The rail then works as if the panel were collapsed: hovering an item floats its panel.
const dockedItemId = computed(() => {
	// A settings page always docks the settings list, whatever the dock setting. A rail item
	// that the user opens there docks in its place until the next navigation.
	if (settingsPanel.value) return pinnedItemId.value ?? SETTINGS_PANEL_ID;
	if (!isExpanded.value) return null;
	if (pinnedItemId.value !== null) return pinnedItemId.value;
	return railItemById(activeItemId.value)?.standalone ? null : activeItemId.value;
});
const isDocked = computed(() => dockedItemId.value !== null);
// A pinned item can leave the rail without a navigation, such as an unstarred project.
watch(railItems, (items) => {
	if (pinnedItemId.value !== null && !items.some((item) => item.id === pinnedItemId.value)) {
		pinnedItemId.value = null;
	}
});
const peek = useNavigationPeek({ enabled: () => !isDocked.value, carryOver: true });

// A panel that keyboard focus opened closes when focus moves to an element outside the
// navigation, or on Escape. A click on a part that takes no focus, such as the panel title,
// moves focus to no element, so the panel stays.
function onFocusOut(event: FocusEvent) {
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
// Insights is current on its page, unless a rail item without a page of its own is selected.
const isInsightsSelected = computed(() => isInsightsActive.value && pagelessItemId.value === null);
const panelItem = computed(() => railItemById(panelItemId.value));
const showsSettings = computed(() => dockedItemId.value === SETTINGS_PANEL_ID);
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
const projectItems = computed(() => railItems.value.filter((item) => item.group === 'project'));

/** The active item shows the solid twin of its icon, when the icon set has one */
function railIcon(icon: IconOrEmoji, isActive: boolean): IconOrEmoji {
	if (!isActive || icon.type !== 'icon') return icon;
	// Every n8n icon from the icon picker has a filled version.
	if (isBrandIcon(icon.value)) return { ...icon, value: withBrandIconStyle(icon.value, 'filled') };
	const filled = `${icon.value}-filled`;
	return filled in updatedIconSet ? { ...icon, value: filled } : icon;
}

function toggle() {
	// The settings list stays open, so the dock setting has nothing to change there.
	if (settingsPanel.value) return;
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

// A standalone item opens no panel, so hovering it closes a floating one, like Insights.
function onRailItemEnter(item: AppNavRailItem) {
	if (item.standalone) peek.onLeave();
	else peek.onItemEnter(item.id);
}

function onRailItemClick(item: AppNavRailItem) {
	keepProjectsPanel = false;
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
	// A collapsed panel only floats, but the item still counts as the selected one. A settings
	// page docks every panel.
	if (!isExpanded.value && !settingsPanel.value) {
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
		if (isDocked.value || peek.peekItemId.value === null) return;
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
			{
				[$style.expanded]: isExpanded,
				[$style.railLabeled]: railLabelsShown,
				[$style.railLargeIcons]: railLargeIcons,
			},
		]"
		data-test-id="app-navigation"
		@focusout="onFocusOut"
		@keydown.esc="peek.close"
	>
		<div
			:class="$style.rail"
			data-test-id="app-nav-rail"
			@mouseenter="peek.onPanelEnter"
			@mouseleave="peek.onLeave"
			@dragover="onRailDragOver"
			@dragleave="onRailDragLeave"
			@drop="onRailDrop"
		>
			<template v-for="group in [mainItems, projectItems]" :key="group[0]?.group">
				<div
					v-if="group.length > 0"
					:ref="group[0].group === 'project' ? setRailProjects : undefined"
					:class="[$style.railGroup, { [$style.railProjects]: group[0].group === 'project' }]"
					v-bind="group[0].group === 'project' ? scrollMaskAttrs : {}"
				>
					<!-- With names shown, only a project name can be cut off, so only projects keep the tooltip. -->
					<N8nTooltip
						v-for="item in group"
						:key="item.id"
						:content="item.label"
						placement="right"
						:disabled="
							(!isDocked && !item.standalone) || (railLabelsShown && item.group !== 'project')
						"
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
										item.id !== selectedItemId &&
										(isDocked ? item.id === dockedItemId : item.id === peek.peekItemId.value),
								},
							]"
							:aria-label="item.label"
							:aria-current="item.id === activeItemId ? 'page' : undefined"
							:aria-expanded="item.to ? undefined : isDocked && item.id === dockedItemId"
							:data-test-id="item.testId"
							:data-item-id="item.id"
							@mouseenter="onRailItemEnter(item)"
							@focus="onRailItemEnter(item)"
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
					<!-- Shows where a project dragged from the Projects panel lands. -->
					<div
						v-if="group[0].group === 'project' && canDropProject && pinDrag.draggedProject.value"
						:class="[$style.railItem, $style.dropSlot, { [$style.dropSlotOver]: isDropTarget }]"
						:aria-label="i18n.baseText('appNavigation.projects.dropHint')"
						data-test-id="app-nav-drop-slot"
					>
						<span :class="$style.railIcon">
							<ProjectIcon
								:icon="pinDrag.draggedProject.value.icon"
								size="small"
								border-less
								color="text-dark"
							/>
						</span>
						<span v-if="railLabelsShown" :class="$style.railLabel" aria-hidden="true">
							{{ pinDrag.draggedProject.value.label }}
						</span>
					</div>
				</div>
				<div
					v-if="group === mainItems && projectItems.length > 0"
					:class="$style.divider"
					role="separator"
				/>
			</template>
			<div :class="$style.account">
				<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users) -->
				<McpDiscoveryEntry placement="sidebar" collapsed @mouseenter="peek.onLeave" />
				<!-- EOF Experiment cleanup -->
				<N8nTooltip
					v-if="isInsightsAvailable"
					:content="i18n.baseText('mainSidebar.insights')"
					placement="right"
					:disabled="railLabelsShown"
					:show-after="300"
				>
					<RouterLink
						:to="{ name: VIEWS.INSIGHTS }"
						:class="[$style.railItem, { [$style.railItemActive]: isInsightsSelected }]"
						:aria-label="i18n.baseText('mainSidebar.insights')"
						:aria-current="isInsightsActive ? 'page' : undefined"
						data-test-id="app-nav-insights"
						@mouseenter="peek.onLeave"
						@click="onInsightsClick"
					>
						<span :class="$style.railIcon">
							<ProjectIcon
								:icon="
									railIcon({ type: 'icon', value: 'chart-column-decreasing' }, isInsightsSelected)
								"
								size="small"
								border-less
								:color="isInsightsSelected ? 'text-dark' : 'text-light'"
							/>
						</span>
						<span v-if="railLabelsShown" :class="$style.railLabel" aria-hidden="true">
							{{ i18n.baseText('mainSidebar.insights') }}
						</span>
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
						@mouseenter="peek.onLeave"
					>
						<N8nIcon icon="lock" size="small" />
					</a>
				</N8nTooltip>
				<MainSidebarSourceControl
					:class="$style.sourceControl"
					:is-collapsed="true"
					@mouseenter="peek.onLeave"
				/>
				<div :class="$style.divider" role="separator" />
				<MainSidebarAccountMenu :is-collapsed="true" :show-divider="false" />
			</div>
		</div>

		<div
			v-if="isDocked && (panelItem || showsSettings)"
			:class="$style.docked"
			data-test-id="app-nav-docked"
		>
			<AppNavigationPanel
				v-if="showsSettings && settingsPanel"
				:title="settingsPanel.title"
				:sections="settingsPanel.sections"
				:owner="SETTINGS_PANEL_ID"
				:is-expanded="true"
				fixed
				@search="openCommandBar"
				@navigate="onLinkNavigate"
			/>
			<AppNavigationPanel
				v-else-if="panelItem"
				:title="panelSettings?.title ?? panelItem.label"
				:show-logo="panelItem.id === ASSISTANT_ITEM_ID"
				:sections="panelSettings?.sections ?? panelSections"
				:back="panelSettings?.back"
				:owner="panelItem.id"
				:is-expanded="true"
				@toggle="toggle"
				@search="openCommandBar"
				@navigate="onLinkNavigate"
				@unfavorite="onUnfavorite"
			>
				<!-- A slot always counts as given, so the v-if sits on the template. -->
				<template v-if="panelItem.id === PROJECTS_ITEM_ID && !panelSettings" #default>
					<ProjectsNavList
						:projects="projects"
						:show-create="showCreateProject"
						:create-disabled-reason="createProjectDisabledReason"
						@navigate="onLinkNavigate"
						@create="onCreateProject"
						@toggle-pin="onTogglePin"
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
				:class="$style.floating"
				data-test-id="app-nav-floating"
				@mouseenter="peek.onPanelEnter"
				@mouseleave="peek.onLeave"
			>
				<AppNavigationPanel
					:title="panelSettings?.title ?? panelItem.label"
					:show-logo="panelItem.id === ASSISTANT_ITEM_ID"
					:sections="panelSettings?.sections ?? panelSections"
					:back="panelSettings?.back"
					:owner="panelItem.id"
					:is-expanded="false"
					@toggle="toggle"
					@search="openCommandBar"
					@navigate="onLinkNavigate"
					@unfavorite="onUnfavorite"
				>
					<!-- A slot always counts as given, so the v-if sits on the template. -->
					<template v-if="panelItem.id === PROJECTS_ITEM_ID && !panelSettings" #default>
						<ProjectsNavList
							:projects="projects"
							:show-create="showCreateProject"
							:create-disabled-reason="createProjectDisabledReason"
							@navigate="onLinkNavigate"
							@create="onCreateProject"
							@toggle-pin="onTogglePin"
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
$labeled-rail-width: 64px;
$panel-width: 240px;

.navigation {
	--rail-width: #{$rail-width};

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

	// The dashed outline marks the icon box, like the state color.
	.dropSlot {
		border: none;

		.railIcon {
			border: var(--border-width, 1px) dashed var(--border-color);
		}
	}

	.dropSlotOver .railIcon {
		border-color: var(--border-color--strong);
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
	// Some room under the avatar, so it does not sit on the window's edge.
	padding-bottom: var(--spacing--3xs);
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

.floating {
	position: absolute;
	// Above the content, which sits above the rail to cast its shadow.
	z-index: 3;
	// The same gap on the top, bottom and rail side, so the panel floats evenly.
	--floating-panel--gap: var(--spacing--3xs);
	top: var(--floating-panel--gap);
	bottom: var(--floating-panel--gap);
	inset-inline-start: calc(var(--rail-width) + var(--floating-panel--gap));
	width: $panel-width;
	border: 0.5px solid var(--app-shell--panel--border-color);
	border-radius: var(--radius--sm);
	background-color: var(--app-shell--nav-panel--color--background);
	box-shadow: var(--shadow--md);
	overflow: hidden;
}

// Opens on hover many times a day, so the motion stays short and small. It closes faster
// than it opens: closing is the app's response, not something to watch.
.floatingEntering {
	transition:
		opacity var(--duration--snappy) var(--easing--ease-out-quint),
		transform var(--duration--snappy) var(--easing--ease-out-quint);
}

.floatingLeaving {
	transition:
		opacity calc(var(--duration--snappy) * 0.6) var(--easing--ease-out-quint),
		transform calc(var(--duration--snappy) * 0.6) var(--easing--ease-out-quint);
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
}
</style>
