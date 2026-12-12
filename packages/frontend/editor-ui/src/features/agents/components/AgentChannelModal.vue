<script setup lang="ts">
import type {
	AgentApproval,
	AgentConfigValidationIssue,
	AgentTaskDto,
	ChatIntegrationDescriptor,
} from '@n8n/api-types';
import { AGENT_TASK_NAME_MAX_LENGTH, N8N_CHAT_INTEGRATION_TYPE } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, onUnmounted, ref, watch } from 'vue';

import {
	agentChannelPlatforms,
	createAgentChannelRuntime,
	getAgentChannelPlatform,
} from '../channels/registry';
import { useN8nChatChannel } from '../channels/n8nChat/useN8nChatChannel';
import { n8nChatRemoveLabelKey } from '../composables/useAgentsN8nChatVariantC';
import type {
	AgentChannelRestart,
	AgentChannelRuntime,
	AgentChannelView,
	AgentChannelViewExpose,
} from '../channels/types';
import { useAgentChannelSetup } from '../composables/useAgentChannelSetup';
import { useAgentChannelRemoval } from '../composables/useAgentChannelRemoval';
import { useAgentIntegrationStatus } from '../composables/useAgentIntegrationStatus';
import { useAgentIntegrationsCatalog } from '../composables/useAgentIntegrationsCatalog';
import { useAgentIntegrationAccounts } from '@/features/agents/composables/useAgentIntegrationAccounts';
import AgentChannelTestGuidance from '@/features/agents/channels/AgentChannelTestGuidance.vue';
import { useAgentTelemetry } from '../composables/useAgentTelemetry';
import AgentChannelApprovalSetting from './AgentChannelApprovalSetting.vue';
import AgentChannelCard from './AgentChannelCard.vue';
import AgentTaskForm from './AgentTaskForm.vue';
import AgentTestButton from './AgentTestButton.vue';
import AgentModalMultiStep from './modals/AgentModalMultiStep.vue';
import { AGENT_SCHEDULE_VIEW_TYPE } from '../constants';
import type { AgentTaskTestRequest } from '../types';

export type ChannelView = AgentChannelView;

interface Props {
	open: boolean;
	agentId: string;
	projectId: string;
	view: ChannelView;
	disabled?: boolean;
	isPublished?: boolean;
	/** The draft differs from the published version, which channels run. */
	hasUnpublishedChanges?: boolean;
	simpleSetup?: boolean;
	stacked?: boolean;
	/** Restricts the picker when a caller supports only some platforms. */
	channelTypes?: readonly string[];
	ensureAgentPersisted?: () => Promise<void>;
	/** n8n Chat's saved description, seeded into its view when opened. */
	savedDescription?: string;
	/** Persists n8n Chat's description. It skips the request when nothing changed. */
	saveDescription?: (description: string) => Promise<void>;
	/** Shows the schedule row and the schedule views. */
	showSchedule?: boolean;
	/** The task that the schedule edit view shows. */
	task?: AgentTaskDto | null;
	/** The saved enabled state of `task`. */
	taskEnabled?: boolean;
	isRunnable?: boolean;
	validationIssues?: AgentConfigValidationIssue[];
	previewDisabledReason?: string;
}

const props = withDefaults(defineProps<Props>(), {
	disabled: false,
	isPublished: false,
	hasUnpublishedChanges: false,
	simpleSetup: false,
	ensureAgentPersisted: undefined,
	showSchedule: false,
	task: null,
	taskEnabled: true,
	isRunnable: false,
	validationIssues: () => [],
	previewDisabledReason: undefined,
});

const emit = defineEmits<{
	'update:open': [value: boolean];
	'update:view': [view: ChannelView];
	'channel-connected': [channelType: string];
	'channel-disconnected': [channelType: string];
	'agent-changed': [];
	'tasks-changed': [];
	'preview-task': [request: AgentTaskTestRequest];
}>();

const i18n = useI18n();
const toast = useToast();
const agentTelemetry = useAgentTelemetry();
const { catalog, ensureLoaded } = useAgentIntegrationsCatalog();
const integrationStatus = useAgentIntegrationStatus(props.projectId, props.agentId);
const {
	fetchStatus,
	n8nChatPublishedEnabled,
	connectedCredentials,
	integrationSettings,
	integrationApproval,
	loadingMap,
	errorMessages,
	errorIsConflict,
	runtimeErrors,
	isConnected: isIntegrationConnected,
	isConfigured: isIntegrationConfigured,
	hasRuntimeError,
	isStarting,
	connect,
	clearError: clearIntegrationError,
} = integrationStatus;

