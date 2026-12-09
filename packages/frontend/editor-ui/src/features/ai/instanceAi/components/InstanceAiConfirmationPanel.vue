<script lang="ts" setup>
import {
	N8nApprovalCard,
	N8nButton,
	N8nCard,
	N8nInput,
	N8nText,
	type ApprovalOption,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type {
	InstanceAiConfirmation,
	InstanceAiConfirmRequest,
	InstanceAiResourceDecision,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useApprovalCardLabels } from '@/app/composables/useApprovalCardLabels';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { computed, onBeforeUnmount, ref } from 'vue';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useThread, type PendingConfirmationItem } from '../instanceAi.store';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import { isCloudBrowserResourceDecision } from '../cloudBrowserAgents';
import { isPendingItemFloating } from '../confirmationKinds';
import ApprovalAskReason from '@/features/ai/shared/components/ApprovalAskReason.vue';
import CloudBrowserResourceDecision from './CloudBrowserResourceDecision.vue';
import { formatApprovalDetails, formatApprovalTitle } from '../approvalDetails';
import {
	approvalInputs,
	continueInputs,
	getConfirmationType,
	questionsInputs,
	skippedTextInputs,
	testListenerInputs,
	textInputs,
	trackInputCompleted as trackSharedInputCompleted,
	type ConfirmationInputs,
} from '../confirmationTelemetry';
import DomainAccessApproval from './DomainAccessApproval.vue';
import GatewayResourceDecision from './GatewayResourceDecision.vue';
import InstanceAiChannelSetup from './InstanceAiChannelSetup.vue';
import InstanceAiCredentialSetup from './InstanceAiCredentialSetup.vue';
import type { QuestionAnswer } from './InstanceAiQuestions.vue';
import InstanceAiQuestions from './InstanceAiQuestions.vue';
import InstanceAiThreadWorkflowSetup from '../workflowSetup/InstanceAiThreadWorkflowSetup.vue';

interface Props {
	/**
	 * Where this panel is mounted. The component renders different subsets of
	 * `pendingConfirmations` depending on this:
	 * - `inline`: full-form confirmations rendered in the chat flow (text, setup,
	 *   credential, gateway resource-decision, continue). Plan review is filtered
	 *   out of `pendingConfirmations` and renders in the timeline instead.
	 * - `floating`: questions, single-click approvals, and domain/web-search
	 *   access, which replace the chat input slot. Only the oldest pending item
	 *   is rendered at a time — no stacking.
	 */
	kind: 'inline' | 'floating';
}

const props = defineProps<Props>();

const thread = useThread();
const i18n = useI18n();
const approvalLabels = useApprovalCardLabels();
const rootStore = useRootStore();
const settingsStore = useInstanceAiSettingsStore();
const telemetry = useTelemetry();

function trackInputCompleted(conf: InstanceAiConfirmation, inputs: ConfirmationInputs): void {
	trackSharedInputCompleted(
		telemetry,
		{
			threadId: thread.id,
			inputThreadId: conf.inputThreadId,
			instanceId: rootStore.instanceId,
			actionSource: thread.resolveActionSource(),
			type: getConfirmationType(conf),
			runtime: 'instance-ai',
		},
		inputs,
	);
}

interface StandaloneChunk {
	type: 'standalone';
	item: PendingConfirmationItem;
}

interface FloatingChunk {
	type: 'floating';
	item: PendingConfirmationItem;
}

type ConfirmationChunk = FloatingChunk | StandaloneChunk;

/**
 * Filter pending confirmations to those that belong in this panel mount.
 *
 * - `inline`: every non-floating item (plan/text/setup/etc.) in chronological
 *   order — these forms coexist comfortably in the chat flow.
 * - `floating`: only the **oldest** floating item. We intentionally do not
 *   stack: the floating panel replaces the chat input, and stacking would
 *   shove the input far up the screen. The user must resolve the visible
 *   card before the next one appears.
 */
const chunks = computed((): ConfirmationChunk[] => {
	if (props.kind === 'inline') {
		const result: ConfirmationChunk[] = [];
		for (const item of thread.pendingConfirmations) {
			if (isPendingItemFloating(item)) continue;
			result.push({ type: 'standalone', item });
		}
		return result;
	}

	for (const item of thread.pendingConfirmations) {
		if (!isPendingItemFloating(item)) continue;
		return [{ type: 'floating', item }];
	}
	return [];
});

