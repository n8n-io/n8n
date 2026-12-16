<script lang="ts" setup>
import type { IWorkflowDb } from '@/Interface';
import type { PermissionsRecord } from '@n8n/permissions';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
	// Experiment cleanup (169_clarify_publishing)
	STICKY_NODE_TYPE,
	// EOF Experiment cleanup
	WORKFLOW_PUBLISH_MODAL_KEY,
	WORKFLOW_HISTORY_NAME_VERSION_MODAL_KEY,
	WORKFLOW_HISTORY_VERSION_UNPUBLISH,
	WORKFLOW_HISTORY_PUBLISH_TIMELINE_TAB,
	AutoSaveState,
	EnterpriseEditionFeature,
} from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	type ActionDropdownItem,
	N8nActionDropdown,
	N8nButton,
	N8nIcon,
	N8nIconButton,
	N8nSpinner,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { type BaseTextKey } from '@n8n/i18n';
// Experiment cleanup (169_clarify_publishing): restore `useI18n` from '@n8n/i18n' and `const i18n = useI18n();`
import { useClarifyPublishingI18n } from '@/experiments/clarifyPublishing/composables/useClarifyPublishingI18n';
// EOF Experiment cleanup
import { useUIStore } from '@/app/stores/ui.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { getActivatableTriggerNodes } from '@/app/utils/nodeTypesUtils';
import { useWorkflowSaving } from '@/app/composables/useWorkflowSaving';
import { useRouter } from 'vue-router';
import { useWorkflowSaveStore } from '@/app/stores/workflowSave.store';
import {
	getLastPublishedVersion,
	generateVersionLabelFromId,
} from '@/features/workflows/workflowHistory/utils';
import { nodeViewEventBus } from '@/app/event-bus';
import CollaborationPane from '@/features/collaboration/collaboration/components/CollaborationPane.vue';
import TimeAgo from '../TimeAgo.vue';
import LowBalanceHeaderNotice from '@/experiments/gatewayCreditsTopUpNudges/components/LowBalanceHeaderNotice.vue';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useWorkflowActivate } from '@/app/composables/useWorkflowActivate';
import { useToast } from '@n8n/composables/useToast';
import {
	describeRestrictedNodeTypes,
	collectRestrictedNodeTypes,
} from '@n8n/frontend-module-type-availability-policies';
import { describeEngineV2Block } from '@n8n/frontend-module-engine-v2';
import { useWorkflowEngineV2Compatibility } from '@/app/composables/useWorkflowEngineV2Compatibility';
import { useOpenEngineV2Findings } from '@/app/composables/useOpenEngineV2Findings';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { createEventBus } from '@n8n/utils/event-bus';
import type { WorkflowVersionFormModalEventBusEvents } from '@/features/workflows/workflowHistory/components/WorkflowVersionFormModal.vue';
import { useWorkflowHistoryStore } from '@/features/workflows/workflowHistory/workflowHistory.store';
import { useKeybindings } from '@/app/composables/useKeybindings';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowPublicationStatusSync } from '@/app/composables/useWorkflowPublicationStatusSync';
import { useUnusableWorkflowCredentials } from '@/features/credentials/composables/useUnusableWorkflowCredentials';
import { useWorkflowReviewsFeature } from '@/features/workflow-reviews/composables/useWorkflowReviewsFeature';
import WorkflowReviewRequiredToggle from '@/features/workflow-reviews/components/WorkflowReviewRequiredToggle.vue';
import WorkflowPublishChoiceDialog from '@/features/workflow-reviews/components/WorkflowPublishChoiceDialog.vue';
import WorkflowSubmitForReviewDialog from '@/features/workflow-reviews/components/WorkflowSubmitForReviewDialog.vue';
import WorkflowReviewSubmittedDialog from '@/features/workflow-reviews/components/WorkflowReviewSubmittedDialog.vue';
import WorkflowUpdateReviewDialog from '@/features/workflow-reviews/components/WorkflowUpdateReviewDialog.vue';
import WorkflowReviewStatusBanner from '@/features/workflow-reviews/components/WorkflowReviewStatusBanner.vue';
import { useReviewRequiredStore } from '@/features/workflow-reviews/reviewRequired.store';
import { useWorkflowReviewStatusStore } from '@/features/workflow-reviews/reviewStatus.store';
import { useWorkflowReviewStatusSync } from '@/features/workflow-reviews/composables/useWorkflowReviewStatusSync';
import { useWorkflowReviewDialogPreferences } from '@/features/workflow-reviews/composables/useWorkflowReviewDialogPreferences';
import {
	REVIEW_INBOX_QUERY_PARAM,
	WORKFLOW_REVIEW_REQUESTS_VIEW,
} from '@/features/workflow-reviews/constants';
// Experiment cleanup (169_clarify_publishing)
import { useClarifyPublishingStore } from '@/experiments/clarifyPublishing/stores/clarifyPublishing.store';
// EOF Experiment cleanup

const props = defineProps<{
	id: IWorkflowDb['id'];
	isArchived: IWorkflowDb['isArchived'];
	isNewWorkflow: boolean;
	workflowPermissions: PermissionsRecord['workflow'];
}>();

const uiStore = useUIStore();
const workflowDocumentStore = computed(() =>
	useWorkflowDocumentStore(createWorkflowDocumentId(props.id)),
);

// Pass a getter so the composable re-syncs internally when the user navigates
// to a different workflow without this component being remounted.
useWorkflowPublicationStatusSync(() => workflowDocumentStore.value.documentId);

const { reason: unusableCredentialReason } = useUnusableWorkflowCredentials(
	() => workflowDocumentStore.value.usedCredentials,
	() => workflowDocumentStore.value.allNodes,
);
const { refetch: refetchReviewStatus } = useWorkflowReviewStatusSync(() =>
	props.isNewWorkflow ? undefined : props.id,
);
const collaborationStore = useCollaborationStore();
const projectStore = useProjectsStore();
const workflowHistoryStore = useWorkflowHistoryStore();
const settingsStore = useSettingsStore();
const nodeTypesStore = useNodeTypesStore();
// Experiment cleanup (169_clarify_publishing)
const i18n = useClarifyPublishingI18n();
// EOF Experiment cleanup
const router = useRouter();
const toast = useToast();

