<script setup lang="ts">
import { computed, ref, useCssModule, watch } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import {
	N8nIcon,
	N8nIconButton,
	N8nLogo,
	N8nMenuItem,
	N8nScrollArea,
	N8nText,
} from '@n8n/design-system';
import { VIEWS } from '@/app/constants';
import type { IMenuItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import KeyboardShortcutTooltip from '@/app/components/KeyboardShortcutTooltip.vue';
import RecentChatIcon from '@/features/agents/n8nChatPage/components/RecentChatIcon.vue';
import { useAgentsN8nChatFlag } from '@/features/agents/composables/useAgentsN8nChatFlag';
import AppNavigationDisclosure from './AppNavigationDisclosure.vue';
import type { AppNavLink, AppNavSection } from './useAppNavigation';

const props = defineProps<{
	title: string;
	sections: AppNavSection[];
	/** The panel is part of the layout; otherwise it floats over the page. */
	isExpanded: boolean;
	/** Show the n8n logo, linking home, in place of the title text */
	showLogo?: boolean;
	/** A row above the sections that leads back out of a nested set of pages. */
	back?: { label: string; to: RouteLocationRaw };
	/** The rail item the panel shows. Pages slide only while it stays the same. */
	owner?: string;
	/** The rail collapses on its own, so the toggle pins the panel instead of collapsing it. */
	pinnable?: boolean;
}>();

const emit = defineEmits<{
	toggle: [];
	search: [event: MouseEvent];
	navigate: [link: AppNavLink, event?: Event];
	unfavorite: [link: AppNavLink];
}>();

const i18n = useI18n();
const settingsStore = useSettingsStore();
const isAgentsN8nChatFlag = useAgentsN8nChatFlag();

const toggleLabel = computed(() => {
	if (props.pinnable) {
		return props.isExpanded
			? i18n.baseText('appNavigation.panel.unpin')
			: i18n.baseText('appNavigation.panel.pin');
	}
	return props.isExpanded
		? i18n.baseText('mainSidebar.state.collapse')
		: i18n.baseText('mainSidebar.state.expand');
});
const toggleIcon = computed(() => {
	if (!props.pinnable) return 'panel-left';
	return props.isExpanded ? 'pin-filled' : 'pin';
});

const toMenuItem = (link: AppNavLink): IMenuItem => ({
	id: link.id,
	label: link.label,
	icon: link.icon,
	preview: link.preview,
	route: link.to ? { to: link.to } : undefined,
	creditsTag: link.badge,
});

/**
 * A nested set of pages slides in from the right, over the pages it came from. The back row
 * slides it out again. Another rail item swaps the panel at once.
 */
const style = useCssModule();
const depth = computed(() => (props.back ? 1 : 0));
const slide = ref<'forward' | 'back' | 'none'>('none');
watch(
	() => [props.owner, depth.value] as const,
	([owner, next], [previousOwner, previous]) => {
		if (owner !== previousOwner || next === previous) slide.value = 'none';
		else slide.value = next > previous ? 'forward' : 'back';
	},
);

/** The nested pages always travel the whole width, on top. The other pages give way behind them. */
const motion = computed(() => {
	const forward = slide.value === 'forward';
	return {
		paneEnterFrom: forward ? style.paneAhead : style.paneBehind,
		paneEnterActive: [style.paneMoving, forward ? style.paneAbove : ''].join(' '),
		paneLeaveTo: forward ? style.paneBehind : style.paneAhead,
		paneLeaveActive: [style.paneMoving, style.paneLeaving, forward ? '' : style.paneAbove].join(
			' ',
		),
		titleEnterFrom: forward ? style.titleAhead : style.titleBehind,
		titleLeaveTo: forward ? style.titleBehind : style.titleAhead,
	};
});

// The link that was clicked leaves with its pane. Focus moves to the page now open, so the
// keyboard keeps its place in the panel.
let focusWasInPane = false;
function rememberFocus(pane: Element) {
	focusWasInPane = pane.contains(document.activeElement);
}
function restoreFocus(pane: Element) {
	if (!focusWasInPane) return;
	focusWasInPane = false;
	const openPage = pane.querySelector<HTMLElement>('[data-active="true"] a');
	(openPage ?? pane.querySelector<HTMLElement>('a'))?.focus({ preventScroll: true });
}
</script>

<template>
	<div :class="$style.panel" data-test-id="app-nav-panel">
		<header :class="$style.header">
			<!-- The title changes places with the pages under it. -->
			<div :class="$style.titleSlot">
				<Transition
					:css="slide !== 'none'"
					:enter-from-class="motion.titleEnterFrom"
					:enter-active-class="$style.titleEntering"
					:leave-to-class="motion.titleLeaveTo"
					:leave-active-class="$style.titleLeaving"
				>
					<div :key="title" :class="$style.titlePane">
						<h2 v-if="showLogo" :class="$style.title">
							<RouterLink
								:to="{ name: VIEWS.HOMEPAGE }"
								:class="$style.logo"
								data-test-id="app-nav-panel-logo"
							>
								<!-- No release channel, so the symbol stays brand pink on dev builds too. -->
								<N8nLogo size="small" :collapsed="false" />
								<!-- The logo replaces the title on screen; screen readers still read the title. -->
								<span :class="$style.visuallyHidden">{{ title }}</span>
							</RouterLink>
						</h2>
						<!-- A panel can put a control in the title's place, such as the project switcher. -->
						<slot v-else-if="$slots.title" name="title" />
						<N8nText v-else tag="h2" size="large" bold color="text-dark" :class="$style.title">
							{{ title }}
						</N8nText>
					</div>
				</Transition>
			</div>
			<KeyboardShortcutTooltip
				v-if="!settingsStore.isCanvasOnly"
				placement="bottom"
				:show-after="500"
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
				:show-after="500"
				:label="toggleLabel"
				:shortcut="{ keys: ['['] }"
			>
				<N8nIconButton
					variant="ghost"
					size="small"
					:icon="toggleIcon"
					icon-size="large"
					:aria-label="toggleLabel"
					:class="$style.headerAction"
					data-test-id="app-nav-toggle"
					@click="emit('toggle')"
				/>
			</KeyboardShortcutTooltip>
		</header>
		<!-- Everything under the header is one pane, so a nested set of pages can slide in. -->
		<div :class="$style.panes">
			<Transition
				:css="slide !== 'none'"
				:enter-from-class="motion.paneEnterFrom"
				:enter-active-class="motion.paneEnterActive"
				:leave-to-class="motion.paneLeaveTo"
				:leave-active-class="motion.paneLeaveActive"
				@before-leave="rememberFocus"
				@enter="restoreFocus"
			>
				<div :key="depth" :class="$style.pane" data-test-id="app-nav-pane">
					<div v-if="back" :class="$style.backBar">
						<RouterLink :to="back.to" :class="$style.back" data-test-id="app-nav-back">
							<span :class="$style.backIcon">
								<N8nIcon icon="arrow-left" size="small" />
							</span>
							<span :class="$style.backLabel">{{ back.label }}</span>
						</RouterLink>
					</div>
					<!-- A rail item can bring its own content, such as the Inbox list, which scrolls itself. -->
					<div v-if="$slots.default" :class="$style.custom">
						<slot />
					</div>
					<N8nScrollArea v-else :class="$style.scroll">
						<nav :class="$style.sections" :aria-label="title">
							<section
								v-for="section in sections"
								:key="section.id"
								:class="$style.section"
								:data-test-id="`app-nav-section-${section.id}`"
							>
								<div v-if="section.title" :class="$style.sectionHeader">
									<N8nText size="small" bold color="text-light">{{ section.title }}</N8nText>
									<RouterLink
										v-if="section.viewAll"
										:to="section.viewAll.to"
										:class="$style.viewAll"
										data-test-id="app-nav-view-all"
									>
										{{ section.viewAll.label }}
									</RouterLink>
								</div>
								<N8nText
									v-if="section.links.length === 0 && section.emptyText"
									size="small"
									color="text-light"
									:class="$style.emptyText"
									data-test-id="app-nav-section-empty"
								>
									{{ section.emptyText }}
								</N8nText>
								<!-- A row without a route, such as the credits top-up, is a button for the keyboard. -->
								<div
									v-for="link in section.links"
									:key="link.id"
									:class="[
										$style.link,
										{ [$style.actionLink]: !link.to, [$style.drillIn]: link.drillIn },
									]"
									:role="link.to ? undefined : 'button'"
									:tabindex="link.to ? undefined : 0"
									data-test-id="app-nav-link"
									:data-active="link.active"
									@click="emit('navigate', link, $event)"
									@keydown.enter.space.self.prevent="!link.to && emit('navigate', link, $event)"
								>
									<N8nMenuItem
										:item="toMenuItem(link)"
										:active="link.active"
										active-state="manual"
										scroll-label-on-overflow
									>
										<template v-if="link.chat && isAgentsN8nChatFlag" #icon>
											<RecentChatIcon :item="link.chat" />
										</template>
									</N8nMenuItem>
									<N8nIcon
										v-if="link.drillIn"
										icon="chevron-right"
										size="small"
										:class="$style.drillInChevron"
										data-test-id="app-nav-drill-in"
									/>
									<N8nIconButton
										v-if="link.favorite"
										:class="$style.unfavorite"
										variant="ghost"
										size="mini"
										icon="x"
										:aria-label="i18n.baseText('favorites.remove')"
										data-test-id="app-nav-unfavorite"
										@click.stop.prevent="emit('unfavorite', link)"
									/>
								</div>
								<AppNavigationDisclosure
									v-if="section.disclosure"
									:disclosure="section.disclosure"
									@navigate="emit('navigate', $event)"
								/>
							</section>
						</nav>
					</N8nScrollArea>
				</div>
			</Transition>
		</div>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.panel {
	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	min-height: 0;
}

