<script lang="ts" setup>
import {
	N8nContextMenu,
	N8nSpinner,
	N8nHoverCard,
	N8nIcon,
	N8nIconButton,
	N8nTabsList,
	N8nTabsTrigger,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import type { ContextMenuItem, ContextMenuNode } from '@n8n/design-system';
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useTimeoutFn } from '@vueuse/core';
import { useClipboard } from '@n8n/composables/useClipboard';
import { useToast } from '@n8n/composables/useToast';
import { useSkillsStore } from '@/features/settings/context/skills.store';
import TimeAgo from '@/app/components/TimeAgo.vue';
import { HOVER_DELAY } from '@/app/constants/durations';
import AgentFolderDialog from '@/features/agents/components/AgentFolderDialog.vue';
import {
	isArtifactTab,
	type ArtifactTab,
	type PreviewTab,
} from '@/features/ai/instanceAi/useCanvasPreview';
import { artifactRoute, useArtifactLinks } from '@/features/ai/instanceAi/artifactLinks';
import {
	hasTabSummary,
	useArtifactTabSummaries,
} from '@/features/ai/instanceAi/useArtifactTabSummaries';
import {
	useTabContextMenuActions,
	type ArtifactContextMenuAction,
} from '@/features/ai/instanceAi/composables/useTabContextMenuActions';
import {
	TAB_DRAG_IGNORE_ATTRIBUTE,
	useTabDragReorder,
} from '@/features/ai/instanceAi/composables/useTabDragReorder';
import InstanceAiResourcePicker from '@/features/ai/instanceAi/components/InstanceAiResourcePicker.vue';

// Experiment cleanup: remove with openWorkflowInAssistant.
import ManualEditorButton from '@/experiments/openWorkflowInAssistant/components/ManualEditorButton.vue';

const props = withDefaults(
	defineProps<{
		tabs: PreviewTab[];
		activeTabId?: string;
		isExpanded?: boolean;
		isExpandDisabled?: boolean;
		previewToggleLabel?: string;
		/** The thread's project. The new tab picker lists its resources. */
		projectId?: string;
	}>(),
	{
		isExpanded: false,
		isExpandDisabled: false,
		previewToggleLabel: undefined,
		projectId: undefined,
	},
);

const emit = defineEmits<{
	togglePreview: [];
	toggleExpanded: [];
	closeTab: [tabId: string];
	openTab: [tab: ArtifactTab];
	reorderTab: [tabId: string, toIndex: number];
}>();

const i18n = useI18n();
const clipboard = useClipboard();
const { artifactUrl, openArtifactInNewTab } = useArtifactLinks();
const toast = useToast();
const skillsStore = useSkillsStore();
const tabListRef = ref<HTMLElement | null>(null);
const sizeToggleLabel = computed(() =>
	i18n.baseText(
		props.isExpanded ? 'instanceAi.previewTabBar.collapse' : 'instanceAi.previewTabBar.expand',
	),
);

function handleToggleExpanded() {
	if (props.isExpandDisabled) return;
	emit('toggleExpanded');
}

function getTabListElement() {
	const tabList = tabListRef.value;
	if (tabList instanceof HTMLElement) return tabList;
	return (tabList as { $el?: HTMLElement } | null)?.$el ?? null;
}

function scrollTabIntoView(tabId: string) {
	const tabList = getTabListElement();
	if (!tabList) return;

	// Measure the tab item, not the trigger, which is positioned inside it.
	const activeTab = Array.from(tabList.querySelectorAll<HTMLElement>('[data-tab-item-id]')).find(
		(tab) => tab.dataset.tabItemId === tabId,
	);
	if (!activeTab) return;

	const tabLeft = activeTab.offsetLeft;
	const tabRight = tabLeft + activeTab.offsetWidth;
	const visibleLeft = tabList.scrollLeft;
	const visibleRight = visibleLeft + tabList.clientWidth;

	const nextScrollLeft =
		tabLeft < visibleLeft
			? tabLeft
			: tabRight > visibleRight
				? tabRight - tabList.clientWidth
				: undefined;

	if (nextScrollLeft === undefined) return;
	if (typeof tabList.scrollTo === 'function') {
		tabList.scrollTo({ left: nextScrollLeft, behavior: 'smooth' });
	} else {
		tabList.scrollLeft = nextScrollLeft;
	}
}

