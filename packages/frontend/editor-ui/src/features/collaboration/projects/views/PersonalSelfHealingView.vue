<script lang="ts" setup>
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import {
	ProjectSelfHealingSection,
	SelfHealingBehaviorPreview,
	SHOW_SELF_HEALING_BEHAVIOR_PREVIEW,
} from '@n8n/frontend-module-self-healing';
import PageViewLayout from '@/app/components/layouts/PageViewLayout.vue';
import ResourcesListSkeleton from '@/app/components/layouts/ResourcesListSkeleton.vue';
import ProjectHeader from '../components/ProjectHeader.vue';
import { useProjectsStore } from '../projects.store';
import { isSelfHealingEnabled } from '../projects.utils';

const route = useRoute();
const projectsStore = useProjectsStore();

const projectId = computed(() => {
	const id = projectsStore.currentProject?.id;
	return id && id === route.params.projectId ? id : undefined;
});

// DESIGN PREVIEW: without the license only the mock behavior settings show.
const sectionEnabled = isSelfHealingEnabled();
const previewMembers = computed(() =>
	(projectsStore.currentProject?.relations ?? []).map(({ id, firstName, lastName, email }) => ({
		id,
		name: [firstName, lastName].filter(Boolean).join(' ') || email || id,
	})),
);
</script>

<template>
	<PageViewLayout>
		<template #header>
			<ProjectHeader main-button="selfHealing" />
		</template>
		<template v-if="projectId">
			<ProjectSelfHealingSection
				v-if="sectionEnabled"
				:project-id="projectId"
				variant="personalTab"
			>
				<template #loading>
					<ResourcesListSkeleton />
				</template>
			</ProjectSelfHealingSection>
			<SelfHealingBehaviorPreview
				v-if="SHOW_SELF_HEALING_BEHAVIOR_PREVIEW"
				:project-id="projectId"
				:members="previewMembers"
			/>
		</template>
		<ResourcesListSkeleton v-else />
	</PageViewLayout>
</template>