const saveStore = useWorkflowSaveStore();
const { saveCurrentWorkflow, cancelAutoSave } = useWorkflowSaving({ router });
const workflowActivate = useWorkflowActivate();
const { isWorkflowReviewsEnabled, reviewRequiredBy } = useWorkflowReviewsFeature();
const reviewRequiredStore = useReviewRequiredStore();
const reviewStatusStore = useWorkflowReviewStatusStore();
// Experiment cleanup (169_clarify_publishing)
const clarifyPublishingStore = useClarifyPublishingStore();
// EOF Experiment cleanup
const { publishChoiceDismissed, submittedDialogDismissed } = useWorkflowReviewDialogPreferences();

const homeProject = computed(() => workflowDocumentStore.value.homeProject);
const isPersonalWorkflow = computed(() => homeProject.value?.type === ProjectTypes.Personal);
const hasOpenReview = computed(() => reviewStatusStore.hasOpenReview(props.id));

/** A legacy open review on a personal workflow keeps its controls until it closes. */
const reviewsApply = computed(
	() => isWorkflowReviewsEnabled.value && (!isPersonalWorkflow.value || hasOpenReview.value),
);

const approvalRequiredBy = computed(() =>
	reviewRequiredBy({ id: props.id, homeProject: homeProject.value }),
);
const isApprovalRequired = computed(() => approvalRequiredBy.value !== null);

/** Whether the editor holds anything beyond the live version. */
const hasUnpublishedChanges = computed(
	() =>
		workflowDocumentStore.value.versionId !== activeVersion.value?.versionId ||
		uiStore.hasUnsavedWorkflowChanges,
);

/** Re-applying the live version needs no review, e.g. to retry a failed publication. */
const savedVersionIsLive = computed(() => !!activeVersion.value && !hasUnpublishedChanges.value);

/** An approved version needs no new review, e.g. when the publish after the approval failed. */
const savedVersionIsApproved = computed(() => {
	const review = reviewStatusStore.latestReviewRequest(props.id);
	return (
		review?.decision === 'approved' &&
		review.workflowVersionId === workflowDocumentStore.value.versionId &&
		!uiStore.hasUnsavedWorkflowChanges
	);
});

const mustSubmitForReview = computed(
	() => isApprovalRequired.value && !savedVersionIsLive.value && !savedVersionIsApproved.value,
);

const effectiveReviewRequired = computed(() =>
	isApprovalRequired.value
		? hasOpenReview.value || mustSubmitForReview.value
		: hasOpenReview.value || reviewRequiredStore.isReviewRequired(props.id),
);

const isNamedVersionsEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.NamedVersions],
);

const showWorkflowReviewControls = computed(() => reviewsApply.value && !props.isNewWorkflow);

const latestReviewRequest = computed(() => reviewStatusStore.latestReviewRequest(props.id));

const openReviewRequest = computed(() => reviewStatusStore.openReviewRequest(props.id));

/** Saved version of the working copy — what a review is pinned to, or diverges from. */
const savedVersionId = computed(() => workflowDocumentStore.value.versionId || undefined);

/** Whether the open review already contains the current saved workflow version. */
const reviewContainsSavedVersion = computed(() => {
	const reviewVersionId = openReviewRequest.value?.workflowVersionId;
	return !!reviewVersionId && reviewVersionId === savedVersionId.value;
});

/** Unsaved workflow edits can still produce a new version when Publish saves first. */
const isReviewUpdateBlocked = computed(
	() => reviewContainsSavedVersion.value && !uiStore.hasUnsavedWorkflowChanges,
);

const autoSaveForPublish = ref(false);
const isCheckingReviewStatus = ref(false);
const isSaving = ref(false);
const showPublishChoiceDialog = ref(false);
const showSubmitForReviewDialog = ref(false);
const showReviewSubmittedDialog = ref(false);
const submittedReviewRequestId = ref<string>();
const showUpdateReviewDialog = ref(false);

watch(
	() => props.id,
	() => {
		showPublishChoiceDialog.value = false;
		showSubmitForReviewDialog.value = false;
		showReviewSubmittedDialog.value = false;
		submittedReviewRequestId.value = undefined;
		showUpdateReviewDialog.value = false;
		uiStore.closeModal(WORKFLOW_PUBLISH_MODAL_KEY);
	},
);

const showSaveButton = computed(() => !settingsStore.isAutosaveEnabled);

const onSaveButtonClick = async () => {
	isSaving.value = true;
	try {
		await saveCurrentWorkflow({});
	} finally {
		isSaving.value = false;
	}
};

const foundTriggers = computed(() =>
	getActivatableTriggerNodes(workflowDocumentStore.value.workflowTriggerNodes),
);

const containsTrigger = computed((): boolean => {
	return foundTriggers.value.length > 0;
});

// The nodes that actually block publishing, so the count in the message matches
// why the button is disabled.
const nodesWithValidationIssues = computed(() => workflowDocumentStore.value.publishBlockingNodes);

const hasNodeIssues = computed(() => workflowDocumentStore.value.hasPublishBlockingIssues);

/** The publish policy check judges every node, disabled or unreachable ones too. */
const restrictedNodeTypes = computed(() =>
	collectRestrictedNodeTypes(
		workflowDocumentStore.value.allNodes.map((node) => node.type),
		(type) => nodeTypesStore.getNodeType(type)?.displayName ?? type,
	),
);

const hasRestrictedNodeTypes = computed(() => restrictedNodeTypes.value.length > 0);

const { blockingReasons: engineV2BlockingReasons } =
	useWorkflowEngineV2Compatibility(workflowDocumentStore);
const hasEngineV2BlockingReasons = computed(() => engineV2BlockingReasons.value.length > 0);

const isWorkflowPublishable = computed(
	() =>
		containsTrigger.value &&
		!hasNodeIssues.value &&
		!hasRestrictedNodeTypes.value &&
		!hasEngineV2BlockingReasons.value,
);

/** Why publishing is blocked, and if engine v2 is the reason. */
const publishBlock = computed((): { reason: string; byEngineV2: boolean } => {
	if (isWorkflowPublishable.value) return { reason: '', byEngineV2: false };
	if (!containsTrigger.value) {
		return { reason: i18n.baseText('workflows.publishModal.noTriggerMessage'), byEngineV2: false };
	}
	if (hasRestrictedNodeTypes.value) {
		return { reason: describeRestrictedNodeTypes(restrictedNodeTypes.value), byEngineV2: false };
	}
	if (hasEngineV2BlockingReasons.value)
		return { reason: describeEngineV2Block(), byEngineV2: true };

	return {
		reason: i18n.baseText('workflowActivator.showMessage.activeChangedNodesIssuesExistTrue.title', {
			interpolate: { count: nodesWithValidationIssues.value.length },
			adjustToNumber: nodesWithValidationIssues.value.length,
		}),
		byEngineV2: false,
	};
});