// Bring the active tab into view when the selection changes (e.g. auto-switch
// on execution), without scrolling any outer app containers.
watch(
	() => props.activeTabId,
	(tabId) => {
		if (!tabId) return;
		void nextTick(() => {
			scrollTabIntoView(tabId);
		});
	},
);

type HoverTarget = { tabId: string; reference: HTMLElement };

const {
	getSummary: getArtifactSummary,
	displayName,
	refresh: refreshSummaries,
} = useArtifactTabSummaries(() => props.tabs.filter(isArtifactTab));
// A browser tab has no stored resource behind it, so it has no summary.
const getSummary = (tab: PreviewTab) => (isArtifactTab(tab) ? getArtifactSummary(tab) : undefined);

type TabContextMenuAction = 'open' | 'copyLink' | ArtifactContextMenuAction;

const tabContextMenuActions = useTabContextMenuActions({
	activeTabId: () => props.activeTabId,
	defaultProjectId: () => props.projectId,
	getSummary,
	displayName,
	refreshSummaries,
	onCloseTab: (tabId) => emit('closeTab', tabId),
});

function tabContextMenuItems(tab: PreviewTab): Array<ContextMenuNode<TabContextMenuAction>> {
	const disabled = !isArtifactTab(tab) || !artifactRoute(tab.type, tab.id, tab.projectId);
	const staticItems: Array<ContextMenuItem<TabContextMenuAction>> = [
		{
			type: 'item',
			id: 'open',
			label: i18n.baseText(
				tab.type === 'skill'
					? 'instanceAi.previewTabBar.openInSkillHub'
					: 'instanceAi.previewTabBar.openInEditor',
			),
			icon: { type: 'icon', value: 'external-link' },
			disabled,
		},
		{
			type: 'item',
			id: 'copyLink',
			label: i18n.baseText('instanceAi.previewTabBar.copyLink'),
			icon: { type: 'icon', value: 'link' },
			disabled,
		},
	];

	const artifactGroups = tabContextMenuActions.getArtifactContextMenuNodes(tab);
	if (artifactGroups.length === 0) return staticItems;

	return [
		{
			type: 'group',
			id: 'tab-actions',
			children: staticItems,
		},
		...artifactGroups,
	];
}

function handleTabContextMenuSelect(tab: PreviewTab, action: TabContextMenuAction) {
	if (action === 'open') {
		handleOpenInEditor(tab);
	} else if (action === 'copyLink') {
		void handleCopyLink(tab);
	} else {
		void tabContextMenuActions.handleArtifactAction(tab, action);
	}
}

function handleOpenInEditor(tab: PreviewTab) {
	if (!isArtifactTab(tab)) return;
	openArtifactInNewTab(tab.type, tab.id, tab.projectId);
}

function tabName(tab: PreviewTab): string {
	if (!isArtifactTab(tab)) return tab.name;
	return tab.type === 'skill' ? (skillsStore.skillNames.get(tab.id) ?? tab.name) : displayName(tab);
}
const hoverTarget = shallowRef<HoverTarget | null>(null);
// Read the tab from the current props, so a rename shows at once while the card is open.
const hoveredTab = computed(() => {
	const target = hoverTarget.value;
	const tab = target && props.tabs.find(({ id }) => id === target.tabId);
	return tab ? { tab, reference: target.reference } : null;
});
const hoveredSummary = computed(() =>
	hoveredTab.value ? getSummary(hoveredTab.value.tab) : undefined,
);
const isHoveredSummaryLoading = computed(
	() =>
		!!hoveredTab.value &&
		isArtifactTab(hoveredTab.value.tab) &&
		hasTabSummary(hoveredTab.value.tab) &&
		hoveredSummary.value === undefined,
);
const hoveredStatus = computed(() => {
	const summary = hoveredSummary.value;
	if (!summary) return undefined;
	if (summary.type === 'workflow') {
		if (summary.isArchived) {
			return {
				label: i18n.baseText('workflows.item.archived'),
				published: false,
			};
		}
		return {
			label: i18n.baseText(
				summary.published ? 'workflows.published' : 'instanceAi.previewTabBar.draft',
			),
			published: summary.published,
		};
	}
	return {
		label: i18n.baseText('dataTable.card.column.count', {
			adjustToNumber: summary.columnCount,
			interpolate: { count: summary.columnCount },
		}),
		published: false,
	};
});

