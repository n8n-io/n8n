<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import type { AssistantUsageResponse, AssistantUsageSummary } from '@n8n/api-types';
import { N8nEmptyState, N8nText } from '@n8n/design-system';
import { N8nLoading, N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import type { SlotProjectSelection } from '@n8n/frontend-module-sdk';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import ProjectFilter from '@/features/collaboration/projects/components/ProjectFilter.vue';
import {
	fetchAssistantUsage,
	type AssistantUsageFilter,
} from '@/features/ai/instanceAi/assistantUsage.api';
import AssistantUsageCharts from './AssistantUsageCharts.vue';
import AssistantUsageUsersTable from './AssistantUsageUsersTable.vue';
import { formatNumber, totalTokens } from './usageFormat';

const KPIS: Array<{ key: keyof AssistantUsageSummary; labelKey: BaseTextKey }> = [
	{ key: 'conversations', labelKey: 'instanceAi.usage.metric.conversations' },
	{ key: 'messages', labelKey: 'instanceAi.usage.metric.messages' },
	{ key: 'activeUsers', labelKey: 'instanceAi.usage.metric.activeUsers' },
	{ key: 'workflowsCreated', labelKey: 'instanceAi.usage.metric.workflowsCreated' },
	{ key: 'agentsCreated', labelKey: 'instanceAi.usage.metric.agentsCreated' },
	{ key: 'dataTablesCreated', labelKey: 'instanceAi.usage.metric.dataTablesCreated' },
];

/** The periods to choose from. Each one ends now and starts at midnight, so today counts as a day. */
const PERIODS: Array<{ days: number; labelKey: BaseTextKey }> = [
	{ days: 7, labelKey: 'instanceAi.usage.period.last7Days' },
	{ days: 30, labelKey: 'instanceAi.usage.period.last30Days' },
	{ days: 90, labelKey: 'instanceAi.usage.period.last90Days' },
	{ days: 365, labelKey: 'instanceAi.usage.period.last12Months' },
];

const i18n = useI18n();
const rootStore = useRootStore();

const periodDays = ref(30);
const selectedProject = ref<SlotProjectSelection>(null);

function currentFilter(): AssistantUsageFilter {
	const startDate = new Date();
	startDate.setHours(0, 0, 0, 0);
	startDate.setDate(startDate.getDate() - (periodDays.value - 1));
	return { startDate, endDate: new Date(), projectId: selectedProject.value?.id };
}

const filter = shallowRef<AssistantUsageFilter>(currentFilter());
watch([periodDays, selectedProject], () => {
	filter.value = currentFilter();
});

const usage = ref<AssistantUsageResponse | null>(null);
const isLoading = ref(false);
const loadFailed = ref(false);

// A newer request replaces an older one, so a slow response never overwrites newer data.
let latestRequest = 0;

async function loadUsage(): Promise<void> {
	const request = ++latestRequest;
	isLoading.value = true;
	try {
		const result = await fetchAssistantUsage(rootStore.restApiContext, filter.value);
		if (request === latestRequest) {
			usage.value = result;
			loadFailed.value = false;
		}
	} catch {
		if (request === latestRequest) {
			// The old usage belongs to the old filter, so it must not stay on screen.
			usage.value = null;
			loadFailed.value = true;
		}
	} finally {
		if (request === latestRequest) isLoading.value = false;
	}
}

// A period can have tokens without messages, for example when a turn resumes after an approval.
const hasUsage = computed(() => {
	if (!usage.value) return false;
	const { summary, byDay } = usage.value;
	return (
		summary.messages > 0 ||
		summary.workflowsCreated > 0 ||
		summary.agentsCreated > 0 ||
		summary.dataTablesCreated > 0 ||
		byDay.some((day) => totalTokens(day) > 0)
	);
});

watch(filter, loadUsage);

onMounted(loadUsage);
</script>

<template>
	<div :class="$style.usage" data-test-id="assistant-usage">
		<div :class="$style.filters">
			<ProjectFilter
				v-model="selectedProject"
				:placeholder="i18n.baseText('instanceAi.usage.allProjects')"
				size="small"
				:class="$style.projectFilter"
			/>
			<N8nSelect
				v-model="periodDays"
				size="small"
				:class="$style.period"
				data-test-id="assistant-usage-period"
			>
				<N8nOption
					v-for="period in PERIODS"
					:key="period.days"
					:value="period.days"
					:label="i18n.baseText(period.labelKey)"
				/>
			</N8nSelect>
		</div>

		<div v-if="isLoading && !usage">
			<N8nLoading :loading="true" variant="h1" />
			<N8nLoading :loading="true" variant="p" :rows="6" :shrink-last="false" />
		</div>

		<N8nEmptyState
			v-else-if="loadFailed"
			:heading="i18n.baseText('instanceAi.usage.loadError')"
			:button-text="i18n.baseText('generic.retry')"
			data-test-id="assistant-usage-error"
			@click:button="loadUsage"
		/>

		<template v-else-if="usage">
			<section
				:class="[$style.kpis, { [$style.refreshing]: isLoading }]"
				data-test-id="assistant-usage-kpis"
			>
				<div v-for="kpi in KPIS" :key="kpi.key" :class="$style.kpi">
					<N8nText size="small" color="text-light">{{ i18n.baseText(kpi.labelKey) }}</N8nText>
					<N8nText
						tag="span"
						step="2xl"
						bold
						:class="$style.kpiValue"
						:data-test-id="`assistant-usage-kpi-${kpi.key}`"
					>
						{{ formatNumber(usage.summary[kpi.key]) }}
					</N8nText>
				</div>
			</section>

			<N8nEmptyState
				v-if="!hasUsage"
				:heading="i18n.baseText('instanceAi.usage.empty.heading')"
				:description="i18n.baseText('instanceAi.usage.empty.description')"
				data-test-id="assistant-usage-empty"
			/>

			<template v-else>
				<AssistantUsageCharts :days="usage.byDay" :refreshing="isLoading" />

				<section :class="$style.users">
					<N8nText step="md" :bold="true">
						{{ i18n.baseText('instanceAi.usage.users.title') }}
					</N8nText>
					<AssistantUsageUsersTable :filter="filter" />
				</section>
			</template>
		</template>
	</div>
</template>

<style lang="scss" module>
.usage {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
}

.filters {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--xs);
}

.projectFilter {
	min-width: 200px;
}

.period {
	width: 160px;
}

.kpis {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
	gap: var(--spacing--sm);
}

.kpi {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm) var(--spacing--md);
	border: var(--border-width, 1px) solid var(--border-color--subtle);
	border-radius: var(--radius--xs);
	background: var(--background--surface);
}

/* Each digit keeps one width, so the numbers do not shift when they change. */
.kpiValue {
	font-variant-numeric: tabular-nums;
}

.users {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

/* Keeps the old numbers readable while new ones load. */
.refreshing {
	opacity: 0.6;
}
</style>
