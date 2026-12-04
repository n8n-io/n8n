<script setup lang="ts">
/** The model comparisons of one agent. A row opens its report. */
import type { ModelComparisonStatus } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nBadge, N8nButton, N8nIcon, N8nTableBase, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { MODAL_CONFIRM } from '@/app/constants';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import { useAgentConfirmationModal } from '@/features/agents/composables/useAgentConfirmationModal';
import {
	AGENT_MODEL_COMPARISON_REPORT_VIEW,
	AGENT_SESSIONS_LIST_VIEW,
} from '@/features/agents/constants';

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const toast = useToast();
const { openAgentConfirmationModal } = useAgentConfirmationModal();
const comparisonsStore = useAgentComparisonsStore();

const projectId = computed(() => route.params.projectId as string);
const agentId = computed(() => route.params.agentId as string);

const STATUS_KEYS = {
	queued: 'agentComparison.status.queued',
	running: 'agentComparison.status.running',
	completed: 'agentComparison.status.completed',
	failed: 'agentComparison.status.failed',
	cancelled: 'agentComparison.status.cancelled',
} as const satisfies Record<ModelComparisonStatus, BaseTextKey>;

onMounted(async () => {
	try {
		await comparisonsStore.list(projectId.value, agentId.value);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentComparison.list.loadError'));
	}
});

/** The name of a model without its credential: `openai/gpt-4o@abc` is `openai/gpt-4o`. */
const modelName = (modelKey: string) => modelKey.slice(0, modelKey.lastIndexOf('@'));

function formatDate(fullDate: string) {
	const { date, time } = convertToDisplayDate(fullDate);
	return `${date} ${time}`;
}

function openReport(comparisonId: string) {
	void router.push({
		name: AGENT_MODEL_COMPARISON_REPORT_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value, comparisonId },
	});
}

function goBack() {
	void router.push({
		name: AGENT_SESSIONS_LIST_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value },
	});
}

async function onDelete(comparisonId: string) {
	try {
		const confirmed = await openAgentConfirmationModal({
			title: i18n.baseText('agentComparison.list.deleteConfirm.title'),
			description: i18n.baseText('agentComparison.list.deleteConfirm.message'),
			confirmButtonText: i18n.baseText('agentComparison.list.deleteConfirm.confirm'),
			cancelButtonText: i18n.baseText('generic.cancel'),
		});
		if (confirmed !== MODAL_CONFIRM) return;
		await comparisonsStore.remove(projectId.value, agentId.value, comparisonId);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentComparison.list.deleteError'));
	}
}
</script>

<template>
	<div :class="$style.view">
		<div :class="$style.header">
			<N8nButton variant="ghost" size="small" data-test-id="comparison-list-back" @click="goBack">
				<N8nIcon icon="arrow-left" />
				{{ i18n.baseText('agentComparison.list.back') }}
			</N8nButton>
			<N8nText tag="h2" size="large" bold>{{
				i18n.baseText('agentComparison.list.title')
			}}</N8nText>
		</div>

		<N8nText
			v-if="comparisonsStore.summaries.length === 0"
			color="text-light"
			data-test-id="comparison-list-empty"
		>
			{{ i18n.baseText('agentComparison.list.empty') }}
		</N8nText>

		<N8nTableBase v-else :class="$style.table">
			<tbody>
				<tr
					v-for="summary in comparisonsStore.summaries"
					:key="summary.id"
					data-test-id="comparison-list-row"
				>
					<td>
						<N8nBadge>{{ i18n.baseText(STATUS_KEYS[summary.status]) }}</N8nBadge>
					</td>
					<td>
						<N8nText size="small">
							{{ [summary.baselineModelKey, ...summary.modelKeys].map(modelName).join(', ') }}
						</N8nText>
					</td>
					<td>
						<N8nText size="small" color="text-light">{{ formatDate(summary.createdAt) }}</N8nText>
					</td>
					<td>
						<N8nText size="small" color="text-light">
							{{
								i18n.baseText('agentComparison.report.progress', {
									interpolate: { finished: summary.finishedRuns, total: summary.totalRuns },
								})
							}}
						</N8nText>
					</td>
					<td :class="$style.actions">
						<N8nButton
							variant="outline"
							size="small"
							data-test-id="comparison-list-open"
							@click="openReport(summary.id)"
						>
							{{ i18n.baseText('agentComparison.list.open') }}
						</N8nButton>
						<N8nButton
							variant="ghost"
							size="small"
							data-test-id="comparison-list-delete"
							@click="onDelete(summary.id)"
						>
							{{ i18n.baseText('agentComparison.list.delete') }}
						</N8nButton>
					</td>
				</tr>
			</tbody>
		</N8nTableBase>
	</div>
</template>

<style module lang="scss">
.view {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	padding: var(--spacing--md);
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--xs);
}

.table {
	width: 100%;

	td {
		padding: var(--spacing--xs);
		border-top: var(--border);
		vertical-align: middle;
	}
}

.actions {
	display: flex;
	gap: var(--spacing--2xs);
	justify-content: flex-end;
}
</style>
