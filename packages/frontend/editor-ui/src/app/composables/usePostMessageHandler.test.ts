import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { shallowRef } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { jsonParse } from 'n8n-workflow';
import { usePostMessageControls, usePostMessageHandler } from './usePostMessageHandler';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useNotificationsStore } from '@n8n/stores/notifications.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { defaultSettings } from '@n8n/frontend-test-utils';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';

const mockImportWorkflowExact = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/app/composables/useWorkflowImport', () => ({
	useWorkflowImport: vi.fn(() => ({
		importWorkflowExact: mockImportWorkflowExact,
	})),
}));

const mockResetWorkspace = vi.hoisted(() => vi.fn());
const mockOpenExecution = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const mockFitView = vi.hoisted(() => vi.fn());
vi.mock('@/app/composables/useCanvasOperations', () => ({
	useCanvasOperations: vi.fn(() => ({
		resetWorkspace: mockResetWorkspace,
		openExecution: mockOpenExecution,
		fitView: mockFitView,
	})),
}));

const mockIsProductionExecutionPreview = vi.hoisted(() => ({ value: false }));
vi.mock('@/app/composables/useNodeHelpers', () => ({
	useNodeHelpers: vi.fn(() => ({
		isProductionExecutionPreview: mockIsProductionExecutionPreview,
		updateNodesInputIssues: vi.fn(),
		updateNodesCredentialsIssues: vi.fn(),
	})),
}));

vi.mock('@/app/composables/useExternalHooks', () => ({
	useExternalHooks: vi.fn(() => ({
		run: vi.fn().mockResolvedValue(undefined),
	})),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: vi.fn(() => ({
		track: vi.fn(),
	})),
}));

const mockToastShowError = vi.hoisted(() => vi.fn());
const mockToastShowMessage = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useToast', () => ({
	useToast: vi.fn(() => ({
		showError: mockToastShowError,
		showMessage: mockToastShowMessage,
	})),
}));

const mockFetchAllCredentialsForWorkflow = vi.hoisted(() => vi.fn());
vi.mock('@/features/credentials/credentials.store', () => ({
	useCredentialsStore: vi.fn(() => ({
		fetchUsableCredentials: mockFetchAllCredentialsForWorkflow,
	})),
}));

const mockCanvasEventBusEmit = vi.hoisted(() => vi.fn());
vi.mock('@/features/workflows/canvas/canvas.eventBus', () => ({
	canvasEventBus: {
		emit: mockCanvasEventBusEmit,
	},
}));

const mockBuildExecutionResponseFromSchema = vi.hoisted(() =>
	vi.fn().mockReturnValue({ workflowData: { id: 'w1' } } as unknown as IExecutionResponse),
);
vi.mock('@/features/execution/executions/executions.utils', async (importOriginal) => {
	const actual = (await importOriginal()) as object;
	return {
		...actual,
		buildExecutionResponseFromSchema: mockBuildExecutionResponseFromSchema,
	};
});

const mockRoute = vi.hoisted(() => ({
	name: 'workflow' as string,
	query: {} as Record<string, string>,
	params: {} as Record<string, string>,
}));
vi.mock('vue-router', async (importOriginal) => {
	const actual = (await importOriginal()) as object;
	return {
		...actual,
		useRoute: vi.fn(() => mockRoute),
	};
});

function dispatchPostMessage(payload: Record<string, unknown>) {
	window.dispatchEvent(
		new MessageEvent('message', {
			data: JSON.stringify(payload),
		}),
	);
}