function setHoveredTab(target: HoverTarget) {
	hoverTarget.value = target;
	// The tab can close while the open delay runs.
	if (!hoveredTab.value) {
		hoverTarget.value = null;
		return;
	}
	// Keep the stored details on screen while this refresh runs.
	if (isArtifactTab(hoveredTab.value.tab)) void refreshSummaries([hoveredTab.value.tab]);
}

const { start: startOpenTimer, stop: stopOpenTimer } = useTimeoutFn(
	setHoveredTab,
	HOVER_DELAY.SHOW,
	{ immediate: false },
);

const { start: startCloseTimer, stop: stopCloseTimer } = useTimeoutFn(
	() => {
		hoverTarget.value = null;
	},
	// The grace lets the pointer cross the gap between tabs, so the open card
	// moves to the next tab instead of closing and waiting to open again.
	HOVER_DELAY.LEAVE,
	{ immediate: false },
);

function showTabHoverCard(tab: PreviewTab, event: MouseEvent) {
	if (!(event.currentTarget instanceof HTMLElement)) return;
	if (tabDrag.draggedTabId.value !== undefined) return;
	const target = { tabId: tab.id, reference: event.currentTarget };
	stopCloseTimer();

	if (hoveredTab.value) {
		setHoveredTab(target);
	} else {
		startOpenTimer(target);
	}
}

function scheduleHideTabHoverCard() {
	stopOpenTimer();
	if (hoveredTab.value) startCloseTimer();
}

function hideTabHoverCard() {
	stopOpenTimer();
	stopCloseTimer();
	hoverTarget.value = null;
}

// A removed tab fires no mouseleave, so close the card when its tab is gone.
watch(hoveredTab, (tab) => {
	if (!tab && hoverTarget.value) hideTabHoverCard();
});

function handleHoverCardOpenChange(open: boolean) {
	if (!open) hideTabHoverCard();
}

// --- Reordering ---

const tabDrag = useTabDragReorder({
	getTabElements: () => {
		const tabList = getTabListElement();
		return tabList ? Array.from(tabList.querySelectorAll<HTMLElement>('[data-tab-item-id]')) : [];
	},
	onReorder: (tabId, toIndex) => emit('reorderTab', tabId, toIndex),
	onDragStart: () => hideTabHoverCard(),
});

async function handleCopyLink(tab: PreviewTab) {
	if (!isArtifactTab(tab)) return;
	const url = artifactUrl(tab.type, tab.id, tab.projectId);
	if (!url) return;
	await clipboard.copy(url);
	toast.showMessage({ title: i18n.baseText('generic.copiedToClipboard'), type: 'success' });
}
</script>