const currentView = ref<ChannelView>(props.view);
const openedFromList = ref(props.view === 'list');
const viewSession = ref(0);
const credentialIdAtEditOpen = ref('');
const channelActionInFlight = ref(false);
const saveAttempted = ref(false);

/**
 * A setup whose remaining steps happen outside n8n writes several times and
 * reaches no single terminal step, so the first successful write is the
 * completion. Later writes must not report it again: each one would re-run the
 * `trigger-added` telemetry and the channel reload on the agent page.
 */
const connectReported = ref(false);

function channelTypeFromView(view: ChannelView): string | null {
	if (view === 'list') return null;
	return view.replace(/_(setup|edit)$/, '');
}

function captureConnectedCredential(channelType: string | null) {
	credentialIdAtEditOpen.value = channelType ? (connectedCredentials.value[channelType] ?? '') : '';
}

watch(currentView, (newView) => {
	emit('update:view', newView);
});

const selectedChannelType = computed(() => {
	return channelTypeFromView(currentView.value);
});

const isSetupMode = computed(() => currentView.value.endsWith('_setup'));
const isEditMode = computed(() => currentView.value.endsWith('_edit'));
const isN8nChatSelected = computed(() => selectedChannelType.value === N8N_CHAT_INTEGRATION_TYPE);
const isScheduleSelected = computed(
	() => props.showSchedule && selectedChannelType.value === AGENT_SCHEDULE_VIEW_TYPE,
);

// The triggers section loads accounts; this only reads them for the test guidance.
const { getAccount } = useAgentIntegrationAccounts();
const currentBotName = computed(() => {
	const type = selectedChannelType.value;
	if (!type) return undefined;
	return getAccount({
		agentId: props.agentId,
		type,
		credentialId: connectedCredentials.value[type],
	})?.botName;
});

const scheduleIntegration = computed<ChatIntegrationDescriptor>(() => ({
	type: AGENT_SCHEDULE_VIEW_TYPE,
	label: i18n.baseText('agents.builder.tasks.title'),
	icon: 'clock',
	credentialTypes: [],
}));
const taskFormRef = ref<InstanceType<typeof AgentTaskForm>>();
const taskName = ref('');
/** The task the schedule view shows. Setup always starts a new task. */
const scheduleTask = computed(() => (isEditMode.value ? props.task : null));
const taskBusy = computed(
	() => taskFormRef.value?.saving === true || taskFormRef.value?.deleting === true,
);

const { withN8nChat } = useN8nChatChannel();
const channelList = computed(() =>
	withN8nChat(catalog.value ?? []).filter(
		(channel) => !props.channelTypes || props.channelTypes.includes(channel.type),
	),
);
// Variant C reads "Remove" for Chat; every other channel (and variant) reads "Disconnect".
const removeChannelLabel = computed(() =>
	i18n.baseText(isN8nChatSelected.value ? n8nChatRemoveLabelKey() : 'generic.disconnect'),
);
const n8nChatSaveLabel = computed(() =>
	i18n.baseText(isSetupMode.value ? 'generic.connect' : 'generic.save'),
);

const currentIntegration = computed(() => {
	if (!selectedChannelType.value) return null;
	return channelList.value.find((i) => i.type === selectedChannelType.value) ?? null;
});

/** The channel whose setup view is on screen, so the close event fires once per start. */
let trackedSetupType: string | null = null;

function endSetupTracking(completed: boolean) {
	if (!trackedSetupType) return;
	agentTelemetry.trackClosedChannelSetup({
		agentId: props.agentId,
		channelType: trackedSetupType,
		completed,
	});
	trackedSetupType = null;
}

watch(
	// The template renders the setup view only once the catalog knows the channel.
	() =>
		props.open && isSetupMode.value && currentIntegration.value ? selectedChannelType.value : null,
	(channelType) => {
		if (channelType === trackedSetupType) return;
		endSetupTracking(false);
		if (!channelType) return;
		trackedSetupType = channelType;
		agentTelemetry.trackStartedChannelSetup({ agentId: props.agentId, channelType });
	},
	{ immediate: true },
);

onUnmounted(() => endSetupTracking(false));

