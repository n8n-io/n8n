import { describe, it, expect, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { mock } from 'vitest-mock-extended';
import {
	continueEvaluationLoop,
	executionFinished,
	getRunExecutionData,
	handleExecutionFinishedWithSuccessOrOther,
	handleExecutionFinishedWithErrorOrCanceled,
	refreshWalletAfterBilledRun,
	type SimplifiedExecution,
} from './executionFinished';
import type {
	ExecutionError,
	ExecutionStatus,
	IRunExecutionData,
	ITaskData,
	INodeTypeDescription,
} from 'n8n-workflow';
import {
	createRunExecutionData,
	EVALUATION_TRIGGER_NODE_TYPE,
	WorkflowOperationError,
} from 'n8n-workflow';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import type { INodeUi, IWorkflowDb } from '@/Interface';
import type { Router } from 'vue-router';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { createExecutionDataId, useExecutionDataStore } from '@/app/stores/executionData.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useUIStore } from '@/app/stores/ui.store';
import { mockedStore } from '@/__tests__/utils';
import { useLogsStore } from '@/app/stores/logs.store';
import { useChatHubPanelStore } from '@/features/ai/chatHub/chatHubPanel.store';
import { CHAT_TRIGGER_NODE_TYPE } from '@/app/constants';
import { useGatewayCreditsTopUpNudgesStore } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { useReadyToRunStore } from '@/features/workflows/readyToRun/stores/readyToRun.store';
import { useBuilderStore } from '@/features/ai/assistant/builder.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRunWorkflow } from '@/app/composables/useRunWorkflow';
import { IN_PROGRESS_EXECUTION_ID } from '@/app/constants/placeholders';
import type { PushHandlerOptions } from './types';
// Experiment cleanup (169_clarify_publishing)
import { useClarifyPublishingStore } from '@/experiments/clarifyPublishing/stores/clarifyPublishing.store';
import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
// EOF Experiment cleanup

// Instantiates a store that derives the workflow id from the route. These tests run
// without a router, so resolve the id directly.
vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	return {
		useWorkflowId: () => computed(() => ''),
		useRouteWorkflowId: () => computed(() => ''),
	};
});

const documentId = createWorkflowDocumentId('1');
const opts: PushHandlerOptions = {
	router: mock<Router>(),
	documentId,
};

const mockShowMessage = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showMessage: mockShowMessage,
	}),
	isDroppedNotification: () => false,
}));

const mockShowPolicyViolationToast = vi.hoisted(() => vi.fn());

vi.mock('@/app/composables/usePolicyViolationToast', () => ({
	usePolicyViolationToast: () => ({ showPolicyViolationToast: mockShowPolicyViolationToast }),
}));

vi.mock('@/app/composables/useDocumentTitle', () => ({
	useDocumentTitle: () => ({
		setDocumentTitle: vi.fn(),
	}),
}));

const runWorkflow = vi.fn();

vi.mock('@/app/composables/useRunWorkflow', () => ({
	useRunWorkflow: vi.fn(() => ({
		runWorkflow,
	})),
}));

vi.mock('@/features/ai/assistant/assistant.api', () => ({
	getGatewayUsage: vi.fn(async () => ({ entries: [], total: 0 })),
}));

// Workflow error nudge
const nudge = vi.hoisted(() => ({
	dismiss: vi.fn(),
	release: vi.fn(),
	trigger: vi.fn(),
}));

vi.mock('@/features/ai/instanceAi/workflowErrorNudge/composables/useWorkflowErrorNudge', () => ({
	WORKFLOW_ERROR_NUDGE_TOAST_CUSTOM_CLASS: 'content-toast workflow-error-nudge-toast',
	dismissWorkflowErrorNudge: nudge.dismiss,
	releaseWorkflowErrorNudge: nudge.release,
	useWorkflowErrorNudge: () => ({ triggerOnWorkflowError: nudge.trigger }),
}));

function stubWorkflowNodes(nodes: INodeUi[]) {
	vi.spyOn(useWorkflowDocumentStore(documentId), 'getSnapshot').mockReturnValue({
		nodes,
	} as IWorkflowDb);
}

describe('refreshWalletAfterBilledRun()', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	it('does nothing when the AI gateway is disabled', async () => {
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.isAiGatewayEnabled = false;
		const aiGatewayStore = mockedStore(useAiGatewayStore);

		await refreshWalletAfterBilledRun(documentId);

		expect(aiGatewayStore.fetchWallet).not.toHaveBeenCalled();
	});

	it('does not refresh the wallet when no node used a managed credential', async () => {
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.isAiGatewayEnabled = true;
		const aiGatewayStore = mockedStore(useAiGatewayStore);
		aiGatewayStore.hasGatewayManagedCredential.mockReturnValue(false);
		stubWorkflowNodes([mock<INodeUi>({ disabled: false })]);

		await refreshWalletAfterBilledRun(documentId);

		expect(aiGatewayStore.fetchWallet).not.toHaveBeenCalled();
	});

	it('force-refreshes the wallet when a node used a managed credential', async () => {
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.isAiGatewayEnabled = true;
		const aiGatewayStore = mockedStore(useAiGatewayStore);
		aiGatewayStore.hasGatewayManagedCredential.mockReturnValue(true);
		stubWorkflowNodes([mock<INodeUi>({ disabled: false })]);

		await refreshWalletAfterBilledRun(documentId);

		expect(aiGatewayStore.fetchWallet).toHaveBeenCalledWith({ force: true });
	});
});

