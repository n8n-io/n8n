<script setup lang="ts">
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nCallout,
	N8nEmptyState,
	N8nLoading2,
	N8nSelect2,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsSection,
	type SelectOptionBase,
	type SelectValue,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { computed, onMounted, ref } from 'vue';

import ModelUsageCallsTable from '../components/ModelUsageCallsTable.vue';
import ModelUsageSpendChart from '../components/ModelUsageSpendChart.vue';
import ModelUsageSummary from '../components/ModelUsageSummary.vue';
import ModelUsageTopSpenders from '../components/ModelUsageTopSpenders.vue';
import { DEFAULT_RANGE_DAYS, MODEL_USAGE_MODULE_ID, RANGE_DAYS } from '../model-usage.constants';
import { type CallsPage, useModelUsageStore } from '../model-usage.store';

const i18n = useI18n();
const toast = useToast();
const settingsStore = useSettingsStore();
const store = useModelUsageStore();
const documentTitle = useDocumentTitle({ releaseChannel: settingsStore.settings.releaseChannel });

/** The read endpoints refuse a range longer than the period that n8n keeps calls. */
const retentionDays = computed(
	() => settingsStore.moduleSettings[MODEL_USAGE_MODULE_ID]?.retentionDays ?? DEFAULT_RANGE_DAYS,
);

/** The ranges within the retention period, or the whole period when it is shorter than every range. */
const rangeDays = computed((): number[] => {
	const within = RANGE_DAYS.filter((days) => days <= retentionDays.value);
	return within.length > 0 ? within : [retentionDays.value];
});

const rangeItems = computed(
	(): Array<SelectOptionBase<number>> =>
		rangeDays.value.map((days) => ({
			value: days,
			label: i18n.baseText('modelUsage.range.lastDays', {
				adjustToNumber: days,
				interpolate: { count: String(days) },
			}),
		})),
);

/**
 * The range of the last visit, else the default range, else the longest range that the retention
 * allows when it is shorter.
 */
function initialRangeDays(): number {
	const allowed = rangeDays.value;
	if (allowed.includes(store.rangeDays)) return store.rangeDays;
	return allowed.includes(DEFAULT_RANGE_DAYS)
		? DEFAULT_RANGE_DAYS
		: (allowed.findLast((days) => days < DEFAULT_RANGE_DAYS) ?? allowed[0]);
}

/**
 * The range that the select shows and that Retry loads. The store changes its range only when a
 * summary loads, so before the first load its range can be one that the retention does not allow.
 */
const selectedDays = ref(initialRangeDays());
const loadFailed = ref(false);

async function loadRange(days: number) {
	selectedDays.value = days;
	try {
		// A late answer of an older range changes nothing, also not the error of a newer one.
		if (await store.loadRange(days)) loadFailed.value = false;
	} catch (error) {
		// Without a summary, the page has nothing to show. With one, the summary of the new range
		// loaded and only its calls failed, or the old range stays and the select goes back to it.
		loadFailed.value = !store.summary;
		if (!store.summary) return;
		selectedDays.value = store.rangeDays;
		toast.showError(error, i18n.baseText('modelUsage.loadError'));
	}
}

function onRangeChange(value: SelectValue | undefined) {
	if (typeof value === 'number') void loadRange(value);
}

async function onPageChange(change: Partial<CallsPage>) {
	try {
		await store.loadCalls(change);
	} catch (error) {
		toast.showError(error, i18n.baseText('modelUsage.loadError'));
	}
}

const totals = computed(() => store.summary?.totals);
/** Calls, but none with a price: the prices have not loaded yet, or the models are unknown. */
const noPrices = computed(
	() =>
		totals.value !== undefined &&
		totals.value.calls > 0 &&
		totals.value.unpricedCalls === totals.value.calls,
);

onMounted(() => {
	documentTitle.set(i18n.baseText('modelUsage.page.title'));
	void loadRange(selectedDays.value);
});
</script>

<template>
	<!-- Full width, like the other settings pages with a wide table: the calls table has eight columns. -->
	<N8nSettingsLayout full-width>
		<div :class="$style.page" data-test-id="model-usage">
			<!-- One full-width row. The header caps its own width, so alone it would sit in a centered column. -->
			<div :class="$style.header">
				<!-- No docs page exists yet. -->
				<N8nSettingsPageHeader
					:title="i18n.baseText('modelUsage.page.title')"
					:description="i18n.baseText('modelUsage.page.description')"
					:show-docs-link="false"
				/>
				<!-- The select puts its class on the trigger, and its outer element is full width. -->
				<div :class="$style.range">
					<N8nSelect2
						:model-value="selectedDays"
						:items="rangeItems"
						:aria-label="i18n.baseText('modelUsage.range.label')"
						data-test-id="model-usage-range"
						@update:model-value="onRangeChange"
					/>
				</div>
			</div>

			<div v-if="store.loading && !store.summary">
				<N8nLoading2 variant="h1" />
				<N8nLoading2 variant="p" :rows="6" :shrink-last="false" />
			</div>
			<N8nEmptyState
				v-else-if="loadFailed"
				:heading="i18n.baseText('modelUsage.loadError')"
				:button-text="i18n.baseText('generic.retry')"
				data-test-id="model-usage-error"
				@click:button="loadRange(selectedDays)"
			/>
			<template v-else-if="totals">
				<N8nEmptyState
					v-if="totals.calls === 0"
					:heading="i18n.baseText('modelUsage.empty.heading')"
					:description="i18n.baseText('modelUsage.empty.description')"
					data-test-id="model-usage-empty"
				/>
				<template v-else>
					<ModelUsageSummary :totals="totals" :refreshing="store.loading" />
					<N8nCallout v-if="noPrices" theme="info" data-test-id="model-usage-no-prices">
						{{ i18n.baseText('modelUsage.noPrices') }}
					</N8nCallout>
					<!-- Without prices every bar would be $0, which looks like no cost. The notice above says why. -->
					<ModelUsageSpendChart
						v-else-if="store.summary && store.range"
						:days="store.summary.daily"
						:range="store.range"
						:refreshing="store.loading"
					/>
					<ModelUsageTopSpenders
						v-if="store.summary"
						:top="store.summary.top"
						:refreshing="store.loading"
					/>
					<N8nSettingsSection :title="i18n.baseText('modelUsage.calls.title')">
						<ModelUsageCallsTable
							:calls="store.calls"
							:page="store.callsPage"
							:loading="store.callsLoading"
							@update:page="onPageChange"
						/>
					</N8nSettingsSection>
				</template>
			</template>
		</div>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.page {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xl);
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: flex-end;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.range {
	width: calc(var(--spacing--4xl) + var(--spacing--xl));
}
</style>
