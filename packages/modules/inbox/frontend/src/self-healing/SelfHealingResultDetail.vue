<script setup lang="ts">
import type {
	InboxState,
	SelfHealingOriginalAction,
	SelfHealingResultActionResponse,
	SelfHealingResultDetail,
} from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nCallout, N8nEmptyState } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	capabilities,
	capabilityRegistry,
	type SelfHealingChatStartOutcome,
} from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { storeToRefs } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import type { InboxItemChange } from '../inbox.constants';
import SelfHealingResultContent from './SelfHealingResultContent.vue';
import { useSelfHealingResultStore } from './selfHealingResult.store';
import {
	fetchSelfHealingResult,
	reviewSelfHealingResult,
	type SelfHealingPublishAccess,
	type SelfHealingResultAction,
	type SelfHealingReviewAction,
	type SelfHealingSelection,
} from './selfHealingResults.api';

type ChatRetry = {
	target: SelfHealingSelection;
	projectId: string;
	result: SelfHealingResultDetail;
	reason: Exclude<SelfHealingChatStartOutcome, 'started'> | 'unconfirmed';
};

const props = defineProps<{
	selection: SelfHealingSelection;
	tab: 'activity' | 'changes';
	onItemChange: (change: InboxItemChange) => void;
	isSelected: (id: string) => boolean;
	listState?: InboxState;
}>();
const emit = defineEmits<{ 'update:tab': [tab: 'activity' | 'changes'] }>();

const store = useSelfHealingResultStore();
const { detail, workflows, workflowIds, loading, error, workflowError, pendingAction } =
	storeToRefs(store);
const rootStore = useRootStore();
const router = useRouter();
const i18n = useI18n();
const { showError, showMessage } = useToast();
const telemetry = useTelemetry();
const chat = capabilityRegistry.tryUse(capabilities.createSelfHealingChatHandoff)?.();
const canChat = computed(() => chat?.canStart(props.selection.projectId) ?? false);
const chatRetry = ref<ChatRetry | null>(null);
let reconcileOnRetry: ((current: SelfHealingResultDetail) => Promise<boolean>) | null = null;
let viewTracked = false;

/** Telemetry names for the buttons. */
const ORIGINAL_ACTIONS = {
	'approve-and-publish': 'publish',
	chat: 'continue',
	editor: 'open_editor',
	dismiss: 'dismiss',
} as const satisfies Record<SelfHealingResultAction, SelfHealingOriginalAction>;

function resultTelemetry(result: SelfHealingResultDetail) {
	return {
		result_id: result.resultId,
		workflow_id: result.workflowId,
		project_id: result.projectId,
		result_kind: result.outcome,
	};
}

const workflowNames = computed(() => {
	const listed = detail.value?.workflows ?? [];
	const ids = new Set([...workflowIds.value, ...listed.map(({ workflowId }) => workflowId)]);
	return new Map(
		[...ids].map((id) => [
			id,
			workflows.value.get(id)?.name ??
				listed.find(({ workflowId }) => workflowId === id)?.name ??
				detail.value?.suggestions.find(({ workflowId }) => workflowId === id)?.payload.original
					.name ??
				id,
		]),
	);
});
const projectName = computed(() => {
	const project = detail.value && workflows.value.get(detail.value.workflowId)?.homeProject;
	if (!project) return undefined;
	return project.type === 'personal'
		? i18n.baseText('projects.menu.personal')
		: (project.name ?? undefined);
});
// Approval publishes every workflow of the fix.
const publishAccess = computed<SelfHealingPublishAccess>(() => {
	const metadata = (detail.value?.suggestions ?? []).map(({ workflowId }) =>
		workflows.value.get(workflowId),
	);
	if (metadata.some((workflow) => workflow && !workflow.scopes.includes('workflow:publish'))) {
		return 'denied';
	}
	return metadata.every(Boolean) ? 'allowed' : 'unknown';
});
const errorKind = computed(() => {
	if (error.value instanceof ResponseError) {
		if (error.value.httpStatusCode === 404) return 'notFound';
		if (error.value.httpStatusCode === 403) return 'forbidden';
	}
	return 'loadError';
});

watch(
	[() => props.selection.id, () => props.selection.projectId, () => props.selection.workflowId],
	() => {
		reconcileOnRetry = null;
		chatRetry.value = null;
		viewTracked = false;
		void store.select(props.selection);
	},
	{ immediate: true },
);

// Another reviewer closed the result after this detail loaded.
watch(
	() => props.listState,
	(state) => {
		if (state === 'closed' && detail.value?.reviewState === 'open') void store.retryDetail();
	},
);

// Track one view each time the user opens a result. An action or a refresh is not a new view.
watch(
	detail,
	(shown) => {
		if (!shown || viewTracked || shown.resultId !== props.selection.id) return;
		viewTracked = true;
		// Could not fix results close on creation and are not part of the engagement metrics.
		if (shown.outcome === 'could_not_fix') return;

		telemetry.track(TELEMETRY_EVENT.SELF_HEALING.USER_VIEWED_SELF_HEALING_RESULT, {
			...resultTelemetry(shown),
			current_state: shown.reviewState,
		});
	},
	{ flush: 'post' },
);

