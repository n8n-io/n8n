import { createTestingPinia } from '@pinia/testing';
import { createMemoryHistory, createRouter } from 'vue-router';
import {
	createTestNode,
	createTestTaskData,
	createTestWorkflowExecutionResponse,
} from '@/__tests__/mocks';
import { mockedStore } from '@/__tests__/utils';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useExecutionDebugging } from './useExecutionDebugging';
import type { INodeUi } from '@/Interface';
import type { IExecutionResponse } from '../executions.types';
import { setNotify } from '@n8n/composables/useToast';
import type { useWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useAiSimulatedExecutionsStore } from '@/app/stores/aiSimulatedExecutions.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { createRunExecutionData, TRIMMED_TASK_DATA_CONNECTIONS_KEY } from 'n8n-workflow';
import { MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';

const router = createRouter({
	history: createMemoryHistory(),
	routes: [
		{
			path: '/workflow/:workflowId/debug/:executionId',
			name: VIEWS.EXECUTION_DEBUG,
			component: {},
		},
		{
			path: '/workflow/:workflowId/executions/:executionId',
			name: VIEWS.EXECUTION_PREVIEW,
			component: {},
		},
	],
});

const { mockConfirm, mockWorkflowDocumentStore } = vi.hoisted(() => ({
	mockConfirm: vi.fn(),
	mockWorkflowDocumentStore: {
		documentId: 'test-id@latest',
		workflowId: 'test-workflow',
		allNodes: [] as INodeUi[],
		workflowTriggerNodes: [] as INodeUi[],
		getParentNodes: vi.fn().mockReturnValue([]),
		pinNodeData: vi.fn(),
		unpinNodeData: vi.fn(),
		clearPinnedDataTimestamps: vi.fn(),
		resetAllNodesIssues: vi.fn(),
		getPinDataSnapshot: vi.fn().mockReturnValue({}),
		pinnedDataByNodeName: {},
		settings: {},
	} satisfies Partial<ReturnType<typeof useWorkflowDocumentStore>>,
}));

vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: vi.fn().mockReturnValue(mockWorkflowDocumentStore),
	createWorkflowDocumentId: vi.fn().mockReturnValue('test-id'),
	injectWorkflowDocumentStore: () => ({ value: mockWorkflowDocumentStore }),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: mockConfirm }),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => router,
}));

let executionDebugging: ReturnType<typeof useExecutionDebugging>;
let notifications: Array<Record<string, unknown>>;
let executionStateStore: ReturnType<typeof useWorkflowExecutionStateStore>;