function trackSetupFailure(channelType: string, stage: 'persist' | 'before_save' | 'connect') {
	// Only setup feeds the funnel; a failed save from the edit view is not part of it.
	if (!isSetupMode.value) return;
	agentTelemetry.trackFailedToConnectChannel({
		agentId: props.agentId,
		channelType,
		stage,
		conflict: stage === 'connect' && (errorIsConflict.value[channelType] ?? false),
	});
}

const {
	selectedCredentials,
	credentialsLoading,
	credentialPermissions,
	credentialModalOpen,
	getChannelCredentialId,
	getCredentials,
	loadChannelState: loadSharedChannelState,
	createCredential,
	editCredential,
} = useAgentChannelSetup({
	projectId: () => props.projectId,
	currentIntegration,
	connectedCredentials,
	fetchStatus,
});

watch(
	() => {
		const type = selectedChannelType.value;
		return {
			type,
			credentialId: type ? selectedCredentials.value[type] : undefined,
		};
	},
	(current, previous) => {
		if (
			current.type &&
			current.type === previous.type &&
			current.credentialId !== previous.credentialId
		) {
			clearIntegrationError(current.type);
		}
	},
);

const projectIdRef = computed(() => props.projectId);
const agentIdRef = computed(() => props.agentId);
const runtimes: Record<string, AgentChannelRuntime> = Object.fromEntries(
	Object.values(agentChannelPlatforms).map((platform) => [
		platform.type,
		createAgentChannelRuntime(platform, {
			projectId: projectIdRef,
			agentId: agentIdRef,
			selectedCredentialId: computed(() => getChannelCredentialId(platform.type)),
			credentialModalOpen,
			fetchStatus,
			isConnected: isIntegrationConnected,
			isConfigured: isIntegrationConfigured,
			ensureAgentPersisted: props.ensureAgentPersisted,
		}),
	]),
);
const fallbackRuntime = createAgentChannelRuntime(getAgentChannelPlatform('unknown'), {
	projectId: projectIdRef,
	agentId: agentIdRef,
	selectedCredentialId: ref(''),
	credentialModalOpen,
	fetchStatus,
	isConnected: isIntegrationConnected,
	isConfigured: isIntegrationConfigured,
	ensureAgentPersisted: props.ensureAgentPersisted,
});
const runtimeFor = (type: string): AgentChannelRuntime => runtimes[type] ?? fallbackRuntime;
const currentPlatform = computed(() =>
	getAgentChannelPlatform(selectedChannelType.value ?? 'unknown'),
);
const currentRuntime = computed(() => runtimeFor(selectedChannelType.value ?? 'unknown'));
const channelViewRef = ref<AgentChannelViewExpose>();
/** Pending approval edit for the channel being edited, seeded from what is saved. */
const channelApproval = ref<AgentApproval | undefined>();
const channelApprovalValid = ref(true);
const approvableActions = computed(() => currentIntegration.value?.approvableActions ?? []);
const channelViewLoading = computed(() => channelViewRef.value?.loading === true);
/**
 * Persisting the Agent and setting the channel up are one action from here: the
 * modal opens before the Agent row exists, so guarding on the connect request
 * alone leaves the whole `ensureAgentPersisted` await open to a second submit.
 */
const actionInFlight = computed(
	() =>
		channelActionInFlight.value ||
		taskBusy.value ||
		removingChannel.value ||
		channelViewLoading.value ||
		(selectedChannelType.value ? isLoading(selectedChannelType.value) : false),
);
const listLoading = computed(
	() => actionInFlight.value || Object.values(runtimes).some((runtime) => runtime.loading.value),
);
const {
	pendingDisconnect,
	disconnectConfirmationComponent,
	removing: removingChannel,
	requestDisconnect,
	confirmDisconnect,
} = useAgentChannelRemoval({
	projectId: () => props.projectId,
	agentId: () => props.agentId,
	isPublished: () => props.isPublished,
	disabled: () => props.disabled || channelActionInFlight.value || channelViewLoading.value,
	status: integrationStatus,
	runtimeFor,
	onRemoved: (channelType, { restartWith }) => {
		if (!isIntegrationConfigured(channelType)) emit('channel-disconnected', channelType);
		emit('agent-changed');
		if (restartWith) restartSetup(channelType, restartWith);
		else completeAndClose();
	},
});