describe('continueEvaluationLoop()', () => {
	beforeEach(() => {
		vi.resetAllMocks();
	});

	it('should call runWorkflow() if workflow has eval trigger that executed successfully with rows left', () => {
		setActivePinia(createTestingPinia());

		const evalTriggerNodeName = 'eval-trigger';
		const evalTriggerNodeData = mock<ITaskData>({
			data: {
				main: [
					[
						{
							json: {
								row_number: 1,
								_rowsLeft: 1,
								header1: 'value1',
							},
						},
					],
				],
			},
		});
		const execution = mock<SimplifiedExecution>({
			status: 'success',
			workflowData: {
				nodes: [
					mock<INodeUi>({
						type: EVALUATION_TRIGGER_NODE_TYPE,
						name: evalTriggerNodeName,
					}),
				],
			},
			data: {
				resultData: {
					runData: {
						[evalTriggerNodeName]: [evalTriggerNodeData],
					},
				},
			},
		});

		continueEvaluationLoop(execution, opts);

		expect(runWorkflow).toHaveBeenCalledWith({
			triggerNode: evalTriggerNodeName,
			nodeData: evalTriggerNodeData,
			rerunTriggerNode: true,
		});
		// The rerun must be bound to the document whose execution just finished (not the
		// globally-current workflow) so it serializes and saves the correct workflow.
		const runWorkflowOptions = vi.mocked(useRunWorkflow).mock.calls.at(-1)?.[0];
		expect(runWorkflowOptions?.workflowDocumentStore?.value.documentId).toBe(documentId);
	});

	it('should not call runWorkflow() if workflow execution status is not success', () => {
		const execution = mock<SimplifiedExecution>({
			status: 'error',
			workflowData: {
				nodes: [
					mock<INodeUi>({
						type: EVALUATION_TRIGGER_NODE_TYPE,
						name: 'eval-trigger',
					}),
				],
			},
			data: {
				resultData: {
					runData: {},
				},
			},
		});

		continueEvaluationLoop(execution, opts);

		expect(runWorkflow).not.toHaveBeenCalled();
	});

	it('should not call runWorkflow() if eval trigger node does not exist in workflow', () => {
		const execution = mock<SimplifiedExecution>({
			status: 'success',
			workflowData: {
				nodes: [],
			},
			data: {
				resultData: {
					runData: {},
				},
			},
		});

		continueEvaluationLoop(execution, opts);

		expect(runWorkflow).not.toHaveBeenCalled();
	});

	it('should not call runWorkflow() if eval trigger node exists but has no run data', () => {
		const evalTriggerNodeName = 'eval-trigger';
		const execution = mock<SimplifiedExecution>({
			status: 'success',
			workflowData: {
				nodes: [
					mock<INodeUi>({
						type: EVALUATION_TRIGGER_NODE_TYPE,
						name: evalTriggerNodeName,
					}),
				],
			},
			data: {
				resultData: {
					runData: {},
				},
			},
		});

		continueEvaluationLoop(execution, opts);

		expect(runWorkflow).not.toHaveBeenCalled();
	});

	it('should not call runWorkflow() if eval trigger node run data has no rows left', () => {
		const evalTriggerNodeName = 'eval-trigger';
		const evalTriggerNodeData = mock<ITaskData>({
			data: {
				main: [
					[
						{
							json: {
								row_number: 1,
								_rowsLeft: 0,
								header1: 'value1',
							},
						},
					],
				],
			},
		});
		const execution = mock<SimplifiedExecution>({
			status: 'success',
			workflowData: {
				nodes: [
					mock<INodeUi>({
						type: EVALUATION_TRIGGER_NODE_TYPE,
						name: evalTriggerNodeName,
					}),
				],
			},
			data: {
				resultData: {
					runData: {
						[evalTriggerNodeName]: [evalTriggerNodeData],
					},
				},
			},
		});

		continueEvaluationLoop(execution, opts);

		expect(runWorkflow).not.toHaveBeenCalled();
	});
});

describe('getRunExecutionData()', () => {
	it('should preserve pushRef from execution data', () => {
		const execution = mock<SimplifiedExecution>({
			data: {
				pushRef: 'test-push-ref-12345',
				resultData: {
					runData: {},
				},
			},
		});

		const result = getRunExecutionData(execution);

		expect(result.pushRef).toBe('test-push-ref-12345');
	});

	it('should handle missing pushRef gracefully', () => {
		const execution = mock<SimplifiedExecution>({
			data: {
				resultData: {
					runData: {},
				},
			},
		});

		const result = getRunExecutionData(execution);

		expect(result.pushRef).toBeUndefined();
	});
});