<template>
	<div :class="$style.header">
		<N8nIconButton
			v-if="previewToggleLabel"
			icon="panel-right"
			variant="ghost"
			size="medium"
			:aria-label="previewToggleLabel"
			:title="previewToggleLabel"
			:aria-pressed="true"
			data-test-id="instance-ai-artifacts-preview-toggle"
			@click="emit('togglePreview')"
		/>
		<N8nTabsList
			ref="tabListRef"
			:aria-label="i18n.baseText('instanceAi.artifactsPanel.title')"
			:class="$style.tabList"
		>
			<N8nContextMenu
				v-for="tab in tabs"
				:key="tab.id"
				:items="tabContextMenuItems(tab)"
				@select="handleTabContextMenuSelect(tab, $event)"
				@update:open="tabContextMenuActions.onContextMenuOpen(tab, $event)"
				@close-auto-focus="tabContextMenuActions.handleCloseAutoFocus"
			>
				<template #trigger>
					<!-- The close button cannot sit inside the trigger button, so both share a wrapper. -->
					<div
						:class="[
							$style.tab,
							{
								[$style.tabActive]: tab.id === activeTabId,
								[$style.tabDragging]: tab.id === tabDrag.draggedTabId.value,
							},
						]"
						:data-tab-item-id="tab.id"
						@pointerdown="tabDrag.onPointerDown(tab.id, $event)"
						@mouseenter="showTabHoverCard(tab, $event)"
						@mouseleave="scheduleHideTabHoverCard"
						@contextmenu="hideTabHoverCard"
						@mousedown.middle.prevent
						@auxclick.middle.prevent="emit('closeTab', tab.id)"
					>
						<N8nTabsTrigger
							:value="tab.id"
							:data-tab-id="tab.id"
							:class="$style.tabTrigger"
							@keydown.delete.prevent="emit('closeTab', tab.id)"
						>
							<!-- The chat asks the user for an answer, so the tab draws the eye to it. -->
							<span
								v-if="isArtifactTab(tab) && tab.waiting"
								:class="[$style.icon, $style.draftWaitingDot]"
								aria-hidden="true"
								data-test-id="instance-ai-tab-waiting-dot"
							/>
							<N8nSpinner
								v-else-if="isArtifactTab(tab) && tab.building"
								type="dots"
								size="large"
								:class="$style.icon"
								data-test-id="instance-ai-tab-building-spinner"
							/>
							<N8nIcon v-else :icon="tab.icon" size="large" :class="$style.icon" />
							<span :class="$style.label">{{ tabName(tab) }}</span>
							<!-- The browser task waits for the user. -->
							<span
								v-if="tab.type === 'browser' && tab.userAction"
								:class="$style.waitingDot"
								role="img"
								:aria-label="i18n.baseText('instanceAi.cloudBrowser.needsYou')"
								data-test-id="instance-ai-tab-waiting"
							/>
						</N8nTabsTrigger>
						<span :class="$style.closeSlot">
							<N8nIconButton
								icon="x"
								variant="ghost"
								size="xsmall"
								:class="$style.closeButton"
								v-bind="{ [TAB_DRAG_IGNORE_ATTRIBUTE]: '' }"
								:aria-label="
									i18n.baseText('instanceAi.previewTabBar.closeTab', {
										interpolate: { name: tabName(tab) },
									})
								"
								data-test-id="instance-ai-tab-close"
								@click.stop="emit('closeTab', tab.id)"
							/>
						</span>
					</div>
				</template>
			</N8nContextMenu>
			<InstanceAiResourcePicker
				v-if="projectId"
				:project-id="projectId"
				:excluded-tabs="tabs.filter(isArtifactTab)"
				@select="emit('openTab', $event)"
			>
				<template #trigger="{ isOpen }">
					<N8nIconButton
						icon="plus"
						variant="ghost"
						size="small"
						:class="[$style.newTabButton, { [$style.newTabButtonOpen]: isOpen }]"
						:aria-label="i18n.baseText('instanceAi.previewTabBar.newTab')"
						data-test-id="instance-ai-new-tab-button"
					/>
				</template>
			</InstanceAiResourcePicker>
		</N8nTabsList>
		<!-- One shared card follows the hovered tab, so each tab does not mount its own. -->
		<N8nHoverCard
			:open="!!hoveredTab"
			hide-trigger
			:reference="hoveredTab?.reference"
			side="bottom"
			align="center"
			:side-offset="4"
			:open-delay="0"
			:close-delay="0"
			:content-class="$style.hoverCard"
			@update:open="handleHoverCardOpenChange"
		>
			<template #content>
				<div
					v-if="hoveredTab"
					:class="$style.hoverCardBody"
					data-test-id="instance-ai-tab-hover-card"
				>
					<div :class="$style.hoverCardText">
						<span :class="$style.hoverCardName">{{ tabName(hoveredTab.tab) }}</span>
						<span v-if="hoveredSummary" :class="$style.hoverCardMeta">
							{{ i18n.baseText('instanceAi.previewTabBar.edited') }}
							<TimeAgo :date="hoveredSummary.updatedAt" />
						</span>
						<!-- Placeholders keep the card size stable until the first load ends. -->
						<span
							v-else-if="isHoveredSummaryLoading"
							:class="[$style.hoverCardMeta, $style.placeholder, $style.placeholderMeta]"
							data-test-id="instance-ai-tab-hover-card-placeholder"
						>
							<N8nLoading variant="custom" :class="$style.placeholderSkeleton" />
						</span>
					</div>
					<span
						v-if="isHoveredSummaryLoading"
						:class="[$style.statusTag, $style.placeholder, $style.placeholderTag]"
					>
						<N8nLoading variant="custom" :class="$style.placeholderSkeleton" />
					</span>
					<span
						v-else-if="hoveredStatus"
						:class="[$style.statusTag, { [$style.statusTagPublished]: hoveredStatus.published }]"
						data-test-id="instance-ai-tab-hover-card-status"
					>
						{{ hoveredStatus.label }}
					</span>
				</div>
			</template>
		</N8nHoverCard>
		<!-- Experiment cleanup: remove with openWorkflowInAssistant. -->
		<ManualEditorButton :tabs="tabs.filter(isArtifactTab)" :active-tab-id="activeTabId" />
		<N8nIconButton
			:icon="isExpanded ? 'minimize-2' : 'maximize-2'"
			variant="ghost"
			size="medium"
			:disabled="isExpandDisabled"
			:aria-label="sizeToggleLabel"
			:title="isExpandDisabled ? undefined : sizeToggleLabel"
			data-test-id="instance-ai-preview-expand-toggle"
			@click="handleToggleExpanded"
		/>
		<AgentFolderDialog
			v-if="tabContextMenuActions.agentFolderMoveState.value"
			:project-id="tabContextMenuActions.agentFolderMoveState.value.projectId"
			:action="tabContextMenuActions.agentFolderMoveState.value.action"
			@close="tabContextMenuActions.agentFolderMoveState.value = null"
			@saved="tabContextMenuActions.onAgentFolderMoved"
		/>
	</div>
