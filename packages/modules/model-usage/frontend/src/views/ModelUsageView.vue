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
	N8nText,
	N8nTooltip,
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

const rangeItems = computed((): Array<SelectOptionBase<number>> => {
	const items = RANGE_DAYS.map((days) => ({
		value: days,
		label: i18n.baseText('modelUsage.range.lastDays', { interpolate: { count: String(days) } }),
		disabled: days > retentionDays.value,
	}));
	if (items.some((item) => !item.disabled)) return items;
	// A retention shorter than every range: offer the whole retention period.
	const days = retentionDays.value;
	return [
		{
			value: days,
			label: i18n.baseText('modelUsage.range.lastDays', { interpolate: { count: String(days) } }),
		},
		...items,
	];
});

/** The default range, or the longest one that the retention allows when it is shorter. */
function initialRangeDays(): number {
	const allowed = rangeItems.value.filter((item) => !item.disabled).map((item) => item.value);
	return allowed.includes(DEFAULT_RANGE_DAYS)
		? DEFAULT_RANGE_DAYS
		: (allowed.findLast((days) => days < DEFAULT_RANGE_DAYS) ?? allowed[0]);
}

const loadFailed = ref(false);

async function loadRange(days: number) {
	try {
		await store.loadRange(days);
		loadFailed.value = false;
	} catch (error) {
		// Without a summary, the page has nothing to show for the new range.
		if (!store.summary) loadFailed.value = true;
		else toast.showError(error, i18n.baseText('modelUsage.loadError'));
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
	void loadRange(initialRangeDays());
});
</script>

<template>
	<N8nSettingsLayout>
		<N8nSettingsPageHeader
			:title="i18n.baseText('modelUsage.page.title')"
			:description="i18n.baseText('modelUsage.page.description')"
		/>
		<div :class="$style.page" data-test-id="model-usage">
			<!-- The select puts its class on the trigger, and its outer element is full width. -->
			<div :class="$style.range">
				<N8nSelect2
					:model-value="store.rangeDays"
					:items="rangeItems"
					size="small"
					:aria-label="i18n.baseText('modelUsage.range.label')"
					data-test-id="model-usage-range"
					@update:model-value="onRangeChange"
				>
					<template #item-label="{ item }">
						<N8nTooltip
							v-if="item.disabled"
							:content="
								i18n.baseText('modelUsage.range.beyondRetention', {
									interpolate: { days: String(retentionDays) },
								})
							"
							placement="right"
						>
							<span :data-test-id="`model-usage-range-off-${item.value}`">{{ item.label }}</span>
						</N8nTooltip>
						<template v-else>{{ item.label }}</template>
					</template>
				</N8nSelect2>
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
				@click:button="loadRange(store.rangeDays)"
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
						v-else-if="store.summary"
						:days="store.summary.daily"
						:refreshing="store.loading"
					/>
					<ModelUsageTopSpenders
						v-if="store.summary"
						:top="store.summary.top"
						:refreshing="store.loading"
					/>
					<section :class="$style.section">
						<N8nText step="md" bold>{{ i18n.baseText('modelUsage.calls.title') }}</N8nText>
						<ModelUsageCallsTable
							:calls="store.calls"
							:page="store.callsPage"
							:loading="store.callsLoading"
							@update:page="onPageChange"
						/>
					</section>
				</template>
			</template>
		</div>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.page {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
}

.range {
	width: calc(var(--spacing--4xl) + var(--spacing--xl));
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