/** A client error status means the server rejected the action, so nothing was saved. */
function isRejected(cause: unknown) {
	return (
		cause instanceof ResponseError &&
		cause.httpStatusCode !== undefined &&
		cause.httpStatusCode < 500
	);
}

function notifyResultClosed(
	before: SelfHealingResultDetail,
	after: SelfHealingResultDetail,
	onItemChange: (change: InboxItemChange) => void,
	advance = false,
) {
	if (before.reviewState === 'open' && after.reviewState !== 'open') {
		onItemChange({
			type: 'self_healing_result',
			id: after.resultId,
			state: 'closed',
			updatedAt: after.updatedAt,
			advance,
		});
	}
}

function showPublished(result: SelfHealingResultActionResponse) {
	const { href } = router.resolve({
		name: VIEWS.WORKFLOW,
		params: { workflowId: result.workflowId },
	});
	showMessage({
		type: 'success',
		title: i18n.baseText('inbox.selfHealing.action.published.title', {
			adjustToNumber: result.suggestions.length,
			interpolate: { count: String(result.suggestions.length) },
		}),
		message: i18n.baseText('inbox.selfHealing.action.published.message', {
			interpolate: { url: href },
		}),
	});
}

async function openEditor(workflowId: string) {
	try {
		const failure = await router.push({ name: VIEWS.WORKFLOW, params: { workflowId } });
		if (failure) throw failure;
	} catch (cause) {
		showError(cause, i18n.baseText('inbox.selfHealing.action.openEditorError'));
	}
}

async function startChat(request: Omit<ChatRetry, 'reason'>) {
	let outcome: SelfHealingChatStartOutcome;
	try {
		outcome = (await chat?.start(request.projectId, request.result)) ?? 'unavailable';
	} catch (cause) {
		outcome = 'failed';
		if (store.isSelected(request.target)) {
			showError(cause, i18n.baseText('inbox.selfHealing.action.chatError'));
		}
	}

	if (!store.isSelected(request.target)) return;
	chatRetry.value = outcome === 'started' ? null : { ...request, reason: outcome };
}

async function retryChat() {
	const retry = chatRetry.value;
	if (!retry || !canChat.value || !store.isSelected(retry.target)) return;
	if (!store.beginAction(retry.target, 'chat')) return;

	try {
		await startChat(retry);
	} finally {
		store.endAction(retry.target);
	}
}

async function retryDetail() {
	if (pendingAction.value) return;

	const reconcile = reconcileOnRetry;
	await store.retryDetail(async (result) => {
		if (!reconcile || reconcileOnRetry !== reconcile) return;

		reconcileOnRetry = null;
		await reconcile(result);
	});
}

