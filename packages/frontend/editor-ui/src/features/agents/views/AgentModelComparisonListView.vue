<script setup lang="ts">
/** The model comparisons of one agent. A row opens its report. */
import type { ModelComparisonStatus } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nBadge,
	N8nButton,
	N8nEmptyState,
	N8nIcon,
	N8nIconButton,
	N8nTableBase,
	N8nText,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { MODAL_CONFIRM } from '@/app/constants';
import PageViewLayout from '@/app/components/layouts/PageViewLayout.vue';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { useUIStore } from '@/app/stores/ui.store';
import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import { useAgentConfirmationModal } from '@/features/agents/composables/useAgentConfirmationModal';
import {
	AGENT_BUILDER_VIEW,
	AGENT_MODEL_COMPARISON_MODAL_KEY,
	AGENT_MODEL_COMPARISON_REPORT_VIEW,
	EXECUTIONS_SECTION_KEY,
} from '@/features/agents/constants';

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const toast = useToast();
const { openAgentConfirmationModal } = useAgentConfirmationModal();
const comparisonsStore = useAgentComparisonsStore();

const projectId = computed(() => route.params.projectId as string);
const agentId = computed(() => route.params.agentId as string);
const uiStore = useUIStore();
// A comparison runs the agent, so starting one needs the execute scope.
const { canExecute } = useAgentPermissions(projectId);

function openCompareModal() {
	uiStore.openModalWithData({
		name: AGENT_MODEL_COMPARISON_MODAL_KEY,
		data: { projectId: projectId.value, agentId: agentId.value },
	});
}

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

/**
 * The name of a model without its credential: `openai/gpt-4o@abc` is `openai/gpt-4o`. A key
 * without a credential stays as it is.
 */
const modelName = (modelKey: string) => {
	const at = modelKey.lastIndexOf('@');
	return at < 0 ? modelKey : modelKey.slice(0, at);
};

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

// The Sessions list of the builder, with its tabs. The standalone Sessions route has no tabs.
function goBack() {
	void router.push({
		name: AGENT_BUILDER_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value },
		query: { section: EXECUTIONS_SECTION_KEY },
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
	<div :class="$style.scroll">
		<PageViewLayout>
			<template #header>
				<div :class="$style.header">
					<N8nButton
						variant="ghost"
						size="small"
						data-test-id="comparison-list-back"
						@click="goBack"
					>
						<N8nIcon icon="arrow-left" />
						{{ i18n.baseText('agentComparison.list.back') }}
					</N8nButton>
					<N8nText tag="h2" size="large" bold>{{
						i18n.baseText('agentComparison.list.title')
					}}</N8nText>
					<N8nButton
						v-if="canExecute"
						:class="$style.compare"
						variant="outline"
						size="small"
						icon="plus"
						data-test-id="comparison-list-compare"
						@click="openCompareModal"
					>
						{{ i18n.baseText('agentComparison.compareButton') }}
					</N8nButton>
				</div>
			</template>

			<N8nEmptyState
				v-if="comparisonsStore.summaries.length === 0"
				:class="$style.empty"
				:icon="{ type: 'icon', value: 'scale' }"
				:heading="i18n.baseText('agentComparison.list.empty')"
				:description="i18n.baseText('agentComparison.list.emptyDescription')"
				data-test-id="comparison-list-empty"
			/>

			<N8nTableBase v-else :class="$style.table">
				<tbody>
					<tr
						v-for="summary in comparisonsStore.summaries"
						:key="summary.id"
						:class="$style.row"
						tabindex="0"
						data-test-id="comparison-list-row"
						@click="openReport(summary.id)"
						@keydown.enter.self="openReport(summary.id)"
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
							<N8nIconButton
								icon="trash-2"
								variant="ghost"
								size="small"
								:aria-label="i18n.baseText('agentComparison.list.delete')"
								data-test-id="comparison-list-delete"
								@click.stop="onDelete(summary.id)"
							/>
						</td>
					</tr>
				</tbody>
			</N8nTableBase>
		</PageViewLayout>
	</div>
</template>

<style module lang="scss">
.scroll {
	display: flex;
	justify-content: center;
	height: 100%;
	min-height: 0;
	overflow-y: auto;
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--xs);
	margin-bottom: var(--spacing--md);
}

.compare {
	margin-inline-start: auto;
}

// The page content is a full-height grid. Keep the empty state at its own height.
.empty {
	align-self: start;
}

.row {
	cursor: pointer;

	&:hover,
	&:focus-visible {
		background-color: var(--background--hover);
		outline: none;
	}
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
