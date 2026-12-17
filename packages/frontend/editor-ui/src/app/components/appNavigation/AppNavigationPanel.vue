<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router';
import { N8nIcon, N8nMenuItem, N8nScrollArea, N8nText } from '@n8n/design-system';
import type { IMenuItem } from '@n8n/design-system';
import { useBalanceBadgeVariant } from '@/experiments/gatewayCreditsTopUpNudges/composables/useBalanceBadgeVariant';
import type { AppNavLink, AppNavSection } from './useAppNavigation';

/** The settings pages, which fill the sidebar behind a row that leads back out. */
defineProps<{
	title: string;
	sections: AppNavSection[];
	back: { label: string; to: RouteLocationRaw };
}>();

const emit = defineEmits<{
	navigate: [link: AppNavLink, event?: Event];
}>();

// Only the Gateway credits settings link counts as a low-balance exposure.
const setMenuItemRef = useBalanceBadgeVariant().trackExposureWhenLow();

const toMenuItem = (link: AppNavLink): IMenuItem => ({
	id: link.id,
	label: link.label,
	icon: link.icon,
	creditsTag: link.creditsTag,
	creditsTagVariant: link.creditsTagVariant,
	route: link.to ? { to: link.to } : undefined,
});
</script>

<template>
	<div :class="$style.panel" data-test-id="app-nav-panel">
		<!-- The page shows no title, so it stays for screen readers only. -->
		<h2 :class="$style.visuallyHidden">{{ title }}</h2>
		<div :class="$style.backBar">
			<RouterLink :to="back.to" :class="$style.back" data-test-id="app-nav-back">
				<span :class="$style.backIcon">
					<N8nIcon icon="arrow-left" size="small" />
				</span>
				<span :class="$style.backLabel">{{ back.label }}</span>
			</RouterLink>
		</div>
		<N8nScrollArea :class="$style.scroll">
			<nav :class="$style.sections" :aria-label="title">
				<section
					v-for="section in sections"
					:key="section.id"
					:class="$style.section"
					:data-test-id="`app-nav-section-${section.id}`"
				>
					<div v-if="section.title" :class="$style.sectionHeader">
						<N8nText size="small" bold color="text-light">{{ section.title }}</N8nText>
					</div>
					<div
						v-for="link in section.links"
						:key="link.id"
						:class="$style.link"
						data-test-id="app-nav-link"
						:data-active="link.active"
						@click="emit('navigate', link, $event)"
					>
						<N8nMenuItem
							:ref="(el) => setMenuItemRef(link.id, el)"
							:item="toMenuItem(link)"
							:active="link.active"
							active-state="manual"
							scroll-label-on-overflow
						/>
					</div>
				</section>
			</nav>
		</N8nScrollArea>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.panel {
	// The current row is one step quieter than elsewhere, so the panel reads as navigation.
	--background--active: var(--background--hover);
	// The icons step back from the labels, except on the current row.
	--n8n-menu-item--icon-color: var(--text-color--subtler);
	// The labels of the other rows take the secondary text color.
	--n8n-menu-item--label-color: var(--text-color--subtle);

	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	min-height: 0;
}

.visuallyHidden {
	position: absolute;
	width: 1px;
	height: 1px;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}

/* Mirrors the N8nMenuItem box, so the back row lines up with the links under it. */
.backBar {
	flex: none;
	padding: var(--spacing--2xs);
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

	// The global link style tints a pressed link with the brand color. The back row keeps
	// its text color, like the nav rows.
	&:active {
		color: var(--text-color);
	}

	@include focus.focus-visible-ring;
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

.scroll {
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
	padding: var(--spacing--4xs) var(--spacing--3xs);
}

.link {
	// The section gap alone spaces the rows, so the menu item drops its own bottom margin.
	> :first-child {
		margin-block-end: 0;
	}
}
</style>