describe('executionFinished', () => {
	beforeEach(() => {
		const pinia = createTestingPinia();
		setActivePinia(pinia);
	});

	it('should clear lastAddedExecutingNode when execution is finished', async () => {
		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		workflowExecutionStateStore.executingNode.lastAddedExecutingNode = 'test-node';

		await executionFinished(
			{
				type: 'executionFinished',
				data: {
					executionId: '1',
					workflowId: '1',
					status: 'success',
				},
			},
			opts,
		);

		expect(workflowExecutionStateStore.executingNode.lastAddedExecutingNode).toBeNull();
	});

	describe('ready-to-run AI workflow tracking', () => {
		it('should track successful execution of ready-to-run-ai-workflow', async () => {
			setActivePinia(createTestingPinia());

			const workflowsListStore = useWorkflowsListStore();
			const readyToRunStore = useReadyToRunStore();

			vi.spyOn(
				useWorkflowExecutionStateStore(documentId),
				'activeExecutionId',
				'get',
			).mockReturnValue('123');
			vi.spyOn(workflowsListStore, 'getWorkflowById').mockReturnValue({
				id: '1',
				name: 'Test Workflow',
				meta: { templateId: 'ready-to-run-ai-workflow' },
			} as IWorkflowDb);

			const trackExecuteAiWorkflowSuccess = vi.spyOn(
				readyToRunStore,
				'trackExecuteAiWorkflowSuccess',
			);

			await executionFinished(
				{
					type: 'executionFinished',
					data: {
						executionId: '123',
						workflowId: '1',
						status: 'success',
					},
				},
				opts,
			);

			expect(trackExecuteAiWorkflowSuccess).toHaveBeenCalled();
		});

		it('should track failed execution of ready-to-run-ai-workflow', async () => {
			setActivePinia(createTestingPinia());

			const workflowsListStore = useWorkflowsListStore();
			const readyToRunStore = useReadyToRunStore();

			vi.spyOn(
				useWorkflowExecutionStateStore(documentId),
				'activeExecutionId',
				'get',
			).mockReturnValue('123');
			vi.spyOn(workflowsListStore, 'getWorkflowById').mockReturnValue({
				id: '1',
				name: 'Test Workflow',
				meta: { templateId: 'ready-to-run-ai-workflow' },
			} as IWorkflowDb);

			const trackExecuteAiWorkflow = vi.spyOn(readyToRunStore, 'trackExecuteAiWorkflow');

			await executionFinished(
				{
					type: 'executionFinished',
					data: {
						executionId: '123',
						workflowId: '1',
						status: 'error',
					},
				},
				opts,
			);

			expect(trackExecuteAiWorkflow).toHaveBeenCalledWith('error');
		});

		it('should track execution of ready-to-run-ai-workflow-v5', async () => {
			setActivePinia(createTestingPinia());

			const workflowsListStore = useWorkflowsListStore();
			const readyToRunStore = useReadyToRunStore();

			vi.spyOn(
				useWorkflowExecutionStateStore(documentId),
				'activeExecutionId',
				'get',
			).mockReturnValue('123');
			vi.spyOn(workflowsListStore, 'getWorkflowById').mockReturnValue({
				id: '1',
				name: 'Test Workflow',
				meta: { templateId: 'ready-to-run-ai-workflow-v5' },
			} as IWorkflowDb);

			const trackExecuteAiWorkflowSuccess = vi.spyOn(
				readyToRunStore,
				'trackExecuteAiWorkflowSuccess',
			);

			await executionFinished(
				{
					type: 'executionFinished',
					data: {
						executionId: '123',
						workflowId: '1',
						status: 'success',
					},
				},
				opts,
			);

			expect(trackExecuteAiWorkflowSuccess).toHaveBeenCalled();
		});

		it('should track execution of ready-to-run-ai-workflow-v6', async () => {
			setActivePinia(createTestingPinia());

			const workflowsListStore = useWorkflowsListStore();
			const readyToRunStore = useReadyToRunStore();

			vi.spyOn(
				useWorkflowExecutionStateStore(documentId),
				'activeExecutionId',
				'get',
			).mockReturnValue('123');
			vi.spyOn(workflowsListStore, 'getWorkflowById').mockReturnValue({
				id: '1',
				name: 'Test Workflow',
				meta: { templateId: 'ready-to-run-ai-workflow-v6' },
			} as IWorkflowDb);

			const trackExecuteAiWorkflow = vi.spyOn(readyToRunStore, 'trackExecuteAiWorkflow');

			await executionFinished(
				{
					type: 'executionFinished',
					data: {
						executionId: '123',
						workflowId: '1',
						status: 'canceled',
					},
				},
				opts,
			);

			expect(trackExecuteAiWorkflow).toHaveBeenCalledWith('canceled');
		});

		it('should not track execution for non-ready-to-run workflows', async () => {
			setActivePinia(createTestingPinia());

			const workflowsListStore = useWorkflowsListStore();
			const readyToRunStore = useReadyToRunStore();

			vi.spyOn(
				useWorkflowExecutionStateStore(documentId),
				'activeExecutionId',
				'get',
			).mockReturnValue('123');
			vi.spyOn(workflowsListStore, 'getWorkflowById').mockReturnValue({
				id: '1',
				name: 'Test Workflow',
				meta: { templateId: 'some-other-template' },
			} as IWorkflowDb);

			const trackExecuteAiWorkflowSuccess = vi.spyOn(
				readyToRunStore,
				'trackExecuteAiWorkflowSuccess',
			);
			const trackExecuteAiWorkflow = vi.spyOn(readyToRunStore, 'trackExecuteAiWorkflow');

			await executionFinished(
				{
					type: 'executionFinished',
					data: {
						executionId: '123',
						workflowId: '1',
						status: 'success',
					},
				},
				opts,
			);

			expect(trackExecuteAiWorkflowSuccess).not.toHaveBeenCalled();
			expect(trackExecuteAiWorkflow).not.toHaveBeenCalled();
		});
	});

	it('should set active execution id to undefined when execution data is not stored', async () => {
		setActivePinia(createTestingPinia());

		const workflowsListStore = mockedStore(useWorkflowsListStore);
		const uiStore = mockedStore(useUIStore);
		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);

		vi.spyOn(workflowExecutionStateStore, 'activeExecutionId', 'get').mockReturnValue('123');

		vi.spyOn(workflowsListStore, 'getWorkflowById').mockReturnValue({
			id: '1',
			name: 'Test Workflow',
			nodes: [],
			connections: {},
			active: false,
			settings: {},
		} as unknown as ReturnType<typeof workflowsListStore.getWorkflowById>);

		vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue(null);

		const setProcessingExecutionResultsSpy = vi.spyOn(uiStore, 'setProcessingExecutionResults');

		await executionFinished(
			{
				type: 'executionFinished',
				data: {
					executionId: '123',
					workflowId: '1',
					status: 'error',
				},
			},
			opts,
		);

		// Verify that setActiveExecutionId was called with undefined
		expect(workflowExecutionStateStore.setActiveExecutionId).toHaveBeenCalledWith(undefined);

		// Verify that processing was set to false
		expect(setProcessingExecutionResultsSpy).toHaveBeenCalledWith(false);

		expect(runWorkflow).not.toHaveBeenCalled();
	});

	it('should clear executing node queue even when fetchExecutionData returns undefined', async () => {
		setActivePinia(createTestingPinia());

		const workflowsListStore = mockedStore(useWorkflowsListStore);
		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		const clearNodeExecutionQueue = vi.spyOn(
			workflowExecutionStateStore.executingNode,
			'clearNodeExecutionQueue',
		);

		vi.spyOn(workflowExecutionStateStore, 'activeExecutionId', 'get').mockReturnValue('123');

		vi.spyOn(workflowsListStore, 'getWorkflowById').mockReturnValue({
			id: '1',
			name: 'Test Workflow',
			nodes: [],
			connections: {},
			active: false,
			settings: {},
		} as unknown as ReturnType<typeof workflowsListStore.getWorkflowById>);

		// Simulate the iframe scenario: fetch returns no data
		vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue(null);

		await executionFinished(
			{
				type: 'executionFinished',
				data: {
					executionId: '123',
					workflowId: '1',
					status: 'success',
				},
			},
			opts,
		);

		// The executing node queue must be cleared so nodes don't stay stuck
		// with a spinner after the execution finishes.
		expect(clearNodeExecutionQueue).toHaveBeenCalled();
	});

	it('should clear executing node queue when activeExecutionId is undefined (iframe preview)', async () => {
		setActivePinia(createTestingPinia());

		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		const clearNodeExecutionQueue = vi.spyOn(
			workflowExecutionStateStore.executingNode,
			'clearNodeExecutionQueue',
		);
		// In iframe preview after resetWorkspace, activeExecutionId is undefined by default.

		await executionFinished(
			{
				type: 'executionFinished',
				data: {
					executionId: '123',
					workflowId: '1',
					status: 'success',
				},
			},
			opts,
		);

		// Even when activeExecutionId is undefined (iframe early return),
		// the executing node queue must be cleared.
		expect(clearNodeExecutionQueue).toHaveBeenCalled();
	});

	it('ignores a finish for an execution this document is not tracking', async () => {
		setActivePinia(createTestingPinia());

		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		const workflowsStore = useWorkflowsStore();
		// This document is tracking a different execution (e.g. a concurrent
		// scheduled run of the same workflow finished). Even though the workflow id
		// matches, the finish must not clear this document's active execution nor its
		// per-node spinner queue.
		vi.spyOn(workflowExecutionStateStore, 'activeExecutionId', 'get').mockReturnValue('our-exec');
		workflowExecutionStateStore.executingNode.lastAddedExecutingNode = 'busy-node';
		const clearNodeExecutionQueue = vi.spyOn(
			workflowExecutionStateStore.executingNode,
			'clearNodeExecutionQueue',
		);
		const fetchSpy = vi.spyOn(workflowsStore, 'fetchExecutionDataById');

		await executionFinished(
			{
				type: 'executionFinished',
				data: { executionId: 'foreign-exec', workflowId: '1', status: 'success' },
			},
			opts,
		);

		expect(fetchSpy).not.toHaveBeenCalled();
		expect(workflowExecutionStateStore.setActiveExecutionId).not.toHaveBeenCalled();
		expect(clearNodeExecutionQueue).not.toHaveBeenCalled();
		expect(workflowExecutionStateStore.executingNode.lastAddedExecutingNode).toBe('busy-node');
	});

	it('processes a pending finish (null active) when the workflow id matches', async () => {
		setActivePinia(createTestingPinia());

		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		const workflowsStore = useWorkflowsStore();
		// The finish raced ahead of executionStarted: active is still pending (null).
		// Fall back to the workflow id so our own run's finish isn't dropped.
		vi.spyOn(workflowExecutionStateStore, 'activeExecutionId', 'get').mockReturnValue(null);
		const fetchSpy = vi.spyOn(workflowsStore, 'fetchExecutionDataById').mockResolvedValue(null);

		await executionFinished(
			{
				type: 'executionFinished',
				data: { executionId: 'exec-x', workflowId: '1', status: 'error' },
			},
			opts,
		);

		expect(fetchSpy).toHaveBeenCalledWith('exec-x');
	});

	it.each(['error', 'success'] as const)(
		'applies fetched run data when a %s finish arrives while the execution is pending',
		async (status) => {
			setActivePinia(createTestingPinia({ stubActions: false }));

			const executionId = 'exec-raced';
			const nodeName = 'Break pairedItem chain';
			const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
			workflowExecutionStateStore.setWorkflowExecutionData({
				id: IN_PROGRESS_EXECUTION_ID,
				workflowId: '1',
				finished: false,
				mode: 'manual',
				status: 'running',
				startedAt: new Date(),
				createdAt: new Date(),
				workflowData: mock<IWorkflowDb>({ id: '1', nodes: [], connections: {} }),
				data: createRunExecutionData({ resultData: { runData: {} } }),
			});
			expect(workflowExecutionStateStore.activeExecutionId).toBeNull();

			const runData = {
				[nodeName]: [
					{
						executionStatus: 'success' as const,
						executionTime: 0,
						startTime: 0,
						executionIndex: 0,
						source: [],
						data: { main: [[{ json: { a: 1 } }, { json: { a: 2 } }]] },
					},
				],
			};
			vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue({
				id: executionId,
				workflowId: '1',
				finished: true,
				mode: 'manual',
				status,
				startedAt: new Date(),
				createdAt: new Date(),
				workflowData: mock<IWorkflowDb>({ id: '1', nodes: [], connections: {} }),
				data: createRunExecutionData({ resultData: { runData } }),
			});

			await executionFinished(
				{ type: 'executionFinished', data: { executionId, workflowId: '1', status } },
				opts,
			);

			expect(workflowExecutionStateStore.activeExecutionId).toBeUndefined();
			expect(workflowExecutionStateStore.displayedExecutionId).toBe(executionId);
			expect(
				useExecutionDataStore(createExecutionDataId(executionId)).getExecutionSnapshot()?.data
					?.resultData.runData[nodeName][0].data?.main[0],
			).toHaveLength(2);
		},
	);

	it('keeps fetched execution pin data available after a live execution finishes', async () => {
		setActivePinia(createTestingPinia({ stubActions: false }));

		const executionId = 'exec-with-pin-data';
		const nodeName = 'Get Berlin Weather';
		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		useExecutionDataStore(createExecutionDataId(executionId)).setExecution(
			mock<IExecutionResponse>({
				id: executionId,
				workflowId: '1',
				status: 'running',
				data: { resultData: { runData: {} } },
			}),
		);
		workflowExecutionStateStore.setActiveExecutionId(executionId);

		const fetchedExecution: IExecutionResponse = {
			id: executionId,
			workflowId: '1',
			finished: true,
			mode: 'manual',
			status: 'success',
			startedAt: new Date(),
			createdAt: new Date(),
			workflowData: mock<IWorkflowDb>({ id: '1', nodes: [], connections: {} }),
			data: createRunExecutionData({
				resultData: {
					lastNodeExecuted: nodeName,
					runData: {
						[nodeName]: [
							{
								executionStatus: 'success',
								executionTime: 0,
								startTime: 0,
								executionIndex: 0,
								source: [],
								data: { main: [[{ json: { ok: true } }]] },
							},
						],
					},
					pinData: {
						[nodeName]: [{ json: { source: 'verification-fixture' } }],
					},
				},
			}),
		};

		vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue(fetchedExecution);

		await executionFinished(
			{
				type: 'executionFinished',
				data: { executionId, workflowId: '1', status: 'success' },
			},
			opts,
		);

		expect(workflowExecutionStateStore.activeExecutionId).toBeUndefined();
		expect(workflowExecutionStateStore.displayedExecutionId).toBe(executionId);
		expect(workflowExecutionStateStore.activeExecutionPinDataByNodeName).toEqual({
			[nodeName]: [{ json: { source: 'verification-fixture' } }],
		});
	});

	it('shows the error toast when the fetched execution crashed', async () => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockShowMessage.mockClear();

		const executionId = 'crashed-exec';
		useWorkflowExecutionStateStore(documentId).setActiveExecutionId(executionId);
		const error = { message: 'Workflow crashed', name: 'WorkflowCrashedError' } as ExecutionError;
		vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue({
			id: executionId,
			workflowId: '1',
			finished: false,
			mode: 'manual',
			status: 'crashed',
			startedAt: new Date(),
			createdAt: new Date(),
			workflowData: mock<IWorkflowDb>({ id: '1', nodes: [], connections: {} }),
			data: createRunExecutionData({ resultData: { runData: {}, error } }),
		});

		await executionFinished(
			{
				type: 'executionFinished',
				data: { executionId, workflowId: '1', status: 'crashed' },
			},
			opts,
		);

		expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
	});

	it('processes a late finish for the execution this document just stopped', async () => {
		setActivePinia(createTestingPinia());

		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		const workflowsStore = useWorkflowsStore();
		// The stop poll already cleared the active id (the stop endpoint persists
		// `canceled` before the scaling-mode worker aborts), so the worker's late
		// finish only matches via the stopped-execution marker. It must still be
		// processed so trimmed run-data placeholders get backfilled from the API.
		vi.spyOn(workflowExecutionStateStore, 'activeExecutionId', 'get').mockReturnValue(undefined);
		vi.spyOn(workflowExecutionStateStore, 'stoppedExecutionId', 'get').mockReturnValue(
			'stopped-exec',
		);
		const fetchSpy = vi.spyOn(workflowsStore, 'fetchExecutionDataById').mockResolvedValue(null);

		await executionFinished(
			{
				type: 'executionFinished',
				data: { executionId: 'stopped-exec', workflowId: '1', status: 'canceled' },
			},
			opts,
		);

		// The marker is consumed before processing so a duplicate push is inert.
		expect(workflowExecutionStateStore.clearStoppedExecutionId).toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalledWith('stopped-exec');
	});

	it('ignores a finish that does not match the stopped-execution marker', async () => {
		setActivePinia(createTestingPinia());

		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		const workflowsStore = useWorkflowsStore();
		vi.spyOn(workflowExecutionStateStore, 'activeExecutionId', 'get').mockReturnValue(undefined);
		vi.spyOn(workflowExecutionStateStore, 'stoppedExecutionId', 'get').mockReturnValue(
			'stopped-exec',
		);
		const fetchSpy = vi.spyOn(workflowsStore, 'fetchExecutionDataById');

		await executionFinished(
			{
				type: 'executionFinished',
				data: { executionId: 'foreign-exec', workflowId: '1', status: 'success' },
			},
			opts,
		);

		expect(fetchSpy).not.toHaveBeenCalled();
		expect(workflowExecutionStateStore.clearStoppedExecutionId).not.toHaveBeenCalled();
	});

	it('does not let a stale stopped-execution marker hijack a newer run', async () => {
		setActivePinia(createTestingPinia());

		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		const workflowsStore = useWorkflowsStore();
		// A new run is being tracked; the old stopped execution's late finish must
		// be dropped (processing it would clear the new run's tracking).
		vi.spyOn(workflowExecutionStateStore, 'activeExecutionId', 'get').mockReturnValue('new-exec');
		vi.spyOn(workflowExecutionStateStore, 'stoppedExecutionId', 'get').mockReturnValue('old-exec');
		const fetchSpy = vi.spyOn(workflowsStore, 'fetchExecutionDataById');

		await executionFinished(
			{
				type: 'executionFinished',
				data: { executionId: 'old-exec', workflowId: '1', status: 'canceled' },
			},
			opts,
		);

		expect(fetchSpy).not.toHaveBeenCalled();
		expect(workflowExecutionStateStore.clearStoppedExecutionId).not.toHaveBeenCalled();
		expect(workflowExecutionStateStore.setActiveExecutionId).not.toHaveBeenCalled();
	});
});

