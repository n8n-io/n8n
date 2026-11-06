<script setup lang="ts">
import {
	computed,
	ref,
	h,
	onMounted,
	watch,
	nextTick,
	useTemplateRef,
	type DeepReadonly,
	type VNode,
} from 'vue';
import { WORKFLOW_PUBLISH_MODAL_KEY } from '@/app/constants';
import { useUIStore } from '@/app/stores/ui.store';
import { telemetry } from '@/app/plugins/telemetry';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
// Experiment cleanup (169_clarify_publishing): restore `useI18n` from '@n8n/i18n' and `const i18n = useI18n();`
import { useClarifyPublishingStore } from '@/experiments/clarifyPublishing/stores/clarifyPublishing.store';
import type { BaseTextKey } from '@n8n/i18n';
import { useClarifyPublishingI18n } from '@/experiments/clarifyPublishing/composables/useClarifyPublishingI18n';
// EOF Experiment cleanup
import {
	N8nCallout,
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nLink,
} from '@n8n/design-system';
import WorkflowVersionForm from '@/app/components/WorkflowVersionForm.vue';
import { getActivatableTriggerNodes } from '@/app/utils/nodeTypesUtils';
import { useToast } from '@n8n/composables/useToast';
import { useWorkflowActivate } from '@/app/composables/useWorkflowActivate';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { OPEN_AI_API_CREDENTIAL_TYPE } from 'n8n-workflow';
import type { INodeUi } from '@/Interface';
import type { IUsedCredential } from '@/features/credentials/credentials.types';
import WorkflowActivationErrorMessage from '@/features/workflows/components/WorkflowActivationErrorMessage.vue';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { generateVersionLabelFromId } from '@/features/workflows/workflowHistory/utils';
import { useMicroSurveysStore } from '@/experiments/microSurveys/microSurveys.store';

defineOptions({ inheritAttrs: false });

const PUBLISH_FORM_ID = 'workflow-publish-form';

// Experiment cleanup (169_clarify_publishing)
const i18n = useClarifyPublishingI18n();
// EOF Experiment cleanup
const uiStore = useUIStore();
const modalOpen = computed(() => uiStore.modalsById[WORKFLOW_PUBLISH_MODAL_KEY]?.open === true);

function closeDialog() {
	if (uiStore.modalsById[WORKFLOW_PUBLISH_MODAL_KEY]?.open !== true) return;
	uiStore.closeModal(WORKFLOW_PUBLISH_MODAL_KEY);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) closeDialog();
}

const workflowsStore = useWorkflowsStore();
const workflowDocumentStore = injectWorkflowDocumentStore();
const credentialsStore = useCredentialsStore();
const { showMessage, showError } = useToast();
const workflowActivate = useWorkflowActivate();
const publishing = ref(false);

const publishForm = useTemplateRef<InstanceType<typeof WorkflowVersionForm>>('publishForm');

const description = ref('');
const versionName = ref('');

const foundTriggers = computed(() =>
	getActivatableTriggerNodes(workflowDocumentStore.value.workflowTriggerNodes),
);

const containsTrigger = computed((): boolean => {
	return foundTriggers.value.length > 0;
});

const wfHasAnyChanges = computed(() => {
	return (
		workflowDocumentStore.value?.versionId !== workflowDocumentStore.value?.activeVersion?.versionId
	);
});

const isReattempt = computed(
	() =>
		workflowDocumentStore.value.publicationStatus === 'partial' ||
		workflowDocumentStore.value.publicationStatus === 'failed',
);

// Experiment cleanup (169_clarify_publishing)
const clarifyPublishingStore = useClarifyPublishingStore();
/**
 * `variant-b` names the action "Update" once the workflow is published. A partial or failed
 * publication keeps "Turn on", as the header button does.
 */
const isUpdate = computed(
	() =>
		clarifyPublishingStore.isVariantBEnabled &&
		!!workflowDocumentStore.value?.activeVersion &&
		!isReattempt.value,
);
const submitLabelKey = computed<BaseTextKey>(() =>
	isUpdate.value ? 'workflows.publish.clarifyPublishing.variantB.update' : 'workflows.publish',
);
const headerKey = computed<BaseTextKey>(() =>
	isUpdate.value
		? 'workflows.publish.clarifyPublishing.variantB.updateModalTitle'
		: 'workflows.publishModal.title',
);
// EOF Experiment cleanup