const headerContentDisabled = computed(
	() => currentRuntime.value.loading.value || actionInFlight.value,
);
const headerContentComponent = computed(() => {
	if (isSetupMode.value) {
		return currentPlatform.value.headerContent?.setupModal;
	}
	if (isEditMode.value) {
		return currentPlatform.value.headerContent?.editModal;
	}
	return undefined;
});
function prepareChannelEdit(channelType: string | null) {
	captureConnectedCredential(channelType);
	channelApproval.value = channelType ? integrationApproval.value[channelType] : undefined;
	if (!channelType) return;
	clearIntegrationError(channelType);
	if (credentialIdAtEditOpen.value) {
		selectedCredentials.value[channelType] = credentialIdAtEditOpen.value;
	}
}

watch(
	() => props.view,
	(newView) => {
		currentView.value = newView;
		prepareChannelEdit(newView.endsWith('_edit') ? channelTypeFromView(newView) : null);
	},
);

// n8n Chat's setup view also needs a footer ("Make available"), unlike every
// other channel's setup, which connects straight from its own view.
const setupCanFinish = computed(
	() => isSetupMode.value && channelViewRef.value?.canFinish === true,
);
const showFooterActions = computed(
	() =>
		selectedChannelType.value !== null &&
		(isScheduleSelected.value ||
			isEditMode.value ||
			(isSetupMode.value && isN8nChatSelected.value)),
);

const currentChannelCredentialId = computed(() =>
	getChannelCredentialId(selectedChannelType.value),
);
/** A channel view can say that the channel runs without a credential. */
const credentialMissing = computed(
	() => channelViewRef.value?.credentialRequired !== false && !currentChannelCredentialId.value,
);
const headerText = computed(() => {
	const isListMode = currentView.value === 'list';
	const channel = selectedChannelType.value;
	if (isScheduleSelected.value) return taskName.value;
	if (channel && !isListMode) {
		return currentIntegration.value?.label ?? channel;
	}
	return i18n.baseText('agents.builder.addTrigger.modal.title');
});
const currentStep = computed(() => (currentView.value === 'list' ? 'list' : 'configure'));

function isConnected(channelType: string): boolean {
	return isIntegrationConnected(channelType);
}

function isConfigured(channelType: string): boolean {
	return isIntegrationConfigured(channelType);
}

function isLoading(channelType: string): boolean {
	return loadingMap.value[channelType] ?? false;
}

function hasError(channelType: string): boolean {
	return (errorMessages.value[channelType] ?? '').length > 0;
}

function integrationConnectedText(channelType: string): string {
	if (!isIntegrationConnected(channelType)) return '';
	return (
		getAgentChannelPlatform(channelType).getConnectedDescription?.({
			text: (key) => i18n.baseText(key),
		}) ?? ''
	);
}

function connectAction(channelType: string) {
	return getAgentChannelPlatform(channelType).getConnectAction(
		{ text: (key) => i18n.baseText(key) },
		runtimeFor(channelType),
	);
}

function listCardContent(channelType: string) {
	return getAgentChannelPlatform(channelType).getListDescription?.({
		text: (key) => i18n.baseText(key),
	});
}

function goToSetup(channelType: string) {
	clearIntegrationError(channelType);
	openedFromList.value = true;
	saveAttempted.value = false;
	connectReported.value = false;
	currentView.value = `${channelType}_setup`;
}

function goToEdit(channelType: string) {
	prepareChannelEdit(channelType);
	openedFromList.value = true;
	saveAttempted.value = false;
	connectReported.value = false;
	currentView.value = `${channelType}_edit`;
}

function goBackToList() {
	if (actionInFlight.value) return;
	prepareChannelEdit(null);
	saveAttempted.value = false;
	connectReported.value = false;
	currentView.value = 'list';
}

/**
 * Close once a flow has finished its own work. Separate from `closeModal`
 * because a platform reports `connected` from inside its setup flow, while that
 * flow still counts as in flight — the user-facing guard would refuse to close.
 */
function completeAndClose() {
	emit('update:open', false);
}

/**
 * Done is the save for a setup that never ran one. The routes that bind the
 * credential themselves emit `persist`; a step already finished when the setup
 * reopened does not, so closing on Done left the channel unbound and absent
 * from the agent. Staying open on a failure keeps the reason on screen.
 */
async function finishSetup() {
	if (!setupCanFinish.value) return completeAndClose();
	if (await writeChannelConfig()) completeAndClose();
}

function handleModalOpenUpdate(isOpen: boolean) {
	if (!isOpen && actionInFlight.value) return;
	emit('update:open', isOpen);
}