describe('manual execution stats tracking', () => {
	beforeEach(() => {
		vi.resetAllMocks();
	});

	describe('handleExecutionFinishedWithSuccessOrOther', () => {
		it('increments success stats on successful execution', () => {
			setActivePinia(createTestingPinia());

			const builderStore = mockedStore(useBuilderStore);
			const incrementSpy = vi.spyOn(builderStore, 'incrementManualExecutionStats');

			handleExecutionFinishedWithSuccessOrOther(createWorkflowDocumentId(''), 'success', false);

			expect(incrementSpy).toHaveBeenCalledWith('success');
		});

		it('does not increment success stats when successToastAlreadyShown is true', () => {
			setActivePinia(createTestingPinia());

			const builderStore = mockedStore(useBuilderStore);
			const incrementSpy = vi.spyOn(builderStore, 'incrementManualExecutionStats');

			handleExecutionFinishedWithSuccessOrOther(createWorkflowDocumentId(''), 'success', true);

			expect(incrementSpy).not.toHaveBeenCalled();
		});

		it('does not increment stats for non-success status', () => {
			setActivePinia(createTestingPinia());

			const builderStore = mockedStore(useBuilderStore);
			const incrementSpy = vi.spyOn(builderStore, 'incrementManualExecutionStats');

			handleExecutionFinishedWithSuccessOrOther(createWorkflowDocumentId(''), 'error', false);

			expect(incrementSpy).not.toHaveBeenCalled();
		});
	});

	describe('toast messages', () => {
		beforeEach(() => {
			mockShowMessage.mockClear();
		});

		it('shows success toast when executed node has run data', () => {
			setActivePinia(createTestingPinia());

			const nodeTypesStore = mockedStore(useNodeTypesStore);
			const workflowExecutionStateStore = useWorkflowExecutionStateStore(
				createWorkflowDocumentId(''),
			);

			const nodeName = 'Send Telegram';
			vi.spyOn(workflowExecutionStateStore, 'activeExecution', 'get').mockReturnValue({
				executedNode: nodeName,
				data: {
					resultData: {
						runData: {
							[nodeName]: [mock<ITaskData>()],
						},
					},
				},
			} as unknown as IExecutionResponse);

			const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(''));
			workflowDocumentStore.setNodes([
				mock<INodeUi>({ name: nodeName, type: 'n8n-nodes-base.telegram', typeVersion: 1 }),
			]);

			nodeTypesStore.getNodeType = () =>
				mock<INodeTypeDescription>({ polling: undefined, group: [] });

			handleExecutionFinishedWithSuccessOrOther(createWorkflowDocumentId(''), 'success', false);

			expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
		});

		it('shows warning toast when executed node was not reached', () => {
			setActivePinia(createTestingPinia());

			const nodeTypesStore = mockedStore(useNodeTypesStore);
			const workflowExecutionStateStore = useWorkflowExecutionStateStore(
				createWorkflowDocumentId(''),
			);

			const nodeName = 'Send a text message';
			vi.spyOn(workflowExecutionStateStore, 'activeExecution', 'get').mockReturnValue({
				executedNode: nodeName,
				data: {
					resultData: {
						runData: {},
					},
				},
			} as unknown as IExecutionResponse);

			const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(''));
			workflowDocumentStore.setNodes([
				mock<INodeUi>({ name: nodeName, type: 'n8n-nodes-base.vonage', typeVersion: 1 }),
			]);

			nodeTypesStore.getNodeType = () =>
				mock<INodeTypeDescription>({ polling: undefined, group: [] });

			handleExecutionFinishedWithSuccessOrOther(createWorkflowDocumentId(''), 'success', false);

			expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
		});

		it('does not show warning toast when successToastAlreadyShown is true', () => {
			setActivePinia(createTestingPinia());

			const nodeTypesStore = mockedStore(useNodeTypesStore);
			const workflowExecutionStateStore = useWorkflowExecutionStateStore(
				createWorkflowDocumentId(''),
			);

			const nodeName = 'Send a text message';
			vi.spyOn(workflowExecutionStateStore, 'activeExecution', 'get').mockReturnValue({
				executedNode: nodeName,
				data: {
					resultData: {
						runData: {},
					},
				},
			} as unknown as IExecutionResponse);

			const docStore2 = useWorkflowDocumentStore(createWorkflowDocumentId(''));
			docStore2.setNodes([
				mock<INodeUi>({ name: nodeName, type: 'n8n-nodes-base.vonage', typeVersion: 1 }),
			]);

			nodeTypesStore.getNodeType = () =>
				mock<INodeTypeDescription>({ polling: undefined, group: [] });

			handleExecutionFinishedWithSuccessOrOther(createWorkflowDocumentId(''), 'success', true);

			expect(mockShowMessage).not.toHaveBeenCalled();
		});
	});

	describe('handleExecutionFinishedWithErrorOrCanceled', () => {
		it('increments error stats on execution error', () => {
			setActivePinia(createTestingPinia());

			const builderStore = mockedStore(useBuilderStore);
			const incrementSpy = vi.spyOn(builderStore, 'incrementManualExecutionStats');

			const execution = mock<SimplifiedExecution>({
				status: 'error',
				data: {
					resultData: {
						error: { message: 'test error', name: 'Error' },
					},
				},
			});

			handleExecutionFinishedWithErrorOrCanceled(
				execution,
				mock<IRunExecutionData>({ resultData: { error: { message: 'test', name: 'Error' } } }),
				createWorkflowDocumentId(''),
			);

			expect(incrementSpy).toHaveBeenCalledWith('error');
		});

		it('leaves a run refused by policy to the policy violation toast for the document that ran', () => {
			setActivePinia(createTestingPinia());
			mockShowMessage.mockClear();
			const violations = [{ kind: 'workflow-start-denied', checkId: 'c', message: 'Blocked' }];
			const error = Object.assign(
				new WorkflowOperationError('Workflow start is blocked by a project policy'),
				{ violations },
			);
			// A mock would turn the violation fields it lacks into functions, so the run data stays plain.
			const runExecutionData = createRunExecutionData({ resultData: { error } });
			const execution = mock<SimplifiedExecution>({ status: 'error' });
			execution.data = runExecutionData;

			handleExecutionFinishedWithErrorOrCanceled(
				execution,
				runExecutionData,
				createWorkflowDocumentId(''),
			);

			expect(mockShowPolicyViolationToast).toHaveBeenCalledWith(
				violations,
				'Problem executing workflow',
				'execute',
				createWorkflowDocumentId(''),
			);
			expect(mockShowMessage).not.toHaveBeenCalled();
		});

		it('shows the generic error toast when the run error carries no violations', () => {
			setActivePinia(createTestingPinia());
			mockShowMessage.mockClear();

			const error = { message: 'test error', name: 'Error' };
			const execution = mock<SimplifiedExecution>({
				status: 'error',
				data: { resultData: { error } },
			});

			handleExecutionFinishedWithErrorOrCanceled(
				execution,
				mock<IRunExecutionData>({ resultData: { error } }),
				createWorkflowDocumentId(''),
			);

			expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
		});

		it('does not increment stats for canceled executions', () => {
			setActivePinia(createTestingPinia());

			const builderStore = mockedStore(useBuilderStore);
			const incrementSpy = vi.spyOn(builderStore, 'incrementManualExecutionStats');

			const execution = mock<SimplifiedExecution>({
				status: 'canceled',
			});

			handleExecutionFinishedWithErrorOrCanceled(
				execution,
				mock<IRunExecutionData>({ resultData: {} }),
				createWorkflowDocumentId(''),
			);

			expect(incrementSpy).not.toHaveBeenCalled();
		});
	});
});

