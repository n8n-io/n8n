<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { N8nIcon, N8nMenuItem, N8nText, type IMenuItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import {
	useProjectSettingsPages,
	type ProjectSettingsPage,
} from '@/features/collaboration/projects/composables/useProjectSettingsPages';

const route = useRoute();
const i18n = useI18n();
const projectsStore = useProjectsStore();
const { pagesFor, groupsFor } = useProjectSettingsPages();

const project = computed(() => {
	const projectId = route.params.projectId;
	const current = projectsStore.currentProject;
	return current && current.id === projectId ? current : null;
});

const groups = computed(() => (project.value ? groupsFor(project.value) : []));

/** The open page, or the first page when the route names none */
const openPageId = computed(() => {
	if (!project.value) return undefined;
	const pages = pagesFor(project.value);
	return (pages.find((page) => page.id === route.params.section) ?? pages[0])?.id;
});

const backTo = computed(() => ({
	name: VIEWS.PROJECTS_WORKFLOWS,
	params: { projectId: project.value?.id ?? '' },
}));

const toMenuItem = (page: ProjectSettingsPage): IMenuItem => ({
	id: page.id,
	label: page.label,
	icon: page.icon,
	route: { to: page.to },
});
</script>

<template>
	<aside v-if="project" :class="$style.nav" data-test-id="project-settings-nav">
		<div :class="$style.inner">
			<RouterLink :to="backTo" :class="$style.back" data-test-id="project-settings-back">
				<N8nIcon icon="arrow-left" size="small" :class="$style.backIcon" />
				<span :class="$style.backLabel">{{ i18n.baseText('appNavigation.back.project') }}</span>
			</RouterLink>
			<nav :class="$style.groups" :aria-label="i18n.baseText('projects.settings')">
				<section v-for="group in groups" :key="group.id" :class="$style.group">
					<N8nText
						v-if="group.title"
						size="small"
						bold
						color="text-light"
						:class="$style.groupTitle"
					>
						{{ group.title }}
					</N8nText>
					<N8nMenuItem
						v-for="page in group.pages"
						:key="page.id"
						:item="toMenuItem(page)"
						:active="page.id === openPageId"
						active-state="manual"
						:data-test-id="`project-settings-nav-${page.id}`"
					/>
				</section>
			</nav>
		</div>
	</aside>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

// A column on the left of the white content area, with a hairline on its right.
.nav {
	// The current row is one step quieter than elsewhere, so the column reads as navigation.
	--background--active: var(--background--hover);
	--n8n-menu-item--icon-color: var(--text-color--subtler);
	--n8n-menu-item--label-color: var(--text-color--subtle);

	flex: none;
	// As wide as the main sidebar: 256px - 16px.
	width: calc(var(--spacing--5xl) - var(--spacing--sm));
	border-inline-end: var(--border-width, 1px) solid var(--border-color--subtle);
}

// The links stay in view while a long settings page scrolls.
.inner {
	position: sticky;
	top: 0;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--lg) var(--spacing--2xs);
}

.back {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	align-self: flex-start;
	padding: var(--spacing--4xs) var(--spacing--3xs);
	border-radius: var(--radius);
	color: var(--text-color--subtle);
	font-size: var(--font-size--sm);
	text-decoration: none;

	&:hover {
		color: var(--text-color);
		background-color: var(--background--hover);
	}

	@include focus.focus-visible-ring;
}

.backIcon {
	flex: none;
}

.backLabel {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.groups {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);

	// The group gap alone spaces the rows.
	> :global(.n8n-menu-item),
	> * {
		margin-block-end: 0;
	}
}

.groupTitle {
	padding: var(--spacing--4xs) var(--spacing--3xs);
}
</style>