// Only block outside-close while the teleported credential modal is open.
function handleInteractOutside(event: Event) {
	if (credentialModalOpen.value) event.preventDefault();
}

async function persistAgent(): Promise<boolean> {
	try {
		await props.ensureAgentPersisted?.();
		return true;
	} catch (error) {
		// Needs a toast — unlike `connect`, this step has no inline error surface.
		toast.showError(error, i18n.baseText('agents.channels.modal.saveChannelError'));
		return false;
	}
}

/**
 * The platform's own pre-save step (Slack managed settings). Only some of its
 * failures render inline in the view, so a rejection is reported here rather
 * than closing the modal on settings that were never saved.
 */
async function runBeforeSave(): Promise<boolean> {
	try {
		await channelViewRef.value?.beforeSave?.();
		return true;
	} catch (error) {
		toast.showError(error, i18n.baseText('agents.channels.modal.saveChannelError'));
		return false;
	}
}

/**
 * Writes the channel config and reports whether it landed. Separate from
 * closing, because a setup whose remaining steps happen outside n8n writes
 * what it has and leaves the dialog open.
 */
async function writeChannelConfig(): Promise<boolean> {
	if (actionInFlight.value) return false;
	saveAttempted.value = true;
	const channelType = selectedChannelType.value;
	// The lookup falls back to the connected credential. A channel that needs none
	// (an API channel switched to none) must keep a cleared selection empty.
	const credentialId =
		channelType && channelViewRef.value?.credentialRequired === false
			? (selectedCredentials.value[channelType] ?? '')
			: currentChannelCredentialId.value;
	if (!channelType || credentialMissing.value) return false;
	if (channelViewRef.value?.validationError) return false;
	if (!channelApprovalValid.value) return false;

	// Swapping the credential of a configured channel is one request: the
	// backend brings the new channel up, swaps both entries in a single write,
	// and only then releases the old one. The old credential can be '' for a
	// channel that runs without one.
	const credentialIdToReplace =
		isEditMode.value && isConfigured(channelType) && credentialIdAtEditOpen.value !== credentialId
			? credentialIdAtEditOpen.value
			: undefined;

	channelActionInFlight.value = true;
	try {
		if (!(await persistAgent())) {
			trackSetupFailure(channelType, 'persist');
			return false;
		}
		if (!(await runBeforeSave())) {
			trackSetupFailure(channelType, 'before_save');
			return false;
		}
		await connect(channelType, credentialId, channelViewRef.value?.currentSettings, {
			...(credentialIdToReplace !== undefined
				? { replaces: { credentialId: credentialIdToReplace } }
				: {}),
			// Only the edit view shows the approval control, so only it may carry one.
			...(isEditMode.value && channelApproval.value ? { approval: channelApproval.value } : {}),
		});
		await channelViewRef.value?.afterSave?.();
	} catch {
		// Only `connect` is left to throw here, and `useAgentIntegrationStatus`
		// exposes that failure to the setup view.
		trackSetupFailure(channelType, 'connect');
		return false;
	} finally {
		channelActionInFlight.value = false;
	}

	emit('agent-changed');
	reportConnected(channelType);
	return true;
}

async function saveChannelConfig() {
	if (!(await writeChannelConfig())) return;
	const channelType = selectedChannelType.value;
	// Through `finishConnect`, so one place decides whether a connect closes the
	// modal. The report it makes first has already happened and is one-shot.
	if (channelType) finishConnect(channelType);
}

function reportConnected(channelType: string) {
	if (connectReported.value) return;
	connectReported.value = true;
	endSetupTracking(true);
	emit('channel-connected', channelType);
}

function finishConnect(channelType: string) {
	reportConnected(channelType);
	// A view that drives steps of its own past the connect closes itself, by
	// emitting `done`.
	if (!channelViewRef.value?.keepOpenAfterConnect) completeAndClose();
}

/** Same shape as `persistAgent`: reports its own failure and returns whether it saved. */
async function persistDescription(description: string): Promise<boolean> {
	try {
		await props.saveDescription?.(description);
		return true;
	} catch (error) {
		toast.showError(error, i18n.baseText('agents.channels.modal.saveChannelError'));
		return false;
	}
}

/**
 * n8n Chat has no credential and no per-platform view logic, so it saves
 * separately rather than bending `saveChannelConfig` to a channel that skips
 * most of what that function does (credentials, `beforeSave`, approval).
 */