/** Why publishing is blocked, or '' when it is not. Also the Publish tooltip. */
const publishBlockedReason = computed(() => publishBlock.value.reason);

const openEngineV2Findings = useOpenEngineV2Findings();

/** The Publish tooltip links to the findings when engine v2 is why Publish is off. */
const showEngineV2FindingsLink = computed(
	() =>
		publishBlock.value.byEngineV2 &&
		publishButtonConfig.value.tooltip === publishBlockedReason.value,
);

type WorkflowPublishState =
	| 'not-published-not-eligible' // No trigger nodes or has errors
	| 'not-published-eligible' // Can be published for first time
	| 'published-no-changes' // Published and up to date
	| 'published-with-changes' // Published but has unpublished changes
	| 'published-node-issues' // Published but has node issues
	| 'published-invalid-trigger' // Published but no trigger nodes
	| 'publishing' // Publication service: triggers being registered
	| 'publication-partial' // Publication service: some triggers failed to activate
	| 'publication-failed'; // Publication service: workflow not running

const publicationStatus = computed(() => workflowDocumentStore.value.publicationStatus);
const publicationFailures = computed(() => workflowDocumentStore.value.publicationFailures);
const publicationServiceEnabled = computed(() => settingsStore.isWorkflowPublicationServiceEnabled);

const workflowPublishState = computed((): WorkflowPublishState => {
	// When publication service is enabled, its status takes precedence
	if (publicationServiceEnabled.value) {
		if (publicationStatus.value === 'publishing') return 'publishing';
		if (publicationStatus.value === 'partial') return 'publication-partial';
		if (publicationStatus.value === 'failed') return 'publication-failed';
	}

	const hasBeenPublished = !!activeVersion.value;

	// Not published states
	if (!hasBeenPublished) {
		return isWorkflowPublishable.value ? 'not-published-eligible' : 'not-published-not-eligible';
	}

	// Published states
	if (!containsTrigger.value) {
		return 'published-invalid-trigger';
	}

	if (hasNodeIssues.value || hasRestrictedNodeTypes.value || hasEngineV2BlockingReasons.value) {
		return 'published-node-issues';
	}

	return hasUnpublishedChanges.value ? 'published-with-changes' : 'published-no-changes';
});

const collaborationReadOnly = computed(() => collaborationStore.shouldBeReadOnly);
const hasUpdatePermission = computed(() => props.workflowPermissions.update);
const hasPublishPermission = computed(() => props.workflowPermissions.publish);
const hasUnpublishPermission = computed(() => props.workflowPermissions.unpublish);

const isPersonalSpace = computed(() => projectStore.currentProject?.type === ProjectTypes.Personal);

/**
 * Submitting changes needs publish rights and write access. An archived workflow
 * keeps the status readable but rejects writes. It also clears the same
 * publishability bar as the Publish button, so the two cannot drift apart.
 */
const canActOnReview = computed(
	() =>
		!!hasPublishPermission.value &&
		!collaborationReadOnly.value &&
		!props.isArchived &&
		isWorkflowPublishable.value,
);

// Backend-computed involvement rule (admin, author, or assigned reviewer):
// publish permission alone no longer opens a review, and a link the detail
// endpoint would 404 must not render.
const canOpenReview = computed(() => latestReviewRequest.value?.viewerCanOpen ?? false);

/**
 * Cancel autosave if scheduled or wait for it to finish if in progress
 * Save immediately if autosave idle or cancelled
 */
const saveBeforePublish = async () => {
	let saved = false;
	if (saveStore.autoSaveState === AutoSaveState.InProgress && saveStore.pendingSave) {
		autoSaveForPublish.value = true;
		try {
			await saveStore.pendingSave;
			saved = true;
		} catch {
			// Autosave failed, will attempt manual save below
		} finally {
			autoSaveForPublish.value = false;
		}
	} else if (saveStore.autoSaveState === AutoSaveState.Scheduled) {
		cancelAutoSave();
	}

	if (!saved || uiStore.stateIsDirty || props.isNewWorkflow) {
		autoSaveForPublish.value = true;
		saved = await saveCurrentWorkflow({}, true);
		autoSaveForPublish.value = false;
	}

	return saved;
};

const ensureWorkflowSaved = async (): Promise<boolean> => {
	if (!uiStore.stateIsDirty && !props.isNewWorkflow) return true;
	return await saveBeforePublish();
};

const openPublishModal = () => {
	uiStore.openModalWithData({
		name: WORKFLOW_PUBLISH_MODAL_KEY,
		data: {},
	});
};

const flushSaveForReview = async (): Promise<string | undefined> => {
	if (!(await ensureWorkflowSaved())) return undefined;

	return workflowDocumentStore.value.versionId || undefined;
};

const showReviewToast = (titleKey: BaseTextKey, reviewRequestId: string) => {
	const reviewRoute = {
		name: WORKFLOW_REVIEW_REQUESTS_VIEW,
		params: { reviewId: reviewRequestId },
	};
	const reviewUrl = router.resolve(reviewRoute).href;

	toast.showToast({
		type: 'success',
		title: i18n.baseText(titleKey),
		message: `<a href="${reviewUrl}">${i18n.baseText('workflowReviews.editorBanner.openReview')}</a>`,
		onClick: (event: MouseEvent | undefined) => {
			if (!(event?.target instanceof HTMLAnchorElement)) return;
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // let the browser open a new tab

			event.preventDefault();
			void router.push(reviewRoute);
		},
	});
};

const onReviewSubmitted = (workflowReviewRequestId: string) => {
	submittedReviewRequestId.value = workflowReviewRequestId;
	showReviewToast('workflowReviews.submitted.title', workflowReviewRequestId);

	if (!submittedDialogDismissed.value) {
		showReviewSubmittedDialog.value = true;
	}
};

const onReviewUpdated = (workflowReviewRequestId: string) => {
	showReviewToast('workflowReviews.updateReview.toast', workflowReviewRequestId);
};

