import { shallowRef } from 'vue';
import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { useRouter } from 'vue-router';
import type router from 'vue-router';
import { BINARY_MODE_COMBINED, ExpressionError, NodeConnectionTypes } from 'n8n-workflow';
import type {
	IPinData,
	IRunData,
	IExecuteData,
	ITaskData,
	INodeConnections,
	INode,
} from 'n8n-workflow';

import { useRunWorkflow } from '@/app/composables/useRunWorkflow';
import { chatEventBus } from '@n8n/chat/event-buses';
import { useChat } from '@n8n/chat/composables';
import type { INodeUi, IStartRunData } from '@/Interface';
import type {
	IExecutionResponse,
	IExecutionsStopData,
} from '@/features/execution/executions/executions.types';
import type { WorkflowData } from '@n8n/rest-api-client/api/workflows';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useToast } from '@n8n/composables/useToast';
import { useWorkflowHelpers } from '@/app/composables/useWorkflowHelpers';
import { useWorkflowSaving } from '@/app/composables/useWorkflowSaving';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { captor, mock } from 'vitest-mock-extended';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import { createTestNode, createTestWorkflow } from '@/__tests__/mocks';
import { waitFor } from '@testing-library/vue';
import { useAgentRequestStore } from '@n8n/stores/useAgentRequestStore';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useI18n } from '@n8n/i18n';
import {
	CHAT_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	CHAT_NODE_TYPE,
	CHAT_TOOL_NODE_TYPE,
	RESPOND_TO_WEBHOOK_NODE_TYPE,
	CHAT_HITL_TOOL_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	SPLIT_IN_BATCHES_NODE_TYPE,
} from '@/app/constants';
import type { WorkflowObjectAccessors } from '../types';
import type { useWorkflowDocumentStore } from '../stores/workflowDocument.store';
import type { MockInstance, Mocked } from 'vitest';

type Writable<T> = { -readonly [K in keyof T]: T[K] };

const { mockDocumentStore } = vi.hoisted(() => {
	const store = {
		documentId: '123@latest',
		workflowId: '123',
		name: 'Test Workflow',
		allNodes: [],
		getNodeByName: vi.fn(),
		getParentNodes: vi.fn().mockReturnValue([]),
		getChildNodes: vi.fn().mockReturnValue([]),
		getStartNode: vi.fn(),
		checkIfNodeHasChatParent: vi.fn(),
		checkIfToolNodeHasChatParent: vi.fn(),
		connectionsBySourceNode: {},
		pinData: {},
		incomingConnectionsByNodeName: vi.fn().mockReturnValue({}),
		outgoingConnectionsByNodeName: vi.fn().mockReturnValue({}),
		nodesIssuesExist: false,
		getParametersLastUpdate: vi.fn(),
		getPinnedDataLastUpdate: vi.fn(),
		getPinnedDataLastRemovedAt: vi.fn(),
		getWorkflowObjectAccessorSnapshot: vi.fn(),
		nodeValidationIssues: [],
		serialize: vi.fn(),
	} as Partial<Mocked<Writable<ReturnType<typeof useWorkflowDocumentStore>>>> as Mocked<
		Writable<ReturnType<typeof useWorkflowDocumentStore>>
	>;
	store.getWorkflowObjectAccessorSnapshot.mockReturnValue({
		id: store.workflowId,
		getNode: store.getNodeByName,
		getParentNodes: store.getParentNodes,
		getChildNodes: store.getChildNodes,
		connectionsBySourceNode: store.connectionsBySourceNode,
		pinData: store.pinnedDataByNodeName as IPinData,
	} as Partial<WorkflowObjectAccessors> as WorkflowObjectAccessors);
	return { mockDocumentStore: store };
});

vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: () => mockDocumentStore,
	injectWorkflowDocumentStore: () => shallowRef(mockDocumentStore),
	createWorkflowDocumentId: (id: string) => `${id}@latest`,
}));

vi.mock('@/app/stores/workflows.store', async () => {
	const { useWorkflowExecutionStateStore } = await vi.importActual<
		typeof import('@/app/stores/workflowExecutionState.store')
	>('@/app/stores/workflowExecutionState.store');

	function getStateStore() {
		return useWorkflowExecutionStateStore(createWorkflowDocumentId('123'));
	}

	const storeState: Record<string, unknown> = {
		runWorkflow: vi.fn(),
		getWorkflowRunData: null,
		workflowExecutionData: null,
		executionWaitingForWebhook: false,
		chatPartialExecutionDestinationNode: null,
		workflowId: '123',
		isWorkflowSaved: {
			'123': true,
		},
		getExecution: vi.fn(),
		setWorkflowExecutionData: vi.fn((execution: unknown) => {
			storeState.workflowExecutionData = execution;
		}),
		setExecutionWaitingForWebhook: vi.fn((value: boolean) => {
			storeState.executionWaitingForWebhook = value;
		}),
		setChatPartialExecutionDestinationNode: vi.fn((value: string | null) => {
			storeState.chatPartialExecutionDestinationNode = value;
		}),
		clearExecutionStartedData: vi.fn(),
		private: {
			setActiveExecutionId: vi.fn((id: string | null | undefined) => {
				getStateStore().setActiveExecutionId(id);
			}),
		},
	};

	// Route activeExecutionId and previousExecutionId through the real state store
	// so that writes via workflowState.setActiveExecutionId are visible here.
	Object.defineProperty(storeState, 'activeExecutionId', {
		get: () => getStateStore().activeExecutionId,
		enumerable: true,
		configurable: true,
	});
	Object.defineProperty(storeState, 'previousExecutionId', {
		get: () => getStateStore().previousExecutionId,
		enumerable: true,
		configurable: true,
	});

	return {
		useWorkflowsStore: vi.fn().mockReturnValue(storeState),
	};
});

vi.mock('@/app/stores/workflowsList.store', () => {
	const storeState = {
		activeWorkflows: [] as string[],
		workflowsById: {
			'123': {
				id: '123',
				name: 'Test Workflow',
				active: false,
				isArchived: false,
				createdAt: '',
				updatedAt: '',
				connections: {},
				nodes: [],
				versionId: '',
				activeVersionId: null,
			},
		},
	};
	return {
		useWorkflowsListStore: vi.fn().mockReturnValue(storeState),
	};
});

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: vi.fn().mockReturnValue({
		isConnected: true,
	}),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: vi.fn().mockReturnValue({
		binaryDataMode: 'filesystem',
		formTestUrl: 'http://localhost:5678/form-test',
	}),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: vi.fn().mockReturnValue({ track: vi.fn() }),
}));

vi.mock('@n8n/i18n', () => ({
	i18n: { baseText: vi.fn().mockImplementation((key) => key) },
	useI18n: vi.fn().mockReturnValue({ baseText: vi.fn().mockImplementation((key) => key) }),
}));

vi.mock('@/app/composables/useExternalHooks', () => ({
	useExternalHooks: vi.fn().mockReturnValue({
		run: vi.fn(),
	}),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: vi.fn().mockReturnValue({
		clearAllStickyNotifications: vi.fn(),
		showMessage: vi.fn(),
		showError: vi.fn(),
	}),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: vi.fn().mockReturnValue({
		confirm: vi.fn().mockResolvedValue('confirm'),
		alert: vi.fn(),
		prompt: vi.fn(),
	}),
}));

vi.mock('@/app/composables/useWorkflowHelpers', () => ({
	useWorkflowHelpers: vi.fn().mockReturnValue({
		saveCurrentWorkflow: vi.fn(),
		executeData: vi.fn(),
		getNodeTypes: vi.fn().mockReturnValue([]),
	}),
}));

vi.mock('@/app/composables/useWorkflowSaving', () => ({
	useWorkflowSaving: vi.fn().mockReturnValue({
		saveCurrentWorkflow: vi.fn().mockResolvedValue(true),
		autoSaveWorkflow: vi.fn(),
		cancelAutoSave: vi.fn(),
		saveAsNewWorkflow: vi.fn(),
		promptSaveUnsavedWorkflowChanges: vi.fn(),
	}),
}));

vi.mock('@/app/composables/useNodeHelpers', () => ({
	useNodeHelpers: vi.fn().mockReturnValue({}),
}));

vi.mock('@n8n/chat/event-buses', () => ({
	chatEventBus: {
		emit: vi.fn(),
	},
}));

vi.mock('@n8n/chat/composables', () => ({
	useChat: vi.fn().mockReturnValue({ ws: null }),
}));

vi.mock('vue-router', async (importOriginal) => {
	const { RouterLink } = await importOriginal<typeof router>();
	return {
		RouterLink,
		useRouter: vi.fn().mockReturnValue({
			push: vi.fn(),
		}),
		useRoute: vi.fn(),
	};
});

vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	const { useWorkflowsStore } = await import('@/app/stores/workflows.store');
	return {
		useWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
		useRouteWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
	};
});