describe('workflow error nudge', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.clearAllMocks();
	});

	function finish(executionId: string, status: 'success' | 'error') {
		return executionFinished(
			{ type: 'executionFinished', data: { executionId, workflowId: '1', status } },
			opts,
		);
	}

	it('dismisses the nudge when a tracked execution finishes', async () => {
		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		vi.spyOn(workflowExecutionStateStore, 'activeExecutionId', 'get').mockReturnValue('exec-1');
		vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue(null);

		await finish('exec-1', 'success');

		expect(nudge.dismiss).toHaveBeenCalledTimes(1);
		expect(nudge.trigger).not.toHaveBeenCalled();
	});

	it('leaves the nudge alone for an execution this document is not tracking', async () => {
		const workflowExecutionStateStore = useWorkflowExecutionStateStore(documentId);
		vi.spyOn(workflowExecutionStateStore, 'activeExecutionId', 'get').mockReturnValue('our-exec');

		await finish('foreign-exec', 'success');

		expect(nudge.dismiss).not.toHaveBeenCalled();
	});

	it('triggers the nudge for the failed execution and releases it when the toast closes', () => {
		const error = { message: 'test error', name: 'Error' };
		const execution = mock<SimplifiedExecution>({
			id: 'exec-1',
			workflowId: 'wf-1',
			status: 'error',
			data: { resultData: { error } },
		});

		handleExecutionFinishedWithErrorOrCanceled(
			execution,
			mock<IRunExecutionData>({ resultData: { error } }),
			documentId,
		);

		expect(nudge.trigger).toHaveBeenCalledWith('exec-1', 'wf-1');
		expect(mockShowMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'error',
				customClass: 'content-toast workflow-error-nudge-toast',
				onClose: expect.any(Function),
			}),
		);

		const { onClose } = mockShowMessage.mock.calls[0][0];
		onClose();

		expect(nudge.release).toHaveBeenCalledWith('exec-1');
	});

	it('does not trigger the nudge when error toasts are suppressed', () => {
		const error = { message: 'test error', name: 'Error' };
		const execution = mock<SimplifiedExecution>({
			id: 'exec-1',
			workflowId: 'wf-1',
			status: 'error',
			data: { resultData: { error } },
		});

		handleExecutionFinishedWithErrorOrCanceled(
			execution,
			mock<IRunExecutionData>({ resultData: { error } }),
			documentId,
			true,
		);

		expect(nudge.trigger).not.toHaveBeenCalled();
		expect(mockShowMessage).not.toHaveBeenCalled();
	});
});
// EOF Experiment cleanup