function isDestructive(item: PendingConfirmationItem): boolean {
	return item.toolCall.confirmation.severity === 'destructive';
}

/**
 * Title for the floating approval. We resolve a short imperative phrase
 * (e.g. "archive workflow") via i18n keyed by the tool name and optional
 * action — `instanceAi.tools.{tool}.{action}.imperative`. When that key
 * exists we render the unified "Allow n8n Assistant to {action}?" prompt;
 * otherwise we fall back to the tool's display label. Doing the lookup on
 * the frontend keeps the action phrase translatable without sending
 * English strings over the wire.
 *
 * When the tool names the resource it acts on, the title carries that name
 * ("Assistant wants to edit CRM Lead enrichment") and the phrase comes from
 * the `.imperativeWithResource` key, which is written to precede a name.
 */
function buildApprovalTitle(item: PendingConfirmationItem): string {
	const credentialDestination = item.toolCall.confirmation.credentialDestination;
	if (credentialDestination) {
		return i18n.baseText('instanceAi.confirmation.credentialDestination.title', {
			interpolate: { origin: credentialDestination.origin },
		});
	}
	if (item.toolCall.confirmation.targetApproval) {
		return buildApprovalSubtitle(item);
	}
	return formatApprovalTitle({
		toolName: item.toolCall.toolName,
		args: item.toolCall.args,
		resourceName: item.toolCall.confirmation.resourceName,
		approvalDetails: item.toolCall.confirmation.approvalDetails,
	});
}

/** Show the full change summary. Resource names and values can contain question marks, so never trim at one. */
function buildApprovalSubtitle(item: PendingConfirmationItem): string {
	const credentialDestination = item.toolCall.confirmation.credentialDestination;
	if (credentialDestination) {
		const [nodeName] = credentialDestination.nodeNames;
		if (credentialDestination.nodeNames.length === 1 && nodeName) {
			return i18n.baseText('instanceAi.confirmation.credentialDestination.description', {
				interpolate: { nodeName },
			});
		}
		return i18n.baseText('instanceAi.confirmation.credentialDestination.descriptionMultiple', {
			interpolate: { nodeNames: credentialDestination.nodeNames.join(', ') },
		});
	}
	const targetApproval = item.toolCall.confirmation.targetApproval;
	if (targetApproval) {
		return i18n.baseText('ai.shared.toolApproval.description', {
			interpolate: { toolName: targetApproval.displayName ?? targetApproval.toolName },
		});
	}
	const details = item.toolCall.confirmation.approvalDetails;
	return details ? formatApprovalDetails(details) : (item.toolCall.confirmation.message ?? '');
}

function canAlwaysAllow(item: PendingConfirmationItem): boolean {
	const conf = item.toolCall.confirmation;
	// Workflow edits must be scoped to a workflow ID — never offer a session grant
	// that would collapse to a blanket tool key.
	return (
		!isDestructive(item) &&
		!conf.targetApproval &&
		!conf.credentialDestination &&
		thread.canAlwaysAllow(item.toolCall.toolName, item.toolCall.args ?? {}, conf.workflowId)
	);
}

function credentialDestinationOptions(item: PendingConfirmationItem): ApprovalOption[] | undefined {
	if (!item.toolCall.confirmation.credentialDestination) return undefined;
	return [
		{
			key: 'allow-once',
			icon: 'check',
			label: i18n.baseText('instanceAi.confirmation.credentialDestination.approve'),
		},
		{
			key: 'deny',
			icon: 'ban',
			label: i18n.baseText('instanceAi.confirmation.credentialDestination.deny'),
		},
	];
}

function handleApprovalSelect(item: PendingConfirmationItem, key: string) {
	switch (key) {
		case 'always-allow':
			void handleAlwaysAllow(item);
			return;
		case 'allow-once':
			void handleConfirm(item, true);
			return;
		case 'deny':
			void handleConfirm(item, false);
	}
}

// Text input state per requestId
const textInputValues = ref<Record<string, string>>({});