describe('usePostMessageHandler', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia());
		mockIsProductionExecutionPreview.value = false;
		mockRoute.name = 'workflow';
		mockRoute.query = {};
		mockRoute.params = {};
	});

	// The handler resolves the execution-state store via
	// `currentWorkflowDocumentStore.value.documentId`. Tests pass a mock document
	// store whose `documentId` is `createWorkflowDocumentId('')`, so this returns the
	// same store instance the handler writes to.
	function getExecutionStateStore() {
		return useWorkflowExecutionStateStore(createWorkflowDocumentId(''));
	}

	afterEach(() => {
		// Ensure listeners are cleaned up
	});

	describe('setup and cleanup', () => {
		it('should add message event listener on setup', () => {
			const addEventListenerSpy = vi.spyOn(window, 'addEventListener');
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});

			setup();

			expect(addEventListenerSpy).toHaveBeenCalledWith('message', expect.any(Function));

			cleanup();
		});

		it('should remove message event listener on cleanup', () => {
			const removeEventListenerSpy = vi.spyOn(window, 'removeEventListener');
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});

			setup();
			cleanup();

			expect(removeEventListenerSpy).toHaveBeenCalledWith('message', expect.any(Function));
		});

		it('should emit n8nReady postMessage on setup', () => {
			const postMessageSpy = vi.spyOn(window.parent, 'postMessage');
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});

			setup();

			expect(postMessageSpy).toHaveBeenCalledWith(
				expect.stringContaining('"command":"n8nReady"'),
				'*',
			);

			cleanup();
		});

		it('should include pushRef in n8nReady postMessage', () => {
			const postMessageSpy = vi.spyOn(window.parent, 'postMessage');
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});

			setup();

			const call = postMessageSpy.mock.calls.find(
				([data]) => typeof data === 'string' && data.includes('"n8nReady"'),
			);
			expect(call).toBeDefined();
			const parsed = jsonParse(call![0] as string);
			expect(parsed).toHaveProperty('pushRef');

			cleanup();
		});

		it('should initialize whether node details can open from the route query', () => {
			mockRoute.query = { canOpenNDV: 'false' };
			const { canOpenNDV } = usePostMessageControls();
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});

			setup();

			expect(canOpenNDV.value).toBe(false);

			cleanup();
		});
	});

	describe('openWorkflow command', () => {
		it('should call importWorkflowExact when openWorkflow message is received', async () => {
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const workflow = { nodes: [], connections: {} };
			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({ command: 'openWorkflow', workflow }),
			});
			window.dispatchEvent(messageEvent);

			// Wait for async handler
			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalledWith(expect.objectContaining({ workflow }));
			});

			cleanup();
		});

		it('should set notification suppression and error allowance from openWorkflow message', async () => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			const notificationsStore = useNotificationsStore();
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			window.dispatchEvent(
				new MessageEvent('message', {
					data: JSON.stringify({
						command: 'openWorkflow',
						workflow: { nodes: [], connections: {} },
						suppressNotifications: true,
						allowErrorNotifications: true,
					}),
				}),
			);

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});

			expect(notificationsStore.areNotificationsSuppressed).toBe(true);
			expect(notificationsStore.allowErrorNotificationsWhenSuppressed).toBe(true);

			cleanup();
		});

		it('should clear notification suppression and error allowance when suppression is false', async () => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			const notificationsStore = useNotificationsStore();
			notificationsStore.setNotificationsSuppressed(true, { allowErrors: true });
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			window.dispatchEvent(
				new MessageEvent('message', {
					data: JSON.stringify({
						command: 'openWorkflow',
						workflow: { nodes: [], connections: {} },
						suppressNotifications: false,
						allowErrorNotifications: true,
					}),
				}),
			);

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});

			expect(notificationsStore.areNotificationsSuppressed).toBe(false);
			expect(notificationsStore.allowErrorNotificationsWhenSuppressed).toBe(false);

			cleanup();
		});

		it('should clear notification suppression and error allowance when suppression is absent', async () => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			const notificationsStore = useNotificationsStore();
			notificationsStore.setNotificationsSuppressed(true, { allowErrors: true });
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			window.dispatchEvent(
				new MessageEvent('message', {
					data: JSON.stringify({
						command: 'openWorkflow',
						workflow: { nodes: [], connections: {} },
					}),
				}),
			);

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});

			expect(notificationsStore.areNotificationsSuppressed).toBe(false);
			expect(notificationsStore.allowErrorNotificationsWhenSuppressed).toBe(false);

			cleanup();
		});

		it('should override workflow id to "demo" on demo route when canExecute is not set', async () => {
			mockRoute.name = 'WorkflowDemo';

			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const workflow = { id: 'real-wf-id', nodes: [], connections: {} };
			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({ command: 'openWorkflow', workflow }),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalledWith(
					expect.objectContaining({ workflow: expect.objectContaining({ id: 'demo' }) }),
				);
			});

			cleanup();
		});

		it('should preserve real workflow id on demo route when canExecute is true', async () => {
			mockRoute.name = 'WorkflowDemo';
			mockRoute.query = { canExecute: 'true' };

			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const workflow = { id: 'real-wf-id', nodes: [], connections: {} };
			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({ command: 'openWorkflow', workflow }),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalledWith(
					expect.objectContaining({ workflow: expect.objectContaining({ id: 'real-wf-id' }) }),
				);
			});

			cleanup();
		});

		it('should emit tidyUp event when tidyUp is true', async () => {
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({
					command: 'openWorkflow',
					workflow: { nodes: [], connections: {} },
					tidyUp: true,
				}),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockCanvasEventBusEmit).toHaveBeenCalledWith('tidyUp', {
					source: 'import-workflow-data',
				});
			});

			cleanup();
		});

		it('should set and reset whether node details can open', async () => {
			const { canOpenNDV } = usePostMessageControls();
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			dispatchPostMessage({
				command: 'openWorkflow',
				workflow: { nodes: [], connections: {} },
				canOpenNDV: false,
			});

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});
			expect(canOpenNDV.value).toBe(false);

			cleanup();

			expect(canOpenNDV.value).toBe(true);
		});

		it('should keep node details disabled when the route query disables them', async () => {
			mockRoute.query = { canOpenNDV: 'false' };
			const { canOpenNDV } = usePostMessageControls();
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			dispatchPostMessage({
				command: 'openWorkflow',
				workflow: { nodes: [], connections: {} },
				canOpenNDV: true,
			});

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});
			expect(canOpenNDV.value).toBe(false);

			cleanup();
		});
	});

	describe('workflow preview acknowledgement', () => {
		const previewRequestId = '95b87649-ed04-4398-8134-e37147f4314f';
		const origin = 'https://preview.example';
		const postMessage = vi.fn();
		let cleanup: () => void;

		beforeEach(() => {
			mockRoute.name = 'WorkflowDemo';
			vi.stubGlobal('parent', { postMessage });
			const handler = usePostMessageHandler({ currentWorkflowDocumentStore: shallowRef(null) });
			handler.setup();
			cleanup = handler.cleanup;
			postMessage.mockClear();
		});

		afterEach(() => {
			cleanup();
			vi.unstubAllGlobals();
		});

		function openPreview(requestId = previewRequestId, event: MessageEventInit = {}) {
			window.dispatchEvent(
				new MessageEvent('message', {
					origin,
					source: window.parent,
					...event,
					data: JSON.stringify({
						command: 'openWorkflow',
						workflow: { nodes: [{ id: 'a' }], connections: {} },
						previewRequestId: requestId,
					}),
				}),
			);
		}

		function finishFit(id = 'a') {
			const fit = mockCanvasEventBusEmit.mock.calls.find(
				([name]) => name === 'fitView:onNodesInit',
			);
			fit?.[1].onFitted(new Set([id]));
		}

		it.each([
			{ reason: 'a non-parent sender', event: { source: window } },
			{ reason: 'a custom scheme', event: { origin: 'app://host' } },
			{ reason: 'an invalid request ID', requestId: 'invalid' },
			{ reason: 'a non-demo view', route: 'workflow' },
		])('does not confirm a preview for $reason', async ({ event, requestId, route }) => {
			if (route) mockRoute.name = route;
			openPreview(requestId, event);
			await flushPromises();
			finishFit();
			expect(postMessage).not.toHaveBeenCalled();
		});

		it.each(['openWorkflow', 'openExecution', 'openExecutionPreview', 'resetWorkflow', 'cleanup'])(
			'ignores a late fit after %s',
			async (command) => {
				openPreview();
				await flushPromises();
				if (command === 'cleanup') {
					cleanup();
				} else {
					dispatchPostMessage({ command, workflow: { nodes: [], connections: {} } });
				}
				finishFit();
				expect(postMessage).not.toHaveBeenCalled();
			},
		);

		it('does not confirm a failed workflow import', async () => {
			mockImportWorkflowExact.mockRejectedValueOnce(new Error('Import failed'));
			openPreview();
			await flushPromises();
			finishFit();
			expect(postMessage).not.toHaveBeenCalled();
		});

		it('does not confirm a canvas that shows a different workflow', async () => {
			openPreview();
			await flushPromises();
			finishFit('different-node');
			expect(postMessage).not.toHaveBeenCalled();
		});

		it.each([
			[origin, origin],
			['null', '*'],
		])('confirms a preview from %s only after import and canvas fit', async (sender, target) => {
			const pending = Promise.withResolvers<void>();
			mockImportWorkflowExact.mockReturnValueOnce(pending.promise);
			openPreview(previewRequestId, { origin: sender });
			await flushPromises();
			expect(postMessage).not.toHaveBeenCalled();
			pending.resolve();
			await flushPromises();
			expect(postMessage).not.toHaveBeenCalled();

			finishFit();
			await flushPromises();
			expect(postMessage).toHaveBeenCalledExactlyOnceWith(
				'{"command":"workflowRendered","previewRequestId":"95b87649-ed04-4398-8134-e37147f4314f"}',
				target,
			);
		});
	});

	describe('openExecution command', () => {
		it('should set isProductionExecutionPreview for non-manual executions', async () => {
			mockOpenExecution.mockResolvedValue({
				workflowData: { id: 'w1', name: 'Test' },
				mode: 'trigger',
				finished: true,
			});

			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({
					command: 'openExecution',
					executionId: 'exec-1',
					executionMode: 'trigger',
				}),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockIsProductionExecutionPreview.value).toBe(true);
			});

			cleanup();
		});

		it('should set currentWorkflowDocumentStore after opening execution', async () => {
			const workflowsStore = useWorkflowsStore();

			mockOpenExecution.mockImplementation(async () => {
				// Simulate what openExecution does: sets workflowId on the store
				workflowsStore.workflowId = 'test-wf-id';
				return {
					workflowData: { id: 'test-wf-id', name: 'Test' },
					mode: 'trigger',
					finished: true,
				};
			});

			const storeRef = shallowRef(null);
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: storeRef,
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({
					command: 'openExecution',
					executionId: 'exec-1',
					executionMode: 'trigger',
				}),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockFetchAllCredentialsForWorkflow).toHaveBeenCalled();
			});

			expect(storeRef.value).not.toBeNull();

			cleanup();
		});

		it('should fetch workflow credentials after opening execution', async () => {
			mockOpenExecution.mockResolvedValue({
				workflowData: { id: 'test-wf-id', name: 'Test' },
				mode: 'trigger',
				finished: true,
			});

			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({
					command: 'openExecution',
					executionId: 'exec-1',
					executionMode: 'trigger',
				}),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockFetchAllCredentialsForWorkflow).toHaveBeenCalled();
			});

			expect(mockFetchAllCredentialsForWorkflow).toHaveBeenCalledWith({
				workflowId: 'test-wf-id',
			});

			cleanup();
		});

		it('should not fetch workflow credentials when execution data is missing', async () => {
			mockOpenExecution.mockResolvedValue(null);

			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({
					command: 'openExecution',
					executionId: 'exec-1',
					executionMode: 'trigger',
				}),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockOpenExecution).toHaveBeenCalled();
			});

			expect(mockFetchAllCredentialsForWorkflow).not.toHaveBeenCalled();

			cleanup();
		});

		it('should show an error toast when opening execution fails with error allowance enabled', async () => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			const notificationsStore = useNotificationsStore();
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			dispatchPostMessage({
				command: 'openWorkflow',
				workflow: { nodes: [], connections: {} },
				suppressNotifications: true,
				allowErrorNotifications: true,
			});

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});

			expect(notificationsStore.areNotificationsSuppressed).toBe(true);
			expect(notificationsStore.allowErrorNotificationsWhenSuppressed).toBe(true);

			mockOpenExecution.mockRejectedValueOnce(new Error('Execution could not be opened'));
			dispatchPostMessage({
				command: 'openExecution',
				executionId: 'exec-1',
				executionMode: 'trigger',
			});

			await vi.waitFor(() => {
				expect(mockToastShowMessage).toHaveBeenCalledWith({
					title: expect.any(String),
					message: 'Execution could not be opened',
					type: 'error',
				});
			});

			cleanup();
		});

		it('should not set isProductionExecutionPreview for manual executions', async () => {
			mockOpenExecution.mockResolvedValue({
				workflowData: { id: 'w1', name: 'Test' },
				mode: 'manual',
				finished: true,
			});

			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({
					command: 'openExecution',
					executionId: 'exec-1',
					executionMode: 'manual',
				}),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockOpenExecution).toHaveBeenCalled();
			});

			expect(mockIsProductionExecutionPreview.value).toBe(false);

			cleanup();
		});
	});

	describe('openExecutionPreview command', () => {
		it('should call importWorkflowExact and set execution data', async () => {
			const mockSetPinData = vi.fn();
			const storeRef = shallowRef({
				documentId: createWorkflowDocumentId(''),
				setPinData: mockSetPinData,
			} as never);
			const mockExecutionData = {
				workflowData: { id: 'w1' },
			} as unknown as IExecutionResponse;
			mockBuildExecutionResponseFromSchema.mockReturnValue(mockExecutionData);

			const executionStateStore = getExecutionStateStore();
			const setWorkflowExecutionDataSpy = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: storeRef,
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({
					command: 'openExecutionPreview',
					workflow: { nodes: [{ name: 'Node1' }], connections: {} },
					nodeExecutionSchema: {},
					executionStatus: 'success',
				}),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});

			expect(setWorkflowExecutionDataSpy).toHaveBeenCalledWith(mockExecutionData);
			expect(mockSetPinData).toHaveBeenCalledWith({});

			cleanup();
		});

		it('should always override workflow id to "demo" in iframe context', async () => {
			mockRoute.query = { canExecute: 'true' };

			// Simulate iframe context
			const originalParent = Object.getOwnPropertyDescriptor(window, 'parent');
			Object.defineProperty(window, 'parent', {
				value: { postMessage: vi.fn() },
				writable: true,
				configurable: true,
			});

			const mockSetPinData = vi.fn();
			const storeRef = shallowRef({
				documentId: createWorkflowDocumentId(''),
				setPinData: mockSetPinData,
			} as never);

			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: storeRef,
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({
					command: 'openExecutionPreview',
					workflow: {
						id: 'real-wf-id',
						nodes: [{ name: 'Node1' }],
						connections: {},
					},
					nodeExecutionSchema: {},
					executionStatus: 'success',
				}),
			});
			window.dispatchEvent(messageEvent);

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalledWith(
					expect.objectContaining({
						workflow: expect.objectContaining({ id: 'demo' }),
					}),
				);
			});

			cleanup();
			if (originalParent) {
				Object.defineProperty(window, 'parent', originalParent);
			}
		});

		it('should throw if workflow has no nodes', async () => {
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({
					command: 'openExecutionPreview',
					workflow: { connections: {} },
					nodeExecutionSchema: {},
					executionStatus: 'success',
				}),
			});
			window.dispatchEvent(messageEvent);

			// The error is caught internally, so we check that importWorkflowExact was not called
			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).not.toHaveBeenCalled();
			});

			cleanup();
		});

		it('should show an error toast when opening execution preview fails with error allowance enabled', async () => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			const notificationsStore = useNotificationsStore();
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			dispatchPostMessage({
				command: 'openWorkflow',
				workflow: { nodes: [], connections: {} },
				suppressNotifications: true,
				allowErrorNotifications: true,
			});

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});

			expect(notificationsStore.areNotificationsSuppressed).toBe(true);
			expect(notificationsStore.allowErrorNotificationsWhenSuppressed).toBe(true);

			dispatchPostMessage({
				command: 'openExecutionPreview',
				workflow: { connections: {} },
				nodeExecutionSchema: {},
				executionStatus: 'success',
			});

			await vi.waitFor(() => {
				expect(mockToastShowMessage).toHaveBeenCalledWith({
					title: expect.any(String),
					message: 'Invalid workflow object',
					type: 'error',
				});
			});

			cleanup();
		});
	});

	describe('fitView command', () => {
		it('should emit fitView on canvasEventBus when fitView message is received', async () => {
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			dispatchPostMessage({ command: 'fitView' });

			await vi.waitFor(() => {
				expect(mockCanvasEventBusEmit).toHaveBeenCalledWith('fitView');
			});

			cleanup();
		});
	});

	describe('message filtering', () => {
		it('should ignore non-string messages', async () => {
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const messageEvent = new MessageEvent('message', { data: 123 });
			window.dispatchEvent(messageEvent);

			// Give async handlers time to run
			await new Promise((r) => setTimeout(r, 10));
			expect(mockImportWorkflowExact).not.toHaveBeenCalled();

			cleanup();
		});

		it('should ignore messages without "command" in data', async () => {
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			const messageEvent = new MessageEvent('message', {
				data: JSON.stringify({ action: 'something' }),
			});
			window.dispatchEvent(messageEvent);

			await new Promise((r) => setTimeout(r, 10));
			expect(mockImportWorkflowExact).not.toHaveBeenCalled();

			cleanup();
		});
	});

	describe('origin filtering', () => {
		function setAllowedOrigins(origins: string[]) {
			setActivePinia(createTestingPinia({ stubActions: false }));
			useSettingsStore().setSettings({
				...defaultSettings,
				security: {
					blockFileAccessToN8nFiles: false,
					postMessageAllowedOrigins: origins,
				},
			});
		}

		it('should process commands from any origin when no allowlist is configured', async () => {
			setAllowedOrigins([]);
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			window.dispatchEvent(
				new MessageEvent('message', {
					data: JSON.stringify({
						command: 'openWorkflow',
						workflow: { nodes: [], connections: {} },
					}),
					origin: 'https://external.example',
				}),
			);

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});

			cleanup();
		});

		it('should process commands from an allowed origin', async () => {
			setAllowedOrigins(['https://trusted.example']);
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			window.dispatchEvent(
				new MessageEvent('message', {
					data: JSON.stringify({
						command: 'openWorkflow',
						workflow: { nodes: [], connections: {} },
					}),
					origin: 'https://trusted.example',
				}),
			);

			await vi.waitFor(() => {
				expect(mockImportWorkflowExact).toHaveBeenCalled();
			});

			cleanup();
		});

		it('should ignore commands from an origin outside the allowlist', async () => {
			setAllowedOrigins(['https://trusted.example']);
			const { setup, cleanup } = usePostMessageHandler({
				currentWorkflowDocumentStore: shallowRef(null),
			});
			setup();

			window.dispatchEvent(
				new MessageEvent('message', {
					data: JSON.stringify({
						command: 'openWorkflow',
						workflow: { nodes: [], connections: {} },
					}),
					origin: 'https://untrusted.example',
				}),
			);

			await new Promise((r) => setTimeout(r, 10));
			expect(mockImportWorkflowExact).not.toHaveBeenCalled();

			cleanup();
		});
	});
});