// Experiment cleanup (169_clarify_publishing)
describe('clarify publishing manual run tracking', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.clearAllMocks();
	});

	function finish(status: ExecutionStatus, source?: 'instance_ai') {
		return executionFinished(
			{
				type: 'executionFinished',
				data: { executionId: 'exec-1', workflowId: '1', status, source },
			},
			opts,
		);
	}

	function trackExecution(activeExecutionId: string) {
		vi.spyOn(
			useWorkflowExecutionStateStore(documentId),
			'activeExecutionId',
			'get',
		).mockReturnValue(activeExecutionId);
		vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue(null);
	}

	it('records a successful run that the user started', async () => {
		trackExecution('exec-1');

		await finish('success');

		expect(
			useClarifyPublishingStore().recordSuccessfulManualExecution,
		).toHaveBeenCalledExactlyOnceWith('1');
	});

	it('does not record a run of a single node', async () => {
		trackExecution('exec-1');
		vi.spyOn(useWorkflowExecutionStateStore(documentId), 'activeExecution', 'get').mockReturnValue({
			executedNode: 'Send Telegram',
		} as unknown as IExecutionResponse);

		await finish('success');

		expect(useClarifyPublishingStore().recordSuccessfulManualExecution).not.toHaveBeenCalled();
	});

	it.each<[ExecutionStatus, 'instance_ai' | undefined]>([
		['error', undefined],
		['canceled', undefined],
		['crashed', undefined],
		['success', 'instance_ai'],
	])('does not record a run with status %s and source %s', async (status, source) => {
		trackExecution('exec-1');

		await finish(status, source);

		expect(useClarifyPublishingStore().recordSuccessfulManualExecution).not.toHaveBeenCalled();
	});

	it('does not record the finish of an execution this document is not tracking', async () => {
		trackExecution('another-exec');

		await finish('success');

		expect(useClarifyPublishingStore().recordSuccessfulManualExecution).not.toHaveBeenCalled();
	});
});
// EOF Experiment cleanup