/** The submit dialog hit a 409: an open review exists, so offer updating it instead. */
const onReviewConflict = () => {
	showUpdateReviewDialog.value = true;
};

/**
 * Save before opening. The dialog prefills the version name from the current
 * `versionId`, but submitting flushes a dirty editor into a *new* version, so
 * opening dirty would name the new version after the old one.
 */
const onSubmitChangesFromBanner = async () => {
	if (!(await ensureWorkflowSaved())) return;
	if (reviewContainsSavedVersion.value) return;
	showUpdateReviewDialog.value = true;
};

const onOpenReviewFromBanner = async () => {
	const review = latestReviewRequest.value;
	if (!review) return;

	await router.push({
		name: WORKFLOW_REVIEW_REQUESTS_VIEW,
		params: { reviewId: review.id },
		// The inbox opens on its "Open" tab, so a closed review would land in a list
		// that cannot contain its card. Keyed off the review's own state rather than
		// an approved decision, so any way a review gets closed still lands right.
		query:
			review.state === 'closed' ? { [REVIEW_INBOX_QUERY_PARAM.state]: review.state } : undefined,
	});
};

const onPublishButtonClick = async () => {
	// Event-bus callers skip the disabled button, so show the reason as a toast.
	if (unusableCredentialReason.value) {
		toast.showMessage({ title: unusableCredentialReason.value, type: 'warning' });
		return;
	}

	if (hasEngineV2BlockingReasons.value) {
		toast.showMessage({ title: describeEngineV2Block(), type: 'warning' });
		return;
	}

	if (isCheckingReviewStatus.value) return;
	isCheckingReviewStatus.value = true;
	let workflowId = props.id;
	try {
		if (!(await ensureWorkflowSaved())) return;
		// Saving a new workflow changes the ID, so capture it after the save.
		workflowId = props.id;
		await refetchReviewStatus();
	} finally {
		isCheckingReviewStatus.value = false;
	}
	// The user may have opened another workflow while the requests ran.
	if (props.id !== workflowId) return;

	if (reviewsApply.value) {
		// Best effort: a status that is not fetched yet reads as "no open review".
		// The server rejects the publish in that case.
		if (reviewStatusStore.hasOpenReview(props.id)) {
			if (reviewContainsSavedVersion.value) return;
			showUpdateReviewDialog.value = true;
			return;
		}

		if (effectiveReviewRequired.value) {
			showSubmitForReviewDialog.value = true;
			return;
		}

		// TODO(LIGO-784): once the designed secondary affordance exists, revisit this gate
		if (!isApprovalRequired.value && !publishChoiceDismissed.value) {
			showPublishChoiceDialog.value = true;
			return;
		}
	}

	openPublishModal();
};

// Experiment cleanup (169_clarify_publishing)
/** `variant-b` names the publish action "Update" once the workflow is published. */
const publishActionKey = computed<BaseTextKey>(() =>
	clarifyPublishingStore.isVariantBEnabled && activeVersion.value
		? 'workflows.publish.clarifyPublishing.variantB.update'
		: 'workflows.publish',
);
// EOF Experiment cleanup

const publishButtonConfig = computed(() => {
	// Published workflows run as the publisher, so check credentials before permissions.
	if (unusableCredentialReason.value) {
		return {
			text: i18n.baseText(publishActionKey.value),
			enabled: false,
			loading: false,
			showIndicator: !!activeVersion.value,
			indicatorClass: activeVersion.value ? 'published' : '',
			tooltip: unusableCredentialReason.value,
			showVersionInfo: !!activeVersion.value,
		};
	}

	// Map workflow state to UI configuration
	const configs = {
		'not-published-not-eligible': {
			text: i18n.baseText('workflows.publish'),
			enabled: false,
			loading: false,
			showIndicator: false,
			indicatorClass: '',
			tooltip: publishBlockedReason.value,
			showVersionInfo: false,
		},
		'not-published-eligible': {
			text: i18n.baseText('workflows.publish'),
			enabled: true,
			loading: false,
			showIndicator: false,
			indicatorClass: '',
			tooltip: '',
			showVersionInfo: false,
		},
		'published-no-changes': {
			// Experiment cleanup (169_clarify_publishing)
			text: clarifyPublishingStore.isVariantBEnabled
				? i18n.baseText('workflows.publish.clarifyPublishing.variantB.update')
				: i18n.baseText('generic.published'),
			// EOF Experiment cleanup
			enabled: false,
			loading: false,
			showIndicator: true,
			indicatorClass: 'published',
			tooltip: '',
			showVersionInfo: true,
		},
		'published-with-changes': {
			text: i18n.baseText(publishActionKey.value),
			enabled: true,
			loading: false,
			showIndicator: true,
			indicatorClass: 'changes',
			tooltip: i18n.baseText('workflows.publishModal.changes'),
			showVersionInfo: false,
		},
		'published-node-issues': {
			text: i18n.baseText(publishActionKey.value),
			enabled: false,
			loading: false,
			showIndicator: true,
			indicatorClass: 'error',
			tooltip: publishBlockedReason.value,
			showVersionInfo: true,
		},
		'published-invalid-trigger': {
			text: i18n.baseText(publishActionKey.value),
			enabled: false,
			loading: false,
			showIndicator: true,
			indicatorClass: 'changes',
			tooltip: i18n.baseText('workflows.publishModal.noTriggerMessage'),
			showVersionInfo: true,
		},
		publishing: {
			text: i18n.baseText('workflows.publish.publishing'),
			enabled: false,
			loading: true,
			showIndicator: false,
			indicatorClass: '',
			tooltip: i18n.baseText('workflows.publish.publishing.tooltip'),
			showVersionInfo: false,
		},
		'publication-partial': {
			text: i18n.baseText('workflows.publish'),
			enabled: isWorkflowPublishable.value,
			loading: false,
			showIndicator: true,
			indicatorClass: 'partial',
			tooltip: i18n.baseText('workflows.publish.partial.tooltip'),
			showVersionInfo: false,
		},
		'publication-failed': {
			text: i18n.baseText('workflows.publish'),
			enabled: isWorkflowPublishable.value,
			loading: false,
			showIndicator: true,
			indicatorClass: 'error',
			tooltip: i18n.baseText('workflows.publish.failed.tooltip'),
			showVersionInfo: false,
		},
	};

	const stateConfig = props.isNewWorkflow
		? {
				text: i18n.baseText('workflows.publish'),
				enabled: isWorkflowPublishable.value,
				loading: false,
				showIndicator: false,
				indicatorClass: '',
				tooltip: publishBlockedReason.value,
				showVersionInfo: false,
			}
		: configs[workflowPublishState.value];

	if (!hasPublishPermission.value) {
		return {
			...stateConfig,
			enabled: false,
			tooltip: isPersonalSpace.value
				? i18n.baseText('workflows.publish.personalSpaceRestricted')
				: i18n.baseText('workflows.publish.permissionDenied'),
		};
	}

	return stateConfig;
});