describe('useRunWorkflow({ router })', () => {
	let pushConnectionStore: ReturnType<typeof usePushConnectionStore>;
	let uiStore: ReturnType<typeof useUIStore>;
	let workflowsStore: ReturnType<typeof useWorkflowsStore>;
	let router: ReturnType<typeof useRouter>;
	let workflowHelpers: ReturnType<typeof useWorkflowHelpers>;
	let agentRequestStore: ReturnType<typeof useAgentRequestStore>;
	// Production resolves the execution-state store keyed by the injected document
	// store's `documentId` ('123@latest'). `createWorkflowDocumentId` is mocked to
	// `${id}@latest`, so resolving by '123' returns the same store instance the
	// composable writes to (Pinia dedupes by id).
	let executionStateStore: ReturnType<typeof useWorkflowExecutionStateStore>;

	beforeEach(() => {
		const pinia = createTestingPinia({ stubActions: false });

		setActivePinia(pinia);

		pushConnectionStore = usePushConnectionStore();
		uiStore = useUIStore();
		workflowsStore = useWorkflowsStore();
		agentRequestStore = useAgentRequestStore();
		executionStateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('123'));

		router = useRouter();
		workflowHelpers = useWorkflowHelpers();

		// Reset document store to defaults
		mockDocumentStore.allNodes = [];
		mockDocumentStore.workflowId = '123';
		mockDocumentStore.name = 'Test Workflow';
		mockDocumentStore.connectionsBySourceNode = {};
		mockDocumentStore.pinnedDataByNodeName = {};
		mockDocumentStore.getNodeByName = vi.fn();
		mockDocumentStore.getParentNodes = vi.fn().mockReturnValue([]);
		mockDocumentStore.getChildNodes = vi.fn().mockReturnValue([]);
		mockDocumentStore.getStartNode = vi.fn();
		mockDocumentStore.incomingConnectionsByNodeName = vi.fn().mockReturnValue({});
		mockDocumentStore.outgoingConnectionsByNodeName = vi.fn().mockReturnValue({});
	});

	afterEach(() => {
		executionStateStore.setActiveExecutionId(undefined);
		vi.clearAllMocks();
	});

	// Production reads run data from the execution-state store (keyed by document
	// id), not the workflows store, so seed it to drive `activeExecutionRunData`.
	function seedActiveRunData(runData: IRunData, executedNodes: INode[] = []) {
		executionStateStore.setWorkflowExecutionData({
			id: 'seeded-execution',
			workflowData: { id: '123', nodes: executedNodes, connections: {} },
			finished: true,
			mode: 'manual',
			status: 'success',
			startedAt: new Date(),
			createdAt: new Date(),
			data: { resultData: { runData } },
		} as unknown as IExecutionResponse);
	}

	describe('runWorkflowApi()', () => {
		it('should throw an error if push connection is not active', async () => {
			const { runWorkflowApi } = useRunWorkflow({ router });

			vi.mocked(pushConnectionStore).isConnected = false;

			await expect(runWorkflowApi({} as IStartRunData)).rejects.toThrow(
				'workflowRun.noActiveConnectionToTheServer',
			);
		});

		it('should successfully run a workflow', async () => {
			const setActiveExecutionId = vi.spyOn(executionStateStore, 'setActiveExecutionId');
			const { runWorkflowApi } = useRunWorkflow({ router });

			vi.mocked(pushConnectionStore).isConnected = true;

			const mockResponse = { executionId: '123', waitingForWebhook: false };
			vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockResponse);

			const response = await runWorkflowApi({} as IStartRunData);

			expect(response).toEqual(mockResponse);
			expect(setActiveExecutionId).toHaveBeenNthCalledWith(1, null);
			expect(setActiveExecutionId).toHaveBeenNthCalledWith(2, '123');
			expect(
				useWorkflowExecutionStateStore(createWorkflowDocumentId('123')).executionWaitingForWebhook,
			).toBe(false);
		});

		it('should not prevent running a webhook-based workflow that has issues', async () => {
			const { runWorkflowApi } = useRunWorkflow({ router });
			// Nothing here gates a run on the document store's issue flags, so there is
			// no flag to set. The point stands: a webhook-based run still resolves.
			vi.mocked(workflowsStore).runWorkflow.mockResolvedValue({
				executionId: '123',
				waitingForWebhook: true,
			});

			await expect(runWorkflowApi({} as IStartRunData)).resolves.not.toThrow();
		});

		it('should handle workflow run failure', async () => {
			const setActiveExecutionId = vi.spyOn(executionStateStore, 'setActiveExecutionId');
			const { runWorkflowApi } = useRunWorkflow({ router });

			vi.mocked(pushConnectionStore).isConnected = true;
			vi.mocked(workflowsStore).runWorkflow.mockRejectedValue(new Error('Failed to run workflow'));

			await expect(runWorkflowApi({} as IStartRunData)).rejects.toThrow('Failed to run workflow');
			expect(setActiveExecutionId).toHaveBeenCalledWith(undefined);
		});

		it('should set waitingForWebhook if response indicates waiting', async () => {
			const { runWorkflowApi } = useRunWorkflow({ router });

			vi.mocked(pushConnectionStore).isConnected = true;
			const mockResponse = { executionId: '123', waitingForWebhook: true };
			vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockResponse);

			const response = await runWorkflowApi({} as IStartRunData);

			expect(response).toEqual(mockResponse);
			expect(
				useWorkflowExecutionStateStore(createWorkflowDocumentId('123')).executionWaitingForWebhook,
			).toBe(true);
		});
	});

	describe('runWorkflow()', () => {
		it('should return undefined if UI action "workflowRunning" is active', async () => {
			const { runWorkflow } = useRunWorkflow({ router });
			executionStateStore.setActiveExecutionId('123');
			const result = await runWorkflow({});
			expect(result).toBeUndefined();
		});

		it('should execute workflow even if it has issues', async () => {
			const mockExecutionResponse = { executionId: '123' };
			const { runWorkflow } = useRunWorkflow({ router });

			vi.mocked(uiStore).activeActions = [''];
			vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockExecutionResponse);
			mockDocumentStore.serialize.mockReturnValue({
				id: 'workflowId',
				nodes: [],
			} as unknown as WorkflowData);
			seedActiveRunData({ NodeName: [] });

			const result = await runWorkflow({});
			expect(result).toEqual(mockExecutionResponse);
		});

		it('should execute workflow successfully', async () => {
			const mockExecutionResponse = { executionId: '123' };
			const { runWorkflow } = useRunWorkflow({ router });

			vi.mocked(pushConnectionStore).isConnected = true;
			vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockExecutionResponse);
			mockDocumentStore.serialize.mockReturnValue({
				id: 'workflowId',
				nodes: [],
			} as unknown as WorkflowData);
			seedActiveRunData({ NodeName: [] });

			const result = await runWorkflow({});
			expect(result).toEqual(mockExecutionResponse);
		});

		describe('form trigger popup', () => {
			const formTrigger = createTestNode({
				name: 'Form Trigger',
				type: FORM_TRIGGER_NODE_TYPE,
				parameters: { path: 'form-path' },
			});
			let windowOpenSpy: MockInstance;

			beforeEach(() => {
				windowOpenSpy = vi.spyOn(window, 'open').mockReturnValue(null);
				vi.mocked(pushConnectionStore).isConnected = true;
				mockDocumentStore.serialize.mockReturnValue({
					id: 'workflowId',
					nodes: [formTrigger],
				} as unknown as WorkflowData);
			});

			it('should open the popup at the form test URL the backend returns', async () => {
				const formTestUrl = 'http://localhost:5678/webhook-test/v1-form/n8n-form';
				vi.mocked(workflowsStore).runWorkflow.mockResolvedValue({
					waitingForWebhook: true,
					formTestUrls: [formTestUrl],
				});
				const { runWorkflow } = useRunWorkflow({ router });

				await runWorkflow({});

				expect(windowOpenSpy).toHaveBeenCalledTimes(1);
				expect(windowOpenSpy).toHaveBeenCalledWith(
					formTestUrl,
					expect.any(String),
					expect.any(String),
				);
			});

			it('should not open the popup if the backend returns no form test URLs', async () => {
				vi.mocked(workflowsStore).runWorkflow.mockResolvedValue({
					waitingForWebhook: true,
					formTestUrls: [],
				});
				const { runWorkflow } = useRunWorkflow({ router });

				await runWorkflow({});

				expect(windowOpenSpy).not.toHaveBeenCalled();
			});

			it('should not open the popup if the response contains an execution ID', async () => {
				vi.mocked(workflowsStore).runWorkflow.mockResolvedValue({ executionId: '123' });
				const { runWorkflow } = useRunWorkflow({ router });

				await runWorkflow({});

				expect(windowOpenSpy).not.toHaveBeenCalled();
			});
		});

		describe('save before execute behavior with N8N_WORKFLOWS_AUTOSAVE_DISABLED', () => {
			let settingsStore: ReturnType<typeof useSettingsStore>;

			beforeEach(() => {
				settingsStore = useSettingsStore();
				vi.mocked(pushConnectionStore).isConnected = true;
				vi.mocked(workflowsStore).runWorkflow.mockResolvedValue({ executionId: '123' });
				mockDocumentStore.serialize.mockReturnValue({
					id: 'workflowId',
					nodes: [],
				} as unknown as WorkflowData);
			});

			it('should save before execute when autosave is enabled and state is dirty', async () => {
				vi.spyOn(settingsStore, 'isAutosaveEnabled', 'get').mockReturnValue(true);
				vi.mocked(uiStore).stateIsDirty = true;
				vi.mocked(workflowsStore).isWorkflowSaved = { '123': true };

				const workflowSaving = useWorkflowSaving({ router });
				const { runWorkflow } = useRunWorkflow({ router });
				await runWorkflow({});

				expect(workflowSaving.saveCurrentWorkflow).toHaveBeenCalledTimes(1);
				expect(workflowsStore.runWorkflow).toHaveBeenCalledTimes(1);
			});

			it('should not run when the save before execute fails with autosave enabled', async () => {
				vi.spyOn(settingsStore, 'isAutosaveEnabled', 'get').mockReturnValue(true);
				vi.mocked(uiStore).stateIsDirty = true;
				vi.mocked(workflowsStore).isWorkflowSaved = { '123': true };

				const workflowSaving = useWorkflowSaving({ router });
				vi.mocked(workflowSaving.saveCurrentWorkflow).mockResolvedValueOnce(false);
				const { runWorkflow } = useRunWorkflow({ router });
				const result = await runWorkflow({});

				expect(workflowSaving.saveCurrentWorkflow).toHaveBeenCalledTimes(1);
				expect(workflowsStore.runWorkflow).not.toHaveBeenCalled();
				expect(result).toBeUndefined();
			});

			it('should prompt the user and save when they confirm if autosave is disabled and state is dirty (ADO-5328)', async () => {
				const { useMessage } = await import('@/app/composables/useMessage');
				const messageMock = vi.mocked(useMessage)();
				vi.mocked(messageMock.confirm).mockResolvedValueOnce('confirm');

				vi.spyOn(settingsStore, 'isAutosaveEnabled', 'get').mockReturnValue(false);
				vi.mocked(uiStore).stateIsDirty = true;
				vi.mocked(workflowsStore).isWorkflowSaved = { '123': true };

				const workflowSaving = useWorkflowSaving({ router });
				const { runWorkflow } = useRunWorkflow({ router });
				await runWorkflow({});

				expect(messageMock.confirm).toHaveBeenCalledTimes(1);
				expect(workflowSaving.saveCurrentWorkflow).toHaveBeenCalledTimes(1);
			});

			it('should not run when the user cancels the save-before-run prompt (ADO-5328)', async () => {
				const { useMessage } = await import('@/app/composables/useMessage');
				const messageMock = vi.mocked(useMessage)();
				vi.mocked(messageMock.confirm).mockResolvedValueOnce('cancel');

				vi.spyOn(settingsStore, 'isAutosaveEnabled', 'get').mockReturnValue(false);
				vi.mocked(uiStore).stateIsDirty = true;
				vi.mocked(workflowsStore).isWorkflowSaved = { '123': true };

				const workflowSaving = useWorkflowSaving({ router });
				const { runWorkflow } = useRunWorkflow({ router });
				const result = await runWorkflow({});

				expect(messageMock.confirm).toHaveBeenCalledTimes(1);
				expect(workflowSaving.saveCurrentWorkflow).not.toHaveBeenCalled();
				expect(workflowsStore.runWorkflow).not.toHaveBeenCalled();
				expect(result).toBeUndefined();
			});

			it('should save new workflow before execute even when autosave is disabled', async () => {
				vi.spyOn(settingsStore, 'isAutosaveEnabled', 'get').mockReturnValue(false);
				vi.mocked(uiStore).stateIsDirty = false;
				vi.mocked(workflowsStore).isWorkflowSaved = {};

				const workflowSaving = useWorkflowSaving({ router });
				const { runWorkflow } = useRunWorkflow({ router });
				await runWorkflow({});

				expect(workflowSaving.saveCurrentWorkflow).toHaveBeenCalledTimes(1);
			});

			it('should not run a new workflow when its first save fails', async () => {
				vi.spyOn(settingsStore, 'isAutosaveEnabled', 'get').mockReturnValue(false);
				vi.mocked(uiStore).stateIsDirty = false;
				vi.mocked(workflowsStore).isWorkflowSaved = {};

				const workflowSaving = useWorkflowSaving({ router });
				vi.mocked(workflowSaving.saveCurrentWorkflow).mockResolvedValueOnce(false);
				const { runWorkflow } = useRunWorkflow({ router });
				const result = await runWorkflow({});

				expect(workflowSaving.saveCurrentWorkflow).toHaveBeenCalledTimes(1);
				expect(workflowsStore.runWorkflow).not.toHaveBeenCalled();
				expect(result).toBeUndefined();
			});
		});

		describe('scoped workflow document store (eval-loop reruns)', () => {
			// Async push handlers (e.g. evaluation-loop reruns) pass their own document
			// store. The run must target that document, not whatever workflow happens to
			// be globally current — otherwise navigating away mid-evaluation reruns the
			// wrong workflow.
			function createScopedDocumentStore(workflowId: string) {
				return shallowRef({
					...mockDocumentStore,
					documentId: createWorkflowDocumentId(workflowId),
					workflowId,
					name: `Workflow ${workflowId}`,
					serialize: vi.fn().mockReturnValue({
						id: workflowId,
						name: `Workflow ${workflowId}`,
						active: false,
						nodes: [],
						pinData: {},
					} as unknown as WorkflowData),
				} as unknown as ReturnType<typeof useWorkflowDocumentStore>);
			}

			beforeEach(() => {
				vi.mocked(pushConnectionStore).isConnected = true;
				vi.mocked(workflowsStore).runWorkflow.mockResolvedValue({ executionId: 'exec-1' });
				// The injected (globally-current) document store is workflow '123'. The
				// scoped store passed per-call is a *different* workflow ('456'), so any
				// fallback to global state surfaces as a wrong id in the assertions below.
				// We deliberately leave `workflowsStore.workflowId` at its '123' default so
				// later tests that rely on the global id aren't affected.
				mockDocumentStore.serialize.mockReturnValue({
					id: '123',
					name: 'Globally current workflow',
					active: false,
					nodes: [],
					pinData: {},
				} as unknown as WorkflowData);
			});

			it('stages execution and start data with the scoped document workflow id, not the global one', async () => {
				vi.mocked(workflowsStore).isWorkflowSaved = { '123': true, '456': true };
				// The scoped run targets workflow '456', so the execution-state store the
				// composable writes to is keyed by that document, not the global '123' one.
				const scopedExecutionStateStore = useWorkflowExecutionStateStore(
					createWorkflowDocumentId('456'),
				);
				const setWorkflowExecutionData = vi.spyOn(
					scopedExecutionStateStore,
					'setWorkflowExecutionData',
				);
				const dataCaptor = captor();

				const { runWorkflow } = useRunWorkflow({
					router,
					workflowDocumentStore: createScopedDocumentStore('456'),
				});
				await runWorkflow({});

				expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
					expect.objectContaining({ workflowId: '456' }),
				);
				expect(setWorkflowExecutionData).toHaveBeenCalledWith(dataCaptor);
				expect(dataCaptor.value).toMatchObject({ workflowData: { id: '456' } });
			});

			it('saves the scoped workflow (not the global one) when a save is required before running', async () => {
				// Scoped '456' is not yet saved -> save required; global '123' is saved, so a
				// fallback to the global id would wrongly skip the save entirely.
				vi.mocked(workflowsStore).isWorkflowSaved = { '123': true };
				const workflowSaving = useWorkflowSaving({ router });

				const { runWorkflow } = useRunWorkflow({
					router,
					workflowDocumentStore: createScopedDocumentStore('456'),
				});
				await runWorkflow({});

				expect(workflowSaving.saveCurrentWorkflow).toHaveBeenCalledWith({ id: '456' });
			});
		});

		describe('when the workflow uses a credential the user cannot use', () => {
			const seedUnusableCredential = (currentUserCanUse: boolean) => {
				mockDocumentStore.allNodes = [
					createTestNode({
						name: 'Gmail',
						credentials: { gmailOAuth2: { id: 'cred-1', name: "Alice's Gmail" } },
					}),
				];
				mockDocumentStore.usedCredentials = {
					'cred-1': {
						id: 'cred-1',
						name: "Alice's Gmail",
						credentialType: 'gmailOAuth2',
						currentUserCanUse,
						homeProject: { id: 'p1', name: 'Alice Chen <alice@n8n.io>', type: 'personal' },
					},
				} as unknown as typeof mockDocumentStore.usedCredentials;
			};

			beforeEach(() => {
				mockDocumentStore.serialize.mockReturnValue({
					id: 'workflowId',
					nodes: [],
				} as unknown as WorkflowData);
			});

			afterEach(() => {
				mockDocumentStore.usedCredentials = {};
			});

			it('should not start the run and should show the reason', async () => {
				seedUnusableCredential(false);
				const toast = useToast();
				const { runWorkflow } = useRunWorkflow({ router });

				const result = await runWorkflow({});

				expect(result).toBeUndefined();
				expect(workflowsStore.runWorkflow).not.toHaveBeenCalled();
				expect(toast.showMessage).toHaveBeenCalledWith({
					type: 'warning',
					title: useI18n().baseText('credentialSharing.blocked'),
				});
			});

			it('should not start the run from runEntireWorkflow either', async () => {
				seedUnusableCredential(false);
				const { runEntireWorkflow } = useRunWorkflow({ router });

				await runEntireWorkflow('main');

				expect(workflowsStore.runWorkflow).not.toHaveBeenCalled();
			});

			it('should start the run when the user can use the credential', async () => {
				seedUnusableCredential(true);
				const mockExecutionResponse = { executionId: '123' };
				vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockExecutionResponse);
				const { runWorkflow } = useRunWorkflow({ router });

				const result = await runWorkflow({});

				expect(result).toEqual(mockExecutionResponse);
			});
		});

		it('should prevent execution and show error when binary mode is "combined" with filesystem mode "default"', async () => {
			const pinia = createTestingPinia({ stubActions: false });
			setActivePinia(pinia);
			const toast = useToast();
			const rootStore = useRootStore();
			const { runWorkflow } = useRunWorkflow({ router });

			vi.mocked(rootStore).binaryDataMode = 'default';
			mockDocumentStore.serialize.mockReturnValue({
				id: 'workflowId',
				nodes: [],
				settings: {
					binaryMode: BINARY_MODE_COMBINED,
				},
			} as unknown as WorkflowData);

			const result = await runWorkflow({});

			expect(result).toBeUndefined();
			expect(toast.showMessage).toHaveBeenCalledWith({
				title: useI18n().baseText('workflowRun.showError.unsupportedExecutionLogic.title'),
				message: useI18n().baseText('workflowRun.showError.unsupportedExecutionLogic.description'),
				type: 'error',
			});
		});

		it('should exclude destinationNode from startNodes when provided', async () => {
			// ARRANGE
			const mockExecutionResponse = { executionId: '123' };
			const { runWorkflow } = useRunWorkflow({ router });
			const dataCaptor = captor<IStartRunData>();

			const parentNodeName = 'parentNode';
			const destinationNodeName = 'destinationNode';

			vi.mocked(mockDocumentStore.getParentNodes).mockImplementation((nodeName: string) => {
				if (nodeName === destinationNodeName) {
					return [parentNodeName];
				}
				return [];
			});
			vi.mocked(mockDocumentStore.getNodeByName).mockImplementation((name: string) => {
				const nodes: Record<string, INodeUi> = {
					[parentNodeName]: createTestNode({ name: parentNodeName }),
					[destinationNodeName]: createTestNode({ name: destinationNodeName }),
				};
				return nodes[name];
			});

			vi.mocked(pushConnectionStore).isConnected = true;
			vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockExecutionResponse);
			mockDocumentStore.serialize.mockReturnValue({
				id: 'workflowId',
				nodes: [],
			} as unknown as WorkflowData);

			seedActiveRunData({
				[parentNodeName]: [
					{
						startTime: 1,
						executionTime: 0,
						source: [],
						data: { main: [[{ json: { test: 'data' } }]] },
					},
				],
			} as unknown as IRunData);

			// ACT
			await runWorkflow({ destinationNode: { nodeName: destinationNodeName, mode: 'inclusive' } });

			// ASSERT
			expect(workflowsStore.runWorkflow).toHaveBeenCalledTimes(1);
			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(dataCaptor);

			const startNodes = dataCaptor.value.startNodes ?? [];
			const destinationInStartNodes = startNodes.some((node) => node.name === destinationNodeName);

			expect(destinationInStartNodes).toBe(false);
		});

		it('should send dirty nodes for partial executions v2', async () => {
			const composable = useRunWorkflow({ router });
			const parentName = 'When clicking';
			const executeName = 'Code';
			mockDocumentStore.allNodes = [
				createTestNode({ name: parentName }),
				createTestNode({ name: executeName }),
			];
			const outgoing: Record<string, INodeConnections> = {
				[parentName]: {
					main: [[{ node: executeName, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			};
			mockDocumentStore.connectionsBySourceNode = outgoing;
			vi.mocked(mockDocumentStore.outgoingConnectionsByNodeName).mockImplementation(
				(nodeName) => outgoing[nodeName] ?? ({} as INodeConnections),
			);
			vi.mocked(mockDocumentStore.incomingConnectionsByNodeName).mockImplementation((nodeName) =>
				nodeName === executeName
					? { main: [[{ node: parentName, type: NodeConnectionTypes.Main, index: 0 }]] }
					: ({} as INodeConnections),
			);
			const runData = {
				[parentName]: [
					{
						startTime: 1,
						executionIndex: 0,
						executionTime: 0,
						source: [],
					},
				],
				[executeName]: [
					{
						startTime: 1,
						executionIndex: 1,
						executionTime: 8,
						source: [
							{
								previousNode: parentName,
							},
						],
					},
				],
			};
			// Node dirtiness resolves run data through the execution-state store
			// keyed by the document id, so seed the real store as well.
			executionStateStore.setWorkflowExecutionData({
				id: 'previous-execution',
				workflowData: { id: '123', nodes: [], connections: {} },
				finished: true,
				mode: 'manual',
				status: 'success',
				startedAt: new Date(),
				createdAt: new Date(),
				data: { resultData: { runData } },
			} as unknown as IExecutionResponse);
			mockDocumentStore.serialize.mockReturnValue({
				nodes: [],
			} as unknown as WorkflowData);
			vi.mocked(workflowHelpers).executeData.mockResolvedValue({
				data: {},
				node: {},
				source: null,
			} as IExecuteData);

			mockDocumentStore.checkIfNodeHasChatParent.mockReturnValue(false);
			mockDocumentStore.getParametersLastUpdate.mockImplementation((name: string) => {
				if (name === executeName) return 2;
				return undefined;
			});

			const { runWorkflow } = composable;

			await runWorkflow({
				destinationNode: { nodeName: 'Code 1', mode: 'inclusive' },
				source: 'Node.executeNode',
			});

			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ dirtyNodeNames: [executeName] }),
			);
		});

		it('should not include a completed loop in dirtyNodeNames when running a modified downstream node', async () => {
			const composable = useRunWorkflow({ router });
			const triggerName = 'Manual Trigger';
			const loopName = 'Loop Over Items';
			const inLoopName = 'Loop Body';
			const downstreamName = 'Downstream Edit Fields';

			mockDocumentStore.allNodes = [
				createTestNode({ name: triggerName, type: MANUAL_TRIGGER_NODE_TYPE }),
				createTestNode({ name: loopName, type: SPLIT_IN_BATCHES_NODE_TYPE, typeVersion: 3 }),
				createTestNode({ name: inLoopName }),
				createTestNode({ name: downstreamName }),
			];

			const outgoing: Record<string, INodeConnections> = {
				[triggerName]: {
					main: [[{ node: loopName, type: NodeConnectionTypes.Main, index: 0 }]],
				},
				[loopName]: {
					main: [
						[{ node: downstreamName, type: NodeConnectionTypes.Main, index: 0 }],
						[{ node: inLoopName, type: NodeConnectionTypes.Main, index: 0 }],
					],
				},
				[inLoopName]: {
					main: [[{ node: loopName, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			};
			const incoming: Record<string, INodeConnections> = {
				[loopName]: {
					main: [
						[
							{ node: triggerName, type: NodeConnectionTypes.Main, index: 0 },
							{ node: inLoopName, type: NodeConnectionTypes.Main, index: 0 },
						],
					],
				},
				[inLoopName]: {
					main: [[{ node: loopName, type: NodeConnectionTypes.Main, index: 1 }]],
				},
				[downstreamName]: {
					main: [[{ node: loopName, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			};

			mockDocumentStore.connectionsBySourceNode = outgoing;
			vi.mocked(mockDocumentStore.outgoingConnectionsByNodeName).mockImplementation(
				(nodeName) => outgoing[nodeName] ?? ({} as INodeConnections),
			);
			vi.mocked(mockDocumentStore.incomingConnectionsByNodeName).mockImplementation(
				(nodeName) => incoming[nodeName] ?? ({} as INodeConnections),
			);

			const runData: IRunData = {
				[triggerName]: [
					{
						startTime: 1,
						executionIndex: 0,
						executionTime: 0,
						source: [],
					},
				],
				[loopName]: [
					{
						startTime: 1,
						executionIndex: 1,
						executionTime: 1,
						source: [{ previousNode: triggerName }],
					},
					{
						startTime: 1,
						executionIndex: 3,
						executionTime: 1,
						source: [{ previousNode: inLoopName }],
					},
				],
				[inLoopName]: [
					{
						startTime: 1,
						executionIndex: 2,
						executionTime: 1,
						source: [{ previousNode: loopName }],
					},
				],
				[downstreamName]: [
					{
						startTime: 1,
						executionIndex: 4,
						executionTime: 1,
						source: [{ previousNode: loopName }],
					},
				],
			};

			seedActiveRunData(runData);
			mockDocumentStore.serialize.mockReturnValue({
				nodes: [],
			} as unknown as WorkflowData);
			vi.mocked(workflowHelpers).executeData.mockResolvedValue({
				data: {},
				node: {},
				source: null,
			} as IExecuteData);
			mockDocumentStore.checkIfNodeHasChatParent.mockReturnValue(false);
			mockDocumentStore.getParametersLastUpdate.mockImplementation((name: string) =>
				name === downstreamName ? 2 : undefined,
			);

			await composable.runWorkflow({
				destinationNode: { nodeName: downstreamName, mode: 'inclusive' },
				source: 'Node.executeNode',
			});

			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ dirtyNodeNames: [downstreamName] }),
			);
		});

		it('should include the loop entry node in dirtyNodeNames when running a modified dead-end branch inside the loop body', async () => {
			const composable = useRunWorkflow({ router });
			const triggerName = 'Manual Trigger';
			const loopName = 'Loop Over Items';
			const inLoopName = 'HTTP';
			const deadEndName = 'Append row';
			const downstreamName = 'Downstream Edit Fields';

			mockDocumentStore.allNodes = [
				createTestNode({ name: triggerName, type: MANUAL_TRIGGER_NODE_TYPE }),
				createTestNode({ name: loopName, type: SPLIT_IN_BATCHES_NODE_TYPE, typeVersion: 3 }),
				createTestNode({ name: inLoopName }),
				createTestNode({ name: deadEndName }),
				createTestNode({ name: downstreamName }),
			];

			const outgoing: Record<string, INodeConnections> = {
				[triggerName]: {
					main: [[{ node: loopName, type: NodeConnectionTypes.Main, index: 0 }]],
				},
				[loopName]: {
					main: [
						[{ node: downstreamName, type: NodeConnectionTypes.Main, index: 0 }],
						[{ node: inLoopName, type: NodeConnectionTypes.Main, index: 0 }],
					],
				},
				[inLoopName]: {
					main: [
						[
							{ node: loopName, type: NodeConnectionTypes.Main, index: 0 },
							{ node: deadEndName, type: NodeConnectionTypes.Main, index: 0 },
						],
					],
				},
			};
			const incoming: Record<string, INodeConnections> = {
				[loopName]: {
					main: [
						[
							{ node: triggerName, type: NodeConnectionTypes.Main, index: 0 },
							{ node: inLoopName, type: NodeConnectionTypes.Main, index: 0 },
						],
					],
				},
				[inLoopName]: {
					main: [[{ node: loopName, type: NodeConnectionTypes.Main, index: 1 }]],
				},
				[deadEndName]: {
					main: [[{ node: inLoopName, type: NodeConnectionTypes.Main, index: 0 }]],
				},
				[downstreamName]: {
					main: [[{ node: loopName, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			};

			mockDocumentStore.connectionsBySourceNode = outgoing;
			vi.mocked(mockDocumentStore.outgoingConnectionsByNodeName).mockImplementation(
				(nodeName) => outgoing[nodeName] ?? ({} as INodeConnections),
			);
			vi.mocked(mockDocumentStore.incomingConnectionsByNodeName).mockImplementation(
				(nodeName) => incoming[nodeName] ?? ({} as INodeConnections),
			);

			const runData: IRunData = {
				[triggerName]: [
					{
						startTime: 1,
						executionIndex: 0,
						executionTime: 0,
						source: [],
					},
				],
				[loopName]: [
					{
						startTime: 1,
						executionIndex: 1,
						executionTime: 1,
						source: [{ previousNode: triggerName }],
					},
					{
						startTime: 1,
						executionIndex: 4,
						executionTime: 1,
						source: [{ previousNode: inLoopName }],
					},
				],
				[inLoopName]: [
					{
						startTime: 1,
						executionIndex: 2,
						executionTime: 1,
						source: [{ previousNode: loopName }],
					},
				],
				[deadEndName]: [
					{
						startTime: 1,
						executionIndex: 3,
						executionTime: 1,
						source: [{ previousNode: inLoopName }],
					},
				],
				[downstreamName]: [
					{
						startTime: 1,
						executionIndex: 5,
						executionTime: 1,
						source: [{ previousNode: loopName }],
					},
				],
			};

			seedActiveRunData(runData);
			mockDocumentStore.serialize.mockReturnValue({
				nodes: [],
			} as unknown as WorkflowData);
			vi.mocked(workflowHelpers).executeData.mockResolvedValue({
				data: {},
				node: {},
				source: null,
			} as IExecuteData);
			mockDocumentStore.checkIfNodeHasChatParent.mockReturnValue(false);
			mockDocumentStore.getParametersLastUpdate.mockImplementation((name: string) =>
				name === deadEndName ? 2 : undefined,
			);

			await composable.runWorkflow({
				destinationNode: { nodeName: deadEndName, mode: 'inclusive' },
				source: 'Node.executeNode',
			});

			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					dirtyNodeNames: expect.arrayContaining([deadEndName, loopName]),
				}),
			);
		});

		it('should send triggerToStartFrom if triggerNode and nodeData are passed in', async () => {
			// ARRANGE
			const composable = useRunWorkflow({ router });
			const triggerNode = 'Chat Trigger';
			const nodeData = mock<ITaskData>();
			mockDocumentStore.serialize.mockReturnValue(mock<WorkflowData>({ nodes: [] }));

			const { runWorkflow } = composable;

			// ACT
			await runWorkflow({ triggerNode, nodeData });

			// ASSERT
			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					triggerToStartFrom: {
						name: triggerNode,
						data: nodeData,
					},
					startNodes: [],
				}),
			);
		});

		it('should retrigger workflow from child node if triggerNode and nodeData are passed in', async () => {
			// ARRANGE
			const composable = useRunWorkflow({ router });
			const triggerNode = 'Chat Trigger';
			const nodeData = mock<ITaskData>();
			vi.mocked(mockDocumentStore.getChildNodes).mockReturnValue(['Child node']);
			mockDocumentStore.serialize.mockReturnValue(mock<WorkflowData>({ nodes: [] }));

			const { runWorkflow } = composable;

			// ACT
			await runWorkflow({ triggerNode, nodeData });

			// ASSERT
			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					triggerToStartFrom: {
						name: triggerNode,
						data: nodeData,
					},
					startNodes: [
						{
							name: 'Child node',
							sourceData: null,
						},
					],
				}),
			);
		});

		it('should retrigger workflow from trigger node if rerunTriggerNode is set', async () => {
			// ARRANGE
			const composable = useRunWorkflow({ router });
			const triggerNode = 'Chat Trigger';
			const nodeData = mock<ITaskData>();
			mockDocumentStore.serialize.mockReturnValue(mock<WorkflowData>({ nodes: [] }));

			const { runWorkflow } = composable;

			// ACT
			await runWorkflow({ triggerNode, nodeData, rerunTriggerNode: true });

			// ASSERT
			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					triggerToStartFrom: {
						name: triggerNode,
						data: nodeData,
					},
					startNodes: [],
				}),
			);
		});

		it('should send triggerToStartFrom if triggerNode is passed in without nodeData', async () => {
			// ARRANGE
			const { runWorkflow } = useRunWorkflow({ router });
			const triggerNode = 'Chat Trigger';
			mockDocumentStore.serialize.mockReturnValue(mock<WorkflowData>({ nodes: [] }));

			// ACT
			await runWorkflow({ triggerNode });

			// ASSERT
			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					triggerToStartFrom: {
						name: triggerNode,
					},
				}),
			);
		});

		it('sends agentRequest on partial execution', async () => {
			// ARRANGE
			const mockExecutionResponse = { executionId: '123' };
			const mockRunData = { nodeName: [] };
			const { runWorkflow } = useRunWorkflow({ router });
			const dataCaptor = captor();
			const agentRequest = {
				query: { 'Test node': { query: 'query' } },
				toolName: 'tool',
			};

			const workflowData = {
				id: 'workflowId',
				nodes: [
					{
						id: 'Test id',
						name: 'Test node',
						parameters: {
							param: '0',
						},
						position: [0, 0],
						type: 'n8n-nodes-base.test',
						typeVersion: 1,
					} as INode,
				],
				connections: {},
			};

			vi.mocked(mockDocumentStore.getNodeByName).mockImplementation((name: string) =>
				name === 'Test node' ? createTestNode({ id: 'Test id', name: 'Test node' }) : null,
			);

			vi.mocked(pushConnectionStore).isConnected = true;
			vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockExecutionResponse);
			mockDocumentStore.serialize.mockReturnValue(workflowData);
			seedActiveRunData(mockRunData);
			vi.mocked(agentRequestStore).getAgentRequest.mockReturnValue(agentRequest);

			// `createTestingPinia({ stubActions: false })` eagerly spies every action,
			// so the `seedActiveRunData` call above is already recorded. Clear it so the
			// assertions below count only the calls made by `runWorkflow`.
			const setWorkflowExecutionData = vi
				.spyOn(executionStateStore, 'setWorkflowExecutionData')
				.mockClear();

			// ACT
			const result = await runWorkflow({
				destinationNode: { nodeName: 'Test node', mode: 'inclusive' },
			});

			// ASSERT
			expect(agentRequestStore.getAgentRequest).toHaveBeenCalledWith('123', 'Test id');
			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith({
				agentRequest: {
					query: { 'Test node': { query: 'query' } },
					tool: {
						name: 'tool',
					},
				},
				destinationNode: { nodeName: 'Test node', mode: 'inclusive' },
				dirtyNodeNames: undefined,
				runData: mockRunData,
				startNodes: [
					{
						name: 'Test node',
						sourceData: null,
					},
				],
				triggerToStartFrom: undefined,
				workflowId: workflowData.id,
			});
			expect(result).toEqual(mockExecutionResponse);
			expect(setWorkflowExecutionData).toHaveBeenCalledTimes(1);
			expect(setWorkflowExecutionData).toHaveBeenCalledWith(dataCaptor);
			expect(dataCaptor.value).toMatchObject({ data: { resultData: { runData: mockRunData } } });
		});

		describe('run data of replaced nodes', () => {
			async function runPartialExecutionWith({
				executedNodeId,
				currentNodeId,
			}: {
				executedNodeId: string;
				currentNodeId: string;
			}) {
				const { runWorkflow } = useRunWorkflow({ router });
				const runData = { 'Test node': [] };

				vi.mocked(mockDocumentStore.getNodeByName).mockImplementation((name: string) =>
					name === 'Test node' ? createTestNode({ id: currentNodeId, name: 'Test node' }) : null,
				);
				vi.mocked(pushConnectionStore).isConnected = true;
				vi.mocked(workflowsStore).runWorkflow.mockResolvedValue({ executionId: '123' });

				mockDocumentStore.serialize.mockReturnValue({
					id: 'workflowId',
					nodes: [createTestNode({ id: currentNodeId, name: 'Test node' })],
					connections: {},
				});

				seedActiveRunData(runData, [createTestNode({ id: executedNodeId, name: 'Test node' })]);

				await runWorkflow({
					destinationNode: { nodeName: 'Test node', mode: 'inclusive' },
				});

				return vi.mocked(workflowsStore).runWorkflow.mock.calls.at(-1)?.[0];
			}

			it('drops the entry when the name now belongs to a different node', async () => {
				const startRunData = await runPartialExecutionWith({
					executedNodeId: 'executed-id',
					currentNodeId: 'added-after-the-run',
				});

				expect(startRunData?.runData).toEqual({});
			});

			it('keeps the entry for the node that recorded it', async () => {
				const startRunData = await runPartialExecutionWith({
					executedNodeId: 'same-id',
					currentNodeId: 'same-id',
				});

				expect(startRunData?.runData).toEqual({ 'Test node': [] });
			});
		});

		it('retains the original run data', async () => {
			// ARRANGE
			const mockExecutionResponse = { executionId: '123' };
			const mockRunData = { nodeName: [] };
			const { runWorkflow } = useRunWorkflow({ router });
			const dataCaptor = captor();

			vi.mocked(pushConnectionStore).isConnected = true;
			vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockExecutionResponse);
			mockDocumentStore.serialize.mockReturnValue(
				mock<WorkflowData>({ id: 'workflowId', nodes: [] }),
			);
			seedActiveRunData(mockRunData);

			// `createTestingPinia({ stubActions: false })` eagerly spies every action,
			// so the `seedActiveRunData` call above is already recorded. Clear it so the
			// assertions below count only the calls made by `runWorkflow`.
			const setWorkflowExecutionData = vi
				.spyOn(executionStateStore, 'setWorkflowExecutionData')
				.mockClear();

			// ACT
			const result = await runWorkflow({
				destinationNode: { nodeName: 'some node name', mode: 'inclusive' },
			});

			// ASSERT
			expect(result).toEqual(mockExecutionResponse);
			expect(setWorkflowExecutionData).toHaveBeenCalledTimes(1);
			expect(setWorkflowExecutionData).toHaveBeenCalledWith(dataCaptor);
			expect(dataCaptor.value).toMatchObject({ data: { resultData: { runData: mockRunData } } });
		});

		it("does not send run data if it's not a partial execution", async () => {
			// ARRANGE
			const mockExecutionResponse = { executionId: '123' };
			const mockRunData = { nodeName: [] };
			const { runWorkflow } = useRunWorkflow({ router });
			const dataCaptor = captor();

			vi.mocked(pushConnectionStore).isConnected = true;
			vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockExecutionResponse);
			mockDocumentStore.serialize.mockReturnValue(
				mock<WorkflowData>({ id: 'workflowId', nodes: [] }),
			);
			seedActiveRunData(mockRunData);

			// ACT
			const result = await runWorkflow({});

			// ASSERT
			expect(result).toEqual(mockExecutionResponse);
			expect(workflowsStore.runWorkflow).toHaveBeenCalledTimes(1);
			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(dataCaptor);
			expect(dataCaptor.value).toHaveProperty('runData', undefined);
		});

		it('should set execution data to null if the execution did not start successfully', async () => {
			const { runWorkflow } = useRunWorkflow({ router });

			mockDocumentStore.serialize.mockReturnValue({
				id: 'workflowId',
				nodes: [],
			} as unknown as WorkflowData);

			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

			// Simulate failed execution start
			vi.mocked(workflowsStore).runWorkflow.mockRejectedValueOnce(new Error());

			await runWorkflow({});

			expect(workflowsStore.runWorkflow).toHaveBeenCalledTimes(1);
			expect(setWorkflowExecutionData).lastCalledWith(null);
		});

		describe('setupWebsocket for partial chat execution', () => {
			const workflowWithChatTriggerResponseNodes = {
				id: 'workflowId',
				nodes: [
					{
						name: 'Chat Trigger',
						type: CHAT_TRIGGER_NODE_TYPE,
						parameters: {
							options: {
								responseMode: 'responseNodes',
							},
						},
						disabled: false,
					} as unknown as INode,
				],
			} as unknown as WorkflowData;

			beforeEach(() => {
				vi.mocked(pushConnectionStore).isConnected = true;
				vi.mocked(workflowsStore).runWorkflow.mockResolvedValue({ executionId: 'exec-123' });
				mockDocumentStore.checkIfNodeHasChatParent.mockReturnValue(false);
				mockDocumentStore.checkIfToolNodeHasChatParent.mockReturnValue(false);
			});

			it('emits setupWebsocket when chat trigger has responseMode responseNodes and no active ws', async () => {
				vi.mocked(useChat).mockReturnValue({ ws: null } as unknown as ReturnType<typeof useChat>);
				const { runWorkflow } = useRunWorkflow({ router });

				mockDocumentStore.serialize.mockReturnValue(workflowWithChatTriggerResponseNodes);

				await runWorkflow({ triggerNode: 'Chat Trigger' });

				expect(chatEventBus.emit).toHaveBeenCalledWith('setupWebsocket', 'exec-123');
			});

			it('does not emit setupWebsocket when chatStore.ws is already set', async () => {
				vi.mocked(useChat).mockReturnValue({
					ws: {} as WebSocket,
				} as unknown as ReturnType<typeof useChat>);
				const { runWorkflow } = useRunWorkflow({ router });

				mockDocumentStore.serialize.mockReturnValue(workflowWithChatTriggerResponseNodes);

				await runWorkflow({ triggerNode: 'Chat Trigger' });

				expect(chatEventBus.emit).not.toHaveBeenCalledWith('setupWebsocket', expect.anything());
			});

			it('does not emit setupWebsocket when source is RunData.ManualChatMessage', async () => {
				vi.mocked(useChat).mockReturnValue({ ws: null } as unknown as ReturnType<typeof useChat>);
				const { runWorkflow } = useRunWorkflow({ router });

				mockDocumentStore.serialize.mockReturnValue(workflowWithChatTriggerResponseNodes);

				await runWorkflow({ triggerNode: 'Chat Trigger', source: 'RunData.ManualChatMessage' });

				expect(chatEventBus.emit).not.toHaveBeenCalledWith('setupWebsocket', expect.anything());
			});

			it('does not emit setupWebsocket when source is RunData.ManualChatTrigger', async () => {
				vi.mocked(useChat).mockReturnValue({ ws: null } as unknown as ReturnType<typeof useChat>);
				const { runWorkflow } = useRunWorkflow({ router });

				mockDocumentStore.serialize.mockReturnValue(workflowWithChatTriggerResponseNodes);

				await runWorkflow({ triggerNode: 'Chat Trigger', source: 'RunData.ManualChatTrigger' });

				expect(chatEventBus.emit).not.toHaveBeenCalledWith('setupWebsocket', expect.anything());
			});
		});

		describe('Chat trigger warnings', () => {
			const mockExecutionResponse = { executionId: '123' };
			const toast = useToast();
			const i18n = useI18n();

			beforeEach(() => {
				vi.mocked(pushConnectionStore).isConnected = true;
				vi.mocked(workflowsStore).runWorkflow.mockResolvedValue(mockExecutionResponse);
				seedActiveRunData({ NodeName: [] });
			});

			it("should show a warning if there are no chat response nodes and chat trigger's response mode is `responseNodes`", async () => {
				const { runWorkflow } = useRunWorkflow({ router });
				mockDocumentStore.serialize.mockReturnValue({
					id: 'workflowId',
					nodes: [
						{
							name: 'Chat Trigger',
							type: CHAT_TRIGGER_NODE_TYPE,
							parameters: {
								options: {
									responseMode: 'responseNodes',
								},
							},
						},
					],
				} as unknown as WorkflowData);

				const result = await runWorkflow({ triggerNode: 'Chat Trigger' });

				expect(result).toEqual(mockExecutionResponse);
				expect(toast.showMessage).toHaveBeenCalledWith({
					title: i18n.baseText('workflowRun.showWarning.noChatResponseNodes.title'),
					message: i18n.baseText('workflowRun.showWarning.noChatResponseNodes.description'),
					type: 'warning',
				});
			});

			it.each([['lastNode'], ['streaming']])(
				"should not show a warning if there are no chat response nodes but chat trigger's response mode is `%s`",
				async (responseMode) => {
					const { runWorkflow } = useRunWorkflow({ router });
					mockDocumentStore.serialize.mockReturnValue({
						id: 'workflowId',
						nodes: [
							{
								name: 'Chat Trigger',
								type: CHAT_TRIGGER_NODE_TYPE,
								parameters: {
									options: {
										responseMode,
									},
								},
							},
						],
					} as unknown as WorkflowData);

					const result = await runWorkflow({ triggerNode: 'Chat Trigger' });

					expect(result).toEqual(mockExecutionResponse);
					expect(toast.showMessage).not.toHaveBeenCalled();
				},
			);

			it('should not show a warning if the workflow was started from a different trigger node', async () => {
				const { runWorkflow } = useRunWorkflow({ router });
				mockDocumentStore.serialize.mockReturnValue({
					id: 'workflowId',
					nodes: [
						{
							name: 'Chat Trigger',
							type: CHAT_TRIGGER_NODE_TYPE,
							parameters: {
								options: {
									responseMode: 'responseNodes',
								},
							},
						},
						{
							name: 'Manual Trigger',
							type: MANUAL_TRIGGER_NODE_TYPE,
						},
					],
				} as unknown as WorkflowData);

				const result = await runWorkflow({ triggerNode: 'Manual Trigger' });

				expect(result).toEqual(mockExecutionResponse);
				expect(toast.showMessage).not.toHaveBeenCalled();
			});

			it.each([
				[CHAT_NODE_TYPE],
				[CHAT_TOOL_NODE_TYPE],
				[CHAT_HITL_TOOL_NODE_TYPE],
				[RESPOND_TO_WEBHOOK_NODE_TYPE],
			])(
				'should not show a warning if the there are response nodes in the workflow (%s)',
				async (responseNodeType) => {
					const { runWorkflow } = useRunWorkflow({ router });
					mockDocumentStore.serialize.mockReturnValue({
						id: 'workflowId',
						nodes: [
							{
								name: 'Chat Trigger',
								type: CHAT_TRIGGER_NODE_TYPE,
								parameters: {
									options: {
										responseMode: 'responseNodes',
									},
								},
							},
							{
								name: 'Response Node',
								type: responseNodeType,
							},
						],
					} as unknown as WorkflowData);

					const result = await runWorkflow({ triggerNode: 'Chat Trigger' });

					expect(result).toEqual(mockExecutionResponse);
					expect(toast.showMessage).not.toHaveBeenCalled();
				},
			);

			it('should show a warning if all the response nodes are disabled', async () => {
				const { runWorkflow } = useRunWorkflow({ router });
				mockDocumentStore.serialize.mockReturnValue({
					id: 'workflowId',
					nodes: [
						{
							name: 'Chat Trigger',
							type: CHAT_TRIGGER_NODE_TYPE,
							parameters: {
								options: {
									responseMode: 'responseNodes',
								},
							},
						},
						{
							name: 'Response Node',
							type: CHAT_NODE_TYPE,
							disabled: true,
						},
					],
				} as unknown as WorkflowData);

				const result = await runWorkflow({ triggerNode: 'Chat Trigger' });

				expect(result).toEqual(mockExecutionResponse);
				expect(toast.showMessage).toHaveBeenCalledWith({
					title: i18n.baseText('workflowRun.showWarning.noChatResponseNodes.title'),
					message: i18n.baseText('workflowRun.showWarning.noChatResponseNodes.description'),
					type: 'warning',
				});
			});
		});
	});

	describe('consolidateRunDataAndStartNodes()', () => {
		it('should return empty runData and startNodeNames if runData is null', () => {
			const { consolidateRunDataAndStartNodes } = useRunWorkflow({ router });
			const workflowMock = {
				getParentNodes: vi.fn(),
				getNode: vi.fn(),
			} as Partial<WorkflowObjectAccessors> as WorkflowObjectAccessors;

			const result = consolidateRunDataAndStartNodes([], null, undefined, workflowMock);
			expect(result).toEqual({ runData: undefined, startNodeNames: [] });
		});

		it('should return correct startNodeNames and newRunData for given directParentNodes and runData', () => {
			const { consolidateRunDataAndStartNodes } = useRunWorkflow({ router });
			const directParentNodes = ['node1', 'node2'];
			const runData = {
				node2: [{ data: { main: [[{ json: { value: 'data2' } }]] } }],
				node3: [{ data: { main: [[{ json: { value: 'data3' } }]] } }],
			} as unknown as IRunData;
			const pinData: IPinData = {
				node2: [{ json: { value: 'data2' } }],
			};
			const workflowMock = {
				getParentNodes: vi.fn().mockImplementation((node) => {
					if (node === 'node1') return ['node3'];
					return [];
				}),
				getNode: (name: string) => {
					if (name === 'node1') return { disabled: false };
					if (name === 'node2') return { disabled: false };
					if (name === 'node3') return { disabled: true };
					return null;
				},
			} as Partial<WorkflowObjectAccessors> as WorkflowObjectAccessors;

			const result = consolidateRunDataAndStartNodes(
				directParentNodes,
				runData,
				pinData,
				workflowMock,
			);

			expect(result.startNodeNames).toContain('node1');
			expect(result.startNodeNames).not.toContain('node3');
			expect(result.runData).toEqual(runData);
		});

		it('should include directParentNode in startNodeNames if it has no runData or pinData', () => {
			const { consolidateRunDataAndStartNodes } = useRunWorkflow({ router });
			const directParentNodes = ['node1'];
			const runData = {
				node2: [
					{
						data: {
							main: [[{ json: { value: 'data2' } }]],
						},
					},
				],
			} as unknown as IRunData;
			const workflowMock = {
				getParentNodes: vi.fn().mockReturnValue([]),
				getNode: (name: string) => {
					if (name === 'node1') return { disabled: false };
					return null;
				},
			} as Partial<WorkflowObjectAccessors> as WorkflowObjectAccessors;

			const result = consolidateRunDataAndStartNodes(
				directParentNodes,
				runData,
				undefined,
				workflowMock,
			);

			expect(result.startNodeNames).toContain('node1');
			expect(result.runData).toBeUndefined();
		});

		it('should rerun failed parent nodes, adding them to the returned list of start nodes and not adding their result to runData', () => {
			const { consolidateRunDataAndStartNodes } = useRunWorkflow({ router });
			const directParentNodes = ['node1'];
			const runData = {
				node1: [
					{
						error: new ExpressionError('error'),
					},
				],
			} as unknown as IRunData;
			const workflowMock = {
				getParentNodes: vi.fn().mockReturnValue([]),
				getNode: (name: string) => {
					if (name === 'node1') return { disabled: false };
					if (name === 'node2') return { disabled: false };
					return null;
				},
			} as Partial<WorkflowObjectAccessors> as WorkflowObjectAccessors;

			const result = consolidateRunDataAndStartNodes(
				directParentNodes,
				runData,
				undefined,
				workflowMock,
			);

			expect(result.startNodeNames).toContain('node1');
			expect(result.runData).toEqual(undefined);
		});
	});

	describe('runEntireWorkflow()', () => {
		it('should invoke runWorkflow with expected arguments', async () => {
			const runWorkflowComposable = useRunWorkflow({ router });

			mockDocumentStore.serialize.mockReturnValue({
				id: 'workflowId',
				nodes: [],
			} as unknown as WorkflowData);

			await runWorkflowComposable.runEntireWorkflow('main', 'foo');

			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith({
				runData: undefined,
				startNodes: [],
				triggerToStartFrom: {
					data: undefined,
					name: 'foo',
				},
				workflowId: 'workflowId',
			});
		});

		it('should resolve single trigger when no trigger is selected', async () => {
			const chatTrigger = createTestNode({
				name: 'When chat message received',
				type: CHAT_TRIGGER_NODE_TYPE,
			});
			const runWorkflowComposable = useRunWorkflow({ router });

			mockDocumentStore.allNodes = [chatTrigger];
			useWorkflowExecutionStateStore(createWorkflowDocumentId('123')).setSelectedTriggerNodeName(
				undefined,
			);
			mockDocumentStore.serialize.mockReturnValue({
				id: 'workflowId',
				nodes: [],
			} as unknown as WorkflowData);

			await runWorkflowComposable.runEntireWorkflow('main');

			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					triggerToStartFrom: {
						data: undefined,
						name: 'When chat message received',
					},
				}),
			);
		});

		it('should not resolve trigger when multiple triggers exist', async () => {
			const chatTrigger = createTestNode({
				name: 'When chat message received',
				type: CHAT_TRIGGER_NODE_TYPE,
			});
			const manualTrigger = createTestNode({
				name: 'Manual Trigger',
				type: MANUAL_TRIGGER_NODE_TYPE,
			});
			const runWorkflowComposable = useRunWorkflow({ router });

			mockDocumentStore.allNodes = [chatTrigger, manualTrigger];
			useWorkflowExecutionStateStore(createWorkflowDocumentId('123')).setSelectedTriggerNodeName(
				undefined,
			);
			mockDocumentStore.serialize.mockReturnValue({
				id: 'workflowId',
				nodes: [],
			} as unknown as WorkflowData);

			await runWorkflowComposable.runEntireWorkflow('main');

			expect(workflowsStore.runWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					triggerToStartFrom: undefined,
				}),
			);
		});
	});

	describe('stopCurrentExecution()', () => {
		it('waits for the pending execution id instead of dropping the stop request', async () => {
			const runWorkflowComposable = useRunWorkflow({ router });
			const { useExecutionsStore } = await import(
				'@/features/execution/executions/executions.store'
			);
			const executionsStore = useExecutionsStore();
			const stopSpy = vi
				.spyOn(executionsStore, 'stopCurrentExecution')
				.mockResolvedValue({ mode: 'manual', status: 'canceled' } as IExecutionsStopData);
			vi.spyOn(workflowsStore, 'getExecution').mockResolvedValue({
				status: 'canceled',
			} as IExecutionResponse);

			// Run accepted, backend id not yet known.
			executionStateStore.setActiveExecutionId(null);

			const stopPromise = runWorkflowComposable.stopCurrentExecution();
			expect(stopSpy).not.toHaveBeenCalled();

			executionStateStore.setActiveExecutionId('exec-late');
			await stopPromise;

			expect(stopSpy).toHaveBeenCalledWith('exec-late');
		});

		it('stamps id and clears activeExecutionId before setWorkflowExecutionData when execution finished before stop', async () => {
			const runWorkflowComposable = useRunWorkflow({ router });
			const finishedExecution: IExecutionResponse = {
				id: 'exec-fin',
				workflowData: createTestWorkflow({ id: 'test-wf-id' }),
				finished: true,
				mode: 'manual',
				status: 'success',
				startedAt: new Date('2025-04-01T00:00:00.000Z'),
				stoppedAt: new Date('2025-04-01T00:00:30.000Z'),
				createdAt: new Date('2025-04-01T00:00:00.000Z'),
				data: {
					resultData: {
						runData: {},
					},
				} as IExecutionResponse['data'],
			};
			const setActiveExecutionIdSpy = vi.spyOn(executionStateStore, 'setActiveExecutionId');
			const setWorkflowExecutionDataSpy = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

			// Stop API throws because the execution already finished server-side.
			const { useExecutionsStore } = await import(
				'@/features/execution/executions/executions.store'
			);
			const executionsStore = useExecutionsStore();
			vi.spyOn(executionsStore, 'stopCurrentExecution').mockRejectedValue(
				new Error('Execution already finished'),
			);
			// getExecution returns the canonical finished snapshot (with id).
			vi.spyOn(workflowsStore, 'getExecution').mockResolvedValue(finishedExecution);

			executionStateStore.setActiveExecutionId('exec-fin');

			(mockDocumentStore as unknown as { getSnapshot: () => unknown }).getSnapshot = vi
				.fn()
				.mockReturnValue({ id: 'test-wf-id' });

			void runWorkflowComposable.stopCurrentExecution();

			await waitFor(() =>
				expect(setWorkflowExecutionDataSpy).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'exec-fin', finished: true }),
				),
			);

			// activeExecutionId(undefined) must run BEFORE setWorkflowExecutionData(executedData)
			// so the facade's else-branch sets displayedExecutionId to the freshly-fetched id.
			const clearActiveCallIdx = setActiveExecutionIdSpy.mock.invocationCallOrder.findIndex(
				(_order, idx) => setActiveExecutionIdSpy.mock.calls[idx][0] === undefined,
			);
			const setDataCallIdx = setWorkflowExecutionDataSpy.mock.invocationCallOrder.findIndex(
				(_order, idx) =>
					(setWorkflowExecutionDataSpy.mock.calls[idx][0] as IExecutionResponse | null)?.id ===
					'exec-fin',
			);
			expect(clearActiveCallIdx).toBeGreaterThanOrEqual(0);
			expect(setDataCallIdx).toBeGreaterThanOrEqual(0);
			expect(setActiveExecutionIdSpy.mock.invocationCallOrder[clearActiveCallIdx]).toBeLessThan(
				setWorkflowExecutionDataSpy.mock.invocationCallOrder[setDataCallIdx],
			);
		});

		it('should not prematurely call markExecutionAsStopped() while execution status is still "running"', async () => {
			const runWorkflowComposable = useRunWorkflow({ router });
			const executionData: IExecutionResponse = {
				id: 'test-exec-id',
				workflowData: createTestWorkflow({ id: 'test-wf-id' }),
				finished: false,
				mode: 'manual',
				status: 'running',
				startedAt: new Date('2025-04-01T00:00:00.000Z'),
				createdAt: new Date('2025-04-01T00:00:00.000Z'),
			};
			const markStoppedSpy = vi.spyOn(executionStateStore, 'markExecutionAsStopped');
			const getExecutionSpy = vi.spyOn(workflowsStore, 'getExecution');

			const { useWorkflowsListStore } = await import('@/app/stores/workflowsList.store');
			const workflowsListStore = useWorkflowsListStore();
			(workflowsListStore.activeWorkflows as string[]).splice(
				0,
				workflowsListStore.activeWorkflows.length,
				'test-wf-id',
			);
			executionStateStore.setActiveExecutionId('test-exec-id');
			useWorkflowExecutionStateStore(createWorkflowDocumentId('123')).setExecutionWaitingForWebhook(
				false,
			);

			getExecutionSpy.mockResolvedValue(executionData);

			// Exercise - don't wait for returned promise to resolve
			void runWorkflowComposable.stopCurrentExecution();

			// Assert that markExecutionAsStopped() isn't called yet after a simulated delay
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(markStoppedSpy).not.toHaveBeenCalled();
			await waitFor(() => expect(getExecutionSpy).toHaveBeenCalledWith('test-exec-id'));

			getExecutionSpy.mockReset();
			expect(getExecutionSpy).toHaveBeenCalledTimes(0);

			// Simulated executionFinished event
			getExecutionSpy.mockResolvedValue({
				...executionData,
				status: 'canceled',
				stoppedAt: new Date('2025-04-01T00:00:99.000Z'),
			});

			// Assert that markExecutionAsStopped() is called eventually
			await waitFor(() => expect(markStoppedSpy).toHaveBeenCalled());
			expect(getExecutionSpy).toHaveBeenCalledWith('test-exec-id');
		});
	});

	describe('sortNodesByYPosition()', () => {
		const getNodeUi = (name: string, position: [number, number]) => {
			return {
				name,
				position,
				type: 'n8n-nodes-base.test',
				typeVersion: 1,
				id: name,
				parameters: {},
			};
		};
		it('should sort nodes by Y position in ascending order', () => {
			const { sortNodesByYPosition } = useRunWorkflow({ router });

			const topNode = 'topNode';
			const middleNode = 'middleNode';
			const bottomNode = 'bottomNode';

			vi.mocked(mockDocumentStore.getNodeByName).mockImplementation((name: string) => {
				if (name === topNode) return getNodeUi(topNode, [100, 50]);
				if (name === middleNode) return getNodeUi(middleNode, [200, 200]);
				if (name === bottomNode) return getNodeUi(bottomNode, [150, 350]);
				return null;
			});

			// Test with different order of input nodes
			const result = sortNodesByYPosition([bottomNode, topNode, middleNode]);

			// Should be sorted by Y position (top to bottom)
			expect(result).toEqual([topNode, middleNode, bottomNode]);
		});
	});
});