// In-flight guard so a double-click or repeated Enter while the first POST
// is still pending doesn't fire a second request for the same requestId.
// `resolvedConfirmationIds` is only updated *after* the await, so we need
// our own synchronous lock for the window in between.
const inFlightConfirmations = new Set<string>();

async function handleConfirm(item: PendingConfirmationItem, approved: boolean) {
	const conf = item.toolCall.confirmation;
	if (thread.resolvedConfirmationIds.has(conf.requestId)) return;
	if (inFlightConfirmations.has(conf.requestId)) return;
	inFlightConfirmations.add(conf.requestId);
	try {
		// Await the POST first so a network failure leaves the card visible and
		// the backend's wait state intact — matches the auto-approve watcher
		// behaviour. `confirmAction` already surfaces a toast on failure.
		const credentialDestination = conf.credentialDestination;
		const payload: InstanceAiConfirmRequest = credentialDestination
			? {
					kind: 'credentialDestination',
					approved,
					origin: credentialDestination.origin,
				}
			: { kind: 'approval', approved };
		const ok = await thread.confirmAction(conf.requestId, payload);
		if (!ok) return;
		trackInputCompleted(
			conf,
			approvalInputs(conf.message, approved ? 'approve' : 'deny', canAlwaysAllow(item)),
		);
		thread.resolveConfirmation(conf.requestId, approved ? 'approved' : 'denied');
	} finally {
		inFlightConfirmations.delete(conf.requestId);
	}
}

async function handleAlwaysAllow(item: PendingConfirmationItem) {
	const conf = item.toolCall.confirmation;
	if (thread.resolvedConfirmationIds.has(conf.requestId)) return;
	if (inFlightConfirmations.has(conf.requestId)) return;
	inFlightConfirmations.add(conf.requestId);
	try {
		// Confirm with the backend before granting the session-allow key — a
		// failed POST would otherwise hide the card while the backend keeps
		// waiting, AND seed an auto-approve key the watcher would use to
		// silently approve later matching confirmations.
		const ok = await thread.confirmAction(conf.requestId, {
			kind: 'approval',
			approved: true,
			scope: 'session',
		});
		if (!ok) return;
		thread.addAlwaysAllowKey(item.toolCall.toolName, item.toolCall.args ?? {}, conf.workflowId);
		trackInputCompleted(conf, approvalInputs(conf.message, 'approve_always', true));
		thread.resolveConfirmation(conf.requestId, 'approved');
	} finally {
		inFlightConfirmations.delete(conf.requestId);
	}
}

function handleTextSubmit(conf: InstanceAiConfirmation) {
	const value = (textInputValues.value[conf.requestId] ?? '').trim();
	if (!value) return;
	trackInputCompleted(conf, textInputs(conf.message, value));
	thread.resolveConfirmation(conf.requestId, 'approved');
	void thread.confirmAction(conf.requestId, { kind: 'approval', approved: true, userInput: value });
}

function handleTextSkip(conf: InstanceAiConfirmation) {
	trackInputCompleted(conf, skippedTextInputs(conf.message));
	thread.resolveConfirmation(conf.requestId, 'deferred');
	void thread.confirmAction(conf.requestId, { kind: 'approval', approved: false });
}

async function settleTestListener(
	conf: InstanceAiConfirmation,
	outcome: { approved: boolean; executionId?: string; fromPush?: boolean },
) {
	if (thread.resolvedConfirmationIds.has(conf.requestId)) return;
	if (inFlightConfirmations.has(conf.requestId)) return;
	inFlightConfirmations.add(conf.requestId);
	try {
		const { approved, executionId } = outcome;
		// Await the POST first: a failed request keeps the card visible so the user can
		// retry or cancel while the tool waits. `confirmAction` shows a toast on failure.
		const ok = await thread.confirmAction(conf.requestId, {
			kind: 'approval',
			approved,
			...(executionId ? { userInput: executionId } : {}),
		});
		if (!ok) return;
		// A push event settles the card without a user choice, so it records no input.
		if (!outcome.fromPush) {
			trackInputCompleted(conf, testListenerInputs(conf.message, approved));
		}
		thread.resolveConfirmation(conf.requestId, approved ? 'approved' : 'denied');
	} finally {
		inFlightConfirmations.delete(conf.requestId);
	}
}

