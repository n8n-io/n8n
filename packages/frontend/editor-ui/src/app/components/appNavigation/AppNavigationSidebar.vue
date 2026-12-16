<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { useLocalStorage, useResizeObserver } from '@vueuse/core';
import {
	N8nIconButton,
	N8nIcon,
	N8nLogo,
	N8nMenuItem,
	N8nScrollArea,
	N8nText,
	N8nTooltip,
	type IMenuItem,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { VIEWS } from '@n8n/frontend-constants/views';
import KeyboardShortcutTooltip from '@/app/components/KeyboardShortcutTooltip.vue';
import MainSidebarAccountMenu from '@/app/components/MainSidebarAccountMenu.vue';
import MainSidebarSourceControl from '@/app/components/MainSidebarSourceControl.vue';
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import McpDiscoveryEntry from '@/experiments/surfaceMcpToClaudeTrialUsers/McpDiscoveryEntry.vue';
// EOF Experiment cleanup
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { PROTECTED_INSTANCE_DOCS_URL } from '@/features/integrations/sourceControl.ee/sourceControl.constants';
import {
	INBOX_ITEM_ID,
	type AppNavLink,
	type AppNavProject,
	type AppNavRailItem,
	type AppNavSection,
} from './useAppNavigation';

const props = defineProps<{
	/** The top items, such as Chat, Overview and the Inbox. Each opens its page. */
	items: AppNavRailItem[];
	/** The item of the open page. Its pages show under it. */
	selectedItemId: string | null;
	/** The pages of the selected item, shown under it, such as the recent chats */
	selectedSections: AppNavSection[];
	/** Links after the top items, such as "Shared with you" */
	links: AppNavLink[];
	/** The starred workflows, agents, data tables and folders */
	favorites: AppNavSection;
	/** The recent chats, left out while there are none */
	chats?: AppNavSection;
	/** The sidebar floats over the page from the collapsed rail. Its toggle docks it again. */
	isOverlay?: boolean;
	/** Show the Projects heading above the list. Without team projects, Personal is the only project. */
	showProjectsHeading: boolean;
	projects: AppNavProject[];
	showCreateProject: boolean;
	createProjectDisabledReason?: string;
	hasOpenInboxItems: boolean;
	isInsightsAvailable: boolean;
	isInsightsSelected: boolean;
}>();

const emit = defineEmits<{
	toggle: [];
	search: [event: MouseEvent];
	itemClick: [item: AppNavRailItem];
	navigate: [link: AppNavLink, event?: Event];
	createProject: [];
	insightsClick: [];
}>();

defineSlots<{
	/** Replaces the tree, such as the settings pages, which bring their own header */
	panel?(): unknown;
}>();

const i18n = useI18n();

// The list under the top items has scrolled, so a line separates the two.
const isListScrolled = ref(false);
// More of the list is below the visible part, so a line separates it from the footer.
const hasListBelow = ref(false);
const navRef = ref<HTMLElement | null>(null);
const listViewport = computed(() =>
	navRef.value?.querySelector<HTMLElement>('[data-reka-scroll-area-viewport]'),
);

function updateListEdges(viewport: HTMLElement | null | undefined) {
	if (!viewport) return;
	isListScrolled.value = viewport.scrollTop > 0;
	// One pixel of tolerance for fractional sizes.
	hasListBelow.value = viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1;
}

function onListScroll(event: Event) {
	if (event.target instanceof HTMLElement) updateListEdges(event.target);
}

// The window size, and the list length, as when a section opens, change the edges also without a scroll.
useResizeObserver(
	() => [listViewport.value, listViewport.value?.firstElementChild as HTMLElement | undefined],
	() => updateListEdges(listViewport.value),
);

const toggleLabel = computed(() =>
	i18n.baseText(props.isOverlay ? 'mainSidebar.state.expand' : 'mainSidebar.state.collapse'),
);
const settingsStore = useSettingsStore();
const sourceControlStore = useSourceControlStore();

const toItemMenuItem = (item: AppNavRailItem): IMenuItem => ({
	id: item.id,
	label: item.label,
	icon: item.icon,
	route: item.to ? { to: item.to } : undefined,
});

const toProjectMenuItem = (project: AppNavProject): IMenuItem => ({
	id: project.id,
	label: project.label,
	icon: project.icon,
	route: { to: project.to },
});

const toLinkMenuItem = (link: AppNavLink): IMenuItem => ({
	id: link.id,
	label: link.label,
	icon: link.icon,
	preview: link.preview,
	route: link.to ? { to: link.to } : undefined,
});

const insightsItem = computed<IMenuItem>(() => ({
	id: 'insights',
	label: i18n.baseText('mainSidebar.insights'),
	icon: 'chart-column-decreasing',
	route: { to: { name: VIEWS.INSIGHTS } },
}));

// The user can fold the chats away. The choice stays across reloads.
const chatsCollapsed = useLocalStorage('appNavigation.chatsCollapsed', false);

// Pinned projects come first, after Personal, so a pin also orders the list.
const orderedProjects = computed(() => [
	...props.projects.filter((project) => project.isPersonal),
	...props.projects.filter((project) => !project.isPersonal && project.isPinned),
	...props.projects.filter((project) => !project.isPersonal && !project.isPinned),
]);
</script>

<template>
	<div :class="$style.sidebar" data-test-id="app-nav-sidebar">
		<slot v-if="$slots.panel" name="panel" />
		<template v-else>
			<header :class="$style.header">
				<!-- The same header over the page as docked: the logo, then search and the toggle. -->
				<RouterLink
					:to="{ name: VIEWS.HOMEPAGE }"
					:class="$style.logo"
					:aria-label="i18n.baseText('projects.menu.overview')"
					data-test-id="app-nav-logo"
				>
					<N8nLogo size="small" :collapsed="false" />
				</RouterLink>
				<KeyboardShortcutTooltip
					v-if="!settingsStore.isCanvasOnly"
					placement="bottom"
					:show-after="600"
					:label="i18n.baseText('nodeView.openCommandBar')"
					:shortcut="{ keys: ['k'], metaKey: true }"
				>
					<N8nIconButton
						variant="ghost"
						size="small"
						icon="search"
						icon-size="large"
						:aria-label="i18n.baseText('nodeView.openCommandBar')"
						:class="$style.headerAction"
						data-test-id="app-nav-search"
						@click="emit('search', $event)"
					/>
				</KeyboardShortcutTooltip>
				<KeyboardShortcutTooltip
					placement="bottom"
					:show-after="600"
					:label="toggleLabel"
					:shortcut="{ keys: ['['] }"
				>
					<N8nIconButton
						variant="ghost"
						size="small"
						icon="panel-left"
						icon-size="large"
						:aria-label="toggleLabel"
						:class="$style.headerAction"
						data-test-id="app-nav-toggle"
						@click="emit('toggle')"
					/>
				</KeyboardShortcutTooltip>
			</header>

			<!-- The capture listener sees the scroll of the list, because a scroll event does not bubble. -->
			<nav
				ref="navRef"
				:class="$style.nav"
				:aria-label="i18n.baseText('appNavigation.sidebar.label')"
				@scroll.capture="onListScroll"
			>
				<!-- The top items stay in place. A line under them shows once the list scrolls. -->
				<section
					:class="[
						$style.section,
						$style.mainSection,
						{ [$style.mainSectionRaised]: isListScrolled },
					]"
					data-test-id="app-nav-section-main"
				>
					<div v-for="item in items" :key="item.id" :class="$style.group">
						<div
							:class="$style.row"
							:data-item-id="item.id"
							:data-test-id="item.testId"
							:data-active="item.id === selectedItemId"
							@click="emit('itemClick', item)"
						>
							<N8nMenuItem
								:item="toItemMenuItem(item)"
								:active="item.id === selectedItemId"
								active-state="manual"
							/>
							<span
								v-if="item.id === INBOX_ITEM_ID && hasOpenInboxItems"
								:class="$style.dot"
								data-test-id="app-nav-inbox-dot"
							/>
						</div>
						<div
							v-if="item.id === selectedItemId && selectedSections.length > 0"
							:class="$style.nested"
						>
							<div v-for="section in selectedSections" :key="section.id" :class="$style.section">
								<div v-if="section.title" :class="$style.sectionHeader">
									<N8nText size="small" color="text-light">{{ section.title }}</N8nText>
									<RouterLink
										v-if="section.viewAll"
										:to="section.viewAll.to"
										:class="$style.viewAll"
										data-test-id="app-nav-view-all"
									>
										{{ section.viewAll.label }}
									</RouterLink>
								</div>
								<div
									v-for="link in section.links"
									:key="link.id"
									:class="$style.row"
									data-test-id="app-nav-link"
									:data-active="link.active"
									@click="emit('navigate', link, $event)"
								>
									<N8nMenuItem
										:item="toLinkMenuItem(link)"
										:active="link.active"
										active-state="manual"
										scroll-label-on-overflow
									/>
								</div>
							</div>
						</div>
					</div>
					<div
						v-for="link in links"
						:key="link.id"
						:class="$style.row"
						data-test-id="app-nav-link"
						:data-active="link.active"
						@click="emit('navigate', link, $event)"
					>
						<N8nMenuItem :item="toLinkMenuItem(link)" :active="link.active" active-state="manual" />
					</div>
				</section>
				<N8nScrollArea :class="$style.scroll">
					<div :class="$style.tree">
						<!-- Starred items stay in reach from every page. -->
						<section
							v-if="favorites.links.length > 0"
							:class="$style.section"
							data-test-id="app-nav-section-favorites"
						>
							<div :class="$style.sectionHeader">
								<N8nText size="small" bold color="text-light">{{ favorites.title }}</N8nText>
							</div>
							<div
								v-for="link in favorites.links"
								:key="link.id"
								:class="$style.row"
								data-test-id="app-nav-link"
								:data-active="link.active"
								@click="emit('navigate', link, $event)"
							>
								<N8nMenuItem
									:item="toLinkMenuItem(link)"
									:active="link.active"
									active-state="manual"
									scroll-label-on-overflow
								/>
							</div>
						</section>

						<section
							v-if="chats && chats.links.length > 0"
							:class="$style.section"
							data-test-id="app-nav-section-chats"
						>
							<div :class="[$style.sectionHeader, $style.revealOnHover]">
								<button
									type="button"
									:class="$style.sectionToggle"
									:aria-expanded="!chatsCollapsed"
									data-test-id="app-nav-chats-toggle"
									@click="chatsCollapsed = !chatsCollapsed"
								>
									<N8nText size="small" bold color="text-light">{{ chats.title }}</N8nText>
									<N8nIcon
										icon="chevron-down"
										:size="12"
										:class="[$style.chevron, { [$style.chevronCollapsed]: chatsCollapsed }]"
									/>
								</button>
								<RouterLink
									v-if="chats.viewAll"
									:to="chats.viewAll.to"
									:class="$style.viewAll"
									data-test-id="app-nav-view-all"
								>
									{{ chats.viewAll.label }}
								</RouterLink>
							</div>
							<template v-if="!chatsCollapsed">
								<div
									v-for="link in chats.links"
									:key="link.id"
									:class="[$style.row, $style.chatRow]"
									data-test-id="app-nav-link"
									:data-active="link.active"
									@click="emit('navigate', link, $event)"
								>
									<N8nMenuItem
										:item="toLinkMenuItem(link)"
										:active="link.active"
										active-state="manual"
										scroll-label-on-overflow
									/>
								</div>
							</template>
						</section>

						<section
							v-if="showProjectsHeading || projects.length > 0"
							:class="$style.section"
							data-test-id="app-nav-section-projects"
						>
							<div v-if="showProjectsHeading" :class="$style.sectionHeader">
								<N8nText size="small" bold color="text-light">
									{{ i18n.baseText('projects.menu.title') }}
								</N8nText>
								<N8nTooltip
									v-if="showCreateProject"
									:content="
										createProjectDisabledReason ?? i18n.baseText('projects.menu.create.project')
									"
									placement="right"
									:show-after="600"
								>
									<N8nIconButton
										variant="ghost"
										size="mini"
										icon="plus"
										:disabled="createProjectDisabledReason !== undefined"
										:aria-label="i18n.baseText('projects.menu.create.project')"
										:class="$style.sectionAction"
										data-test-id="app-nav-projects-create"
										@click="emit('createProject')"
									/>
								</N8nTooltip>
							</div>
							<!-- A project opens its workflows. Its other pages show as tabs on the page. -->
							<div
								v-for="project in orderedProjects"
								:key="project.id"
								:class="$style.row"
								data-test-id="app-nav-projects-project"
								:data-project-id="project.id"
								:data-active="project.isCurrent"
							>
								<N8nMenuItem
									:item="toProjectMenuItem(project)"
									:active="project.isCurrent"
									active-state="manual"
									scroll-label-on-overflow
								/>
							</div>
						</section>
					</div>
				</N8nScrollArea>
			</nav>
		</template>

		<!-- The settings pages fill the sidebar alone: no Insights, source control or account there. -->
		<!-- A line above the footer shows only while more of the list is under it. -->
		<footer v-if="!$slots.panel" :class="[$style.footer, { [$style.footerRaised]: hasListBelow }]">
			<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users) -->
			<McpDiscoveryEntry placement="sidebar" :collapsed="false" />
			<!-- EOF Experiment cleanup -->
			<div
				v-if="isInsightsAvailable"
				:class="$style.row"
				data-test-id="app-nav-insights"
				@click="emit('insightsClick')"
			>
				<N8nMenuItem :item="insightsItem" :active="isInsightsSelected" active-state="manual" />
			</div>
			<a
				v-if="sourceControlStore.preferences.branchReadOnly"
				:href="PROTECTED_INSTANCE_DOCS_URL"
				target="_blank"
				rel="noopener noreferrer"
				:class="$style.readOnly"
				data-test-id="read-only-env-icon"
			>
				<N8nIcon icon="lock" size="small" />
				<N8nText size="small">{{ i18n.baseText('appNavigation.readOnly.label') }}</N8nText>
			</a>
			<MainSidebarSourceControl :is-collapsed="false" />
			<MainSidebarAccountMenu :is-collapsed="false" />
		</footer>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.sidebar {
	// The current row is one step quieter than elsewhere, so the sidebar reads as navigation.
	--background--active: var(--background--hover);
	// The icons step back from the labels.
	--n8n-menu-item--icon-color: var(--text-color--subtler);
	// The labels of the other rows take the secondary text color.
	--n8n-menu-item--label-color: var(--text-color--subtle);

	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	min-height: 0;
}