</template>

<style lang="scss" module>
.waitingDot {
	flex-shrink: 0;
	width: var(--spacing--3xs);
	height: var(--spacing--3xs);
	border-radius: 50%;
	background: var(--color--warning);
	animation: waiting-pulse 1.4s ease-in-out infinite;
}

@keyframes waiting-pulse {
	50% {
		opacity: 0.3;
	}
}

@property --right--fade {
	syntax: '<length>';
	inherits: false;
	initial-value: 0;
}

@property --label--fade {
	syntax: '<length>';
	inherits: false;
	initial-value: 0;
}

@keyframes scrollfade {
	0%,
	90% {
		--right--fade: 3rem;
	}
	99.9% {
		--right--fade: 0;
	}
}

// Only a label that overflows gets an active scroll timeline, so short labels stay unfaded.
@keyframes labelfade {
	from,
	to {
		--label--fade: var(--spacing--xl);
	}
}

.header {
	flex-shrink: 0;
	// 6px above and below the tabs, plus the 1px bottom border.
	height: 45px;
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	padding: 0 var(--spacing--3xs) 0 var(--spacing--2xs);
	border-bottom: 1px solid var(--border-color--subtle);
	background-color: var(--background--surface);
}

.tabList {
	flex: 1 1 0;
	min-width: 0;
	height: 100%;
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	// With the header gap, this leaves 8px between the preview toggle and the first tab.
	padding: 0 var(--spacing--xs) 0 var(--spacing--4xs);
	overflow-x: auto;
	scrollbar-width: none;
	position: relative;

	// Scroll-driven right edge fade only where supported.
	@supports (animation-timeline: scroll()) {
		mask: linear-gradient(to right, #ffff 0 calc(100% - var(--right--fade)), #0000);
		animation: scrollfade;
		animation-timeline: --scrollfade;
		scroll-timeline: --scrollfade x;
	}
}

.tab {
	--tab--background: transparent;

	position: relative;
	flex: 0 1 auto;
	min-width: 64px;
	max-width: 270px;
	height: var(--height--md);
	display: flex;
	border-radius: var(--radius--2xs);
	background-color: var(--tab--background);

	// The dark surface is neutral-900 already, so a fixed neutral would not show on hover.
	&:hover {
		--tab--background: var(--background--hover);
	}

	&.tabActive {
		--tab--background: light-dark(var(--color--neutral-150), var(--color--neutral-800));
	}

	// The drag composable moves the tabs through inline styles.
	&.tabDragging {
		z-index: 1;
		cursor: grabbing;
	}

	// Show the close button on hover and while it has keyboard focus.
	&:hover .closeSlot,
	.closeSlot:focus-within {
		opacity: 1;
	}

	// Only the button takes the pointer. A click on the rest of the cover reaches the trigger below.
	&:hover .closeButton,
	.closeSlot:focus-within .closeButton {
		pointer-events: auto;
	}
}

.tabTrigger {
	flex: 1 1 auto;
	min-width: 0;
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	padding: 0 var(--spacing--xs);
	border: none;
	border-radius: inherit;
	background-color: transparent;
	color: var(--text-color--subtle);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--lg);
	cursor: pointer;

	&[data-state='active'] {
		color: var(--text-color);
	}

	.label {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;

		@supports (animation-timeline: scroll()) {
			mask: linear-gradient(to left, #0000 0, #ffff var(--label--fade));
			animation: labelfade linear;
			animation-timeline: --labelfade;
			scroll-timeline: --labelfade x;
		}

		@supports not (animation-timeline: scroll()) {
			text-overflow: ellipsis;
		}
	}
}

// Covers the end of the label with the tab background, so the tab keeps its width.
// The hover background is translucent, so it is layered on the surface to hide the label.
.closeSlot {
	--close-slot--background:
		linear-gradient(var(--tab--background), var(--tab--background)), var(--background--surface);

	position: absolute;
	top: 0;
	right: 0;
	bottom: 0;
	display: flex;
	align-items: center;
	padding-right: var(--spacing--4xs);
	border-radius: 0 var(--radius--2xs) var(--radius--2xs) 0;
	background: var(--close-slot--background);
	opacity: 0;
	pointer-events: none;

	&::before {
		content: '';
		position: absolute;
		top: 0;
		right: 100%;
		bottom: 0;
		width: var(--spacing--sm);
		background: var(--close-slot--background);
		mask-image: linear-gradient(to left, #000, #0000);
	}
}

.icon {
	flex-shrink: 0;
}

.draftWaitingDot {
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	margin-inline: var(--spacing--5xs);
	border-radius: var(--radius--full);
	background: var(--color--danger);
}

.hoverCard {
	pointer-events: none;
	width: 238px;
	padding: var(--spacing--2xs);
	border: 1px solid var(--border-color--subtle);
	border-radius: var(--radius--xl);
	box-shadow: var(--shadow--sm);
}

.hoverCardBody {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--3xs);
}

.hoverCardText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	padding: 0 var(--spacing--4xs);
	line-height: var(--line-height--lg);
	word-break: break-word;
}