const shouldHidePublishButton = computed(() => {
	if (props.isNewWorkflow) return false;
	return props.isArchived || (!hasUpdatePermission.value && !hasPublishPermission.value);
});

const shouldDisablePublishButton = computed(() => {
	return (
		props.isNewWorkflow ||
		collaborationReadOnly.value ||
		!publishButtonConfig.value.enabled ||
		!hasPublishPermission.value ||
		(reviewsApply.value && isReviewUpdateBlocked.value)
	);
});

const showSubmitForReview = computed(
	() => mustSubmitForReview.value && !shouldDisablePublishButton.value,
);

const publishButtonText = computed(() => {
	if (showSubmitForReview.value) return i18n.baseText('workflows.submitForReview');

	// Experiment cleanup (169_clarify_publishing)
	// `variant-b`: a published workflow that cannot be updated shows its state ("On").
	if (
		clarifyPublishingStore.isVariantBEnabled &&
		shouldDisablePublishButton.value &&
		publishButtonConfig.value.text ===
			i18n.baseText('workflows.publish.clarifyPublishing.variantB.update')
	) {
		return i18n.baseText('workflows.publish.clarifyPublishing.variantB.published');
	}
	// EOF Experiment cleanup

	return publishButtonConfig.value.text;
});

// Experiment cleanup (169_clarify_publishing)
/** Sticky notes are nodes in the document, but they do nothing: a workflow needs two real nodes. */
const hasEnoughNodesForPublishNudge = computed(
	() =>
		workflowDocumentStore.value.allNodes.filter((node) => node.type !== STICKY_NODE_TYPE).length >=
		2,
);

/**
 * The workflow can be published for the first time right now. It reuses the state that
 * enables the Publish button, so the experiment and the button cannot disagree.
 */
const canPublishNow = computed(
	() =>
		hasEnoughNodesForPublishNudge.value &&
		workflowPublishState.value === 'not-published-eligible' &&
		!activeVersion.value &&
		!shouldHidePublishButton.value &&
		!shouldDisablePublishButton.value &&
		!showSubmitForReview.value,
);

// Styling of the Publish button and the message, variant A only.
const showPublishNudge = computed(() =>
	clarifyPublishingStore.isNudgeActive(props.id, canPublishNow.value),
);

// EOF Experiment cleanup

/**
 * A workflow that is ready to publish has nothing to explain, so the tooltip
 * stays off. A credential this user cannot use is the exception: the button is
 * disabled in that state too, and the reason is the only way to learn why.
 */
const isPublishTooltipDisabled = computed(() => {
	if (unusableCredentialReason.value) return false;

	return (
		(workflowPublishState.value === 'not-published-eligible' &&
			props.workflowPermissions.publish) ||
		(!publishButtonConfig.value.tooltip &&
			!(publishButtonConfig.value.showVersionInfo && activeVersion.value))
	);
});

const activeVersion = computed(() => workflowDocumentStore.value.activeVersion ?? null);

/**
 * The approved-but-unpublished banner is derived from publish history, so any
 * publish or unpublish — from this canvas, another surface, or a push — has to
 * re-resolve it. Watching the active version keeps publication code free of
 * review concerns. The header only renders once the workflow is hydrated, so
 * this never duplicates the sync's on-mount fetch.
 */
watch(
	() => ({ workflowId: props.id, activeVersionId: activeVersion.value?.versionId ?? null }),
	(current, previous) => {
		// Workflow navigation already refetches through the status sync itself.
		if (current.workflowId !== previous.workflowId) return;
		if (current.activeVersionId === previous.activeVersionId) return;

		void refetchReviewStatus();
	},
);

const activeVersionName = computed(() => {
	if (!activeVersion.value) {
		return '';
	}
	return activeVersion.value.name ?? generateVersionLabelFromId(activeVersion.value.versionId);
});

const latestPublishDate = computed(() => {
	const latestPublish = getLastPublishedVersion(activeVersion.value?.workflowPublishHistory ?? []);
	return latestPublish?.createdAt;
});

const enum VERSION_ACTIONS {
	PUBLISH = 'publish',
	NAME_VERSION = 'name-version',
	PUBLISH_TIMELINE = 'publish-timeline',
	UNPUBLISH = 'unpublish',
}

/** Why Publish is disabled in the version menu, or '' when it is available. */
const publishDisabledReason = computed(() => {
	if (!shouldDisablePublishButton.value) return '';
	if (collaborationReadOnly.value) {
		return collaborationStore.isCurrentUserWriter
			? i18n.baseText('workflows.publish.readOnlyAnotherTab')
			: i18n.baseText('workflows.publish.readOnly');
	}
	if (unusableCredentialReason.value) return unusableCredentialReason.value;
	if (!hasPublishPermission.value) {
		return isPersonalSpace.value
			? i18n.baseText('workflows.publish.personalSpaceRestricted')
			: i18n.baseText('workflows.publish.permissionDenied');
	}
	if (reviewsApply.value && isReviewUpdateBlocked.value) {
		return openReviewRequest.value?.decision === 'changes_requested'
			? i18n.baseText('workflows.publish.changesRequested')
			: i18n.baseText('workflows.publish.waitingForReview');
	}
	if (workflowPublishState.value === 'publishing') return publishButtonConfig.value.tooltip;
	if (publishBlockedReason.value) return publishBlockedReason.value;
	if (props.isNewWorkflow) return i18n.baseText('workflows.publish.unsaved');
	if (workflowPublishState.value === 'published-no-changes') {
		return i18n.baseText('workflows.publishModal.noChanges');
	}

	return publishButtonConfig.value.tooltip;
});

