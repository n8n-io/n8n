<script setup lang="ts">
/**
 * The report of one model comparison. It polls while the comparison runs, so the numbers fill in as
 * the runs finish. Every number says how many runs it covers.
 */
import type { ModelComparisonStatus } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nEmptyState,
	N8nIcon,
	N8nText,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import AgentModelComparisonCases from '@/features/agents/components/AgentModelComparisonCases.vue';
import AgentModelComparisonTable from '@/features/agents/components/AgentModelComparisonTable.vue';
import {
	isPermanentError,
	useComparisonPolling,
} from '@/features/agents/composables/useComparisonPolling';
import { AGENT_SESSION_DETAIL_VIEW } from '@/features/agents/constants';

const props = defineProps<{
	projectId: string;
	agentId: string;
	comparisonId: string;
	/**
	 * The builder is embedded in another page (artifact mode). The replayed sessions do not open,
	 * because that would change the route of the host.
	 */
	embedded?: boolean;
}>();
const emit = defineEmits<{ back: [] }>();

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const comparisonsStore = useAgentComparisonsStore();

const projectId = computed(() => props.projectId);
const agentId = computed(() => props.agentId);
const comparisonId = computed(() => props.comparisonId);

const report = computed(() => comparisonsStore.reportFor(agentId.value, comparisonId.value));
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

/** The report did not load and will not load by itself. The page shows an error with Retry. */
const loadFailed = ref(false);
/** The error toast for the current attempt has shown. */
let errorShown = false;

/** The page closed. A late response shows no toast. */
let disposed = false;
onBeforeUnmount(() => {
	disposed = true;
});

/** The newest report request. Only it may change the page, on success and on failure. */
let reportRequest = 0;

async function fetchReport(): Promise<{ status: string }> {
	const own = ++reportRequest;
	const isNewest = () => !disposed && own === reportRequest;
	try {
		const loaded = await comparisonsStore.load(projectId.value, agentId.value, comparisonId.value);
		if (isNewest()) errorShown = false;
		return loaded;
	} catch (error) {
		// An older request, as a poll that ends after Cancel loaded the report again, changes
		// nothing. It does not stop the polling either, so it ends as a passing result.
		if (!isNewest()) return { status: disposed ? 'cancelled' : 'running' };
		// A permanent error ends the polling, also when a report from an earlier load is on the
		// page: the comparison is gone, or the user has no access to it. The page shows an error
		// with Retry, and the toast shows once.
		if (isPermanentError(error)) {
			polling.stop();
			loadFailed.value = true;
			showErrorOnce(error);
		} else if (!report.value) {
			// Polling retries a passing error. Only a failure with no report on the page needs a
			// message, and only once.
			showErrorOnce(error);
		}
		throw error;
	}
}

function showErrorOnce(error: unknown) {
	if (errorShown) return;
	errorShown = true;
	toast.showError(error, i18n.baseText('agentComparison.report.loadError'));
}

const polling = useComparisonPolling(fetchReport);
onMounted(() => polling.start());

function retryLoad() {
	// A request from before Retry must not show the error again.
	reportRequest += 1;
	loadFailed.value = false;
	errorShown = false;
	polling.start();
}

async function onCancel() {
	cancelling.value = true;
	try {
		await comparisonsStore.cancel(projectId.value, agentId.value, comparisonId.value);
	} catch (error) {
		// A closed page shows nothing.
		if (!disposed) toast.showError(error, i18n.baseText('agentComparison.report.cancelError'));
		return;
	} finally {
		cancelling.value = false;
	}
	// The cancel worked. A failed load after it shows its own error, not a cancel error.
	await fetchReport().catch(() => {});
}

function openSession(threadId: string) {
	if (props.embedded) return;
	void router.push({
		name: AGENT_SESSION_DETAIL_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value, threadId },
	});
}
</script>

<template>
	<div :class="$style.report" data-test-id="comparison-report">
		<div :class="$style.header">
			<N8nButton variant="ghost" size="small" data-test-id="comparison-back" @click="emit('back')">
				<N8nIcon icon="arrow-left" />
				{{ i18n.baseText('agentComparison.report.back') }}
			</N8nButton>
			<N8nText tag="h3" size="medium" bold>{{
				i18n.baseText('agentComparison.report.title')
			}}</N8nText>
			<template v-if="report && !loadFailed">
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

		<N8nEmptyState
			v-if="loadFailed"
			:icon="{ type: 'icon', value: 'circle-alert' }"
			:heading="i18n.baseText('agentComparison.report.loadError')"
			:description="i18n.baseText('agentImprove.loadError.description')"
			data-test-id="comparison-load-error"
		>
			<template #additionalContent>
				<N8nButton
					variant="outline"
					icon="refresh-cw"
					data-test-id="comparison-load-retry"
					@click="retryLoad"
				>
					{{ i18n.baseText('generic.retry') }}
				</N8nButton>
			</template>
		</N8nEmptyState>

		<div v-else-if="report" :class="$style.body">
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
					:embedded="embedded"
					@open-session="openSession"
				/>
			</section>
		</div>
	</div>
</template>

<style module lang="scss">
.report {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	min-width: 0;
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--xs);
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
