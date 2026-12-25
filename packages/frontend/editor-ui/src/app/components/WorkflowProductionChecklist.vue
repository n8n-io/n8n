<script setup lang="ts">
import { computed, inject, ref, onMounted, watch } from 'vue';
import { useI18n } from '@n8n/i18n';
import { useRouter } from 'vue-router';
import { useEvaluationStore } from '@/features/ai/evaluation.ee/evaluation.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import type { ActionType, WorkflowSettings } from '@/app/composables/useWorkflowsCache';
import { actionTypes, useWorkflowSettingsCache } from '@/app/composables/useWorkflowsCache';
import { useUIStore } from '@/app/stores/ui.store';
import {
	WORKFLOW_SETTINGS_MODAL_KEY,
	WORKFLOW_ACTIVE_MODAL_KEY,
	MODAL_CONFIRM,
	EVALUATIONS_DOCS_URL,
	ERROR_WORKFLOW_DOCS_URL,
	TIME_SAVED_DOCS_URL,
	TIME_SAVED_NODE_TYPE,
	ERROR_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
} from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useMessage } from '@/app/composables/useMessage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { MCP_DOCS_PAGE_URL, MCP_SETTINGS_VIEW } from '@n8n/frontend-module-mcp';

import { N8nSuggestedActions } from '@n8n/design-system';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { useWorkflowEvaluationState } from '@/features/ai/evaluation.ee/composables/useWorkflowEvaluationState';
import { useAiGatewayTopUp } from '@/app/composables/useAiGatewayTopUp';
import { useProductionChecklistCreditsItem } from '@/experiments/gatewayCreditsTopUpNudges/composables/useProductionChecklistCreditsItem';

const props = defineProps<{
	hideTrigger?: boolean;
	disableAutoOpen?: boolean;
}>();

const i18n = useI18n();
const router = useRouter();
const evaluationStore = useEvaluationStore();
const evaluationState = useWorkflowEvaluationState();
const nodeTypesStore = useNodeTypesStore();
const workflowsCache = useWorkflowSettingsCache();
const uiStore = useUIStore();
const message = useMessage();
const telemetry = useTelemetry();
const sourceControlStore = useSourceControlStore();
const settingsStore = useSettingsStore();
const usersStore = useUsersStore();
const workflowDocumentStore = inject(WorkflowDocumentStoreKey, null);
const { openTopUp } = useAiGatewayTopUp();

const isPopoverOpen = ref(false);
const cachedSettings = ref<WorkflowSettings | null>(null);

const nodes = computed(() => workflowDocumentStore?.value?.allNodes ?? []);
const hasAINode = computed(() => {
	return nodes.value.some((node) => {
		const nodeType = nodeTypesStore.getNodeType(node.type, node.typeVersion);
		return nodeType?.codex?.categories?.includes('AI');
	});
});

const hasEvaluationSetOutputsNode = computed((): boolean => {
	return evaluationState.evaluationSetOutputsNodeExist.value;
});

const hasErrorWorkflow = computed(() => {
	const errorWorkflow = workflowDocumentStore?.value?.settings?.errorWorkflow;
	return !!errorWorkflow;
});

const isErrorWorkflow = computed(() => {
	return nodes.value.some(
		(node) => node.type === ERROR_TRIGGER_NODE_TYPE && node.disabled !== true,
	);
});
const isSubWorkflow = computed(() => {
	return nodes.value.some(
		(node) => node.type === EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE && node.disabled !== true,
	);
});

const isTimeSavedSupported = computed(() => !isSubWorkflow.value && !isErrorWorkflow.value);

const hasSavedTimeNodes = computed(() => {
	return nodes.value.some((node) => node.type === TIME_SAVED_NODE_TYPE && node.disabled !== true);
});

const hasTimeSaved = computed(() => {
	const timeSavedPerExecution = workflowDocumentStore?.value?.settings?.timeSavedPerExecution;
	return timeSavedPerExecution !== undefined || hasSavedTimeNodes.value;
});

