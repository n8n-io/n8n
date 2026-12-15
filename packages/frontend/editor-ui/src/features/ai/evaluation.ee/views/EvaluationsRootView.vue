<script setup lang="ts">
import { useUsageStore } from '@/features/settings/usage/usage.store';
import { useAsyncState } from '@vueuse/core';
import { EVALUATIONS_DOCS_URL } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useEvaluationStore } from '../evaluation.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';

import { computed, watch } from 'vue';
import { useRouter } from 'vue-router';
import EvaluationsPaywall from '../components/Paywall/EvaluationsPaywall.vue';
import SetupWizard from '../components/SetupWizard/SetupWizard.vue';
import EvaluationsEmptyState from '../components/EvaluationsEmptyState/EvaluationsEmptyState.vue';

import { N8nCallout, N8nLink, N8nText } from '@n8n/design-system';
import { useWorkflowEvaluationState } from '../composables/useWorkflowEvaluationState';
import { useEvaluationsWizardSidepanelExperiment } from '@/experiments/evaluationsWizardSidepanel/useEvaluationsWizardSidepanelExperiment';
import { useEvaluationsLicense } from '../composables/useEvaluationsLicense';
const props = defineProps<{
	workflowId: string;
}>();

const usageStore = useUsageStore();
const evaluationStore = useEvaluationStore();
const evaluationState = useWorkflowEvaluationState();
const workflowsStore = useWorkflowsStore();
const telemetry = useTelemetry();
const toast = useToast();
const locale = useI18n();
const sourceControlStore = useSourceControlStore();
const router = useRouter();
const { isFeatureEnabled: isEvaluationsWizardSidepanelEnabled } =
	useEvaluationsWizardSidepanelExperiment();

const { isLicensed } = useEvaluationsLicense();

const isProtectedEnvironment = computed(() => {
	return sourceControlStore.preferences.branchReadOnly;
});

const workflowIsSaved = computed(() => workflowsStore.isWorkflowSaved[props.workflowId] === true);

const runs = computed(() => {
	return Object.values(evaluationStore.testRunsById ?? {}).filter(
		({ workflowId }) => workflowId === props.workflowId,
	);
});

const hasRuns = computed(() => {
	return runs.value.length > 0;
});

const showWizard = computed(() => !hasRuns.value);

// Method to run a test - will be used by the SetupWizard component
async function runTest() {
	if (!workflowIsSaved.value) return;

	try {
		await evaluationStore.startTestRun(props.workflowId);
	} catch (error) {
		toast.showError(error, locale.baseText('evaluation.listRuns.error.cantStartTestRun'));
		return;
	}
	try {
		await evaluationStore.fetchTestRuns(props.workflowId);
	} catch (error) {
		toast.showError(error, locale.baseText('evaluation.listRuns.error.cantFetchTestRuns'));
	}
}

const evaluationsQuotaExceeded = computed(() => {
	return (
		usageStore.workflowsWithEvaluationsLimit !== -1 &&
		usageStore.workflowsWithEvaluationsCount >= usageStore.workflowsWithEvaluationsLimit &&
		!hasRuns.value
	);
});

function openWizardOnCanvas() {
	void router.push({
		name: VIEWS.WORKFLOW,
		params: { workflowId: props.workflowId },
		query: { action: 'openEvaluationsWizard' },
	});
}

async function fetchTestRuns() {
	if (!workflowIsSaved.value) return;

	try {
		await evaluationStore.fetchTestRuns(props.workflowId);
	} catch (error) {
		toast.showError(error, locale.baseText('evaluation.listRuns.error.cantFetchTestRuns'));
	}
}

const { isReady } = useAsyncState(async () => {
	try {
		await usageStore.getLicenseInfo();
	} catch (error) {
		toast.showError(error, locale.baseText('evaluation.listRuns.error.cantFetchTestRuns'));
	}

	await fetchTestRuns();
}, undefined);

watch(workflowIsSaved, async (isSaved) => {
	if (isSaved) {
		await fetchTestRuns();
	}
});

watch(
	isReady,
	(ready) => {
		if (ready) {
			if (showWizard.value) {
				telemetry.track('User viewed tests tab', {
					workflow_id: props.workflowId,
					test_type: 'evaluation',
					view: 'setup',
					trigger_set_up: evaluationState.evaluationTriggerExists.value,
					output_set_up: evaluationState.evaluationSetOutputsNodeExist.value,
					metrics_set_up: evaluationState.evaluationSetMetricsNodeExist.value,
					quota_reached: evaluationsQuotaExceeded.value,
				});
			} else {
				telemetry.track('User viewed tests tab', {
					workflow_id: props.workflowId,
					test_type: 'evaluation',
					view: 'overview',
					run_count: runs.value.length,
				});
			}
		}
	},
	{ immediate: true },
);
</script>

<template>
	<div :class="$style.evaluationsView">
		<!--
			With the wizard-sidepanel experiment on we replace the long-form
			setup screen (video + step list) with a focused empty-state card.
			The "Get started" CTA navigates to the canvas with the wizard auto-
			opened — same destination the floating CTA above already targets.
		-->
		<template v-if="isReady && showWizard && isEvaluationsWizardSidepanelEnabled">
			<EvaluationsPaywall v-if="!isLicensed" />
			<EvaluationsEmptyState
				v-else
				:disabled="isProtectedEnvironment"
				@get-started="openWizardOnCanvas"
			/>
		</template>
		<template v-else-if="isReady && showWizard">
			<div :class="$style.setupContent">
				<div>
					<N8nText size="large" color="text-dark" tag="h3" bold>
						{{ locale.baseText('evaluations.setupWizard.title') }}
					</N8nText>
					<N8nText tag="p" size="small" color="text-base" :class="$style.description">
						{{ locale.baseText('evaluations.setupWizard.description') }}
						<N8nLink size="small" :href="EVALUATIONS_DOCS_URL">{{
							locale.baseText('evaluations.setupWizard.moreInfo')
						}}</N8nLink>
					</N8nText>
				</div>

				<N8nCallout v-if="isProtectedEnvironment" theme="info" icon="info">
					{{ locale.baseText('evaluations.readOnlyNotice') }}
				</N8nCallout>
				<div v-else :class="$style.config">
					<iframe
						style="min-width: 500px"
						width="500"
						height="280"
						src="https://www.youtube.com/embed/5LlF196PKaE"
						title="n8n Evaluation quickstart"
						frameborder="0"
						allow="
							accelerometer;
							autoplay;
							clipboard-write;
							encrypted-media;
							gyroscope;
							picture-in-picture;
							web-share;
						"
						referrerpolicy="strict-origin-when-cross-origin"
						allowfullscreen
					></iframe>
					<SetupWizard v-if="isLicensed" @run-test="runTest" />
					<EvaluationsPaywall v-else />
				</div>
			</div>
		</template>
		<RouterView v-else-if="isReady" />
	</div>
</template>

<style module lang="scss">
.evaluationsView {
	width: 100%;
	height: 100%;
	display: flex;
	justify-content: center;
	position: relative;
}

.setupContent {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	max-width: 1024px;
	margin-top: var(--spacing--2xl);
	padding: 0;
}

.description {
	max-width: 600px;
	margin-bottom: 20px;
}

.config {
	display: flex;
	flex-direction: row;
	gap: var(--spacing--lg);
}

.setupDescription {
	margin-top: var(--spacing--2xs);

	ul {
		li {
			margin-top: var(--spacing--2xs);
		}
	}
}
</style>