describe('useExecutionDebugging()', () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		createTestingPinia({ stubActions: false });
		await router.push('/workflow/test-workflow/debug/1');

		mockWorkflowDocumentStore.allNodes = [];
		mockWorkflowDocumentStore.getParentNodes.mockReturnValue([]);
		mockWorkflowDocumentStore.pinnedDataByNodeName = {};
		mockConfirm.mockResolvedValue(MODAL_CONFIRM);

		const workflowStore = mockedStore(useWorkflowsStore);
		workflowStore.setWorkflowId('test-workflow');

		notifications = [];
		setNotify((notification) => {
			notifications.push(notification);
			return undefined;
		});

		// Production resolves the execution-state store by the injected document
		// store's `documentId` ('test-id@latest' on the mock above).
		executionStateStore = useWorkflowExecutionStateStore('test-id@latest');

		executionDebugging = useExecutionDebugging();
	});

	it('asks before pinning AI-simulated output and skips those nodes when declined', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						SimulatedTrigger: [{ data: { main: [[{ json: { id: 'msg_1' } }]] } }],
						CleanTrigger: [{ data: { main: [[{ json: { real: true } }]] } }],
					},
				},
			},
		} as unknown as IExecutionResponse;
		const workflowStore = mockedStore(useWorkflowsStore);
		mockWorkflowDocumentStore.allNodes = [
			{ name: 'SimulatedTrigger' },
			{ name: 'CleanTrigger' },
		] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);
		const simulatedStore = mockedStore(useAiSimulatedExecutionsStore);
		simulatedStore.isSimulatedNodeOutput.mockImplementation(
			(executionId, nodeName) => executionId === '1' && nodeName === 'SimulatedTrigger',
		);
		mockConfirm.mockResolvedValueOnce('cancel');

		await executionDebugging.applyExecutionData('1');

		expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledTimes(1);
		expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledWith('CleanTrigger', [
			{ json: { real: true } },
		]);
	});

	it('pins AI-simulated output when the adoption is confirmed', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						SimulatedTrigger: [{ data: { main: [[{ json: { id: 'msg_1' } }]] } }],
					},
				},
			},
		} as unknown as IExecutionResponse;
		const workflowStore = mockedStore(useWorkflowsStore);
		mockWorkflowDocumentStore.allNodes = [{ name: 'SimulatedTrigger' }] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);
		const simulatedStore = mockedStore(useAiSimulatedExecutionsStore);
		simulatedStore.isSimulatedNodeOutput.mockReturnValue(true);

		await executionDebugging.applyExecutionData('1');

		expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledWith('SimulatedTrigger', [
			{ json: { id: 'msg_1' } },
		]);
	});

	it('should not throw when runData node is an empty array', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						testNode: [],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const workflowStore = mockedStore(useWorkflowsStore);
		mockWorkflowDocumentStore.allNodes = [{ name: 'testNode' }] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

		await expect(executionDebugging.applyExecutionData('1')).resolves.not.toThrowError();
	});

	it('should pin binary data correctly during debug restoration', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						TriggerNode: [
							{
								data: {
									main: [
										[
											{
												json: { test: 'data' },
												binary: {
													data: {
														fileName: 'test.txt',
														mimeType: 'text/plain',
														data: 'dGVzdCBkYXRh',
													},
												},
											},
										],
									],
								},
							},
						],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const workflowStore = mockedStore(useWorkflowsStore);
		mockWorkflowDocumentStore.allNodes = [{ name: 'TriggerNode' }] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

		await executionDebugging.applyExecutionData('1');

		expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledWith('TriggerNode', [
			{
				json: { test: 'data' },
				binary: {
					data: {
						fileName: 'test.txt',
						mimeType: 'text/plain',
						data: 'dGVzdCBkYXRh',
					},
				},
			},
		]);
	});

	it('should handle nodes with multiple main outputs during debug restoration', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						TriggerNode: [
							{
								data: {
									main: [
										[], // Empty first output
										[{ json: { test: 'data' } }], // Data in second output
									],
								},
							},
						],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const workflowStore = mockedStore(useWorkflowsStore);
		mockWorkflowDocumentStore.allNodes = [{ name: 'TriggerNode' }] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

		await executionDebugging.applyExecutionData('1');

		expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledWith('TriggerNode', [
			{ json: { test: 'data' } },
		]);
	});

	it.each([
		{
			scenario: 'warns when a pinned node was deleted',
			nodes: ['Trigger'],
			warnings: [{ type: 'warning', title: "Some execution data wasn't imported" }],
		},
		{
			scenario: 'warns when an unpinned node was deleted',
			nodes: ['HTTP Request'],
			warnings: [{ type: 'warning', title: "Some execution data wasn't imported" }],
		},
		{
			scenario: 'shows no warning when all executed nodes still exist',
			nodes: ['Trigger', 'HTTP Request'],
			warnings: [],
		},
	])('keeps the execution open for debugging and $scenario', async ({ nodes, warnings }) => {
		mockWorkflowDocumentStore.allNodes = nodes.map((name) => createTestNode({ name }));
		const pinnedOutput = [{ json: { id: 42 } }];
		const runData = {
			Trigger: [createTestTaskData()],
			'HTTP Request': [createTestTaskData({ data: { main: [pinnedOutput] } })],
		};
		const execution = createTestWorkflowExecutionResponse({
			id: '1',
			status: 'success',
			data: createRunExecutionData({
				resultData: { runData, pinData: { 'HTTP Request': pinnedOutput } },
			}),
		});
		mockedStore(useWorkflowsStore).getExecution.mockResolvedValueOnce(execution);

		await executionDebugging.applyExecutionData('1');

		expect(executionStateStore.activeExecution).toMatchObject({
			id: '1',
			data: { resultData: { runData } },
		});
		expect(router.currentRoute.value.path).toBe('/workflow/test-workflow/debug/1');
		expect(notifications).toMatchObject([
			{ type: 'info', title: 'Execution data imported' },
			...warnings,
		]);
	});

	it('should mark workflow as dirty after pinning imported execution data', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						TriggerNode: [
							{
								data: {
									main: [[{ json: { id: '1' } }, { json: { id: '2' } }]],
								},
							},
						],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const workflowStore = mockedStore(useWorkflowsStore);
		const uiStore = mockedStore(useUIStore);
		mockWorkflowDocumentStore.allNodes = [{ name: 'TriggerNode' }] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

		await executionDebugging.applyExecutionData('1');

		expect(uiStore.markStateDirty).toHaveBeenCalledTimes(1);
	});

	it('should unpin workflow data that conflicts with execution pin data without restoring it', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						'When clicking Execute workflow': [
							{
								data: {
									main: [[{ json: { trigger: true } }]],
								},
							},
						],
					},
					pinData: {
						'HTTP Request': [{ json: { fromExecutionPinData: true } }],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const workflowStore = mockedStore(useWorkflowsStore);
		const uiStore = mockedStore(useUIStore);
		mockWorkflowDocumentStore.allNodes = [
			{ name: 'When clicking Execute workflow' },
			{ name: 'HTTP Request' },
		] as INodeUi[];
		mockWorkflowDocumentStore.getParentNodes.mockImplementation((nodeName: string) =>
			nodeName === 'HTTP Request' ? ['When clicking Execute workflow'] : [],
		);
		mockWorkflowDocumentStore.pinnedDataByNodeName = {
			'HTTP Request': [{ json: { existingWorkflowPin: true } }],
		};
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

		await executionDebugging.applyExecutionData('1');

		expect(mockConfirm).toHaveBeenCalled();
		expect(mockWorkflowDocumentStore.unpinNodeData).toHaveBeenCalledWith('HTTP Request');
		expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledTimes(1);
		expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledWith(
			'When clicking Execute workflow',
			[{ json: { trigger: true } }],
		);
		expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalledWith(
			'HTTP Request',
			expect.anything(),
		);
		expect(uiStore.markStateDirty).toHaveBeenCalledTimes(1);
	});

	it('should skip pinning nodes whose run data contains the trimmed-execution-data marker but still pin clean nodes', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						TrimmedTrigger: [
							{
								data: {
									main: [
										[
											{
												json: { [TRIMMED_TASK_DATA_CONNECTIONS_KEY]: true },
												pairedItem: { item: 0 },
											},
										],
									],
								},
							},
						],
						CleanTrigger: [
							{
								data: {
									main: [[{ json: { ok: true } }]],
								},
							},
						],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const workflowStore = mockedStore(useWorkflowsStore);
		mockWorkflowDocumentStore.allNodes = [
			{ name: 'TrimmedTrigger' },
			{ name: 'CleanTrigger' },
		] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

		await executionDebugging.applyExecutionData('1');

		expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledTimes(1);
		expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledWith('CleanTrigger', [
			{ json: { ok: true } },
		]);
		expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalledWith(
			'TrimmedTrigger',
			expect.anything(),
		);
	});

	describe('redacted execution data', () => {
		const redactedRunData = {
			Trigger: [
				{
					data: {
						main: [[{ json: {}, redaction: { isRedacted: true, reason: 'policy' } }]],
					},
				},
			],
		};
		const revealedExecution = {
			data: {
				resultData: {
					runData: {
						Trigger: [{ data: { main: [[{ json: { secret: 'value' } }]] } }],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const createRedactedExecution = (canReveal: boolean) =>
			({
				data: {
					redactionInfo: { isRedacted: true, reason: 'policy', canReveal },
					resultData: { runData: redactedRunData },
				},
			}) as unknown as IExecutionResponse;

		beforeEach(() => {
			mockWorkflowDocumentStore.allNodes = [{ name: 'Trigger' }] as INodeUi[];
		});

		it('should pin the revealed data when the user can reveal it', async () => {
			const workflowStore = mockedStore(useWorkflowsStore);
			workflowStore.getExecution.mockResolvedValueOnce(createRedactedExecution(true));
			workflowStore.fetchExecutionDataById.mockResolvedValueOnce(revealedExecution);

			await executionDebugging.applyExecutionData('1');

			expect(workflowStore.fetchExecutionDataById).toHaveBeenCalledWith('1', {
				redactExecutionData: false,
			});
			expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledTimes(1);
			expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledWith('Trigger', [
				{ json: { secret: 'value' } },
			]);
		});

		it('should not request the revealed data when the user cannot reveal it', async () => {
			const workflowStore = mockedStore(useWorkflowsStore);
			workflowStore.getExecution.mockResolvedValueOnce(createRedactedExecution(false));

			await executionDebugging.applyExecutionData('1');

			expect(workflowStore.fetchExecutionDataById).not.toHaveBeenCalled();
		});

		it('should pin nothing and return to the preview when the user cannot reveal it', async () => {
			const workflowStore = mockedStore(useWorkflowsStore);
			const uiStore = mockedStore(useUIStore);
			workflowStore.getExecution.mockResolvedValueOnce(createRedactedExecution(false));

			await executionDebugging.applyExecutionData('1');

			expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
			expect(uiStore.markStateDirty).not.toHaveBeenCalled();
			expect(notifications).not.toContainEqual(
				expect.objectContaining({ title: 'Execution data imported' }),
			);
			expect(notifications).toContainEqual(
				expect.objectContaining({ title: 'Execution data not imported', type: 'warning' }),
			);
			expect(router.currentRoute.value.path).toBe('/workflow/test-workflow/executions/1');
		});

		it('should not request the data again when it is not redacted', async () => {
			const mockExecution = {
				data: {
					resultData: {
						runData: { Trigger: [{ data: { main: [[{ json: { ok: true } }]] } }] },
					},
				},
			} as unknown as IExecutionResponse;
			const workflowStore = mockedStore(useWorkflowsStore);
			workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

			await executionDebugging.applyExecutionData('1');

			expect(workflowStore.fetchExecutionDataById).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledWith('Trigger', [
				{ json: { ok: true } },
			]);
		});
	});

	it('should not mark workflow state dirty when nothing is pinned or unpinned', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						RenamedNode: [
							{
								data: {},
							},
						],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const workflowStore = mockedStore(useWorkflowsStore);
		const uiStore = mockedStore(useUIStore);
		mockWorkflowDocumentStore.allNodes = [{ name: 'CurrentNode' }] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

		await executionDebugging.applyExecutionData('1');

		expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
		expect(uiStore.markStateDirty).not.toHaveBeenCalled();
	});
});
