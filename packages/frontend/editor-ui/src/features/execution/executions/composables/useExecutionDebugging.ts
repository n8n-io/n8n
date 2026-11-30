import { h, computed, getCurrentScope, onScopeDispose, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import { useAiSimulatedDataGuard } from '@/app/composables/useAiSimulatedDataGuard';
import { useMessage } from '@/app/composables/useMessage';
import { useToast } from '@n8n/composables/useToast';
import { EnterpriseEditionFeature, MODAL_CONFIRM, VIEWS } from '@/app/constants';
import { DEBUG_PAYWALL_MODAL_KEY } from '@/features/execution/executions/executions.constants';
import type { INodeUi } from '@/Interface';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import {
	createWorkflowDocumentId,
	injectWorkflowDocumentStore,
	useExistingWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import {
	useCollaborationStore,
	type WriteLockState,
} from '@/features/collaboration/collaboration/collaboration.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useRootStore } from '@n8n/stores/useRootStore';
import { isFullExecutionResponse } from '@/app/utils/typeGuards';
import { sanitizeHtml } from '@/app/utils/htmlUtils';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { isTrimmedNodeExecutionData } from 'n8n-workflow';

export const useExecutionDebugging = () => {
	const telemetry = useTelemetry();

	const router = useRouter();
	const i18n = useI18n();
	const message = useMessage();
	const aiSimulatedDataGuard = useAiSimulatedDataGuard();
	const toast = useToast();
	const workflowsStore = useWorkflowsStore();
	const workflowsListStore = useWorkflowsListStore();
	const workflowDocumentStore = injectWorkflowDocumentStore();
	const sourceControlStore = useSourceControlStore();
	const collaborationStore = useCollaborationStore();
	const settingsStore = useSettingsStore();
	const uiStore = useUIStore();
	const { markStateDirty } = uiStore;

	const pageRedirectionHelper = usePageRedirectionHelper();

	const isDebugEnabled = computed(
		() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.DebugInEditor],
	);

	const getNotEditableReason = (
		targetWorkflowId?: string,
		collaborationLockState?: WriteLockState,
	): string | undefined => {
		const resolvedWorkflowId = targetWorkflowId || workflowDocumentStore.value.workflowId;
		const documentStore =
			!targetWorkflowId || workflowDocumentStore.value.workflowId === targetWorkflowId
				? workflowDocumentStore.value
				: useExistingWorkflowDocumentStore(createWorkflowDocumentId(targetWorkflowId));
		const workflow = resolvedWorkflowId
			? workflowsListStore.getWorkflowById(resolvedWorkflowId)
			: undefined;
		const scopes =
			documentStore && documentStore.scopes.length > 0 ? documentStore.scopes : workflow?.scopes;

		if (!getResourcePermissions(scopes).workflow.update) {
			return i18n.baseText('executionsList.debug.button.noPermission.tooltip');
		}
		if (sourceControlStore.preferences.branchReadOnly) {
			return i18n.baseText('executionsList.debug.button.readOnlyEnv.tooltip');
		}
		if (documentStore?.isArchived || workflow?.isArchived) {
			return i18n.baseText('executionsList.debug.button.archived.tooltip');
		}
		if (collaborationStore.shouldBeReadOnly) {
			return collaborationStore.isCurrentUserWriter
				? i18n.baseText('executionsList.debug.button.collaborationReadOnlyAnotherTab.tooltip')
				: i18n.baseText('executionsList.debug.button.collaborationReadOnly.tooltip');
		}
		if (collaborationLockState?.lockStateUnavailable) {
			return i18n.baseText('nodeView.showMessage.debug.notEditable.lockCheckFailed');
		}
		if (collaborationLockState?.shouldBeReadOnly) {
			return collaborationLockState.isCurrentUserWriter
				? i18n.baseText('executionsList.debug.button.collaborationReadOnlyAnotherTab.tooltip')
				: i18n.baseText('executionsList.debug.button.collaborationReadOnly.tooltip');
		}
		return undefined;
	};

	let applyExecutionInvocationId = 0;

	const invalidatePendingExecutionData = (): void => {
		applyExecutionInvocationId++;
	};

	const getRouteDebugKey = (): string | null => {
		const currentRoute = router.currentRoute?.value;
		if (!currentRoute || currentRoute.name !== VIEWS.EXECUTION_DEBUG) {
			return null;
		}
		const rawWorkflowId = currentRoute.params?.workflowId;
		const routeWorkflowId = Array.isArray(rawWorkflowId) ? rawWorkflowId[0] : rawWorkflowId;
		const rawExecutionId = currentRoute.params?.executionId;
		const routeExecutionId = Array.isArray(rawExecutionId) ? rawExecutionId[0] : rawExecutionId;
		return `${routeWorkflowId ?? ''}:${routeExecutionId ?? ''}`;
	};

	if (getCurrentScope()) {
		watch(
			getRouteDebugKey,
			(newKey, oldKey) => {
				if (oldKey !== null && newKey !== oldKey) {
					invalidatePendingExecutionData();
				}
			},
			{ flush: 'sync' },
		);
		onScopeDispose(invalidatePendingExecutionData);
	}

	const isStillOnTargetDebugRoute = (
		targetWorkflowId: string,
		executionId: string,
		invocationId: number,
	): boolean => {
		if (
			invocationId !== applyExecutionInvocationId ||
			!targetWorkflowId ||
			workflowDocumentStore.value.workflowId !== targetWorkflowId
		) {
			return false;
		}
		const currentRoute = router.currentRoute?.value;
		if (currentRoute) {
			const rawRouteWorkflowId = currentRoute.params?.workflowId;
			const routeWorkflowId = Array.isArray(rawRouteWorkflowId)
				? rawRouteWorkflowId[0]
				: rawRouteWorkflowId;
			if (
				currentRoute.name !== VIEWS.EXECUTION_DEBUG ||
				currentRoute.params?.executionId !== executionId ||
				(routeWorkflowId !== undefined && routeWorkflowId !== targetWorkflowId)
			) {
				return false;
			}
		}
		return true;
	};

	const redirectIfNotEditable = async (
		executionId: string,
		targetWorkflowId: string,
		invocationId: number,
	): Promise<boolean> => {
		if (!isStillOnTargetDebugRoute(targetWorkflowId, executionId, invocationId)) {
			return true;
		}

		let notEditableReason = getNotEditableReason(targetWorkflowId);
		if (!notEditableReason) {
			const collaborationLockState =
				await collaborationStore.ensureWriteLockState(targetWorkflowId);
			// Re-check after awaiting: navigation may have swapped the active workflow,
			// left debug view, or superseded this invocation.
			if (!isStillOnTargetDebugRoute(targetWorkflowId, executionId, invocationId)) {
				return true;
			}
			notEditableReason = getNotEditableReason(targetWorkflowId, collaborationLockState);
		}

		if (!notEditableReason) {
			return false;
		}

		// The preview disables the button and the command bar hides the action,
		// but a pasted debug URL or a mid-import state change can still reach here.
		toast.showToast({
			title: i18n.baseText('nodeView.showMessage.debug.notEditable.title'),
			message: notEditableReason,
			type: 'warning',
		});
		await router.replace({
			name: VIEWS.EXECUTION_PREVIEW,
			params: { workflowId: targetWorkflowId, executionId },
		});
		return true;
	};

	const applyExecutionData = async (executionId: string): Promise<void> => {
		const invocationId = ++applyExecutionInvocationId;
		const targetWorkflowId = workflowDocumentStore.value.workflowId;
		if (await redirectIfNotEditable(executionId, targetWorkflowId, invocationId)) {
			return;
		}

		let execution = await workflowsStore.getExecution(executionId);
		if (!isStillOnTargetDebugRoute(targetWorkflowId, executionId, invocationId)) {
			return;
		}

		// getExecution sends no redaction flag, so it always returns the policy-redacted
		// payload: every item is an empty placeholder that would overwrite real node data.
		const redactionInfo = execution?.data?.redactionInfo;
		if (redactionInfo?.isRedacted) {
			if (!redactionInfo.canReveal) {
				// The preview disables the button for this, but the command bar and a pasted
				// debug URL both reach here directly.
				toast.showToast({
					title: i18n.baseText('nodeView.showMessage.debug.redacted.title'),
					message: i18n.baseText('executionsList.debug.button.redacted.tooltip'),
					type: 'warning',
				});
				await router.push({
					name: VIEWS.EXECUTION_PREVIEW,
					params: { workflowId: targetWorkflowId, executionId },
				});
				return;
			}

			// An unpermitted reveal request fails and records an audit event, so only ask
			// for one when canReveal says it will succeed.
			const unredacted = await workflowsStore.fetchExecutionDataById(executionId, {
				redactExecutionData: false,
			});
			if (unredacted?.data) {
				execution = unredacted;
			}
		}

		if (await redirectIfNotEditable(executionId, targetWorkflowId, invocationId)) {
			return;
		}

		const workflowNodes = workflowDocumentStore.value.allNodes;

		if (!execution?.data?.resultData) {
			return;
		}

		const { runData, pinData = {} } = execution.data.resultData;

		const executionNodeNames = Object.keys(runData);
		const missingNodeNames = executionNodeNames.filter(
			(name) => !workflowNodes.some((node) => node.name === name),
		);

		// Using the pinned data of the workflow to check if the node is pinned
		// because workflowsStore.getCurrentWorkflow() returns a cached workflow without the updated pinned data
		const workflowPinnedNodeNames = Object.keys(workflowDocumentStore.value.pinnedDataByNodeName);
		const executionDataNodeNames = new Set([...executionNodeNames, ...Object.keys(pinData)]);
		const matchingPinnedNodeNames = [...executionDataNodeNames].filter((name) =>
			workflowPinnedNodeNames.includes(name),
		);

		if (matchingPinnedNodeNames.length > 0) {
			const confirmMessage = h('p', [
				i18n.baseText('nodeView.confirmMessage.debug.message'),
				h(
					'ul',
					{ class: 'mt-l ml-l' },
					matchingPinnedNodeNames.map((name) => h('li', sanitizeHtml(name))),
				),
			]);

			const overWritePinnedDataConfirm = await message.confirm(
				confirmMessage,
				i18n.baseText('nodeView.confirmMessage.debug.headline'),
				{
					type: 'warning',
					confirmButtonText: i18n.baseText('nodeView.confirmMessage.debug.confirmButtonText'),
					cancelButtonText: i18n.baseText('nodeView.confirmMessage.debug.cancelButtonText'),

					customClass: 'matching-pinned-nodes-confirmation',
				},
			);

			if (!isStillOnTargetDebugRoute(targetWorkflowId, executionId, invocationId)) {
				return;
			}

			if (overWritePinnedDataConfirm !== MODAL_CONFIRM) {
				await router.push({
					name: VIEWS.EXECUTION_PREVIEW,
					params: { workflowId: targetWorkflowId, executionId },
				});
				return;
			}

			if (await redirectIfNotEditable(executionId, targetWorkflowId, invocationId)) {
				return;
			}
		}

		// Pin data of all nodes which do not have a parent node
		let pinnableNodes = workflowNodes.filter(
			(node: INodeUi) => !workflowDocumentStore.value.getParentNodes(node.name).length,
		);

		// Data this execution recorded for AI-simulated nodes is fabricated —
		// copying it to the editor pins fake data, so it needs an explicit opt-in.
		const simulatedPinnableNodes = pinnableNodes.filter((node) =>
			aiSimulatedDataGuard.isSimulatedNodeOutput(executionId, node.name),
		);
		if (simulatedPinnableNodes.length > 0) {
			const adopted = await aiSimulatedDataGuard.confirmAdoption();
			if (await redirectIfNotEditable(executionId, targetWorkflowId, invocationId)) {
				return;
			}
			if (!adopted) {
				const simulatedNames = new Set(simulatedPinnableNodes.map((node) => node.name));
				pinnableNodes = pinnableNodes.filter((node) => !simulatedNames.has(node.name));
			}
		}

		// Apply mutations after every async guard and confirmation completes so a
		// mid-import redirect cannot leave partially imported editor state behind.
		matchingPinnedNodeNames.forEach((name) => {
			workflowDocumentStore.value.unpinNodeData(name);
		});

		// Set execution data
		workflowDocumentStore.value.resetAllNodesIssues();
		useWorkflowExecutionStateStore(workflowDocumentStore.value.documentId).setWorkflowExecutionData(
			execution,
		);

		let pinnings = 0;

		pinnableNodes.forEach((node: INodeUi) => {
			const taskData = runData[node.name]?.[0];
			if (taskData?.data?.main) {
				// Get the first main output that has data, preserving all execution data including binary
				const nodeData = taskData.data.main.find((output) => output && output.length > 0);
				if (nodeData) {
					// Pinning a placeholder would round-trip it through the next manual run and persist it to DB.
					if (isTrimmedNodeExecutionData(nodeData)) {
						return;
					}
					pinnings++;
					workflowDocumentStore.value.pinNodeData(node.name, nodeData);

					// Clear dirtiness timestamps so nodes don't appear dirty after restoration.
					// The old pinData({ isRestoration: true }) handled this internally.
					workflowDocumentStore.value.clearPinnedDataTimestamps(node.name);
				}
			}
		});

		if (pinnings > 0 || matchingPinnedNodeNames.length > 0) {
			markStateDirty();
		}

		toast.showToast({
			title: i18n.baseText('nodeView.showMessage.debug.title'),
			message: i18n.baseText('nodeView.showMessage.debug.content'),
			type: 'info',
		});

		if (missingNodeNames.length) {
			toast.showToast({
				title: i18n.baseText('nodeView.showMessage.debug.missingNodes.title'),
				message: i18n.baseText('nodeView.showMessage.debug.missingNodes.content', {
					interpolate: { nodeNames: missingNodeNames.join(', ') },
				}),
				type: 'warning',
			});
		}

		telemetry.track('User clicked debug execution button', {
			instance_id: useRootStore().instanceId,
			exec_status: isFullExecutionResponse(execution) ? execution.status : '',
			override_pinned_data: pinnableNodes.length === pinnings,
			all_exec_data_imported: missingNodeNames.length === 0,
		});
	};

	const handleDebugLinkClick = (event: Event): void => {
		if (!isDebugEnabled.value) {
			uiStore.openModalWithData({
				name: DEBUG_PAYWALL_MODAL_KEY,
				data: {
					title: i18n.baseText('executionsList.debug.paywall.title'),
					footerButtonAction: () => {
						uiStore.closeModal(DEBUG_PAYWALL_MODAL_KEY);
						void pageRedirectionHelper.goToUpgrade('debug', 'upgrade-debug');
					},
				},
			});
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		useWorkflowExecutionStateStore(
			createWorkflowDocumentId(workflowsStore.workflowId),
		).setIsInDebugMode(false);
	};

	return {
		applyExecutionData,
		getNotEditableReason,
		handleDebugLinkClick,
		invalidatePendingExecutionData,
	};
};
