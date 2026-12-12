<script setup lang="ts">
import { onMounted, useTemplateRef } from 'vue';

const { inset = false } = defineProps<{
	/** Render the content as a raised panel next to the sidebar */
	inset?: boolean;
}>();

const layoutRef = useTemplateRef('layout');

const emit = defineEmits<{
	mounted: [Element];
}>();

onMounted(() => {
	if (layoutRef.value) emit('mounted', layoutRef.value);
});
</script>

<template>
	<div ref="layout" class="app-grid" :class="[$style.appGrid, { [$style.inset]: inset }]">
		<div v-if="!!$slots.banners" id="banners" :class="$style.banners">
			<slot name="banners" />
		</div>
		<header v-if="!!$slots.header" id="header" :class="$style.header">
			<slot name="header" />
		</header>
		<aside v-if="!!$slots.sidebar" id="sidebar" :class="$style.sidebar">
			<slot name="sidebar" />
		</aside>
		<main id="content" :class="$style.content">
			<div :class="$style.contentWrapper">
				<slot />
			</div>
			<div v-if="!!$slots.footer" :class="$style.contentFooter">
				<slot name="footer" />
			</div>
		</main>
		<aside v-if="!!$slots.aside" id="aside" :class="$style.aside">
			<slot name="aside" />
		</aside>
		<slot name="overlays" />
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/mixins';
@use '@n8n/design-system/css/common/var';

// App grid is the main app layout including modals and other absolute positioned elements
.appGrid {
	position: relative;
	display: grid;
	height: 100%;
	width: 100%;
	grid-area: layout;
	grid-template-areas:
		'banners banners banners'
		'sidebar header aside'
		'sidebar content aside';
	grid-template-columns: auto 1fr auto;
	grid-template-rows: auto auto 1fr;
}

.banners {
	grid-area: banners;
	min-width: 0;
	min-height: 0;
}

.header {
	grid-area: header;
	min-width: 0;
	min-height: 0;
}

.sidebar {
	grid-area: sidebar;
}

.aside {
	grid-area: aside;
	min-width: 0;
	min-height: 0;
	position: relative;
	overflow: hidden;
}

.content {
	display: flex;
	flex-direction: column;
	align-items: center;
	overflow: auto;
	grid-area: content;
	isolation: isolate;

	// Lift the stacking context while the workflow preview iframe NDV is
	// fullscreen so its `z-index` can paint above the sidebar.
	&:has([data-test-id='workflow-preview-iframe'][data-ndv-open]) {
		isolation: auto;
		z-index: auto;
	}
}

.contentWrapper {
	display: flex;
	grid-area: content;
	position: relative;
	overflow: auto;
	height: 100%;
	width: 100%;
	justify-content: center;

	main {
		width: 100%;
		height: 100%;
	}
}

.inset {
	// The sidebar and the gutter share one background, so the panel reads as the foreground.
	--sidebar--border-color: transparent;
	// The sidebars paint the menu background, so they follow the frame.
	--menu--color--background: var(--app-shell--color--background);

	background-color: var(--app-shell--color--background);

	.content {
		// Surfaces inside the content, such as sticky headers and cards, match the content.
		--background--surface: var(--app-shell--content--color--background);

		// The content fills the space to the right, top and bottom edges of the window.
		width: auto;
		height: auto;
		min-width: 0;
		min-height: 0;
		background-color: var(--app-shell--content--color--background);
		overflow: hidden;
		// The content sits above the rail, with rounded left corners and a soft shadow on it.
		position: relative;
		z-index: var.$index-normal;
		border-radius: var(--app-shell--surface--radius) 0 0 var(--app-shell--surface--radius);
		box-shadow: var(--app-shell--surface--shadow);
	}

	// A page header, such as the workflow header, is the top of the same surface. One shape behind
	// the header and the content casts the shadow, so the two parts show no seam.
	&:has(> .header) {
		&::before {
			content: '';
			grid-row: header-start / content-end;
			grid-column: content;
			position: relative;
			z-index: var.$index-normal;
			background-color: var(--app-shell--content--color--background);
			border-radius: var(--app-shell--surface--radius) 0 0 var(--app-shell--surface--radius);
			box-shadow: var(--app-shell--surface--shadow);
		}

		.header {
			position: relative;
			// Above the content, so the parts that hang over its bottom edge stay visible.
			z-index: calc(var.$index-normal + 1);
			// Round only the corner. Parts of the header, such as the workflow tabs, hang over its
			// bottom edge, so the clip leaves the bottom open.
			clip-path: inset(0 0 -100vh 0 round var(--app-shell--surface--radius) 0 0 0);
		}

		.content {
			border-radius: 0 0 0 var(--app-shell--surface--radius);
			box-shadow: none;
		}
	}

	// A docked navigation panel starts the surface, so the content needs no corners of its own.
	&:has(:global(#side-menu[data-docked='true'])) {
		&::before,
		.content {
			border-radius: 0;
			box-shadow: none;
		}

		.header {
			clip-path: none;
		}
	}

	// A thin thumb on a clear track, so the scrollbar blends into the panel.
	// Always reserve the scrollbar space, so the page width stays the same on short
	// pages and while a page loads. A page with a header, such as the canvas, fills the
	// content and does not scroll it.
	&:not(:has(> .header)) .contentWrapper {
		@include mixins.scroll-bar;

		scrollbar-gutter: stable;
	}
}

.contentFooter {
	height: auto;
	z-index: 10;
	width: 100%;
	display: none;

	// Only show footer if there's content
	&:has(*) {
		display: block;
	}
}
</style>