async function saveN8nChat() {
	if (actionInFlight.value) return;
	// Read the view before any await: it can unmount while a request runs.
	const description = channelViewRef.value?.description;
	if (description === undefined) return;
	const settingUp = isSetupMode.value;
	channelActionInFlight.value = true;
	try {
		if (!(await persistAgent())) {
			trackSetupFailure(N8N_CHAT_INTEGRATION_TYPE, 'persist');
			return;
		}
		if (!(await persistDescription(description))) return;
		if (settingUp) {
			await connect(N8N_CHAT_INTEGRATION_TYPE, '');
		}
	} catch (error) {
		// Only `connect` is left to throw here. The n8n Chat view shows no inline
		// error, so the failure goes to a toast.
		toast.showError(error, i18n.baseText('agents.channels.modal.saveChannelError'));
		trackSetupFailure(N8N_CHAT_INTEGRATION_TYPE, 'connect');
		return;
	} finally {
		channelActionInFlight.value = false;
	}

	emit('agent-changed');
	if (settingUp) {
		finishConnect(N8N_CHAT_INTEGRATION_TYPE);
		return;
	}
	completeAndClose();
}

function handlePlatformConnected() {
	const channelType = selectedChannelType.value;
	if (!channelType) return;
	emit('agent-changed');
	finishConnect(channelType);
}

function removeCurrentChannel(restartWith?: AgentChannelRestart) {
	const channelType = selectedChannelType.value;
	if (!channelType) return;
	void requestDisconnect(
		channelType,
		credentialIdAtEditOpen.value || connectedCredentials.value[channelType] || '',
		restartWith,
	);
}

function restartSetup(channelType: string, restart: AgentChannelRestart) {
	runtimeFor(channelType).reset?.(restart);
	prepareChannelEdit(null);
	selectedCredentials.value[channelType] = restart.credentialId;
	viewSession.value += 1;
	goToSetup(channelType);
}

async function saveTask() {
	if (!(await taskFormRef.value?.save())) return;
	emit('tasks-changed');
	completeAndClose();
}

async function removeTask() {
	if (!(await taskFormRef.value?.remove())) return;
	emit('tasks-changed');
	completeAndClose();
}

/** A schedule that is not saved yet has no task to test, and one that is changing is not a stable target. */
const schedulePreviewDisabledReason = computed(() => {
	if (!scheduleTask.value) return i18n.baseText('agents.builder.tasks.test.saveFirst');
	if (taskBusy.value) return i18n.baseText('agents.builder.tasks.test.busy');
	return props.previewDisabledReason;
});

/** Tests the saved schedule. Unsaved edits in the form are not part of the test. */
function previewTask() {
	const task = scheduleTask.value;
	if (!task || schedulePreviewDisabledReason.value) return;
	completeAndClose();
	emit('preview-task', {
		objective: task.objective.trim(),
		taskId: task.id,
		source: 'schedule_modal',
	});
}

async function loadChannelState() {
	const integrations = await ensureLoaded(props.projectId).catch(() => catalog.value ?? []);
	await Promise.all([
		// n8n Chat is not in the catalog, but its status must refresh too.
		loadSharedChannelState(withN8nChat(integrations)),
		...integrations.map(({ type }) => runtimeFor(type).load()),
	]);
	if (isEditMode.value) {
		prepareChannelEdit(selectedChannelType.value);
	}
}

watch(
	() => props.open,
	(isOpen) => {
		if (isOpen) {
			viewSession.value += 1;
			void loadChannelState();
			openedFromList.value = props.view === 'list';
			saveAttempted.value = false;
			connectReported.value = false;
			currentView.value = props.view;
		} else {
			captureConnectedCredential(null);
		}
	},
	{ immediate: true },
);
</script>

