<script lang="ts" setup>
/**
 * Prototype: switches between the navigation versions. Expand and Slide differ in how the
 * panel reaches a team project's settings pages; Grouped folds the favorites and projects of
 * the rail without names into one item. Collapsed panel works with each of them.
 */
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { N8nSegmentControl, N8nSwitch, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import {
	collapsedRailVariant,
	isPanelStripEnabled,
	isRailExpanded,
} from '@/app/components/appNavigation/projectsNavVariant';
import { useProjectsStore } from '../../projects.store';
import { ProjectTypes } from '../../projects.types';
import {
	projectSettingsNavVariant,
	type ProjectSettingsNavVariant,
} from '../../composables/useProjectSettingsPages';

type NavPrototype = ProjectSettingsNavVariant | 'grouped';

const i18n = useI18n();
const route = useRoute();
const projectsStore = useProjectsStore();

const isTeamProject = computed(() => {
	const projectId = route.params.projectId;
	return projectsStore.myProjects.some(
		(project) => project.id === projectId && project.type === ProjectTypes.Team,
	);
});

const options = computed(() => [
	{ label: i18n.baseText('projects.settings.navVariant.expand'), value: 'expand' as const },
	{ label: i18n.baseText('projects.settings.navVariant.slide'), value: 'slide' as const },
	{ label: i18n.baseText('projects.settings.navVariant.grouped'), value: 'grouped' as const },
]);

const current = computed<NavPrototype>(() =>
	collapsedRailVariant.value === 'grouped' ? 'grouped' : projectSettingsNavVariant.value,
);

const onUpdate = (value: NavPrototype) => {
	if (value === 'grouped') {
		collapsedRailVariant.value = 'grouped';
		// The tree opens the settings pages in place, under their project.
		projectSettingsNavVariant.value = 'expand';
		// Grouped only changes the rail without names, so hide them to show it.
		isRailExpanded.value = false;
		return;
	}
	collapsedRailVariant.value = 'icons';
	projectSettingsNavVariant.value = value;
};
</script>

<template>
	<Teleport to="body">
		<div
			v-if="projectsStore.isTeamProjectFeatureEnabled && isTeamProject"
			:class="$style.switch"
			role="group"
			:aria-label="i18n.baseText('projects.settings.navVariant.label')"
			data-test-id="project-settings-nav-variant"
		>
			<N8nText size="small" color="text-light" :class="$style.label">
				{{ i18n.baseText('projects.settings.navVariant.label') }}
			</N8nText>
			<N8nSegmentControl
				:model-value="current"
				:options="options"
				size="small"
				@update:model-value="onUpdate"
			/>
			<div :class="$style.divider" />
			<N8nSwitch v-model="isPanelStripEnabled" data-test-id="project-settings-nav-strip">
				<template #label>
					<N8nText size="small" color="text-light" :class="$style.label">
						{{ i18n.baseText('projects.settings.navVariant.strip') }}
					</N8nText>
				</template>
			</N8nSwitch>
		</div>
	</Teleport>
</template>

<style lang="scss" module>
.switch {
	position: fixed;
	inset-inline-end: var(--spacing--sm);
	inset-block-end: var(--spacing--sm);
	z-index: 10;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--4xs);
	// Labels start and end the row, so both ends keep the same inset.
	padding-inline: var(--spacing--xs);
	/* Concentric with the segment control inside: its radius plus this padding. */
	border-radius: calc(var(--radius--2xs) + var(--spacing--4xs));
	background-color: var(--background--surface);
	box-shadow:
		0 0 0 1px var(--border-color),
		var(--shadow--md);
}

.label {
	white-space: nowrap;
}

.divider {
	align-self: stretch;
	width: var(--border-width, 1px);
	margin-block: var(--spacing--4xs);
	background-color: var(--border-color);
}
</style>