const isActivationModalOpen = computed(() => {
	return uiStore.isModalActiveById[WORKFLOW_ACTIVE_MODAL_KEY];
});

const isAnyModalOpen = computed(() => uiStore.isAnyModalOpen);

const isProtectedEnvironment = computed(() => {
	return sourceControlStore.preferences.branchReadOnly;
});

const isOwner = computed(() => usersStore.isInstanceOwner);
const isAdmin = computed(() => usersStore.isAdmin);

const isMcpModuleEnabled = computed(() => {
	return settingsStore.isModuleActive('mcp');
});

const isMcpAccessEnabled = computed(() => {
	return settingsStore.moduleSettings.mcp?.mcpAccessEnabled ?? false;
});

const canToggleInstanceMCPAccess = computed(() => isOwner.value || isAdmin.value);

type ChecklistAction = {
	id: ActionType;
	title: string;
	description: string;
	moreInfoLink?: string;
	actionLabel?: string;
	variant?: 'default' | 'warning';
	completed: boolean;
};

const availableActions = computed(() => {
	if (workflowsCache.isCacheLoading.value) {
		return [];
	}
	const hasPublishedVersion = !!workflowDocumentStore?.value?.activeVersionId;

	const actions: ChecklistAction[] = [];
	const suggestedActionSettings = cachedSettings.value?.suggestedActions ?? {};

	// "Ignore all" from before this item did not store it. Then all the other types are ignored.
	const isCreditsItemIgnored =
		!!suggestedActionSettings.gatewayCredits?.ignored ||
		actionTypes.every(
			(type) => type === 'gatewayCredits' || suggestedActionSettings[type]?.ignored,
		);
	// Listed first: running out of credits stops the production runs.
	if (gatewayCreditsItem.value && !isCreditsItemIgnored) {
		actions.push({ id: 'gatewayCredits', ...gatewayCreditsItem.value });
	}

	// Error workflow action
	if (
		hasPublishedVersion &&
		!isErrorWorkflow.value &&
		!suggestedActionSettings.errorWorkflow?.ignored
	) {
		actions.push({
			id: 'errorWorkflow',
			title: i18n.baseText('workflowProductionChecklist.errorWorkflow.title'),
			description: i18n.baseText('workflowProductionChecklist.errorWorkflow.description'),
			moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
			completed: hasErrorWorkflow.value,
		});
	}

	// Evaluations action
	if (
		hasPublishedVersion &&
		hasAINode.value &&
		evaluationStore.isEvaluationEnabled &&
		!suggestedActionSettings.evaluations?.ignored
	) {
		actions.push({
			id: 'evaluations',
			title: i18n.baseText('workflowProductionChecklist.evaluations.title'),
			description: i18n.baseText('workflowProductionChecklist.evaluations.description'),
			moreInfoLink: EVALUATIONS_DOCS_URL,
			completed: hasEvaluationSetOutputsNode.value,
		});
	}

	// Time saved action
	if (
		hasPublishedVersion &&
		isTimeSavedSupported.value &&
		!suggestedActionSettings.timeSaved?.ignored
	) {
		actions.push({
			id: 'timeSaved',
			title: i18n.baseText('workflowProductionChecklist.timeSaved.title'),
			description: i18n.baseText('workflowProductionChecklist.timeSaved.description'),
			moreInfoLink: TIME_SAVED_DOCS_URL,
			completed: hasTimeSaved.value,
		});
	}

	// MCP access action
	const mcpAction = getMcpAction();
	if (mcpAction) {
		actions.push(mcpAction);
	}

	return actions;

	function getMcpAction(): {
		id: ActionType;
		title: string;
		description: string;
		moreInfoLink: string;
		completed: boolean;
	} | null {
		if (!isMcpModuleEnabled.value) return null;

		const baseAction = {
			title: i18n.baseText('mcp.productionChecklist.title'),
			moreInfoLink: MCP_DOCS_PAGE_URL,
		};

		// Instance-level MCP access is disabled - show action to enable it
		if (!isMcpAccessEnabled.value) {
			// Only show to admins if not ignored
			if (
				!canToggleInstanceMCPAccess.value ||
				suggestedActionSettings['instance-mcp-access']?.ignored
			) {
				return null;
			}

			return {
				...baseAction,
				id: 'instance-mcp-access',
				description: i18n.baseText('mcp.productionChecklist.instance.description'),
				completed: false,
			};
		}

		// Workflow-level MCP access (instance-level is enabled)
		if (suggestedActionSettings['workflow-mcp-access']?.ignored) {
			return null;
		}

		return {
			...baseAction,
			id: 'workflow-mcp-access',
			description: i18n.baseText('mcp.productionChecklist.workflow.description'),
			completed: workflowDocumentStore?.value?.settings?.availableInMCP ?? false,
		};
	}
});