/** Why Unpublish is disabled, or '' when it is not. Also the tooltip of the menu item. */
const unpublishDisabledReason = computed(() => {
	if (!activeVersion.value) return i18n.baseText('workflows.unpublish.notPublished');
	if (collaborationReadOnly.value) {
		return collaborationStore.isCurrentUserWriter
			? i18n.baseText('workflows.unpublish.readOnlyAnotherTab')
			: i18n.baseText('workflows.unpublish.readOnly');
	}
	if (!hasUnpublishPermission.value) return i18n.baseText('workflows.unpublish.permissionDenied');

	return '';
});

const versionMenuActions = computed<Array<ActionDropdownItem<VERSION_ACTIONS>>>(() => {
	const actions: Array<ActionDropdownItem<VERSION_ACTIONS>> = [
		{
			id: VERSION_ACTIONS.PUBLISH,
			label: showSubmitForReview.value
				? i18n.baseText('workflows.submitForReview')
				: i18n.baseText(publishActionKey.value),
			shortcut: { shiftKey: true, keys: ['P'] },
			disabled: shouldDisablePublishButton.value,
			tooltip: publishDisabledReason.value || undefined,
		},
	];

	if (isNamedVersionsEnabled.value) {
		actions.push({
			id: VERSION_ACTIONS.NAME_VERSION,
			label: i18n.baseText('generic.nameVersion'),
			shortcut: { metaKey: true, keys: ['S'] },
			disabled: !hasUpdatePermission.value || !workflowDocumentStore.value.versionId,
		});
	}

	actions.push({
		id: VERSION_ACTIONS.PUBLISH_TIMELINE,
		label: i18n.baseText('workflowHistory.action.viewTimeline'),
		disabled: props.isNewWorkflow,
	});

	actions.push({
		id: VERSION_ACTIONS.UNPUBLISH,
		label: i18n.baseText('workflows.unpublish'),
		disabled: unpublishDisabledReason.value !== '',
		tooltip: unpublishDisabledReason.value || undefined,
		divided: true,
		shortcut: { metaKey: true, keys: ['U'] },
	});

	return actions;
});

const shouldDisableActionDropdown = computed(() => {
	if (activeVersion.value) {
		return false;
	}

	return versionMenuActions.value.every((action) => action.disabled);
});

const onNameVersion = async () => {
	if (!(await ensureWorkflowSaved())) return;

	const currentVersionId = workflowDocumentStore.value.versionId ?? '';
	const currentVersionData = workflowDocumentStore.value.versionData;

	const nameVersionEventBus = createEventBus<WorkflowVersionFormModalEventBusEvents>();
	const modalData = ref({
		versionId: currentVersionId,
		versionName: currentVersionData?.name ?? undefined,
		description: currentVersionData?.description ?? undefined,
		modalTitle: i18n.baseText('workflowHistory.nameVersionModal.title'),
		submitButtonLabel: i18n.baseText('workflowHistory.nameVersionModal.confirmButton'),
		submitting: false,
		eventBus: nameVersionEventBus,
	});

	nameVersionEventBus.once(
		'submit',
		async (submitData: { versionId: string; name: string; description: string }) => {
			modalData.value.submitting = true;

			try {
				await workflowHistoryStore.updateWorkflowHistoryVersion(props.id, currentVersionId, {
					name: submitData.name,
					description: submitData.description,
				});

				workflowDocumentStore.value.setVersionData({
					versionId: currentVersionId,
					name: submitData.name,
					description: submitData.description,
				});

				toast.showMessage({
					title: i18n.baseText('workflowHistory.action.nameVersion.success.title'),
					type: 'success',
				});

				uiStore.closeModal(WORKFLOW_HISTORY_NAME_VERSION_MODAL_KEY);
			} catch (error) {
				toast.showError(error, i18n.baseText('workflowHistory.action.nameVersion.error.title'));
			} finally {
				modalData.value.submitting = false;
			}
		},
	);

	uiStore.openModalWithData({
		name: WORKFLOW_HISTORY_NAME_VERSION_MODAL_KEY,
		data: modalData.value,
	});
};

const onUnpublish = () => {
	if (!activeVersion.value) {
		toast.showMessage({
			title: i18n.baseText('workflowHistory.action.unpublish.notAvailable'),
			type: 'warning',
		});
		return;
	}

	const unpublishEventBus = createEventBus();
	unpublishEventBus.once('unpublish', async () => {
		const success = await workflowActivate.unpublishWorkflowFromHistory(props.id);
		uiStore.closeModal(WORKFLOW_HISTORY_VERSION_UNPUBLISH);
		if (success) {
			toast.showMessage({
				title: i18n.baseText('workflowHistory.action.unpublish.success.title'),
				type: 'success',
			});
		}
	});

	uiStore.openModalWithData({
		name: WORKFLOW_HISTORY_VERSION_UNPUBLISH,
		data: {
			workflowId: props.id,
			workflowName: workflowDocumentStore.value.name,
			eventBus: unpublishEventBus,
		},
	});
};

const onDropdownMenuSelect = async (action: VERSION_ACTIONS) => {
	switch (action) {
		case VERSION_ACTIONS.PUBLISH:
			await onPublishButtonClick();
			break;
		case VERSION_ACTIONS.NAME_VERSION:
			await onNameVersion();
			break;
		case VERSION_ACTIONS.PUBLISH_TIMELINE:
			await router.push({
				name: VIEWS.WORKFLOW_HISTORY,
				params: { workflowId: props.id },
				query: { tab: WORKFLOW_HISTORY_PUBLISH_TIMELINE_TAB },
			});
			break;
		case VERSION_ACTIONS.UNPUBLISH:
			onUnpublish();
			break;
		default:
			break;
	}
};

useKeybindings({
	shift_p: {
		disabled: () => shouldDisablePublishButton.value,
		run: async () => {
			await onPublishButtonClick();
		},
	},
	'ctrl+s': {
		disabled: () =>
			!isNamedVersionsEnabled.value ||
			!hasUpdatePermission.value ||
			!workflowDocumentStore.value.versionId,
		run: async () => {
			await onNameVersion();
		},
	},
	'ctrl+u': {
		disabled: () =>
			!activeVersion.value || !hasUnpublishPermission.value || collaborationReadOnly.value,
		run: onUnpublish,
	},
});