// Experiment cleanup (169_clarify_publishing)
describe('clarify publishing success toast', () => {
	function setFlag(value: string | undefined) {
		usePostHog().overrides =
			value === undefined ? {} : { [CLARIFY_PUBLISHING_EXPERIMENT.name]: { value } };
	}

	function showWorkflowSuccessToast(isUserStartedRun: boolean | undefined) {
		handleExecutionFinishedWithSuccessOrOther(
			createWorkflowDocumentId(''),
			'success',
			false,
			false,
			isUserStartedRun,
		);
	}

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		vi.clearAllMocks();
	});

	afterEach(() => {
		setFlag(undefined);
	});

	it('marks the toast of a run the user started, in the variant-a arm', () => {
		setFlag('variant-a');

		showWorkflowSuccessToast(true);

		expect(mockShowMessage).toHaveBeenCalledWith({
			title: 'Workflow executed successfully',
			type: 'success',
			customClass: 'content-toast clarify-publishing-toast clarify-publishing-toast-for-',
		});
	});

	it('keeps the toast until it is closed when it carries the Publish button', () => {
		setFlag('variant-a');
		const store = useClarifyPublishingStore();
		store.publishedBefore = { wf: false };
		store.setWorkflowPublishable('wf', true);
		store.recordSuccessfulManualExecution('wf');

		handleExecutionFinishedWithSuccessOrOther(
			createWorkflowDocumentId('wf'),
			'success',
			false,
			false,
			true,
		);

		expect(mockShowMessage).toHaveBeenCalledWith({
			title: 'Workflow executed successfully',
			type: 'success',
			customClass: 'content-toast clarify-publishing-toast clarify-publishing-toast-for-wf',
			duration: 0,
		});
	});

	it('keeps the default duration when the toast gets no Publish button', () => {
		setFlag('variant-a');

		showWorkflowSuccessToast(true);

		expect(mockShowMessage).toHaveBeenCalledWith(
			expect.not.objectContaining({ duration: expect.anything() }),
		);
	});

	it.each([
		['the control arm', 'control', true],
		['the variant-b arm', 'variant-b', true],
		['no flag', undefined, true],
		['a run that the Assistant started', 'variant-a', false],
		['a caller that does not say who started the run', 'variant-a', undefined],
	])('leaves the toast unchanged for %s', (_label, flag, isUserStartedRun) => {
		setFlag(flag);

		showWorkflowSuccessToast(isUserStartedRun);

		expect(mockShowMessage).toHaveBeenCalledWith({
			title: 'Workflow executed successfully',
			type: 'success',
		});
	});
});
// EOF Experiment cleanup

describe('low Gateway credits balance toast', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.clearAllMocks();
	});

	function setUpBilledRun({ balanceAfterRun }: { balanceAfterRun: number }) {
		vi.spyOn(
			useWorkflowExecutionStateStore(documentId),
			'activeExecutionId',
			'get',
		).mockReturnValue('exec-1');
		vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue(null);
		stubWorkflowNodes([mock<INodeUi>({ disabled: false })]);
		mockedStore(useSettingsStore).isAiGatewayEnabled = true;
		const aiGatewayStore = mockedStore(useAiGatewayStore);
		aiGatewayStore.hasGatewayManagedCredential.mockReturnValue(true);
		aiGatewayStore.fetchWallet.mockImplementation(async () => {
			aiGatewayStore.balance = balanceAfterRun;
		});
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
	}

	function finish(
		options: Partial<PushHandlerOptions> = {},
		status: 'success' | 'error' = 'success',
	) {
		return executionFinished(
			{
				type: 'executionFinished',
				data: { executionId: 'exec-1', workflowId: '1', status },
			},
			{ ...opts, ...options },
		);
	}

	function startFromCanvasChat() {
		vi.spyOn(useWorkflowExecutionStateStore(documentId), 'activeExecution', 'get').mockReturnValue(
			mock<IExecutionResponse>({
				data: { resultData: { runData: { 'When chat message received': [] } } },
			}),
		);
		vi.spyOn(useWorkflowDocumentStore(documentId), 'getNodeByName').mockReturnValue(
			mock<INodeUi>({ type: CHAT_TRIGGER_NODE_TYPE }),
		);
		mockedStore(useLogsStore).isOpen = true;
		const experimentStore = mockedStore(useGatewayCreditsTopUpNudgesStore);
		experimentStore.claimChatNudge.mockReturnValue(true);
		return experimentStore;
	}

	it('shows the top-up toast next to the success toast when a billed run leaves less than $0.50', async () => {
		setUpBilledRun({ balanceAfterRun: 0.3 });
		const successToast = { close: vi.fn() };
		mockShowMessage.mockReturnValueOnce(successToast).mockReturnValue({ close: vi.fn() });

		await finish();
		await flushPromises();

		expect(mockShowMessage).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ type: 'success' }),
		);
		expect(mockShowMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'warning', title: 'Running low on Gateway credits' }),
		);
		expect(successToast.close).not.toHaveBeenCalled();
	});

	it('shows only the success toast when the balance is not low', async () => {
		setUpBilledRun({ balanceAfterRun: 8 });

		await finish();
		await flushPromises();

		expect(mockShowMessage).toHaveBeenCalledTimes(1);
		expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
	});

	function failWithError() {
		vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue({
			id: 'exec-1',
			workflowId: '1',
			finished: true,
			mode: 'manual',
			status: 'error',
			startedAt: new Date(),
			createdAt: new Date(),
			workflowData: mock<IWorkflowDb>({ id: '1', nodes: [], connections: {} }),
			data: createRunExecutionData({
				resultData: {
					runData: {},
					error: new WorkflowOperationError('Not enough credits'),
				},
			}),
		});
	}

	it.each([
		{ balanceAfterRun: 0, title: 'No Gateway credits left', shown: true },
		{ balanceAfterRun: 0.3, title: 'Running low on Gateway credits', shown: false },
	])(
		'shows the top-up toast next to the error toast only when the balance is empty ($balanceAfterRun)',
		async ({ balanceAfterRun, title, shown }) => {
			setUpBilledRun({ balanceAfterRun });
			failWithError();

			await finish({}, 'error');
			await flushPromises();

			expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
			expect(mockShowMessage.mock.calls.some(([options]) => options.title === title)).toBe(shown);
		},
	);

	it.each(['success', 'error'] as const)(
		'shows the card in the canvas chat instead of the toast after a %s chat run',
		async (status) => {
			setUpBilledRun({ balanceAfterRun: status === 'error' ? 0 : 0.3 });
			const experimentStore = startFromCanvasChat();

			await finish({}, status);
			await flushPromises();

			expect(experimentStore.setChatNudge).toHaveBeenCalledWith(
				'canvas_chat',
				expect.objectContaining({ level: status === 'error' ? 'empty' : 'low' }),
			);
			expect(mockShowMessage).not.toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Running low on Gateway credits' }),
			);
		},
	);

	it('shows the toast after a canvas chat run when the chat already showed its card', async () => {
		setUpBilledRun({ balanceAfterRun: 0.3 });
		const experimentStore = startFromCanvasChat();
		experimentStore.isChatNudgeClaimed.mockReturnValue(true);

		await finish();
		await flushPromises();

		expect(experimentStore.setChatNudge).not.toHaveBeenCalled();
		expect(mockShowMessage).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Running low on Gateway credits' }),
		);
	});

	it('shows the toast for a run without a chat trigger while the canvas chat is open', async () => {
		setUpBilledRun({ balanceAfterRun: 0.3 });
		mockedStore(useLogsStore).isOpen = true;

		await finish();
		await flushPromises();

		expect(mockShowMessage).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Running low on Gateway credits' }),
		);
	});

	it.each([
		{ case: 'the logs panel is closed', logsOpen: false, floatingChatOpen: false },
		{ case: 'the floating chat window sent it', logsOpen: true, floatingChatOpen: true },
	])(
		'shows the toast for a chat trigger run when $case',
		async ({ logsOpen, floatingChatOpen }) => {
			setUpBilledRun({ balanceAfterRun: 0.3 });
			const experimentStore = startFromCanvasChat();
			mockedStore(useLogsStore).isOpen = logsOpen;
			mockedStore(useChatHubPanelStore).isOpen = floatingChatOpen;

			await finish();
			await flushPromises();

			expect(experimentStore.setChatNudge).not.toHaveBeenCalled();
			expect(mockShowMessage).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Running low on Gateway credits' }),
			);
		},
	);

	it('does not show the top-up toast when the Gateway credential is on a disabled node', async () => {
		setUpBilledRun({ balanceAfterRun: 0.3 });
		stubWorkflowNodes([mock<INodeUi>({ disabled: true })]);

		await finish();
		await flushPromises();

		expect(mockShowMessage).not.toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Running low on Gateway credits' }),
		);
	});

	it('does not show the top-up toast when success toasts are suppressed', async () => {
		setUpBilledRun({ balanceAfterRun: 0.3 });

		await finish({ suppressExecutionSuccessToasts: true });
		await flushPromises();

		expect(mockShowMessage).not.toHaveBeenCalled();
	});

	it('shows neither toast after a failed run when error toasts are suppressed', async () => {
		setUpBilledRun({ balanceAfterRun: 0 });
		failWithError();

		await finish({ suppressExecutionErrorToasts: true }, 'error');
		await flushPromises();

		expect(mockShowMessage).not.toHaveBeenCalled();
	});

	it('keeps the card of a newer canvas chat when the earlier chat finishes late', async () => {
		setUpBilledRun({ balanceAfterRun: 0.3 });
		const experimentStore = startFromCanvasChat();
		const logsStore = mockedStore(useLogsStore);
		logsStore.chatSessionId = 'chat-a';
		// The user starts a new chat while the usage of chat A loads.
		vi.mocked(getGatewayUsage).mockImplementationOnce(async () => {
			logsStore.chatSessionId = 'chat-b';
			return { entries: [], total: 0 };
		});

		await finish();
		await flushPromises();

		expect(experimentStore.setChatNudge).not.toHaveBeenCalled();
	});

	it('shows the card in the canvas chat when the host suppresses result toasts', async () => {
		setUpBilledRun({ balanceAfterRun: 0.3 });
		const experimentStore = startFromCanvasChat();

		await finish({ suppressExecutionSuccessToasts: true });
		await flushPromises();

		expect(experimentStore.setChatNudge).toHaveBeenCalledWith(
			'canvas_chat',
			expect.objectContaining({ level: 'low' }),
		);
	});
});