async function loadWorkflowSettings() {
	if (workflowDocumentStore?.value?.workflowId) {
		cachedSettings.value = await workflowsCache.getMergedWorkflowSettings(
			workflowDocumentStore?.value.workflowId,
		);
	}
}

async function handleActionClick(actionId: string) {
	switch (actionId) {
		case 'evaluations':
			// Navigate to evaluations
			await router.push({
				name: VIEWS.EVALUATION_EDIT,
				params: { workflowId: workflowDocumentStore?.value?.workflowId },
			});
			break;
		case 'errorWorkflow':
		case 'timeSaved':
		case 'workflow-mcp-access':
			// Open workflow settings modal
			uiStore.openModal(WORKFLOW_SETTINGS_MODAL_KEY);
			break;
		case 'gatewayCredits':
			void openTopUp({ source: 'production_checklist' });
			break;
		case 'instance-mcp-access':
			// Open settings page
			await router.push({ name: MCP_SETTINGS_VIEW });
			break;
		default:
			break;
	}
	isPopoverOpen.value = false;
}

function isValidAction(action: string): action is ActionType {
	return actionTypes.some((type) => type === action);
}

async function handleIgnoreClick(actionId: string) {
	if (!isValidAction(actionId)) {
		return;
	}

	await workflowsCache.ignoreSuggestedAction(
		workflowDocumentStore?.value?.workflowId ?? '',
		actionId,
	);
	await loadWorkflowSettings();

	telemetry.track('user clicked ignore suggested action', {
		actionId,
	});
}

async function handleIgnoreAll() {
	const ignoreAllConfirmed = await message.confirm(
		i18n.baseText('workflowProductionChecklist.ignoreAllConfirmation.description'),
		i18n.baseText('workflowProductionChecklist.ignoreAllConfirmation.title'),
		{
			confirmButtonText: i18n.baseText('workflowProductionChecklist.ignoreAllConfirmation.confirm'),
		},
	);

	if (ignoreAllConfirmed === MODAL_CONFIRM) {
		// Ignore every action type, also the ones that this workflow does not show
		await workflowsCache.ignoreAllSuggestedActionsForAllWorkflows([...actionTypes]);
		await loadWorkflowSettings();

		telemetry.track('user clicked ignore suggested actions for all workflows');
	}
}

function openSuggestedActions() {
	isPopoverOpen.value = true;
}

function onPopoverOpened() {
	telemetry.track('user opened suggested actions checklist');
}

function handlePopoverOpenChange(open: boolean) {
	if (open) {
		isPopoverOpen.value = true;
		onPopoverOpened();
	} else if (!isActivationModalOpen.value) {
		isPopoverOpen.value = false;
	}
}

