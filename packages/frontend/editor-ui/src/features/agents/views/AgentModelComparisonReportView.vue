<script setup lang="ts">
/**
 * The report of one model comparison. It polls while the comparison runs, so the numbers fill in as
 * the runs finish. Every number says how many runs it covers.
 */
import type { ModelComparisonStatus } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nBadge, N8nButton, N8nCallout, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import PageViewLayout from '@/app/components/layouts/PageViewLayout.vue';
import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import AgentModelComparisonCases from '@/features/agents/components/AgentModelComparisonCases.vue';
import AgentModelComparisonTable from '@/features/agents/components/AgentModelComparisonTable.vue';
import { useComparisonPolling } from '@/features/agents/composables/useComparisonPolling';
import {
	AGENT_MODEL_COMPARISON_LIST_VIEW,
	AGENT_SESSION_DETAIL_VIEW,
} from '@/features/agents/constants';

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const toast = useToast();
const comparisonsStore = useAgentComparisonsStore();

const projectId = computed(() => route.params.projectId as string);
const agentId = computed(() => route.params.agentId as string);
const comparisonId = computed(() => route.params.comparisonId as string);

const report = computed(() => comparisonsStore.reports[comparisonId.value]);
const isRunning = computed(
	() => report.value?.status === 'queued' || report.value?.status === 'running',
);
const cancelling = ref(false);

const STATUS_KEYS = {
	queued: 'agentComparison.status.queued',
	running: 'agentComparison.status.running',
	completed: 'agentComparison.status.completed',
	failed: 'agentComparison.status.failed',
	cancelled: 'agentComparison.status.cancelled',
} as const satisfies Record<ModelComparisonStatus, BaseTextKey>;

async function fetchReport() {
	try {
		return await comparisonsStore.load(projectId.value, agentId.value, comparisonId.value);
	} catch (error) {
		// Polling retries. Only the first failure, with no report on the page, needs a message.
		if (!report.value) toast.showError(error, i18n.baseText('agentComparison.report.loadError'));
		throw error;
	}
}

const polling = useComparisonPolling(fetchReport);
onMounted(() => polling.start());

async function onCancel() {
	cancelling.value = true;
	try {
		await comparisonsStore.cancel(projectId.value, agentId.value, comparisonId.value);
		await fetchReport();
	} catch (error) {
		toast.showError(error, i18n.baseText('agentComparison.report.cancelError'));
	} finally {
		cancelling.value = false;
	}
}

function goBack() {
	void router.push({
		name: AGENT_MODEL_COMPARISON_LIST_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value },
	});
}

function openSession(threadId: string) {
	void router.push({
		name: AGENT_SESSION_DETAIL_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value, threadId },
	});
}
</script>

<template>
	<div :class="$style.scroll">
		<PageViewLayout>
			<template #header>
				<div :class="$style.header">
					<N8nButton variant="ghost" size="small" data-test-id="comparison-back" @click="goBack">
						<N8nIcon icon="arrow-left" />
						{{ i18n.baseText('agentComparison.pastComparisons') }}
					</N8nButton>
					<N8nText tag="h2" size="large" bold>{{
						i18n.baseText('agentComparison.report.title')
					}}</N8nText>
					<template v-if="report">
						<span data-test-id="comparison-status">
							<N8nBadge>{{ i18n.baseText(STATUS_KEYS[report.status]) }}</N8nBadge>
						</span>
						<N8nText size="small" color="text-light" data-test-id="comparison-progress">
							{{
								i18n.baseText('agentComparison.report.progress', {
									interpolate: { finished: report.finishedRuns, total: report.totalRuns },
								})
							}}
						</N8nText>
						<N8nButton
							v-if="isRunning"
							variant="outline"
							size="small"
							:loading="cancelling"
							data-test-id="comparison-cancel"
							@click="onCancel"
						>
							{{ i18n.baseText('agentComparison.report.cancel') }}
						</N8nButton>
					</template>
				</div>
			</template>

			<div v-if="report" :class="$style.body">
				<N8nCallout v-if="report.error" theme="danger" data-test-id="comparison-error">
					{{
						i18n.baseText('agentComparison.report.error', {
							interpolate: { message: report.error },
						})
					}}
				</N8nCallout>
				<section
					v-if="report.skipped.length"
					:class="$style.section"
					data-test-id="comparison-skipped"
				>
					<N8nText bold>{{ i18n.baseText('agentComparison.report.skipped') }}</N8nText>
					<ul :class="$style.skipped">
						<li
							v-for="skipped in report.skipped"
							:key="skipped.goldCaseId"
							data-test-id="comparison-skipped-case"
						>
							<N8nText size="small" color="text-base">
								{{
									skipped.caseTitle
										? i18n.baseText('agentComparison.report.skippedCase', {
												interpolate: { title: skipped.caseTitle, reason: skipped.reason },
											})
										: skipped.reason
								}}
							</N8nText>
						</li>
					</ul>
				</section>
				<section :class="$style.section">
					<N8nText bold>{{ i18n.baseText('agentComparison.report.models') }}</N8nText>
					<AgentModelComparisonTable :models="report.models" />
				</section>
				<section :class="$style.section">
					<N8nText bold>{{ i18n.baseText('agentComparison.report.cases') }}</N8nText>
					<AgentModelComparisonCases
						:cases="report.cases"
						:models="report.models"
						@open-session="openSession"
					/>
				</section>
			</div>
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

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	min-width: 0;
	padding-bottom: var(--spacing--lg);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	overflow-x: auto;
}

.skipped {
	margin: 0;
	padding-left: var(--spacing--md);
}
</style>
