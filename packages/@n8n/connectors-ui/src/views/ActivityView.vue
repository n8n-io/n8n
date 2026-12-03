<script setup lang="ts">
import type { IntegrationSummaryDto, ToolCallDto } from '@n8n/connectors-manifest';
import {
	N8nBadge,
	N8nButton,
	N8nLoading,
	N8nSelect2,
	N8nTableBase,
	N8nText,
} from '@n8n/design-system';
import { computed, onMounted, ref, watch } from 'vue';

import { activityApi } from '@/api';
import EmptyMessage from '@/components/EmptyMessage.vue';
import IntegrationIcon from '@/components/IntegrationIcon.vue';
import PageHeader from '@/components/PageHeader.vue';
import { useCatalog } from '@/composables/useCatalog';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';
import { formatDateTime, formatDuration } from '@/utils/format';

const ALL = 'all';

const { getCatalog } = useCatalog();
const { showError } = useToast();

const calls = ref<ToolCallDto[]>([]);
const integrations = ref<IntegrationSummaryDto[]>([]);
/** Agent names seen in any load, so the filter keeps all names while it is set. */
const agentNames = ref<Set<string>>(new Set());
const agentFilter = ref<string>(ALL);
const statusFilter = ref<string>(ALL);
const loading = ref(true);
const refreshing = ref(false);

const agentItems = computed(() => [
	{ value: ALL, label: t('activity.filter.allAgents') },
	...[...agentNames.value]
		.sort((a, b) => a.localeCompare(b))
		.map((name) => ({ value: name, label: name })),
]);
const statusItems = [
	{ value: ALL, label: t('activity.filter.allStatuses') },
	{ value: 'success', label: t('activity.status.success') },
	{ value: 'error', label: t('activity.status.error') },
];

function statusParam(value: string): ToolCallDto['status'] | undefined {
	return value === 'success' || value === 'error' ? value : undefined;
}

function integrationOf(slug: string | null) {
	return slug ? integrations.value.find((integration) => integration.slug === slug) : undefined;
}

async function load() {
	refreshing.value = true;
	try {
		calls.value = await activityApi.list({
			agent: agentFilter.value === ALL ? undefined : agentFilter.value,
			status: statusParam(statusFilter.value),
		});
		agentNames.value = new Set([...agentNames.value, ...calls.value.map((call) => call.agentName)]);
	} catch (error) {
		showError(error, t('activity.error.load'));
	} finally {
		refreshing.value = false;
		loading.value = false;
	}
}

onMounted(async () => {
	integrations.value = (await getCatalog().catch(() => null))?.integrations ?? [];
	await load();
});

watch([agentFilter, statusFilter], load);

const toFilter = (value: unknown) => (typeof value === 'string' ? value : ALL);
</script>

<template>
	<div>
		<PageHeader :title="t('activity.title')" :description="t('activity.description')">
			<template #actions>
				<N8nButton
					variant="outline"
					:loading="refreshing"
					data-test-id="activity-refresh"
					@click="load"
				>
					{{ t('activity.refresh') }}
				</N8nButton>
			</template>
		</PageHeader>

		<div :class="$style.filters">
			<N8nSelect2
				:model-value="agentFilter"
				:items="agentItems"
				size="medium"
				:aria-label="t('activity.filter.agent')"
				data-test-id="activity-filter-agent"
				@update:model-value="agentFilter = toFilter($event)"
			/>
			<N8nSelect2
				:model-value="statusFilter"
				:items="statusItems"
				size="medium"
				:aria-label="t('activity.filter.status')"
				data-test-id="activity-filter-status"
				@update:model-value="statusFilter = toFilter($event)"
			/>
		</div>

		<N8nLoading v-if="loading" :rows="5" />
		<EmptyMessage v-else-if="calls.length === 0" :message="t('activity.empty')" />
		<N8nTableBase v-else data-test-id="activity-table">
			<thead>
				<tr>
					<th>{{ t('activity.column.time') }}</th>
					<th>{{ t('activity.column.agent') }}</th>
					<th>{{ t('activity.column.integration') }}</th>
					<th>{{ t('activity.column.tool') }}</th>
					<th>{{ t('activity.column.status') }}</th>
					<th>{{ t('activity.column.duration') }}</th>
					<th>{{ t('activity.column.error') }}</th>
				</tr>
			</thead>
			<tbody>
				<tr v-for="call in calls" :key="call.id" data-test-id="activity-row">
					<td>{{ formatDateTime(call.createdAt) }}</td>
					<td>{{ call.agentName }}</td>
					<td>
						<div v-if="call.integrationSlug" :class="$style.integration">
							<IntegrationIcon
								:icon-url="integrationOf(call.integrationSlug)?.iconUrl ?? null"
								:title="call.integrationSlug"
							/>
							<N8nText>
								{{ integrationOf(call.integrationSlug)?.title ?? call.integrationSlug }}
							</N8nText>
						</div>
						<N8nText v-else color="text-light">—</N8nText>
					</td>
					<td>
						<code>{{ call.tool }}</code>
					</td>
					<td>
						<N8nBadge
							:variant="call.status === 'success' ? 'success' : 'danger'"
							:leading-icon="call.status === 'success' ? 'circle-check' : 'triangle-alert'"
						>
							{{
								call.status === 'success'
									? t('activity.status.success')
									: t('activity.status.error')
							}}
						</N8nBadge>
					</td>
					<td>{{ formatDuration(call.durationMs) }}</td>
					<td :class="$style.errorCell">
						<N8nText v-if="call.error" size="small" color="danger">{{ call.error }}</N8nText>
					</td>
				</tr>
			</tbody>
		</N8nTableBase>
	</div>
</template>

<style module>
.filters {
	display: flex;
	gap: var(--spacing--xs);
	margin-bottom: var(--spacing--md);
}

.filters > * {
	width: 240px;
}

.integration {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.errorCell {
	white-space: normal;
	min-width: 240px;
}
</style>
