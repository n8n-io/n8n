<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import type {
	AssistantUsageResponse,
	AssistantUsageSummary,
	InsightsDateRange,
} from '@n8n/api-types';
import {
	N8nCard,
	N8nEmptyState,
	N8nIcon,
	N8nLoading2,
	N8nSelect2,
	N8nText,
	N8nTooltip,
	type SelectOptionBase,
	type SelectValue,
} from '@n8n/design-system';
import type { SlotProjectSelection } from '@n8n/frontend-module-sdk';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import ProjectFilter from '@/features/collaboration/projects/components/ProjectFilter.vue';
import {
	fetchAssistantUsage,
	type AssistantUsageFilter,
} from '@/features/ai/instanceAi/assistantUsage.api';
import AssistantUsageCharts from './AssistantUsageCharts.vue';
import AssistantUsageProjectsTable from './AssistantUsageProjectsTable.vue';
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

/**
 * The periods to choose from. Each one ends now and starts at midnight, so today counts as a day.
 * `rangeKey` is the Insights date range of the same length: the license allows the same history.
 */
const PERIODS: Array<{ days: number; labelKey: BaseTextKey; rangeKey: InsightsDateRange['key'] }> =
	[
		{ days: 7, labelKey: 'instanceAi.usage.period.last7Days', rangeKey: 'week' },
		{ days: 30, labelKey: 'instanceAi.usage.period.last30Days', rangeKey: 'month' },
		{ days: 90, labelKey: 'instanceAi.usage.period.last90Days', rangeKey: 'quarter' },
		{ days: 365, labelKey: 'instanceAi.usage.period.last12Months', rangeKey: 'year' },
	];
const DEFAULT_PERIOD_DAYS = 30;

const i18n = useI18n();
const rootStore = useRootStore();
const settingsStore = useSettingsStore();

const licensedRanges = new Set(
	(settingsStore.moduleSettings.insights?.dateRanges ?? [])
		.filter((range) => range.licensed)
		.map((range) => range.key),
);
const periodItems: Array<SelectOptionBase<number>> = PERIODS.map((period) => ({
	value: period.days,
	label: i18n.baseText(period.labelKey),
	disabled: !licensedRanges.has(period.rangeKey),
}));
const licensedDays = periodItems.filter((item) => !item.disabled).map((item) => item.value);

// The default period, or the longest one that the license allows when it is shorter.
const periodDays = ref(
	licensedDays.includes(DEFAULT_PERIOD_DAYS)
		? DEFAULT_PERIOD_DAYS
		: (licensedDays.findLast((days) => days < DEFAULT_PERIOD_DAYS) ?? PERIODS[0].days),
);

function onPeriodChange(value: SelectValue | undefined): void {
	if (typeof value === 'number') periodDays.value = value;
}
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
			<!-- The select puts its class on the trigger, and its outer element is full width. -->
			<div :class="$style.period">
				<N8nSelect2
					:model-value="periodDays"
					:items="periodItems"
					size="small"
					:aria-label="i18n.baseText('instanceAi.usage.period.label')"
					data-test-id="assistant-usage-period"
					@update:model-value="onPeriodChange"
				>
					<!-- The same lock as the locked date ranges on the Workflows tab of Insights. The label holds
					it, so the tooltip shows on all of the row. -->
					<template #item-label="{ item }">
						<N8nTooltip
							v-if="item.disabled"
							:content="i18n.baseText('instanceAi.usage.period.locked')"
							placement="right"
						>
							<span
								:class="$style.lockedPeriod"
								:data-test-id="`assistant-usage-period-locked-${item.value}`"
							>
								{{ item.label }}
								<N8nIcon icon="lock" />
							</span>
						</N8nTooltip>
						<template v-else>{{ item.label }}</template>
					</template>
				</N8nSelect2>
			</div>
		</div>

		<div v-if="isLoading && !usage">
			<N8nLoading2 variant="h1" />
			<N8nLoading2 variant="p" :rows="6" :shrink-last="false" />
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
				<N8nCard v-for="kpi in KPIS" :key="kpi.key" :class="$style.kpi">
					<N8nText step="sm" color="text-light">{{ i18n.baseText(kpi.labelKey) }}</N8nText>
					<N8nText
						tag="span"
						step="2xl"
						bold
						:class="$style.kpiValue"
						:data-test-id="`assistant-usage-kpi-${kpi.key}`"
					>
						{{ formatNumber(usage.summary[kpi.key]) }}
					</N8nText>
				</N8nCard>
			</section>

			<N8nEmptyState
				v-if="!hasUsage"
				:heading="i18n.baseText('instanceAi.usage.empty.heading')"
				:description="i18n.baseText('instanceAi.usage.empty.description')"
				data-test-id="assistant-usage-empty"
			/>

			<template v-else>
				<AssistantUsageCharts :days="usage.byDay" :refreshing="isLoading" />

				<!-- With one project selected, the table would have that project only. -->
				<section v-if="!filter.projectId" :class="$style.table">
					<N8nText step="md" :bold="true">
						{{ i18n.baseText('instanceAi.usage.projects.title') }}
					</N8nText>
					<AssistantUsageProjectsTable :filter="filter" />
				</section>

				<section :class="$style.table">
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

// The same width as the project picker on the Workflows tab of Insights: 200px, and 26px after the text.
.projectFilter {
	min-width: calc(var(--spacing--4xl) + var(--spacing--3xl) + var(--spacing--2xs));

	:global(.el-input--suffix .el-input__inner) {
		padding-right: calc(var(--spacing--lg) + var(--spacing--5xs));
	}
}

.lockedPeriod {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
}

.period {
	width: calc(var(--spacing--4xl) + var(--spacing--xl));
}

.kpis {
	display: grid;
	grid-template-columns: repeat(
		auto-fit,
		minmax(calc(var(--spacing--4xl) + var(--spacing--xl)), 1fr)
	);
	gap: var(--spacing--sm);
}

.kpi {
	--n8n--card-body--gap: var(--spacing--2xs);
}

/* Each digit keeps one width, so the numbers do not shift when they change. */
.kpiValue {
	font-variant-numeric: tabular-nums;
}

.table {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

/* Keeps the old numbers readable while new ones load. */
.refreshing {
	opacity: 0.6;
}
</style>
