<script setup lang="ts">
import { ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS, type AssistantUsageProject } from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';

import {
	fetchAssistantUsageProjects,
	type AssistantUsageFilter,
	type AssistantUsageProjectsQuery,
} from '@/features/ai/instanceAi/assistantUsage.api';
import { splitName } from '@/features/collaboration/projects/projects.utils';
import AssistantUsageTable from './AssistantUsageTable.vue';

defineProps<{
	/** The range. The table shows all projects, so it does not use the project of the filter. */
	filter: AssistantUsageFilter;
}>();

const i18n = useI18n();
const rootStore = useRootStore();

/** A personal project is named `First Last <email>`, so it shows the name of the person. */
function projectLabel(project: AssistantUsageProject): string {
	if (!project.projectId) return i18n.baseText('instanceAi.usage.projects.none');
	if (project.type !== 'personal') return project.name ?? '';
	const { name, email } = splitName(project.name ?? '');
	return name ?? email ?? '';
}

async function fetchPage(
	{ startDate, endDate }: AssistantUsageFilter,
	page: Omit<AssistantUsageProjectsQuery, 'startDate' | 'endDate'>,
) {
	return await fetchAssistantUsageProjects(rootStore.restApiContext, {
		startDate,
		endDate,
		...page,
	});
}
</script>

<template>
	<!-- Tokens first: admins compare projects to share the cost of the model. -->
	<AssistantUsageTable
		:filter="filter"
		:fetch-page="fetchPage"
		:sort-options="ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS"
		default-sort="tokens"
		:name-title="i18n.baseText('instanceAi.usage.projects.project')"
		:name-value="projectLabel"
		:row-key="(project) => project.projectId ?? 'none'"
		test-id="assistant-usage-projects"
	>
		<template #name="{ item }">
			<N8nText v-if="!item.projectId" color="text-light">{{ projectLabel(item) }}</N8nText>
			<div v-else :class="$style.project">
				<N8nText>{{ projectLabel(item) }}</N8nText>
				<N8nText v-if="item.type === 'personal'" step="sm" color="text-light">
					{{ i18n.baseText('instanceAi.usage.projects.personal') }}
				</N8nText>
			</div>
		</template>
	</AssistantUsageTable>
</template>

<style lang="scss" module>
.project {
	display: flex;
	flex-direction: column;
}
</style>