// Experiment cleanup (169_clarify_publishing)
// The success toast uses the same state to decide whether it gets a "Publish workflow" button.
watch(
	[() => props.id, canPublishNow],
	([id, canPublish], previous) => {
		const [previousId] = previous ?? [];
		if (previousId !== undefined && previousId !== id) {
			clarifyPublishingStore.setWorkflowPublishable(previousId, false);
		}
		clarifyPublishingStore.setWorkflowPublishable(id, canPublish);
	},
	{ immediate: true },
);
onBeforeUnmount(() => clarifyPublishingStore.setWorkflowPublishable(props.id, false));

// The experience is for the first publish only. A published version proves a past publish. For
// an unpublished workflow, the publish history tells it. The prefetch has the answer ready
// before the first run. Control needs the answer too, to report its exposure.
watch(
	[
		() => props.id,
		() => props.isNewWorkflow,
		() => !!activeVersion.value,
		() => clarifyPublishingStore.needsFirstPublishState,
	],
	([id, isNew, isPublished, needsState]) => {
		if (!needsState || isNew || !id) return;

		if (isPublished) clarifyPublishingStore.markPublished(id);
		else void clarifyPublishingStore.loadPublishHistory(id);
	},
	{ immediate: true },
);
// EOF Experiment cleanup

onMounted(() => {
	nodeViewEventBus.on('publishWorkflow', onPublishButtonClick);
	nodeViewEventBus.on('unpublishWorkflow', onUnpublish);
});

onBeforeUnmount(() => {
	nodeViewEventBus.off('publishWorkflow', onPublishButtonClick);
	nodeViewEventBus.off('unpublishWorkflow', onUnpublish);
});
</script>

<template>
	<div :class="$style.container">
		<CollaborationPane v-if="!isNewWorkflow" />
		<N8nButton
			v-if="showSaveButton && !isArchived && workflowPermissions.update"
			:loading="isSaving"
			:disabled="!uiStore.stateIsDirty || collaborationReadOnly"
			data-test-id="workflow-save-button"
			@click="onSaveButtonClick"
		>
			{{
				uiStore.stateIsDirty ? i18n.baseText('saveButton.save') : i18n.baseText('saveButton.saved')
			}}
		</N8nButton>
		<div v-if="showWorkflowReviewControls" :class="$style.reviewStatusBannerSlot">
			<WorkflowReviewStatusBanner
				:review="latestReviewRequest"
				:saved-version-id="savedVersionId"
				:can-submit-changes="canActOnReview"
				:submit-blocked-reason="publishBlockedReason"
				:can-open-review="canOpenReview"
				@open-review="onOpenReviewFromBanner"
				@submit-changes="onSubmitChangesFromBanner"
			/>
		</div>
		<LowBalanceHeaderNotice v-if="!isNewWorkflow" :workflow-id="props.id" />
		<div v-if="!shouldHidePublishButton" :class="$style.publishButtonWrapper">
			<!--
				Experiment cleanup (169_clarify_publishing): the nudge below, `buttonGroupNudge`, `nudgeTransition`,
				`data-publish-nudge` and the `showPublishNudge` ? 'brand' : 'ghost' variants of both buttons.
			-->
			<Transition
				:enter-from-class="$style.publishNudgeHidden"
				:leave-to-class="$style.publishNudgeHidden"
				:enter-active-class="$style.publishNudgeActive"
				:leave-active-class="$style.publishNudgeActive"
			>
				<div
					v-if="showPublishNudge"
					:class="$style.publishNudge"
					data-test-id="workflow-publish-nudge"
				>
					<N8nIcon icon="info" size="small" aria-hidden="true" />
					<N8nText step="sm" color="text-base">
						{{ i18n.baseText('workflows.publish.clarifyPublishing.message') }}
					</N8nText>
				</div>
			</Transition>
			<!-- EOF Experiment cleanup -->
			<div
				:class="[
					$style.buttonGroup,
					clarifyPublishingStore.isVariantAEnabled && $style.nudgeTransition,
					showPublishNudge && $style.buttonGroupNudge,
				]"
				:data-publish-nudge="showPublishNudge || undefined"
			>
				<N8nTooltip as-child :disabled="isPublishTooltipDisabled" :show-after="300" :offset="15">
					<template #content>
						<div>
							<template v-if="publishButtonConfig.tooltip">
								<span :class="$style.tooltipReason">{{ publishButtonConfig.tooltip }}</span>
								<template v-if="showEngineV2FindingsLink">
									{{ ' ' }}
									<!-- A button, not a link: it opens a dialog, and it keeps the tooltip's text color. -->
									<button
										type="button"
										:class="$style.tooltipAction"
										data-test-id="engine-v2-publish-blocked-link"
										data-attr="engine-v2-publish-blocked-link"
										@click="openEngineV2Findings(props.id)"
									>
										{{ i18n.baseText('engineV2Compatibility.publishBlocked.link') }}
									</button>
								</template>
								<br />
							</template>
							<template v-if="activeVersion && publishButtonConfig.showVersionInfo">
								<span data-test-id="workflow-active-version-info">{{ activeVersionName }}</span
								><br />{{ i18n.baseText('workflowHistory.item.active') }}
								<TimeAgo v-if="latestPublishDate" :date="latestPublishDate" />
							</template>
							<template v-if="publicationFailures.length > 0">
								<br />
								{{ i18n.baseText('workflows.publish.failures.label') }}<br />
								<span v-for="failure in publicationFailures" :key="failure.nodeId">
									{{ failure.nodeName }}<br />
								</span>
							</template>
						</div>
					</template>
					<N8nButton
						:class="[
							$style.groupButtonLeft,
							clarifyPublishingStore.isVariantAEnabled && $style.nudgeTransition,
						]"
						:loading="autoSaveForPublish || isCheckingReviewStatus"
						:disabled="!publishButtonConfig.enabled || shouldDisablePublishButton"
						:focusable-when-disabled="!!publishButtonConfig.tooltip && !publishButtonConfig.loading"
						:variant="showPublishNudge ? 'brand' : 'ghost'"
						data-test-id="workflow-open-publish-modal-button"
						@click="onPublishButtonClick"
					>
						<div :class="[$style.flex]">
							<span
								v-if="publishButtonConfig.showIndicator"
								data-test-id="workflow-active-version-indicator"
								:class="{
									[$style.indicatorDot]: true,
									[$style.indicatorPublished]: publishButtonConfig.indicatorClass === 'published',
									[$style.indicatorChanges]: publishButtonConfig.indicatorClass === 'changes',
									[$style.indicatorIssues]: publishButtonConfig.indicatorClass === 'error',
									[$style.indicatorPartial]: publishButtonConfig.indicatorClass === 'partial',
								}"
							/>
							<N8nSpinner
								v-if="publishButtonConfig.loading"
								:class="$style.publishingSpinner"
								size="xsmall"
								data-test-id="publishing-spinner"
							/>
							<span
								:class="[
									workflowPublishState === 'published-no-changes' && $style.indicatorPublishedText,
								]"
							>
								{{ publishButtonText }}
							</span>
						</div>
					</N8nButton>
				</N8nTooltip>
				<N8nActionDropdown
					:items="versionMenuActions"
					:width="showWorkflowReviewControls ? '230px' : undefined"
					placement="bottom-end"
					data-test-id="version-menu"
					@select="onDropdownMenuSelect"
				>
					<template #activator>
						<N8nIconButton
							:class="[
								$style.groupButtonRight,
								clarifyPublishingStore.isVariantAEnabled && $style.nudgeTransition,
							]"
							:variant="showPublishNudge ? 'brand' : 'ghost'"
							icon="chevron-down"
							:disabled="shouldDisableActionDropdown"
							:aria-label="i18n.baseText('node.moreActions')"
							data-test-id="version-menu-button"
						/>
					</template>
					<template v-if="showWorkflowReviewControls" #footer>
						<WorkflowReviewRequiredToggle :workflow-id="props.id" :locked-by="approvalRequiredBy" />
					</template>
				</N8nActionDropdown>
			</div>
		</div>
		<template v-if="isWorkflowReviewsEnabled">
			<WorkflowPublishChoiceDialog
				v-model:open="showPublishChoiceDialog"
				@publish="openPublishModal"
				@submit-for-review="showSubmitForReviewDialog = true"
			/>
			<WorkflowSubmitForReviewDialog
				v-model:open="showSubmitForReviewDialog"
				:workflow-id="props.id"
				:flush-save="flushSaveForReview"
				@submitted="onReviewSubmitted"
				@conflict="onReviewConflict"
			/>
			<WorkflowReviewSubmittedDialog
				v-if="submittedReviewRequestId"
				v-model:open="showReviewSubmittedDialog"
				:workflow-review-request-id="submittedReviewRequestId"
			/>
			<WorkflowUpdateReviewDialog
				v-model:open="showUpdateReviewDialog"
				:workflow-id="props.id"
				:flush-save="flushSaveForReview"
				:can-submit="!isReviewUpdateBlocked"
				@updated="onReviewUpdated"
			/>
		</template>
	</div>