async function onAction(action: SelfHealingResultAction) {
	const before = detail.value;
	if (before?.reviewState !== 'open' || pendingAction.value || !store.isSelected(props.selection))
		return;

	if (
		action === 'approve-and-publish' &&
		(publishAccess.value !== 'allowed' || before.outcome !== 'fix_ready')
	)
		return;
	if (action === 'chat' && !canChat.value) return;

	const target = { ...props.selection };
	if (!store.beginAction(target, action)) return;

	// Track the click before the request. The request can fail or lose its response.
	telemetry.track(TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ACTION, {
		...resultTelemetry(before),
		original_action: ORIGINAL_ACTIONS[action],
	});

	const isSelected = props.isSelected;
	const onItemChange = props.onItemChange;
	const isContinuation = action === 'chat' || action === 'editor';

	let reviewAction: SelfHealingReviewAction;
	if (isContinuation) {
		reviewAction = before.suggestions.length > 0 ? 'apply' : 'dismiss';
	} else {
		reviewAction = action;
	}
	const closedState = reviewAction === 'dismiss' ? 'dismissed' : 'applied';
	/**
	 * Without a response, the saved state does not show which request closed the result.
	 * So the chat waits for an explicit start, and publication stays unconfirmed.
	 */
	async function continueAfterClose(
		result: SelfHealingResultActionResponse,
		responseLost: boolean,
	) {
		// An outdated or concurrently discarded suggestion leaves nothing to continue with.
		const closed = result.reviewState === closedState;
		if (!isSelected(target.id) || !closed) return { continued: false, advance: false };

		// A confirmed publish or dismissal stays in the Inbox and moves on to the next item.
		let advance = false;
		if (action === 'dismiss') {
			advance = !responseLost;
		} else if (action === 'chat') {
			const request = { target, projectId: target.projectId, result };
			if (responseLost) chatRetry.value = { ...request, reason: 'unconfirmed' };
			else await startChat(request);
		} else if (
			!responseLost &&
			action === 'approve-and-publish' &&
			result.publishError === undefined
		) {
			showPublished(result);
			advance = true;
		} else {
			if (responseLost && action === 'approve-and-publish') {
				showMessage({
					type: 'warning',
					duration: 0,
					title: i18n.baseText('inbox.selfHealing.action.publishUnconfirmed.title'),
					message: i18n.baseText('inbox.selfHealing.action.publishUnconfirmed.message'),
				});
			} else if (result.publishError !== undefined) {
				showMessage({
					type: 'warning',
					duration: 0,
					title: i18n.baseText(
						result.suggestions.length > 1
							? 'inbox.selfHealing.action.publishErrorMultiple'
							: 'inbox.selfHealing.action.publishError',
					),
					message: result.publishError,
				});
				if (result.restorationError) {
					showMessage({
						type: 'error',
						duration: 0,
						title: i18n.baseText('inbox.selfHealing.action.restorationError', {
							interpolate: {
								workflow:
									workflowNames.value.get(result.restorationError.workflowId) ??
									result.restorationError.workflowId,
							},
						}),
						message: result.restorationError.error,
					});
				}
			}

			await openEditor(result.workflowId);
		}
		return { continued: true, advance };
	}

	try {
		const result = await reviewSelfHealingResult(
			rootStore.restApiContext,
			target,
			reviewAction,
			ORIGINAL_ACTIONS[action],
		);

		const { advance } = await continueAfterClose(result, false);
		store.acceptResult(result);
		notifyResultClosed(before, result, onItemChange, advance);
	} catch (cause) {
		// Refresh saved state before the user retries a request with a lost response.
		const reconcile = async (current: SelfHealingResultDetail) => {
			const continued = !isRejected(cause) && (await continueAfterClose(current, true)).continued;
			notifyResultClosed(before, current, onItemChange);
			return continued;
		};

		try {
			const current = await fetchSelfHealingResult(rootStore.restApiContext, target);

			const continued = await reconcile(current);
			store.acceptResult(current);
			if (isSelected(target.id)) void store.refreshWorkflows();
			if (continued) return;
		} catch (readError) {
			store.setError(target, readError);
			if (isSelected(target.id)) reconcileOnRetry = reconcile;
		}

		if (isSelected(target.id)) showError(cause, i18n.baseText('inbox.selfHealing.action.error'));
	} finally {
		store.endAction(target);
	}
}
</script>

<template>
	<section
		:class="$style.detail"
		data-test-id="inbox-self-healing-detail"
		:data-result-id="selection.id"
	>
		<template v-if="loading || error || !detail">
			<div :class="$style.columnTitle" />
			<N8nLoading v-if="loading" :loading="true" :rows="3" />
			<div v-else-if="error" :class="$style.error" data-test-id="self-healing-detail-error">
				<N8nEmptyState
					:heading="i18n.baseText(`inbox.selfHealing.detail.${errorKind}.title`)"
					:description="i18n.baseText(`inbox.selfHealing.detail.${errorKind}.body`)"
				/>
				<N8nButton :loading="pendingAction !== null" @click="retryDetail()">{{
					i18n.baseText('generic.retry')
				}}</N8nButton>
			</div>
		</template>
		<template v-else>
			<SelfHealingResultContent
				:detail="detail"
				:workflow-names="workflowNames"
				:project-name="projectName"
				:tab="tab"
				:pending-action="pendingAction"
				:publish-access="publishAccess"
				:can-chat="canChat"
				@update:tab="emit('update:tab', $event)"
				@action="onAction"
			>
				<template v-if="workflowError || chatRetry" #notice>
					<N8nCallout v-if="workflowError" theme="warning">
						{{ i18n.baseText('inbox.selfHealing.detail.metadataError') }}
						<template #trailingContent>
							<N8nButton variant="ghost" @click="store.refreshWorkflows()">{{
								i18n.baseText('generic.retry')
							}}</N8nButton>
						</template>
					</N8nCallout>
					<N8nCallout
						v-if="chatRetry"
						:theme="chatRetry.reason === 'unconfirmed' ? 'info' : 'warning'"
						data-test-id="self-healing-chat-retry"
					>
						{{ i18n.baseText(`inbox.selfHealing.chatRetry.${chatRetry.reason}`) }}
						<template #trailingContent>
							<N8nButton
								variant="ghost"
								:disabled="!canChat"
								:loading="pendingAction === 'chat'"
								data-test-id="self-healing-chat-retry-button"
								@click="retryChat()"
								>{{ i18n.baseText('inbox.selfHealing.action.continueWithAssistant') }}</N8nButton
							>
						</template>
					</N8nCallout>
				</template>
			</SelfHealingResultContent>
		</template>
	</section>
</template>

<style lang="scss" module>
.detail {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-height: 0;
}

.columnTitle {
	min-height: var(--spacing--2xl);
	padding-bottom: var(--spacing--sm);
}

.error {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--sm);
	height: 100%;
}
</style>