// The nodes that actually block publishing, so this list and the Publish button
// cannot disagree about what needs fixing.
const nodesWithValidationIssues = computed(() => workflowDocumentStore.value.publishBlockingNodes);

const hasNodeIssues = computed(() => workflowDocumentStore.value.hasPublishBlockingIssues);

const inputsDisabled = computed(() => {
	return (
		!(wfHasAnyChanges.value || isReattempt.value) ||
		!containsTrigger.value ||
		hasNodeIssues.value ||
		publishing.value
	);
});

const isPublishDisabled = computed(() => {
	return inputsDisabled.value || versionName.value.trim().length === 0;
});

type WorkflowPublishCalloutId = 'noTrigger' | 'nodeIssues' | 'noChanges' | 'reattempt';

const activeCalloutId = computed<WorkflowPublishCalloutId | null>(() => {
	if (!containsTrigger.value) {
		return 'noTrigger';
	}

	if (hasNodeIssues.value) {
		return 'nodeIssues';
	}

	if (isReattempt.value) {
		return 'reattempt';
	}

	// After a submit the change check only describes the publish that is already
	// under way, so "no changes" would be both true and misleading.
	if (!wfHasAnyChanges.value && !publishing.value) {
		return 'noChanges';
	}

	return null;
});

function onModalOpened() {
	publishForm.value?.focusInput();
}

onMounted(() => {
	const currentVersionData = workflowDocumentStore.value?.versionData;

	if (!versionName.value) {
		if (currentVersionData?.name) {
			versionName.value = currentVersionData.name;
		} else {
			versionName.value = generateVersionLabelFromId(workflowDocumentStore.value?.versionId ?? '');
		}
	}

	if (!description.value && currentVersionData?.description) {
		description.value = currentVersionData.description;
	}
});

watch(
	modalOpen,
	(open) => {
		if (!open) return;
		void nextTick(() => {
			void nextTick(() => {
				onModalOpened();
			});
		});
	},
	{ immediate: true },
);

function findManagedOpenAiCredentialId(
	usedCredentials: DeepReadonly<Record<string, IUsedCredential>>,
): string | undefined {
	return Object.keys(usedCredentials).find((credentialId) => {
		const credential = credentialsStore.state.credentials[credentialId];
		return credential?.isManaged && credential.type === OPEN_AI_API_CREDENTIAL_TYPE;
	});
}

function hasActiveNodeUsingCredential(nodes: INodeUi[], credentialId: string): boolean {
	return nodes.some(
		(node) =>
			node?.credentials?.[OPEN_AI_API_CREDENTIAL_TYPE]?.id === credentialId && !node.disabled,
	);
}

/**
 * Determines if the warning for free AI credits should be shown in the workflow.
 *
 * This computed property evaluates whether to display a warning about free AI credits
 * in the workflow. The warning is shown when both conditions are met:
 * 1. The workflow uses managed OpenAI API credentials
 * 2. Those credentials are associated with at least one enabled node
 *
 */
const shouldShowFreeAiCreditsWarning = computed((): boolean => {
	const usedCredentials = workflowDocumentStore.value?.usedCredentials;
	if (!usedCredentials) return false;

	const managedOpenAiCredentialId = findManagedOpenAiCredentialId(usedCredentials);
	if (!managedOpenAiCredentialId) return false;

	return hasActiveNodeUsingCredential(
		workflowDocumentStore.value?.allNodes ?? [],
		managedOpenAiCredentialId,
	);
});

async function displayActivationError() {
	let errorMessage: string | VNode;
	try {
		const errorData = await workflowsStore.getActivationError(
			workflowDocumentStore.value.workflowId,
		);

		if (errorData === undefined) {
			errorMessage = i18n.baseText(
				'workflowActivator.showMessage.displayActivationError.message.errorDataUndefined',
			);
		} else {
			errorMessage = h(WorkflowActivationErrorMessage, {
				message: errorData,
			});
		}
	} catch {
		errorMessage = i18n.baseText(
			'workflowActivator.showMessage.displayActivationError.message.catchBlock',
		);
	}

	showMessage({
		title: i18n.baseText('workflowActivator.showMessage.displayActivationError.title'),
		message: errorMessage,
		type: 'warning',
		duration: 0,
	});
}

