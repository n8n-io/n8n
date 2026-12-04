<script setup lang="ts">
import { N8nIcon, N8nMenuItem, type IMenuItem } from '@n8n/design-system';
import { computed, ref, useId, watch } from 'vue';
import type { AppNavLink, AppNavSection } from './useAppNavigation';

/**
 * A row of the panel that opens in place to list more pages under it. It opens by itself when
 * one of its pages is on screen, and otherwise stays the way the user left it.
 */
const props = defineProps<{ disclosure: NonNullable<AppNavSection['disclosure']> }>();

const emit = defineEmits<{
	navigate: [link: AppNavLink];
}>();

const pagesId = useId();
const open = ref(props.disclosure.open);

watch(
	() => props.disclosure.open,
	(shouldOpen) => {
		if (shouldOpen) open.value = true;
	},
);

/** Shut with one of its pages on screen, the row itself shows where the user is. */
const holdsOpenPage = computed(() => props.disclosure.open && !open.value);

const toMenuItem = (link: AppNavLink): IMenuItem => ({
	id: link.id,
	label: link.label,
	icon: link.icon,
	preview: link.preview,
	route: link.to ? { to: link.to } : undefined,
});
</script>

<template>
	<div>
		<button
			type="button"
			:class="[$style.toggle, { [$style.holdsOpenPage]: holdsOpenPage }]"
			:aria-expanded="open"
			:aria-controls="pagesId"
			data-test-id="app-nav-disclosure"
			@click="open = !open"
		>
			<span :class="$style.icon">
				<N8nIcon :icon="disclosure.icon" size="large" />
			</span>
			<span :class="$style.label">{{ disclosure.label }}</span>
			<N8nIcon
				icon="chevron-right"
				size="small"
				:class="[$style.chevron, { [$style.chevronOpen]: open }]"
			/>
		</button>
		<!-- The pages stay in the page while shut, so the row can open and shut smoothly. -->
		<div
			:id="pagesId"
			:class="[$style.reveal, { [$style.revealOpen]: open }]"
			:inert="!open"
			data-test-id="app-nav-disclosure-pages"
		>
			<div :class="$style.clip">
				<div :class="$style.pages">
					<template v-for="section in disclosure.sections" :key="section.id">
						<div
							v-for="link in section.links"
							:key="link.id"
							:class="{ [$style.inactive]: !link.active }"
							data-test-id="app-nav-link"
							:data-active="link.active"
							@click="emit('navigate', link)"
						>
							<N8nMenuItem
								:item="toMenuItem(link)"
								:active="link.active"
								scroll-label-on-overflow
							/>
						</div>
					</template>
				</div>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
// Opening shows something new, so it takes a little longer than shutting.
$open-duration: 280ms;
$shut-duration: var(--duration--snappy);
$easing: var(--easing--ease-out-quart);

/* Mirrors the N8nMenuItem box, so the row reads as one of the list. */
.toggle {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	width: 100%;
	height: var(--spacing--xl);
	padding: var(--spacing--4xs);
	border: 1px solid transparent;
	border-radius: var(--radius);
	background: none;
	color: var(--text-color);
	cursor: pointer;
	font-family: inherit;
	font-size: var(--font-size--sm);
	text-align: start;

	&:hover {
		background-color: var(--background--hover);
	}

	&:focus-visible {
		outline: var(--focus--border-width, 2px) solid var(--focus--border-color, currentColor);
		outline-offset: -2px;
	}
}

.holdsOpenPage,
.holdsOpenPage:hover {
	background-color: var(--background--active);
}

.icon {
	display: grid;
	place-items: center;
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	flex: none;
	color: var(--text-color--subtle);
}

.label {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.chevron {
	flex: none;
	margin-inline-end: var(--spacing--4xs);
	color: var(--text-color--subtler);
	transition: transform $shut-duration $easing;
}

.chevronOpen {
	transform: rotate(90deg);
	transition-duration: $open-duration;
}

/* A grid row can grow from nothing to the height of what it holds, which `height` can't. */
.reveal {
	display: grid;
	grid-template-rows: 0fr;
	// Once shut, the pages are out of reach of the keyboard and of a search in the page.
	visibility: hidden;
	transition:
		grid-template-rows $shut-duration $easing,
		visibility 0s linear $shut-duration;
}

.revealOpen {
	grid-template-rows: 1fr;
	visibility: visible;
	transition:
		grid-template-rows $open-duration $easing,
		visibility 0s;
}

.clip {
	min-height: 0;
	overflow: hidden;
}

/* A rule down the side ties the pages to the row that opened them. */
.pages {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	margin: var(--spacing--5xs) 0 0 var(--spacing--sm);
	padding-inline-start: var(--spacing--3xs);
	border-inline-start: var(--border);
	// The pages come down from under the row as it opens.
	opacity: 0;
	transform: translateY(calc(var(--spacing--2xs) * -1));
	transition:
		opacity $shut-duration $easing,
		transform $shut-duration $easing;
}

.revealOpen .pages {
	opacity: 1;
	transform: none;
	transition-duration: $open-duration;
}

// A router link is marked active on any route below its path. Only our own state counts.
.inactive {
	:global(.router-link-active) {
		background-color: transparent;
	}

	:global(.router-link-active:hover) {
		background-color: var(--background--hover);
	}
}

@media (prefers-reduced-motion: reduce) {
	.chevron,
	.reveal,
	.pages {
		transition: none;
	}

	.pages {
		transform: none;
	}
}
</style>
