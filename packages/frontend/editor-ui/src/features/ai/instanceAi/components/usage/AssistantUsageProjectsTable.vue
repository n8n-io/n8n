<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
	ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS,
	type AssistantUsageProject,
	type AssistantUsageProjectsResponse,
	type AssistantUsageProjectsSortBy,
} from '@n8n/api-types';
import { N8nText, N8nTooltip } from '@n8n/design-system';
import { N8nDataTableServer, type TableHeader, type TableOptions } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { useRootStore } from '@n8n/stores/useRootStore';

import {
	fetchAssistantUsageProjects,
	type AssistantUsageFilter,
} from '@/features/ai/instanceAi/assistantUsage.api';
import { splitName } from '@/features/collaboration/projects/projects.utils';
import { formatCompactNumber, formatNumber, tokenBreakdown, totalTokens } from './usageFormat';

const props = defineProps<{
	/** The range. A new filter loads the first page again. */
	filter: AssistantUsageFilter;
}>();

function isSortOption(value: string): value is AssistantUsageProjectsSortBy {
	return ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS.some((option) => option === value);
}

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();

const projects = ref<AssistantUsageProjectsResponse>({ count: 0, data: [] });
const isLoading = ref(false);
// Tokens first: admins compare projects to share the cost of the model.
const defaultSort = (): TableOptions['sortBy'] => [{ id: 'tokens', desc: true }];
const sortBy = ref(defaultSort());
const page = ref(0);
const pageSize = ref(10);

// A newer request replaces an older one, so a slow response never overwrites newer data.
let latestRequest = 0;

/** A personal project is named `First Last <email>`, so it shows the name of the person. */
function projectLabel(project: AssistantUsageProject): string {
	if (!project.projectId) return i18n.baseText('instanceAi.usage.projects.none');
	if (project.type !== 'personal') return project.name ?? '';
	const { name, email } = splitName(project.name ?? '');
	return name ?? email ?? '';
}

// Widths that fit the headers, so all columns fit a common laptop screen without scrolling.
const headers: Array<TableHeader<AssistantUsageProject>> = [
	{
		title: i18n.baseText('instanceAi.usage.projects.project'),
		key: 'name',
		value: (project) => projectLabel(project),
		minWidth: 220,
		disableSort: true,
	},
	{
		title: i18n.baseText('instanceAi.usage.metric.conversations'),
		key: 'conversations',
		width: 120,
	},
	{ title: i18n.baseText('instanceAi.usage.metric.messages'), key: 'messages', width: 100 },
	{
		title: i18n.baseText('instanceAi.usage.metric.workflowsCreated'),
		key: 'workflowsCreated',
		width: 140,
	},
	{
		title: i18n.baseText('instanceAi.usage.metric.agentsCreated'),
		key: 'agentsCreated',
		width: 120,
	},
	{
		title: i18n.baseText('instanceAi.usage.metric.dataTablesCreated'),
		key: 'dataTablesCreated',
		width: 150,
	},
	{
		title: i18n.baseText('instanceAi.usage.metric.tokens'),
		key: 'tokens',
		value: totalTokens,
		width: 100,
	},
];

async function load(): Promise<void> {
	const request = ++latestRequest;
	const [sort] = sortBy.value;
	const sortOption = sort ? `${sort.id}:${sort.desc ? 'desc' : 'asc'}` : undefined;
	isLoading.value = true;
	try {
		const result = await fetchAssistantUsageProjects(rootStore.restApiContext, {
			startDate: props.filter.startDate,
			endDate: props.filter.endDate,
			skip: page.value * pageSize.value,
			take: pageSize.value,
			...(sortOption && isSortOption(sortOption) ? { sortBy: sortOption } : {}),
		});
		if (request === latestRequest) projects.value = result;
	} catch (error) {
		if (request === latestRequest) {
			// The old page belongs to the old filter or sort, so it must not stay on screen.
			projects.value = { count: 0, data: [] };
			toast.showError(error, i18n.baseText('instanceAi.usage.loadError'));
		}
	} finally {
		if (request === latestRequest) isLoading.value = false;
	}
}

/** Shows the first page. The page watcher loads it when the page changes. */
async function loadFirstPage(): Promise<void> {
	if (page.value !== 0) {
		page.value = 0;
		return;
	}
	await load();
}

watch(() => props.filter, loadFirstPage);
watch(sortBy, async (value) => {
	// A third click on a header clears the sort. The backend then sorts by tokens, so the table shows that sort.
	if (value.length === 0) {
		sortBy.value = defaultSort();
		return;
	}
	await loadFirstPage();
});
// The old page can be after the last page of the new size.
watch(pageSize, loadFirstPage);
watch(page, load);

onMounted(load);
// A response that arrives after the table is gone must not show a toast.
onBeforeUnmount(() => {
	latestRequest++;
});
</script>

<template>
	<N8nDataTableServer
		v-model:sort-by="sortBy"
		v-model:page="page"
		v-model:items-per-page="pageSize"
		:headers="headers"
		:items="projects.data"
		:items-length="projects.count"
		:item-value="(row) => row.projectId ?? 'none'"
		:loading="isLoading"
		:class="$style.table"
		data-test-id="assistant-usage-projects"
	>
		<template #[`item.name`]="{ item }">
			<N8nText v-if="!item.projectId" color="text-light">{{ projectLabel(item) }}</N8nText>
			<div v-else :class="$style.project">
				<N8nText>{{ projectLabel(item) }}</N8nText>
				<N8nText v-if="item.type === 'personal'" step="sm" color="text-light">
					{{ i18n.baseText('instanceAi.usage.projects.personal') }}
				</N8nText>
			</div>
		</template>
		<template #[`item.conversations`]="{ item }">{{ formatNumber(item.conversations) }}</template>
		<template #[`item.messages`]="{ item }">{{ formatNumber(item.messages) }}</template>
		<template #[`item.workflowsCreated`]="{ item }">
			{{ formatNumber(item.workflowsCreated) }}
		</template>
		<template #[`item.agentsCreated`]="{ item }">{{ formatNumber(item.agentsCreated) }}</template>
		<template #[`item.dataTablesCreated`]="{ item }">
			{{ formatNumber(item.dataTablesCreated) }}
		</template>
		<template #[`item.tokens`]="{ item }">
			<N8nTooltip placement="top">
				<template #content>
					<div v-for="line in tokenBreakdown(item)" :key="line">{{ line }}</div>
				</template>
				<span :data-test-id="`assistant-usage-project-tokens-${item.projectId ?? 'none'}`">
					{{ formatCompactNumber(totalTokens(item)) }}
				</span>
			</N8nTooltip>
		</template>
	</N8nDataTableServer>
</template>

<style lang="scss" module>
/* Each digit keeps one width, so the numeric columns do not shift between pages. */
.table {
	font-variant-numeric: tabular-nums;
}

.project {
	display: flex;
	flex-direction: column;
}
</style>