.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	height: var(--spacing--2xl);
	padding: 0 var(--spacing--2xs) 0 var(--spacing--sm);
	flex: none;
}

.logo {
	display: inline-flex;
	align-items: center;
	margin-inline-end: auto;
	color: inherit;
	border-radius: var(--radius);

	@include focus.focus-visible-ring-offset;
}

.headerAction {
	color: var(--text-color--subtler);

	&:hover,
	&:focus-visible {
		color: var(--text-color);
	}
}

.nav {
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
}

.mainSection {
	flex: none;
	padding: var(--spacing--4xs) var(--spacing--2xs) var(--spacing--2xs);
	border-bottom: var(--border-width) var(--border-style) transparent;
	transition: border-color var(--duration--snappy) var(--easing--ease-out);
}

.mainSectionRaised {
	border-bottom-color: var(--border-color--subtle);
}

.scroll {
	flex: 1;
	min-height: 0;
}

.tree {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: var(--spacing--2xs) var(--spacing--2xs) var(--spacing--sm);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.sectionHeader {
	display: flex;
	align-items: center;
	justify-content: space-between;
	min-height: var(--spacing--lg);
	// The title starts in line with the row icons below it.
	padding: var(--spacing--4xs) var(--spacing--3xs) var(--spacing--4xs) var(--spacing--2xs);
}

// "View all" shows only while the pointer is on the header, or while it has keyboard focus.
.revealOnHover .viewAll {
	opacity: 0;
	transition: opacity var(--duration--snappy) var(--easing--ease-out);
}

.revealOnHover:hover .viewAll,
.revealOnHover .viewAll:focus-visible {
	opacity: 1;
}

@media (hover: none) {
	.revealOnHover .viewAll {
		opacity: 1;
	}
}

@media (prefers-reduced-motion: reduce) {
	.revealOnHover .viewAll {
		transition: none;
	}
}

.sectionToggle {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	padding: 0;
	border: none;
	border-radius: var(--radius--sm);
	background: none;
	font: inherit;
	cursor: pointer;

	@include focus.focus-visible-ring-offset;
}

// Chat rows have no icon. Their title starts in line with the icons of the rows above.
.chatRow :global([role='menuitem']) {
	padding-inline-start: var(--spacing--2xs);
}

.chevron {
	color: var(--text-color--subtler);
	transition: transform var(--duration--snappy) var(--easing--ease-out);
}

.chevronCollapsed {
	transform: rotate(-90deg);
}

@media (prefers-reduced-motion: reduce) {
	.chevron {
		transition: none;
	}
}

.sectionAction {
	color: var(--text-color--subtler);
}

.viewAll {
	color: var(--text-color--subtler);
	font-size: var(--font-size--2xs);
	text-decoration: underline;
	text-decoration-color: var(--border-color--strong);
	text-underline-offset: 0.2em;

	&:hover,
	&:focus-visible {
		color: var(--text-color--subtle);
	}
}

// The pages sit under their item, like the pages of a project.
.nested {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding-inline-start: var(--spacing--sm);
	padding-block-end: var(--spacing--4xs);
}

.row {
	position: relative;

	// The section gap alone spaces the rows, so the menu item drops its own bottom margin.
	> :first-child {
		margin-block-end: 0;
	}
}

// Marks the Inbox while it has open items.
.dot {
	position: absolute;
	top: 50%;
	inset-inline-end: var(--spacing--xs);
	width: var(--spacing--3xs);
	height: var(--spacing--3xs);
	border-radius: 50%;
	background-color: var(--color--pink-600);
	transform: translateY(-50%);
	pointer-events: none;
}

.footer {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	flex: none;
	padding: var(--spacing--2xs) var(--spacing--2xs) var(--spacing--3xs);
	border-top: var(--border-width) solid transparent;
	transition: border-color var(--duration--snappy) var(--easing--ease-out);

	> .row > :first-child {
		margin-block-end: 0;
	}
}

.footerRaised {
	border-top-color: var(--border-color--subtle);
}

// Matches the lock on the logo of the old sidebar: the instance is read-only.
.readOnly {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	padding: var(--spacing--4xs) var(--spacing--2xs);
	border-radius: var(--radius);
	color: var(--text-color--warning);
	background-color: var(--background--warning);
	border: var(--border-width) solid var(--border-color--warning);
	text-decoration: none;

	@include focus.focus-visible-ring-offset;
}
</style>