.hoverCardName {
	color: var(--text-color);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
}

.hoverCardMeta {
	color: var(--text-color--subtler);
	font-size: var(--font-size--2xs);
}

.placeholder {
	position: relative;

	// Keeps the line box of the text it replaces, so the card does not resize.
	&::before {
		content: '\00a0';
	}

	// The skeleton draws the shape, so hide the background of the tag it replaces.
	&.statusTag {
		background-color: transparent;
	}
}

.placeholderSkeleton {
	position: absolute;
	inset: 0;
}

.placeholderMeta {
	width: 60%;
}

.placeholderTag {
	width: 4rem;
}

// N8nBadge always renders a medium-weight label, but the design uses regular weight.
.statusTag {
	padding: var(--spacing--4xs) var(--spacing--2xs);
	border-radius: var(--radius);
	background-color: light-dark(var(--color--neutral-100), var(--color--neutral-700));
	color: light-dark(var(--color--neutral-800), var(--color--neutral-white));
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--regular);
	line-height: var(--line-height--lg);
	white-space: nowrap;
}

.statusTagPublished {
	background-color: light-dark(var(--color--green-100), var(--color--green-800));
	color: light-dark(var(--color--green-800), var(--color--neutral-white));
}

.newTabButton {
	flex-shrink: 0;
}

// Keep the hover background while the picker is open, as in the design.
.newTabButtonOpen {
	background-color: var(--background--hover);
}
</style>