<template>
	<AgentModalMultiStep
		:open="open"
		:stacked="stacked"
		:step="currentStep"
		:title="headerText"
		:editable-title="isScheduleSelected"
		:title-placeholder="
			isScheduleSelected ? i18n.baseText('agents.builder.tasks.name.placeholder') : ''
		"
		:title-max-length="AGENT_TASK_NAME_MAX_LENGTH"
		:title-error="isScheduleSelected ? (taskFormRef?.visibleNameError ?? '') : ''"
		:show-back="currentView !== 'list' && openedFromList"
		:show-footer="showFooterActions"
		:show-cancel="!isN8nChatSelected"
		:busy="actionInFlight"
		:trap-focus="!credentialModalOpen"
		:disable-outside-pointer-events="!credentialModalOpen"
		@interact-outside="handleInteractOutside"
		@update:open="handleModalOpenUpdate"
		@update:title="taskName = $event"
		@back="goBackToList"
	>
		<template #headerActions>
			<component
				:is="headerContentComponent"
				v-if="headerContentComponent"
				:runtime="currentRuntime"
				:disabled="headerContentDisabled"
			/>
		</template>

		<div data-testid="agent-channel-modal" :class="$style.container">
			<div v-show="currentView === 'list'" key="list" :class="$style.listView">
				<ul :class="$style.channelList">
					<AgentChannelCard
						v-for="integration in channelList"
						:key="integration.type"
						:integration="integration"
						:description="listCardContent(integration.type)?.description"
						:requirement="listCardContent(integration.type)?.requirement"
						:configured="isConfigured(integration.type)"
						:connected="isConnected(integration.type)"
						:not-running="hasRuntimeError(integration.type)"
						:runtime-error="runtimeErrors[integration.type]"
						:loading="listLoading"
						:connect-action="connectAction(integration.type)"
						@setup="goToSetup"
						@edit="goToEdit"
					/>
					<AgentChannelCard
						v-if="showSchedule"
						:integration="scheduleIntegration"
						:description="i18n.baseText('agents.builder.tasks.description')"
						:configured="false"
						:connected="false"
						:loading="listLoading"
						:connect-action="{ label: i18n.baseText('generic.add') }"
						data-testid="agent-channel-schedule-row"
						@setup="goToSetup"
					/>
				</ul>
			</div>

			<div v-if="isScheduleSelected" :class="$style.editView">
				<AgentTaskForm
					:key="`${currentView}-${viewSession}-${scheduleTask?.id ?? 'new'}`"
					ref="taskFormRef"
					v-model:name="taskName"
					:project-id="projectId"
					:agent-id="agentId"
					:task="scheduleTask"
					:is-published="isPublished"
					:enabled="isEditMode ? taskEnabled : true"
					:ensure-agent-persisted="ensureAgentPersisted"
				/>
			</div>

			<div
				v-if="currentView !== 'list' && currentIntegration"
				:key="`${isSetupMode ? 'setup' : 'edit'}-${currentView}`"
				:class="isSetupMode ? $style.setupView : $style.editView"
			>
				<component
					:is="isSetupMode ? currentPlatform.setupComponent : currentPlatform.editComponent"
					v-bind="isN8nChatSelected ? { availableInChat: n8nChatPublishedEnabled } : {}"
					:key="viewSession"
					ref="channelViewRef"
					v-model="selectedCredentials[currentIntegration.type]"
					:mode="isSetupMode ? 'setup' : 'edit'"
					:integration="currentIntegration"
					:credentials="getCredentials(currentIntegration.type)"
					:credential-permissions="credentialPermissions"
					:credentials-loading="credentialsLoading"
					:loading="isLoading(currentIntegration.type)"
					:connected="isConfigured(currentIntegration.type)"
					:connected-description="integrationConnectedText(currentIntegration.type)"
					:error-message="
						hasError(currentIntegration.type) ? errorMessages[currentIntegration.type] : ''
					"
					:error-is-conflict="errorIsConflict[currentIntegration.type]"
					:saved-settings="integrationSettings[currentIntegration.type]"
					:saved-credential-id="connectedCredentials[currentIntegration.type] ?? ''"
					:is-published="isPublished"
					:agent-name="agentId"
					:project-id="projectId"
					:agent-id="agentId"
					:ensure-agent-persisted="ensureAgentPersisted"
					:persist-channel="writeChannelConfig"
					:force-new-credential="false"
					:simple-setup="simpleSetup"
					:runtime="currentRuntime"
					:saved-description="isN8nChatSelected ? savedDescription : undefined"
					@create="createCredential"
					@edit="editCredential"
					@connect="saveChannelConfig"
					@persist="writeChannelConfig"
					@connected="handlePlatformConnected"
					@done="finishSetup"
					@restart="removeCurrentChannel"
				>
					<template
						v-if="isEditMode && currentIntegration.type === 'slack' && approvableActions.length > 0"
						#additionalSettings
					>
						<AgentChannelApprovalSetting
							v-model="channelApproval"
							:actions="approvableActions"
							@update:valid="channelApprovalValid = $event"
						/>
					</template>
				</component>
				<N8nText
					v-if="saveAttempted && credentialMissing"
					size="small"
					color="danger"
					data-testid="agent-channel-credential-required"
				>
					{{ i18n.baseText('agents.channels.modal.credentialRequired' as BaseTextKey) }}
				</N8nText>

				<AgentChannelApprovalSetting
					v-if="isEditMode && currentIntegration.type !== 'slack' && approvableActions.length > 0"
					v-model="channelApproval"
					:actions="approvableActions"
					@update:valid="channelApprovalValid = $event"
				/>

				<AgentChannelTestGuidance
					v-if="
						isEditMode &&
						isConfigured(currentIntegration.type) &&
						!hasRuntimeError(currentIntegration.type) &&
						!isStarting(currentIntegration.type)
					"
					:integration-type="currentIntegration.type"
					:integration-label="currentIntegration.label"
					:is-published="isPublished"
					:has-unpublished-changes="hasUnpublishedChanges"
					:bot-name="currentBotName"
				/>
			</div>
		</div>

		<template v-if="isScheduleSelected && isEditMode" #footerLeft>
			<N8nButton
				variant="ghost"
				size="medium"
				:loading="taskFormRef?.deleting"
				:disabled="disabled || actionInFlight"
				data-testid="agent-task-delete"
				@click="removeTask"
			>
				<template #icon><N8nIcon icon="trash-2" :size="16" /></template>
				{{ i18n.baseText('agents.builder.tasks.delete') }}
			</N8nButton>
		</template>
		<template v-else-if="showFooterActions && isEditMode && !isScheduleSelected" #footerLeft>
			<N8nButton
				variant="ghost"
				size="medium"
				:loading="selectedChannelType ? isLoading(selectedChannelType) : false"
				:disabled="disabled || actionInFlight || !selectedChannelType"
				data-testid="agent-channel-remove-channel"
				@click="removeCurrentChannel()"
			>
				<template #icon><N8nIcon icon="trash-2" :size="16" /></template>
				{{ removeChannelLabel }}
			</N8nButton>
		</template>
		<template v-if="isScheduleSelected" #footerBeforeCancel>
			<AgentTestButton
				:disabled-reason="schedulePreviewDisabledReason"
				:is-runnable="isRunnable"
				:validation-issues="validationIssues"
				variant="ghost"
				test-id="agent-task-preview"
				@open-preview="previewTask"
			/>
		</template>
		<template v-if="showFooterActions" #footerActions>
			<N8nButton
				v-if="isScheduleSelected"
				variant="solid"
				size="medium"
				:loading="taskFormRef?.saving"
				:disabled="actionInFlight"
				data-testid="agent-task-save"
				@click="saveTask"
			>
				{{ i18n.baseText('generic.save') }}
			</N8nButton>
			<template v-else-if="isN8nChatSelected">
				<N8nButton
					variant="ghost"
					size="medium"
					:disabled="actionInFlight"
					data-testid="agent-channel-cancel"
					@click="handleModalOpenUpdate(false)"
				>
					{{ i18n.baseText('generic.cancel') }}
				</N8nButton>
				<N8nButton
					variant="solid"
					size="medium"
					:loading="actionInFlight"
					:disabled="actionInFlight"
					data-testid="agent-channel-save-channel-config"
					@click="saveN8nChat"
				>
					{{ n8nChatSaveLabel }}
				</N8nButton>
			</template>
			<N8nButton
				v-else
				variant="solid"
				size="medium"
				:loading="actionInFlight"
				:disabled="!channelApprovalValid || actionInFlight"
				data-testid="agent-channel-save-channel-config"
				@click="saveChannelConfig"
			>
				{{ channelViewRef?.saveLabel || i18n.baseText('generic.save') }}
			</N8nButton>
		</template>
		<component
			:is="disconnectConfirmationComponent"
			v-if="pendingDisconnect && disconnectConfirmationComponent"
			:open="true"
			:loading="removingChannel"
			@cancel="pendingDisconnect = null"
			@confirm="confirmDisconnect"
		/>
	</AgentModalMultiStep>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;

.container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.listView {
	display: flex;
	flex-direction: column;
}

.channelList {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
	align-items: stretch;
	gap: var(--spacing--xs);
	padding-bottom: var(--spacing--xs);
	max-height: min(60dvh, calc(var(--height--5xl) * 5));
	overflow-y: auto;

	@include scrollbar-mixins.scroll-bar;
}

.setupView,
.editView {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}
</style>