describe('executionFinished with the Gateway credits backup', () => {
	const executionId = 'exec-backup';
	const executionStart = new Date('2026-01-01T10:00:00.000Z');

	function finishWith(
		runData: Record<string, unknown>,
		status: 'success' | 'error' | 'waiting' = 'success',
	) {
		vi.spyOn(
			useWorkflowExecutionStateStore(documentId),
			'activeExecutionId',
			'get',
		).mockReturnValue(executionId);
		vi.spyOn(useWorkflowsStore(), 'fetchExecutionDataById').mockResolvedValue({
			id: executionId,
			workflowId: '1',
			finished: true,
			mode: 'manual',
			status,
			startedAt: executionStart,
			createdAt: executionStart,
			workflowData: mock<IWorkflowDb>({ id: '1', nodes: [], connections: {} }),
			data: createRunExecutionData({
				resultData: {
					runData: runData as never,
					...(status === 'error' && { error: new Error('Send email failed') as never }),
				},
				...(status === 'waiting' && { waitTill: new Date() }),
			}),
		});
		return executionFinished(
			{ type: 'executionFinished', data: { executionId, workflowId: '1', status } },
			opts,
		);
	}

	const task = (metadata?: object, startTime = executionStart.getTime() + 1000) => ({
		executionStatus: 'success' as const,
		executionTime: 0,
		startTime,
		executionIndex: 0,
		source: [],
		...(metadata && { metadata }),
	});

	let fetchWallet: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockShowMessage.mockClear();
		fetchWallet = vi.spyOn(useAiGatewayStore(), 'fetchWallet').mockResolvedValue(undefined);
	});

	it('warns that the run used Gateway credits and refreshes the wallet', async () => {
		await finishWith({
			'Draft reply': [task({ gatewayCreditsFallback: { nodes: ['OpenAI Chat Model'] } })],
		});

		expect(mockShowMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'warning',
				title: 'Ran on Gateway credits as a backup',
			}),
		);
		expect(fetchWallet).toHaveBeenCalledWith({ force: true });
	});

	it('warns also when a later node fails after the backup ran', async () => {
		await finishWith(
			{ 'Draft reply': [task({ gatewayCreditsFallback: { nodes: ['OpenAI Chat Model'] } })] },
			'error',
		);

		expect(mockShowMessage).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Ran on Gateway credits as a backup' }),
		);
		expect(fetchWallet).toHaveBeenCalledWith({ force: true });
	});

	it('tells why the backup did not help, and keeps the wallet', async () => {
		await finishWith(
			{
				'Draft reply': [
					task({
						gatewayCreditsFallback: {
							nodes: [],
							failures: [{ node: 'OpenAI Chat Model', reason: 'customUrl' }],
						},
					}),
				],
			},
			'error',
		);

		expect(mockShowMessage).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Gateway credits backup not used' }),
		);
		expect(fetchWallet).not.toHaveBeenCalled();
	});

	// A waiting execution has not finished, so the warning waits for its last part.
	it('shows no backup warning while the execution waits', async () => {
		await finishWith(
			{ 'Draft reply': [task({ gatewayCreditsFallback: { nodes: ['OpenAI Chat Model'] } })] },
			'waiting',
		);

		expect(mockShowMessage).not.toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Ran on Gateway credits as a backup' }),
		);
		expect(fetchWallet).not.toHaveBeenCalled();
	});

	// A partial run gets the tasks of the earlier run again, with their metadata.
	it('shows no backup warning for a task of an earlier run that a partial run reuses', async () => {
		const earlierRun = executionStart.getTime() - 60_000;
		await finishWith({
			'Draft reply': [
				task({ gatewayCreditsFallback: { nodes: ['OpenAI Chat Model'] } }, earlierRun),
			],
			'Send email': [task()],
		});

		expect(mockShowMessage).not.toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Ran on Gateway credits as a backup' }),
		);
		expect(fetchWallet).not.toHaveBeenCalled();
	});

	it('shows no backup warning for a normal run', async () => {
		await finishWith({ 'Draft reply': [task()] });

		expect(mockShowMessage).not.toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Ran on Gateway credits as a backup' }),
		);
		expect(fetchWallet).not.toHaveBeenCalled();
	});

	it('closes the backup warning of an earlier run after a normal run', async () => {
		const close = vi.fn();
		mockShowMessage.mockImplementation((options: { title?: string }) =>
			options.title === 'Ran on Gateway credits as a backup' ? { close } : undefined,
		);
		try {
			await finishWith({
				'Draft reply': [task({ gatewayCreditsFallback: { nodes: ['OpenAI Chat Model'] } })],
			});
			await finishWith({ 'Draft reply': [task()] });

			expect(close).toHaveBeenCalledTimes(1);
		} finally {
			mockShowMessage.mockReset();
		}
	});
});