// With the publication service, activeVersionId flips optimistically when the
// publish request returns; whether the triggers actually registered arrives
// later as a lifecycle push. Only count the workflow as activated once the
// lifecycle confirms it, so a failed publish never auto-opens the checklist
// (ADO-4969). Without the service, activation is synchronous and
// activeVersionId is already authoritative (the lifecycle stays 'idle' there).
const isConfirmedActive = computed(() => {
	if (!workflowDocumentStore?.value?.activeVersionId) {
		return false;
	}

	if (settingsStore.isWorkflowPublicationServiceEnabled) {
		return workflowDocumentStore.value.publicationStatus === 'published';
	}

	return true;
});

const { item: gatewayCreditsItem } = useProductionChecklistCreditsItem({
	workflowId: () => workflowDocumentStore?.value?.workflowId,
	nodes: () => nodes.value,
	isPublished: () => isConfirmedActive.value,
});

// Set when an activation arrives while auto-open is disabled. firstActivatedAt
// stays unset, and the activation is handled once auto-open is enabled again.
let hasDeferredActivation = false;

async function handleConfirmedActivation() {
	const workflowId = workflowDocumentStore?.value?.workflowId ?? '';
	// Make sure the checklist opens only on the first activation, also when the
	// workflow loads as active before onMounted has read the cache.
	const { firstActivatedAt } = await workflowsCache.getWorkflowSettings(workflowId);

	// Auto-open can be disabled while the settings load, e.g. after a route change
	if (props.disableAutoOpen) {
		hasDeferredActivation = true;
		return;
	}

	if (!firstActivatedAt && isAnyModalOpen.value) {
		// Defer opening until any open modal closes so the popover doesn't paint
		// over it. Record the first activation only when the popover opens.
		const stop = watch(isAnyModalOpen, async (isOpen) => {
			if (isOpen) {
				return;
			}

			stop();
			if (props.disableAutoOpen) {
				hasDeferredActivation = true;
				return;
			}

			openSuggestedActions();
			await workflowsCache.updateFirstActivatedAt(workflowId);
		});
		return;
	}

	if (!firstActivatedAt) {
		setTimeout(() => {
			openSuggestedActions();
		}, 0); // Ensure UI is ready and availableActions.length > 0
	}

	// Update firstActivatedAt after opening popover
	await workflowsCache.updateFirstActivatedAt(workflowId);
}

// Watch for workflow activation
watch(isConfirmedActive, async (isActive, wasActive) => {
	if (!isActive || wasActive) {
		return;
	}

	if (props.disableAutoOpen) {
		hasDeferredActivation = true;
		return;
	}

	await handleConfirmedActivation();
});

watch(
	() => props.disableAutoOpen,
	async (isDisabled) => {
		if (isDisabled || !hasDeferredActivation) {
			return;
		}

		hasDeferredActivation = false;
		if (isConfirmedActive.value) {
			await handleConfirmedActivation();
		}
	},
);

onMounted(async () => {
	await loadWorkflowSettings();
});

// Whether the checklist has anything to show, so hosts can gate their entry
// point on it. Completed actions still count: the checklist stays reachable.
const hasActions = computed(() => availableActions.value.length > 0);

defineExpose({ open: openSuggestedActions, hasActions });
</script>

<template>
	<N8nSuggestedActions
		v-if="availableActions.length > 0"
		:open="isPopoverOpen"
		:hide-trigger="hideTrigger"
		:title="i18n.baseText('workflowProductionChecklist.title')"
		:actions="availableActions"
		:ignore-all-label="i18n.baseText('workflowProductionChecklist.turnOffWorkflowSuggestions')"
		:notice="
			isProtectedEnvironment ? i18n.baseText('workflowProductionChecklist.readOnlyNotice') : ''
		"
		popover-alignment="start"
		:popover-side-offset="0"
		@action-click="handleActionClick"
		@ignore-click="handleIgnoreClick"
		@ignore-all="handleIgnoreAll"
		@update:open="handlePopoverOpenChange"
	/>
</template>