function onPublishSucceeded() {
	publishing.value = false;

	workflowDocumentStore.value?.setVersionData({
		versionId: workflowDocumentStore.value?.versionId ?? '',
		name: versionName.value,
		description: description.value,
	});

	// Show AI credits warning if applicable
	if (shouldShowFreeAiCreditsWarning.value) {
		showMessage({
			title: i18n.baseText('freeAi.credits.showWarning.workflow.activation.title'),
			message: i18n.baseText('freeAi.credits.showWarning.workflow.activation.description'),
			type: 'warning',
			duration: 0,
		});
	}

	telemetry.track('User published version from canvas', {
		workflow_id: workflowDocumentStore.value.workflowId,
	});
	useMicroSurveysStore().trigger('workflow_published');

	// For now, just close the modal after successful activation
	closeDialog();
}

async function handlePublish() {
	if (isPublishDisabled.value) {
		return;
	}

	const versionId = workflowDocumentStore.value?.versionId ?? '';
	publishing.value = true;

	try {
		// Activate the workflow
		const { success, errorHandled } = await workflowActivate.publishWorkflow(
			workflowDocumentStore.value.workflowId,
			versionId,
			{
				name: versionName.value,
				description: description.value,
			},
		);

		if (success) {
			onPublishSucceeded();
		} else if (!errorHandled) {
			// Display activation error if it fails
			await displayActivationError();
		}
	} catch (error) {
		showError(
			error,
			i18n.baseText('workflowActivator.showError.title', {
				interpolate: { newStateName: 'published' },
			}),
		);
	} finally {
		publishing.value = false;
	}
}
</script>

<template>
	<N8nDialog
		:open="modalOpen"
		size="medium"
		:header="i18n.baseText(headerKey)"
		:close-on-overlay-click="false"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogBody data-test-id="workflowPublish-modal">
			<form :id="PUBLISH_FORM_ID" @submit.prevent="handlePublish">
				<N8nCallout
					v-if="activeCalloutId === 'noTrigger'"
					theme="danger"
					icon="status-error"
					data-test-id="workflow-publish-callout-no-trigger"
				>
					{{ i18n.baseText('workflows.publishModal.noTriggerMessage') }}
				</N8nCallout>
				<N8nCallout
					v-else-if="activeCalloutId === 'nodeIssues'"
					theme="danger"
					icon="status-error"
					data-test-id="workflow-publish-callout-node-issues"
				>
					{{
						i18n.baseText('workflowActivator.showMessage.activeChangedNodesIssuesExistTrue.title', {
							interpolate: { count: nodesWithValidationIssues.length },
							adjustToNumber: nodesWithValidationIssues.length,
						})
					}}
					<ul :class="$style.nodeLinks">
						<li v-for="node in nodesWithValidationIssues" :key="node.id">
							<N8nLink
								size="small"
								:to="`/workflow/${workflowDocumentStore.workflowId}/${node.id}`"
								@click="closeDialog"
								>{{ node.name }}</N8nLink
							>
						</li>
					</ul>
				</N8nCallout>
				<N8nCallout
					v-else-if="activeCalloutId === 'reattempt'"
					theme="info"
					data-test-id="workflow-publish-callout-reattempt"
				>
					{{ i18n.baseText('workflows.publishModal.reattempt') }}
				</N8nCallout>
				<N8nCallout
					v-else-if="activeCalloutId === 'noChanges'"
					theme="warning"
					data-test-id="workflow-publish-callout-no-changes"
				>
					{{ i18n.baseText('workflows.publishModal.noChanges') }}
				</N8nCallout>
				<WorkflowVersionForm
					ref="publishForm"
					v-model:version-name="versionName"
					v-model:description="description"
					:disabled="inputsDisabled"
					version-name-test-id="workflow-publish-version-name-input"
					description-test-id="workflow-publish-description-input"
					@submit="handlePublish"
				/>
			</form>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				:disabled="publishing"
				:label="i18n.baseText('generic.cancel')"
				data-test-id="workflow-publish-cancel-button"
				@click="closeDialog"
			/>
			<N8nButton
				type="submit"
				:form="PUBLISH_FORM_ID"
				:disabled="isPublishDisabled"
				:loading="publishing"
				:label="i18n.baseText(submitLabelKey)"
				data-test-id="workflow-publish-button"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.nodeLinks {
	list-style-type: disc;
	margin-top: var(--spacing--4xs);
	padding-left: var(--spacing--sm);
}

.nodeLinks li {
	margin-bottom: var(--spacing--4xs);
}

.nodeLinks a span {
	text-decoration: underline;
	color: var(--callout--color--text--danger);
}
</style>