</template>

<style lang="scss" module>
.container {
	display: contents;
}

/* A restricted node list puts one scope on each line. */
.tooltipReason {
	white-space: pre-line;
}

// Text on the dark tooltip: the inherited color keeps the contrast of the reason text.
.tooltipAction {
	padding: 0;
	border: none;
	background: none;
	color: inherit;
	font: inherit;
	font-weight: var(--font-weight--bold);
	text-decoration: underline;
	cursor: pointer;

	// The shared focus color is dark, so it would not show on the dark tooltip.
	&:focus-visible {
		outline: var(--focus--border-width) solid currentColor;
		outline-offset: var(--spacing--5xs);
	}
}

.activeVersionIndicator {
	display: inline-flex;
	align-items: center;

	.icon:focus {
		outline: none;
	}
}

/**
 * Leftmost item of the header actions row. This component's container is
 * `display: contents`, so this wrapper is a flex item of that row — but the
 * production checklist is a sibling rendered before this component, so the
 * position has to come from `order` rather than DOM placement.
 */
.reviewStatusBannerSlot {
	display: inline-flex;
	align-items: center;
	order: -1;
}

.publishButtonWrapper {
	position: relative;
	display: inline-flex;
}

.buttonGroup {
	display: inline-flex;
	border: var(--border);
	border-radius: var(--radius--full);
}

// Experiment cleanup (169_clarify_publishing)
// One timing for the message and the button styling, so they appear together.
$publish-nudge-transition: var(--duration--base) var(--easing--ease-out);

.publishNudge {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
	margin-inline-end: var(--spacing--xs);
	color: var(--text-color--subtle);
	white-space: nowrap;
}

.publishNudgeActive {
	transition: opacity $publish-nudge-transition;
}

.publishNudgeHidden {
	opacity: 0;
}

// Set for every enrolled user, so the styling fades both in and out.
.nudgeTransition {
	transition:
		background-color $publish-nudge-transition,
		border-color $publish-nudge-transition,
		box-shadow $publish-nudge-transition,
		color $publish-nudge-transition;
}

// The `brand` button variant, as on the "Create workflow" button of the Overview page.
// The ring uses the same colour, so it matches the button.
.buttonGroupNudge {
	--publish-nudge--color: var(--background--brand);

	box-shadow: 0 0 0 var(--spacing--4xs)
		color-mix(in srgb, var(--publish-nudge--color) 30%, transparent);

	.groupButtonRight {
		// The `brand` variant has dark text, so the divider is dark too.
		border-left-color: color-mix(in srgb, var(--color--neutral-black) 40%, transparent);
	}
}
// EOF Experiment cleanup

.groupButtonLeft,
.groupButtonLeft:disabled,
.groupButtonLeft:hover:disabled {
	border-top-right-radius: 0;
	border-bottom-right-radius: 0;
	border-right-color: transparent;
}

.groupButtonLeft:hover {
	border-right-color: inherit;
}

.groupButtonRight {
	border-top-left-radius: 0;
	border-bottom-left-radius: 0;
	border-left: var(--border);
}

.buttonGroup:has(.groupButtonLeft:not([aria-disabled='true']):hover) .groupButtonRight {
	border-left-color: transparent;
}

.indicatorDot {
	height: var(--spacing--2xs);
	width: var(--spacing--2xs);
	border-radius: 50%;
	display: inline-block;
	margin-right: var(--spacing--2xs);
}

.publishingSpinner {
	margin-right: var(--spacing--2xs);
}

.indicatorPublished {
	background-color: var(--color--mint-600);
}

.indicatorPublishedText {
	color: var(--color--text--tint-1);
}

.indicatorChanges {
	background-color: var(--color--yellow-500);
}

.indicatorIssues {
	background-color: var(--color--red-600);
}

.indicatorPartial {
	background-color: var(--color--warning);
}

.flex {
	display: flex;
	align-items: center;
}
</style>