.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	height: var(--spacing--2xl);
	// The last icon sits 16px from the right edge, like the title from the left edge. The icon
	// button has its own inset, and the docked panel a border on its right.
	padding: 0 calc(var(--spacing--sm) - var(--spacing--3xs) - var(--border-width, 1px)) 0
		var(--spacing--sm);
	flex: none;
}

.headerAction {
	// Quieter than the title, so the panel's name stays the first thing to read.
	color: var(--text-color--subtler);

	&:hover,
	&:focus-visible {
		color: var(--text-color);
	}
}

.logo {
	display: inline-flex;
	align-items: center;
	color: inherit;
}

.visuallyHidden {
	position: absolute;
	width: 1px;
	height: 1px;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}

.title {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

/* Mirrors the N8nMenuItem box, so the back row lines up with the links under it. */
.backBar {
	flex: none;
	padding: 0 var(--spacing--2xs) var(--spacing--2xs);
}

.back {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	height: var(--spacing--xl);
	padding: var(--spacing--4xs);
	border-radius: var(--radius);
	color: var(--text-color);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	text-decoration: none;

	&:hover {
		background-color: var(--background--hover);
	}
}

.backIcon {
	display: grid;
	place-items: center;
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	flex: none;
	color: var(--text-color--subtle);
}

.backLabel {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

$slide-duration: 300ms;
$slide-easing: var(--easing--ease-out-quint);

.titleSlot {
	position: relative;
	display: flex;
	align-items: center;
	align-self: stretch;
	flex: 1;
	min-width: 0;
}

.titlePane {
	display: flex;
	align-items: center;
	flex: 1;
	min-width: 0;
}

// The new title waits a moment for the old one to fade, so the two don't read as one line.
.titleEntering {
	transition:
		opacity $slide-duration $slide-easing 40ms,
		transform $slide-duration $slide-easing;
}

.titleLeaving {
	position: absolute;
	inset: 0;
	transition:
		opacity 120ms $slide-easing,
		transform $slide-duration $slide-easing;
}

.titleAhead {
	opacity: 0;
	transform: translateX(var(--spacing--sm));
}

.titleBehind {
	opacity: 0;
	transform: translateX(calc(var(--spacing--sm) * -1));
}

.panes {
	position: relative;
	display: flex;
	flex-direction: column;
	flex: 1;
	min-height: 0;
	// A pane on its way in or out stays inside the panel.
	overflow: hidden;
}

.pane {
	position: relative;
	display: flex;
	flex-direction: column;
	flex: 1;
	min-height: 0;
}

.paneMoving {
	transition:
		opacity $slide-duration $slide-easing,
		transform $slide-duration $slide-easing;
}

// The pane on its way out leaves the layout, so the new one is in place from the first frame.
.paneLeaving {
	position: absolute;
	inset: 0;
	pointer-events: none;
}

// The nested pages are a sheet over the other pages: they hide what they cover, and a hairline
// marks their leading edge while they move.
.paneAbove {
	z-index: 1;
	background-color: var(--app-shell--nav-panel--color--background);
	box-shadow: calc(var(--border-width, 1px) * -1) 0 0 var(--border-color--subtle);
}

// Where the nested pages wait: one panel width to the right.
.paneAhead {
	transform: translateX(100%);
}

// Where the other pages wait: a short way to the left and faded, so they read as further back.
.paneBehind {
	opacity: 0;
	transform: translateX(-30%);
}

@media (prefers-reduced-motion: reduce) {
	// Keeps a short fade, which tells that the pages changed, and drops the movement.
	.titleEntering,
	.titleLeaving,
	.paneMoving {
		transition-duration: 120ms;
	}

	.titleAhead,
	.titleBehind,
	.paneAhead,
	.paneBehind {
		opacity: 0;
		transform: none;
	}
}

.scroll {
	flex: 1;
	min-height: 0;
}

.custom {
	display: flex;
	flex-direction: column;
	flex: 1;
	min-height: 0;
}

.sections {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--4xs) var(--spacing--2xs) var(--spacing--sm);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.sectionHeader {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: var(--spacing--4xs) var(--spacing--3xs);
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

.link {
	position: relative;

	// The unstar button shows on hover, over the end of the row.
	&:hover .unfavorite,
	.unfavorite:focus-visible {
		opacity: 1;
	}
}

// The label stops short of the chevron.
.drillIn :global(a) {
	padding-inline-end: var(--spacing--lg);
}

.drillInChevron {
	position: absolute;
	top: 50%;
	inset-inline-end: var(--spacing--2xs);
	transform: translateY(-50%);
	color: var(--text-color--subtler);
	pointer-events: none;
}

.actionLink {
	border-radius: var(--radius);

	@include focus.focus-visible-ring;
}

.unfavorite {
	position: absolute;
	top: 50%;
	inset-inline-end: var(--spacing--4xs);
	transform: translateY(-50%);
	opacity: 0;
}

@media (hover: none) {
	.unfavorite {
		opacity: 1;
	}
}

.emptyText {
	display: block;
	padding: var(--spacing--4xs) var(--spacing--3xs);
}
</style>