// The backend pushes `testWebhookReceived` / `testWebhookDeleted` for the armed
// workflow. Settle the card from them so the assistant reads the outcome without
// a click. `approved: true` only means "not cancelled by the user": the tool reads
// received / timed out from durable state (executions, registration), so a
// deletion push at the deadline still resolves as timed out.
const removePushListener = usePushConnectionStore().addEventListener((event) => {
	if (event.type !== 'testWebhookReceived' && event.type !== 'testWebhookDeleted') return;
	for (const item of thread.pendingConfirmations) {
		const conf = item.toolCall.confirmation;
		if (conf?.testListener?.workflowId !== event.data.workflowId) continue;
		void settleTestListener(conf, {
			approved: true,
			executionId: event.type === 'testWebhookReceived' ? event.data.executionId : undefined,
			fromPush: true,
		});
	}
});
onBeforeUnmount(removePushListener);

function formatDeadline(iso: string): string {
	return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

// The setup cards emit the user's answer, and the panel sends it through the thread.

/** Bumped for a credential card whose answer failed to send, so the card shows its form again. */
const credentialFailures = ref<Record<string, number>>({});

async function handleCredentialDecision(
	conf: InstanceAiConfirmation,
	body: InstanceAiConfirmRequest,
	resolution: 'approved' | 'deferred',
) {
	// `confirmAction` already shows a toast on failure.
	if (await thread.confirmAction(conf.requestId, body)) {
		thread.resolveConfirmation(conf.requestId, resolution);
		return;
	}
	credentialFailures.value[conf.requestId] = (credentialFailures.value[conf.requestId] ?? 0) + 1;
}

function handleResourceDecision(
	conf: InstanceAiConfirmation,
	decision: InstanceAiResourceDecision,
) {
	void thread.confirmResourceDecision(conf.requestId, decision);
}

const MAX_CHANNEL_CONFIRM_ATTEMPTS = 2;

async function handleChannelDecision(conf: InstanceAiConfirmation, approved: boolean) {
	// Another path, such as a concurrent confirmation, can resolve the request first.
	if (thread.resolvedConfirmationIds.has(conf.requestId)) return;
	for (let attempt = 0; attempt < MAX_CHANNEL_CONFIRM_ATTEMPTS; attempt++) {
		if (await thread.confirmAction(conf.requestId, { kind: 'approval', approved })) break;
	}
	thread.resolveConfirmation(conf.requestId, approved ? 'approved' : 'deferred');
}

/** Domain access and web search cards emit the decision, and the panel sends it. */
function handleDomainDecision(conf: InstanceAiConfirmation, body: InstanceAiConfirmRequest) {
	thread.resolveConfirmation(
		conf.requestId,
		body.kind === 'domainAccessApprove' ? 'approved' : 'denied',
	);
	void thread.confirmAction(conf.requestId, body);
}

function handleContinue(conf: InstanceAiConfirmation) {
	if (thread.resolvedConfirmationIds.has(conf.requestId)) return;
	trackInputCompleted(conf, continueInputs(conf.message));
	thread.resolveConfirmation(conf.requestId, 'approved');
	void thread.confirmAction(conf.requestId, { kind: 'approval', approved: true });
}

function handleQuestionsSubmit(conf: InstanceAiConfirmation, answers: QuestionAnswer[]) {
	trackInputCompleted(conf, questionsInputs(conf.questions ?? [], answers));
	thread.resolveConfirmation(conf.requestId, 'approved');
	void thread.confirmAction(conf.requestId, { kind: 'questions', answers });
}
</script>

<template>
	<TransitionGroup name="confirmation-slide">
		<template v-for="chunk in chunks" :key="chunk.item.toolCall.confirmation.requestId">
			<!-- Structured questions replace the chat input like other floating confirmations. -->
			<InstanceAiQuestions
				v-if="
					chunk.type === 'floating' &&
					chunk.item.toolCall.confirmation.inputType === 'questions' &&
					chunk.item.toolCall.confirmation.questions
				"
				:key="'q-' + chunk.item.toolCall.confirmation.requestId"
				:questions="chunk.item.toolCall.confirmation.questions!"
				:intro-message="chunk.item.toolCall.confirmation.introMessage"
				@submit="(answers) => handleQuestionsSubmit(chunk.item.toolCall.confirmation, answers)"
			/>

			<!-- ============ Standalone items (no approval wrapper) ============ -->
			<template v-else-if="chunk.type === 'standalone'">
				<!-- Workflow setup -->
				<!-- Threads are project-bound: fall back to the thread's project so a
				     payload without projectId never degrades to the personal project. -->
				<InstanceAiThreadWorkflowSetup
					v-if="chunk.item.toolCall.confirmation.setupRequests?.length"
					:key="'setup-' + chunk.item.toolCall.confirmation.requestId"
					:request-id="chunk.item.toolCall.confirmation.requestId"
					:setup-requests="chunk.item.toolCall.confirmation.setupRequests!"
					:project-id="chunk.item.toolCall.confirmation.projectId ?? thread.projectId"
					:credential-flow="chunk.item.toolCall.confirmation.credentialFlow"
					:workflow-id="chunk.item.toolCall.confirmation.workflowId"
					:input-thread-id="chunk.item.toolCall.confirmation.inputThreadId"
				/>

				<!-- Credential setup -->
				<InstanceAiCredentialSetup
					v-else-if="chunk.item.toolCall.confirmation.credentialRequests?.length"
					:key="'cred-' + chunk.item.toolCall.confirmation.requestId"
					:credential-requests="chunk.item.toolCall.confirmation.credentialRequests!"
					:message="chunk.item.toolCall.confirmation.message"
					:project-id="chunk.item.toolCall.confirmation.projectId ?? thread.projectId"
					:credential-flow="chunk.item.toolCall.confirmation.credentialFlow"
					:require-user-selection="chunk.item.toolCall.confirmation.requireUserSelection"
					:thread-id="thread.id"
					:input-thread-id="chunk.item.toolCall.confirmation.inputThreadId"
					:failed-attempts="credentialFailures[chunk.item.toolCall.confirmation.requestId] ?? 0"
					@decide="
						(body, resolution) =>
							handleCredentialDecision(chunk.item.toolCall.confirmation, body, resolution)
					"
				/>

				<!-- Text input (ask_user) -->
				<div
					v-else-if="chunk.item.toolCall.confirmation.inputType === 'text'"
					:key="'text-' + chunk.item.toolCall.confirmation.requestId"
				>
					<N8nCard :class="$style.textCard">
						<N8nText tag="div">{{ chunk.item.toolCall.confirmation!.message }}</N8nText>
						<div :class="$style.textInputRow">
							<N8nInput
								v-model="textInputValues[chunk.item.toolCall.confirmation!.requestId]"
								type="text"
								size="small"
								:placeholder="i18n.baseText('instanceAi.askUser.placeholder')"
								@keydown.enter="handleTextSubmit(chunk.item.toolCall.confirmation)"
							/>
							<N8nButton
								v-if="!(textInputValues[chunk.item.toolCall.confirmation.requestId] ?? '').trim()"
								size="medium"
								variant="outline"
								@click="handleTextSkip(chunk.item.toolCall.confirmation)"
							>
								{{ i18n.baseText('instanceAi.askUser.skip') }}
							</N8nButton>
							<N8nButton
								size="medium"
								variant="solid"
								:disabled="
									!(textInputValues[chunk.item.toolCall.confirmation.requestId] ?? '').trim()
								"
								@click="handleTextSubmit(chunk.item.toolCall.confirmation)"
							>
								{{ i18n.baseText('instanceAi.askUser.submit') }}
							</N8nButton>
						</div>
					</N8nCard>
				</div>
				<!-- Continue (pause-for-user) — single-button acknowledgement -->
				<div
					v-else-if="chunk.item.toolCall.confirmation.inputType === 'continue'"
					:key="'continue-' + chunk.item.toolCall.confirmation.requestId"
				>
					<N8nCard :class="$style.textCard">
						<N8nText tag="div">{{ chunk.item.toolCall.confirmation!.message }}</N8nText>
						<div :class="$style.continueRow">
							<N8nButton
								data-test-id="instance-ai-panel-continue"
								size="medium"
								variant="solid"
								@click="handleContinue(chunk.item.toolCall.confirmation)"
							>
								{{ i18n.baseText('instanceAi.confirmation.continue') }}
							</N8nButton>
						</div>
					</N8nCard>
				</div>
				<!-- Test listener: the trigger's test URL is armed; settles on the push event or a click -->
				<div
					v-else-if="chunk.item.toolCall.confirmation.testListener"
					:key="'test-listener-' + chunk.item.toolCall.confirmation.requestId"
					data-test-id="instance-ai-test-listener"
				>
					<N8nCard :class="$style.textCard">
						<N8nText tag="div">{{ chunk.item.toolCall.confirmation.message }}</N8nText>
						<div
							v-for="trigger in chunk.item.toolCall.confirmation.testListener.triggers"
							:key="trigger.nodeName"
							:class="$style.testListenerUrl"
						>
							<N8nText tag="span" size="small" bold>{{ trigger.method }}</N8nText>
							<N8nText tag="code" size="small" data-test-id="instance-ai-test-listener-url">
								{{ trigger.url }}
							</N8nText>
						</div>
						<N8nText tag="div" size="small" color="text-light">
							{{
								i18n.baseText('instanceAi.testListener.deadline', {
									interpolate: {
										time: formatDeadline(chunk.item.toolCall.confirmation.testListener.deadlineAt),
									},
								})
							}}
						</N8nText>
						<div :class="$style.continueRow">
							<N8nButton
								data-test-id="instance-ai-test-listener-cancel"
								size="medium"
								variant="outline"
								@click="settleTestListener(chunk.item.toolCall.confirmation, { approved: false })"
							>
								{{ i18n.baseText('instanceAi.testListener.cancel') }}
							</N8nButton>
							<N8nButton
								data-test-id="instance-ai-test-listener-sent"
								size="medium"
								variant="solid"
								@click="settleTestListener(chunk.item.toolCall.confirmation, { approved: true })"
							>
								{{ i18n.baseText('instanceAi.testListener.sent') }}
							</N8nButton>
						</div>
					</N8nCard>
				</div>
				<!-- Resource-access decision (gateway permission mode) -->
				<GatewayResourceDecision
					v-else-if="
						chunk.item.toolCall.confirmation.inputType === 'resource-decision' &&
						chunk.item.toolCall.confirmation.resourceDecision
					"
					:key="'rd-' + chunk.item.toolCall.confirmation.requestId"
					data-test-id="instance-ai-gateway-confirmation-panel"
					:thread-id="thread.id"
					:input-thread-id="chunk.item.toolCall.confirmation.inputThreadId"
					:resource="chunk.item.toolCall.confirmation.resourceDecision.resource"
					:description="chunk.item.toolCall.confirmation.resourceDecision.description"
					:options="chunk.item.toolCall.confirmation.resourceDecision.options"
					@decide="handleResourceDecision(chunk.item.toolCall.confirmation, $event)"
				/>

				<!-- Chat-channel setup (agent-builder agent_builder_configure_channel) — presence-based -->
				<InstanceAiChannelSetup
					v-else-if="chunk.item.toolCall.confirmation.channelConfig"
					:key="'channel-' + chunk.item.toolCall.confirmation.requestId"
					:integration-type="chunk.item.toolCall.confirmation.channelConfig.integrationType"
					:agent-id="chunk.item.toolCall.confirmation.channelConfig.agentId"
					:project-id="chunk.item.toolCall.confirmation.projectId ?? ''"
					@decide="handleChannelDecision(chunk.item.toolCall.confirmation, $event)"
				/>
			</template>

			<DomainAccessApproval
				v-else-if="chunk.item.toolCall.confirmation.domainAccess"
				:key="'floating-' + chunk.item.toolCall.confirmation.requestId"
				data-test-id="instance-ai-confirmation-panel"
				:url="chunk.item.toolCall.confirmation.domainAccess.url"
				:host="chunk.item.toolCall.confirmation.domainAccess.host"
				:requests="chunk.item.toolCall.confirmation.domainAccess.requests"
				:severity="chunk.item.toolCall.confirmation.severity"
				:ask-reason="chunk.item.toolCall.confirmation.askReason"
				@decide="handleDomainDecision(chunk.item.toolCall.confirmation, $event)"
			/>

			<DomainAccessApproval
				v-else-if="chunk.item.toolCall.confirmation.webSearch"
				:key="'floating-' + chunk.item.toolCall.confirmation.requestId"
				data-test-id="instance-ai-confirmation-panel"
				:query="chunk.item.toolCall.confirmation.webSearch.query"
				:severity="chunk.item.toolCall.confirmation.severity"
				:ask-reason="chunk.item.toolCall.confirmation.askReason"
				@decide="handleDomainDecision(chunk.item.toolCall.confirmation, $event)"
			/>

			<CloudBrowserResourceDecision
				v-else-if="
					isCloudBrowserResourceDecision(chunk.item) &&
					chunk.item.toolCall.confirmation.resourceDecision
				"
				:key="'floating-' + chunk.item.toolCall.confirmation.requestId"
				data-test-id="instance-ai-confirmation-panel"
				:request-id="chunk.item.toolCall.confirmation.requestId"
				:kind="chunk.item.toolCall.confirmation.resourceDecision.kind"
				:resource="chunk.item.toolCall.confirmation.resourceDecision.resource"
				:description="chunk.item.toolCall.confirmation.resourceDecision.description"
				:options="chunk.item.toolCall.confirmation.resourceDecision.options"
				:saved-login="chunk.item.toolCall.confirmation.resourceDecision.savedLogin"
				:task-title="chunk.item.agentNode.title ?? ''"
			/>

			<N8nApprovalCard
				v-else
				:key="'floating-' + chunk.item.toolCall.confirmation.requestId"
				data-test-id="instance-ai-confirmation-panel"
				:title="buildApprovalTitle(chunk.item)"
				:labels="approvalLabels"
				:description="
					chunk.item.toolCall.confirmation.targetApproval
						? undefined
						: buildApprovalSubtitle(chunk.item)
				"
				:args="chunk.item.toolCall.confirmation.targetApproval?.args"
				:description-label="i18n.baseText('instanceAi.confirmation.details')"
				:options="credentialDestinationOptions(chunk.item)"
				:supports-session-approval="canAlwaysAllow(chunk.item)"
				:destructive="isDestructive(chunk.item)"
				@select="(key) => handleApprovalSelect(chunk.item, key)"
			>
				<template
					v-if="
						settingsStore.isInstanceAiSetupPanelEnabled &&
						chunk.item.toolCall.confirmation.credentialDestination
					"
					#description
				>
					<N8nText tag="p" size="small" :class="$style.credentialDescription">
						{{ buildApprovalSubtitle(chunk.item) }}
					</N8nText>
				</template>
				<template v-else-if="chunk.item.toolCall.confirmation.askReason" #description>
					<ApprovalAskReason
						:description="buildApprovalSubtitle(chunk.item)"
						:reason="chunk.item.toolCall.confirmation.askReason!"
					/>
				</template>
			</N8nApprovalCard>
		</template>
	</TransitionGroup>
</template>

<style lang="scss" module>
.credentialDescription {
	margin: 0;
	overflow-wrap: anywhere;
	word-break: normal;
}

.textInputRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-top: var(--spacing--2xs);
}

.continueRow {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
	margin-top: var(--spacing--2xs);
}

.testListenerUrl {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--2xs);
	margin-top: var(--spacing--2xs);
	word-break: break-all;
	user-select: all;
}

.textCard {
	border: 0;
	background-color: var(--color--background--light-3);
	box-shadow: var(--shadow--sm), var(--shadow--outline);
}
</style>

<style lang="scss">
.confirmation-slide-enter-from {
	opacity: 0;
	transform: translateY(8px);
}

.confirmation-slide-enter-active {
	transition: all var(--animation--duration--snappy) cubic-bezier(0.16, 1, 0.3, 1);
}

.confirmation-slide-leave-to {
	opacity: 0;
	transform: translateY(-4px);
}

.confirmation-slide-leave-active {
	transition: all var(--animation--duration--snappy) var(--easing--ease-in);
}
</style>
