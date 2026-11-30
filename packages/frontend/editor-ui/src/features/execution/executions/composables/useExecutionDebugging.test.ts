import { effectScope, ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { mockedStore } from '@/__tests__/utils';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { useExecutionDebugging } from './useExecutionDebugging';
import type { INodeUi, IWorkflowDb } from '@/Interface';
import type { Scope } from '@n8n/permissions';
import type { IExecutionResponse } from '../executions.types';
import { useToast } from '@n8n/composables/useToast';
import type { useWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useAiSimulatedExecutionsStore } from '@/app/stores/aiSimulatedExecutions.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { TRIMMED_TASK_DATA_CONNECTIONS_KEY } from 'n8n-workflow';
import { MODAL_CONFIRM, VIEWS } from '@/app/constants';

vi.mock('@n8n/composables/useToast', () => {
	const showToast = vi.fn();
	return {
		useToast: () => ({
			showToast,
		}),
	};
});

const {
	mockConfirm,
	mockRouterPush,
	mockRouterReplace,
	mockUseExistingWorkflowDocumentStore,
	mockWorkflowDocumentStore,
} = vi.hoisted(() => ({
	mockConfirm: vi.fn(),
	mockRouterPush: vi.fn(),
	mockRouterReplace: vi.fn(),
	mockUseExistingWorkflowDocumentStore: vi.fn(),
	mockWorkflowDocumentStore: {
		documentId: 'test-id@latest',
		workflowId: 'test-workflow',
		allNodes: [] as INodeUi[],
		workflowTriggerNodes: [] as INodeUi[],
		getNodeByName: vi.fn(),
		getParentNodes: vi.fn().mockReturnValue([]),
		pinNodeData: vi.fn(),
		unpinNodeData: vi.fn(),
		clearPinnedDataTimestamps: vi.fn(),
		resetAllNodesIssues: vi.fn(),
		getPinDataSnapshot: vi.fn().mockReturnValue({}),
		pinnedDataByNodeName: {},
		settings: {},
		isArchived: false as boolean,
		scopes: ['workflow:update'] as Scope[],
	} satisfies Partial<ReturnType<typeof useWorkflowDocumentStore>>,
}));

const mockCurrentRoute = ref<{
	name: string;
	params: Record<string, string>;
}>({
	name: 'ExecutionDebug',
	params: { workflowId: 'test-workflow', executionId: '1' },
});

vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: vi.fn().mockReturnValue(mockWorkflowDocumentStore),
	useExistingWorkflowDocumentStore: mockUseExistingWorkflowDocumentStore,
	createWorkflowDocumentId: vi.fn().mockReturnValue('test-id'),
	injectWorkflowDocumentStore: () => ({ value: mockWorkflowDocumentStore }),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: mockConfirm }),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({
		push: mockRouterPush,
		replace: mockRouterReplace,
		get currentRoute() {
			return mockCurrentRoute;
		},
	}),
}));

let executionDebugging: ReturnType<typeof useExecutionDebugging>;
let toast: ReturnType<typeof useToast>;
let executionStateStore: ReturnType<typeof useWorkflowExecutionStateStore>;

describe('useExecutionDebugging()', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		createTestingPinia();

		mockCurrentRoute.value = {
			name: VIEWS.EXECUTION_DEBUG,
			params: { workflowId: 'test-workflow', executionId: '1' },
		};
		mockWorkflowDocumentStore.workflowId = 'test-workflow';
		mockWorkflowDocumentStore.allNodes = [];
		mockWorkflowDocumentStore.getNodeByName.mockReturnValue(undefined);
		mockWorkflowDocumentStore.getParentNodes.mockReturnValue([]);
		mockWorkflowDocumentStore.pinnedDataByNodeName = {};
		mockWorkflowDocumentStore.isArchived = false;
		mockWorkflowDocumentStore.scopes = ['workflow:update'];
		mockConfirm.mockResolvedValue(MODAL_CONFIRM);

		const workflowStore = mockedStore(useWorkflowsStore);
		workflowStore.setWorkflowId('test-workflow');

		toast = useToast();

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

	it('should show missing nodes warning toast', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						testNode: [
							{
								data: {},
							},
						],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const workflowStore = mockedStore(useWorkflowsStore);
		mockWorkflowDocumentStore.allNodes = [{ name: 'testNode2' }] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

		const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

		await executionDebugging.applyExecutionData('1');

		expect(setWorkflowExecutionData).toHaveBeenCalledWith(mockExecution);
		expect(toast.showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'info' }));
		expect(toast.showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
	});

	it('should applyExecutionData', async () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						testNode: [
							{
								data: {},
							},
						],
					},
				},
			},
		} as unknown as IExecutionResponse;

		const workflowStore = mockedStore(useWorkflowsStore);
		mockWorkflowDocumentStore.allNodes = [{ name: 'testNode' }] as INodeUi[];
		workflowStore.getExecution.mockResolvedValueOnce(mockExecution);

		const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

		await executionDebugging.applyExecutionData('1');

		expect(setWorkflowExecutionData).toHaveBeenCalledWith(mockExecution);
		expect(toast.showToast).toHaveBeenCalledTimes(1);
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
			expect(toast.showToast).not.toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Execution data imported' }),
			);
			expect(toast.showToast).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Execution data not imported', type: 'warning' }),
			);
			expect(mockRouterPush).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: 'test-workflow', executionId: '1' },
			});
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

	describe('non-editable workflows (LIGO-1565)', () => {
		const mockExecution = {
			data: {
				resultData: {
					runData: {
						TriggerNode: [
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

		const seedWorkflowListEntry = (isArchived: boolean) => {
			const workflow = {
				id: 'test-workflow',
				scopes: ['workflow:update'],
				isArchived,
			} as IWorkflowDb;
			const workflowsListStore = mockedStore(useWorkflowsListStore);
			workflowsListStore.workflowsById['test-workflow'] = workflow;
			workflowsListStore.getWorkflowById.mockReturnValue(workflow);
		};

		beforeEach(() => {
			mockWorkflowDocumentStore.allNodes = [{ name: 'TriggerNode' }] as INodeUi[];
			mockWorkflowDocumentStore.isArchived = false;
			mockWorkflowDocumentStore.scopes = ['workflow:update'];

			const workflowStore = mockedStore(useWorkflowsStore);
			workflowStore.workflowId = 'test-workflow';
			workflowStore.getExecution.mockResolvedValue(mockExecution);

			seedWorkflowListEntry(false);
			mockedStore(useSourceControlStore).preferences.branchReadOnly = false;
			mockedStore(useCollaborationStore).shouldBeReadOnly = false;
			mockedStore(useCollaborationStore).isCurrentUserWriter = false;
		});

		it('imports and pins execution data when the workflow is editable', async () => {
			const uiStore = mockedStore(useUIStore);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

			await executionDebugging.applyExecutionData('1');

			expect(setWorkflowExecutionData).toHaveBeenCalledWith(mockExecution);
			expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledWith('TriggerNode', [
				{ json: { ok: true } },
			]);
			expect(uiStore.markStateDirty).toHaveBeenCalledTimes(1);
			expect(toast.showToast).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Execution data imported', type: 'info' }),
			);
		});

		it.each([
			{
				state: 'workflow is archived',
				expectedMessage: 'This workflow is archived. Unarchive it to make changes.',
				apply: () => {
					mockWorkflowDocumentStore.isArchived = true;
					seedWorkflowListEntry(true);
				},
			},
			{
				state: 'source control branch is read-only',
				expectedMessage: "You can't edit workflows on a protected instance",
				apply: () => {
					mockedStore(useSourceControlStore).preferences.branchReadOnly = true;
				},
			},
			{
				state: 'collaboration session is read-only (another user)',
				expectedMessage: 'This workflow is read-only while someone else is editing it',
				apply: () => {
					mockedStore(useCollaborationStore).shouldBeReadOnly = true;
					mockedStore(useCollaborationStore).isCurrentUserWriter = false;
				},
			},
			{
				state: 'collaboration session is read-only (another tab)',
				expectedMessage: "You're editing this workflow in another tab",
				apply: () => {
					mockedStore(useCollaborationStore).shouldBeReadOnly = true;
					mockedStore(useCollaborationStore).isCurrentUserWriter = true;
				},
			},
			{
				state: 'user lacks workflow update permission',
				expectedMessage: "You don't have permission to edit this workflow",
				apply: () => {
					mockWorkflowDocumentStore.scopes = ['workflow:read'];
					const workflow = {
						id: 'test-workflow',
						scopes: ['workflow:read'],
						isArchived: false,
					} as IWorkflowDb;
					const workflowsListStore = mockedStore(useWorkflowsListStore);
					workflowsListStore.workflowsById['test-workflow'] = workflow;
					workflowsListStore.getWorkflowById.mockReturnValue(workflow);
				},
			},
		])(
			'does not pin data, mark state dirty, or show imported toast when $state',
			async ({ apply, expectedMessage }) => {
				apply();
				const uiStore = mockedStore(useUIStore);
				const workflowStore = mockedStore(useWorkflowsStore);
				const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

				await executionDebugging.applyExecutionData('1');

				expect(workflowStore.getExecution).not.toHaveBeenCalled();
				expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
				expect(uiStore.markStateDirty).not.toHaveBeenCalled();
				expect(setWorkflowExecutionData).not.toHaveBeenCalled();
				expect(toast.showToast).not.toHaveBeenCalledWith(
					expect.objectContaining({ title: 'Execution data imported' }),
				);
				expect(toast.showToast).toHaveBeenCalledWith(
					expect.objectContaining({
						title: 'Execution data not imported',
						message: expectedMessage,
						type: 'warning',
					}),
				);
				expect(mockRouterReplace).toHaveBeenCalledWith({
					name: VIEWS.EXECUTION_PREVIEW,
					params: { workflowId: 'test-workflow', executionId: '1' },
				});
				expect(mockRouterPush).not.toHaveBeenCalled();
			},
		);

		it('aborts and redirects if the workflow becomes archived while fetching the execution', async () => {
			const uiStore = mockedStore(useUIStore);
			const workflowStore = mockedStore(useWorkflowsStore);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');
			workflowStore.getExecution.mockImplementationOnce(async () => {
				mockWorkflowDocumentStore.isArchived = true;
				return mockExecution;
			});

			await executionDebugging.applyExecutionData('1');

			expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
			expect(uiStore.markStateDirty).not.toHaveBeenCalled();
			expect(setWorkflowExecutionData).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Execution data imported' }),
			);
			expect(mockRouterReplace).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: 'test-workflow', executionId: '1' },
			});
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts without mutating editor state if the workflow becomes read-only while confirming pinned data overwrite', async () => {
			const uiStore = mockedStore(useUIStore);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');
			const simulatedStore = mockedStore(useAiSimulatedExecutionsStore);
			simulatedStore.isSimulatedNodeOutput.mockReturnValue(true);
			mockWorkflowDocumentStore.pinnedDataByNodeName = {
				TriggerNode: [{ json: { existing: true } }],
			};
			mockConfirm.mockImplementationOnce(async () => {
				mockedStore(useCollaborationStore).shouldBeReadOnly = true;
				return MODAL_CONFIRM;
			});

			await executionDebugging.applyExecutionData('1');

			expect(mockConfirm).toHaveBeenCalledTimes(1);
			expect(mockWorkflowDocumentStore.unpinNodeData).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.resetAllNodesIssues).not.toHaveBeenCalled();
			expect(setWorkflowExecutionData).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
			expect(uiStore.markStateDirty).not.toHaveBeenCalled();
			expect(toast.showToast).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Execution data not imported',
					message: 'This workflow is read-only while someone else is editing it',
					type: 'warning',
				}),
			);
			expect(mockRouterReplace).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: 'test-workflow', executionId: '1' },
			});
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts without mutating editor state if the workflow becomes read-only while confirming AI-simulated adoption', async () => {
			const uiStore = mockedStore(useUIStore);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');
			const simulatedStore = mockedStore(useAiSimulatedExecutionsStore);
			simulatedStore.isSimulatedNodeOutput.mockReturnValue(true);
			mockWorkflowDocumentStore.pinnedDataByNodeName = {
				TriggerNode: [{ json: { existing: true } }],
			};
			mockConfirm.mockResolvedValueOnce(MODAL_CONFIRM).mockImplementationOnce(async () => {
				mockedStore(useCollaborationStore).shouldBeReadOnly = true;
				return MODAL_CONFIRM;
			});

			await executionDebugging.applyExecutionData('1');

			expect(mockConfirm).toHaveBeenCalledTimes(2);
			expect(mockWorkflowDocumentStore.unpinNodeData).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.resetAllNodesIssues).not.toHaveBeenCalled();
			expect(setWorkflowExecutionData).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
			expect(uiStore.markStateDirty).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Execution data imported' }),
			);
			expect(toast.showToast).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Execution data not imported',
					message: 'This workflow is read-only while someone else is editing it',
					type: 'warning',
				}),
			);
			expect(mockRouterReplace).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: 'test-workflow', executionId: '1' },
			});
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it.each([
			{
				label: 'another user',
				isCurrentUserWriter: false,
				expectedMessage: 'This workflow is read-only while someone else is editing it',
			},
			{
				label: 'another tab',
				isCurrentUserWriter: true,
				expectedMessage: "You're editing this workflow in another tab",
			},
		])(
			'awaits collaboration write-lock state on cold load and blocks import when locked by $label',
			async ({ isCurrentUserWriter, expectedMessage }) => {
				const collaborationStore = mockedStore(useCollaborationStore);
				collaborationStore.shouldBeReadOnly = false;
				collaborationStore.ensureWriteLockState.mockResolvedValueOnce({
					shouldBeReadOnly: true,
					isCurrentUserWriter,
				});
				const uiStore = mockedStore(useUIStore);
				const workflowStore = mockedStore(useWorkflowsStore);

				await executionDebugging.applyExecutionData('1');

				expect(collaborationStore.ensureWriteLockState).toHaveBeenCalledWith('test-workflow');
				expect(workflowStore.getExecution).not.toHaveBeenCalled();
				expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
				expect(uiStore.markStateDirty).not.toHaveBeenCalled();
				expect(toast.showToast).toHaveBeenCalledWith(
					expect.objectContaining({
						title: 'Execution data not imported',
						message: expectedMessage,
						type: 'warning',
					}),
				);
				expect(mockRouterReplace).toHaveBeenCalledWith({
					name: VIEWS.EXECUTION_PREVIEW,
					params: { workflowId: 'test-workflow', executionId: '1' },
				});
				expect(mockRouterPush).not.toHaveBeenCalled();
			},
		);

		it('blocks import and redirects when verifying the collaboration write lock fails', async () => {
			const collaborationStore = mockedStore(useCollaborationStore);
			collaborationStore.shouldBeReadOnly = false;
			collaborationStore.ensureWriteLockState.mockResolvedValueOnce({
				shouldBeReadOnly: true,
				isCurrentUserWriter: false,
				lockStateUnavailable: true,
			});
			const uiStore = mockedStore(useUIStore);
			const workflowStore = mockedStore(useWorkflowsStore);

			await executionDebugging.applyExecutionData('1');

			expect(workflowStore.getExecution).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
			expect(uiStore.markStateDirty).not.toHaveBeenCalled();
			expect(toast.showToast).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Execution data not imported',
					message: "Couldn't verify if this workflow is editable. Try again.",
					type: 'warning',
				}),
			);
			expect(mockRouterReplace).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: 'test-workflow', executionId: '1' },
			});
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts silently if the active workflow changes while awaiting write-lock state', async () => {
			const collaborationStore = mockedStore(useCollaborationStore);
			collaborationStore.ensureWriteLockState.mockImplementationOnce(async () => {
				mockWorkflowDocumentStore.workflowId = 'other-workflow';
				return { shouldBeReadOnly: true, isCurrentUserWriter: false };
			});
			const workflowStore = mockedStore(useWorkflowsStore);

			await executionDebugging.applyExecutionData('1');

			expect(collaborationStore.ensureWriteLockState).toHaveBeenCalledWith('test-workflow');
			expect(workflowStore.getExecution).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts silently if navigation leaves the debug route on the same workflow while awaiting write-lock state', async () => {
			const collaborationStore = mockedStore(useCollaborationStore);
			collaborationStore.ensureWriteLockState.mockImplementationOnce(async () => {
				mockCurrentRoute.value = {
					name: VIEWS.WORKFLOW,
					params: { workflowId: 'test-workflow' },
				};
				return { shouldBeReadOnly: true, isCurrentUserWriter: false };
			});
			const workflowStore = mockedStore(useWorkflowsStore);

			await executionDebugging.applyExecutionData('1');

			expect(collaborationStore.ensureWriteLockState).toHaveBeenCalledWith('test-workflow');
			expect(workflowStore.getExecution).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts silently if navigation switches to another execution debug route while awaiting write-lock state', async () => {
			const collaborationStore = mockedStore(useCollaborationStore);
			collaborationStore.ensureWriteLockState.mockImplementationOnce(async () => {
				mockCurrentRoute.value = {
					name: VIEWS.EXECUTION_DEBUG,
					params: { workflowId: 'test-workflow', executionId: '2' },
				};
				return { shouldBeReadOnly: true, isCurrentUserWriter: false };
			});
			const workflowStore = mockedStore(useWorkflowsStore);

			await executionDebugging.applyExecutionData('1');

			expect(collaborationStore.ensureWriteLockState).toHaveBeenCalledWith('test-workflow');
			expect(workflowStore.getExecution).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts silently without applying data if the active workflow changes while fetching the execution', async () => {
			const uiStore = mockedStore(useUIStore);
			const workflowStore = mockedStore(useWorkflowsStore);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');
			workflowStore.getExecution.mockImplementationOnce(async () => {
				mockWorkflowDocumentStore.workflowId = 'other-workflow';
				return mockExecution;
			});

			await executionDebugging.applyExecutionData('1');

			expect(workflowStore.getExecution).toHaveBeenCalledWith('1');
			expect(setWorkflowExecutionData).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
			expect(uiStore.markStateDirty).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts silently if the active workflow changes while confirming pinned data overwrite', async () => {
			const uiStore = mockedStore(useUIStore);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');
			mockWorkflowDocumentStore.pinnedDataByNodeName = {
				TriggerNode: [{ json: { existing: true } }],
			};
			mockConfirm.mockImplementationOnce(async () => {
				mockWorkflowDocumentStore.workflowId = 'other-workflow';
				return MODAL_CONFIRM;
			});

			await executionDebugging.applyExecutionData('1');

			expect(mockConfirm).toHaveBeenCalledTimes(1);
			expect(mockWorkflowDocumentStore.unpinNodeData).not.toHaveBeenCalled();
			expect(setWorkflowExecutionData).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
			expect(uiStore.markStateDirty).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts silently if the active workflow changes while confirming AI-simulated adoption', async () => {
			const uiStore = mockedStore(useUIStore);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');
			const simulatedStore = mockedStore(useAiSimulatedExecutionsStore);
			simulatedStore.isSimulatedNodeOutput.mockReturnValue(true);
			mockConfirm.mockImplementationOnce(async () => {
				mockWorkflowDocumentStore.workflowId = 'other-workflow';
				return MODAL_CONFIRM;
			});

			await executionDebugging.applyExecutionData('1');

			expect(mockConfirm).toHaveBeenCalledTimes(1);
			expect(setWorkflowExecutionData).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
			expect(uiStore.markStateDirty).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('skips warning toast and redirect when no workflow document is loaded', async () => {
			mockWorkflowDocumentStore.workflowId = '';
			mockWorkflowDocumentStore.scopes = [];
			const workflowStore = mockedStore(useWorkflowsStore);

			await executionDebugging.applyExecutionData('1');

			expect(workflowStore.getExecution).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts silently when route workflowId does not match the loaded workflow document', async () => {
			mockWorkflowDocumentStore.workflowId = 'test-workflow';
			mockWorkflowDocumentStore.isArchived = true;
			seedWorkflowListEntry(true);
			mockCurrentRoute.value = {
				name: VIEWS.EXECUTION_DEBUG,
				params: { workflowId: 'other-workflow', executionId: '2' },
			};
			const collaborationStore = mockedStore(useCollaborationStore);
			const workflowStore = mockedStore(useWorkflowsStore);

			await executionDebugging.applyExecutionData('2');

			expect(collaborationStore.ensureWriteLockState).not.toHaveBeenCalled();
			expect(workflowStore.getExecution).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('aborts silently if route workflowId changes to another workflow while awaiting write-lock state', async () => {
			const collaborationStore = mockedStore(useCollaborationStore);
			collaborationStore.ensureWriteLockState.mockImplementationOnce(async () => {
				mockCurrentRoute.value = {
					name: VIEWS.EXECUTION_DEBUG,
					params: { workflowId: 'other-workflow', executionId: '1' },
				};
				return { shouldBeReadOnly: true, isCurrentUserWriter: false };
			});
			const workflowStore = mockedStore(useWorkflowsStore);

			await executionDebugging.applyExecutionData('1');

			expect(collaborationStore.ensureWriteLockState).toHaveBeenCalledWith('test-workflow');
			expect(workflowStore.getExecution).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('ignores a superseded invocation when a newer applyExecutionData call starts on the same debug route', async () => {
			const firstExecution = Promise.withResolvers<IExecutionResponse>();
			const secondExecution = Promise.withResolvers<IExecutionResponse>();
			const workflowStore = mockedStore(useWorkflowsStore);
			workflowStore.getExecution
				.mockReturnValueOnce(firstExecution.promise)
				.mockReturnValueOnce(secondExecution.promise);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

			const firstCall = executionDebugging.applyExecutionData('1');
			await vi.waitFor(() => {
				expect(workflowStore.getExecution).toHaveBeenCalledTimes(1);
			});

			const secondCall = executionDebugging.applyExecutionData('1');
			await vi.waitFor(() => {
				expect(workflowStore.getExecution).toHaveBeenCalledTimes(2);
			});

			firstExecution.resolve(mockExecution);
			await firstCall;

			expect(setWorkflowExecutionData).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
			expect(toast.showToast).not.toHaveBeenCalled();

			secondExecution.resolve(mockExecution);
			await secondCall;

			expect(setWorkflowExecutionData).toHaveBeenCalledTimes(1);
			expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledTimes(1);
			expect(toast.showToast).toHaveBeenCalledTimes(1);
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockRouterPush).not.toHaveBeenCalled();
		});

		it('does not let a canceled confirmation from a superseded invocation redirect away from the active debug session', async () => {
			const firstConfirm = Promise.withResolvers<string>();
			mockWorkflowDocumentStore.pinnedDataByNodeName = {
				TriggerNode: [{ json: { existing: true } }],
			};
			mockConfirm.mockReturnValueOnce(firstConfirm.promise).mockResolvedValueOnce(MODAL_CONFIRM);

			const firstCall = executionDebugging.applyExecutionData('1');
			await vi.waitFor(() => {
				expect(mockConfirm).toHaveBeenCalledTimes(1);
			});

			const secondCall = executionDebugging.applyExecutionData('1');
			await secondCall;

			expect(mockConfirm).toHaveBeenCalledTimes(2);
			expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledTimes(1);

			firstConfirm.resolve('cancel');
			await firstCall;

			expect(mockRouterPush).not.toHaveBeenCalled();
			expect(mockRouterReplace).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledTimes(1);
		});

		it('aborts a pending invocation when its scope is disposed before remounting on the same debug route', async () => {
			const firstExecution = Promise.withResolvers<IExecutionResponse>();
			const secondExecution = Promise.withResolvers<IExecutionResponse>();
			const workflowStore = mockedStore(useWorkflowsStore);
			workflowStore.getExecution
				.mockReturnValueOnce(firstExecution.promise)
				.mockReturnValueOnce(secondExecution.promise);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

			const firstScope = effectScope();
			const secondScope = effectScope();
			try {
				const firstDebugging = firstScope.run(() => useExecutionDebugging())!;
				const firstCall = firstDebugging.applyExecutionData('1');
				await vi.waitFor(() => {
					expect(workflowStore.getExecution).toHaveBeenCalledTimes(1);
				});

				// Dispose the first scope directly to prove onScopeDispose invalidates the
				// pending invocation even when the route and shared document store match again.
				firstScope.stop();

				const secondDebugging = secondScope.run(() => useExecutionDebugging())!;
				const secondCall = secondDebugging.applyExecutionData('1');
				await vi.waitFor(() => {
					expect(workflowStore.getExecution).toHaveBeenCalledTimes(2);
				});

				firstExecution.resolve(mockExecution);
				await firstCall;

				expect(setWorkflowExecutionData).not.toHaveBeenCalled();
				expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
				expect(toast.showToast).not.toHaveBeenCalled();

				secondExecution.resolve(mockExecution);
				await secondCall;

				expect(setWorkflowExecutionData).toHaveBeenCalledTimes(1);
				expect(mockWorkflowDocumentStore.pinNodeData).toHaveBeenCalledTimes(1);
				expect(toast.showToast).toHaveBeenCalledTimes(1);
			} finally {
				firstScope.stop();
				secondScope.stop();
			}
		});

		it('aborts a pending invocation after ABA navigation leaves and returns to the same debug route without a second call', async () => {
			const pendingExecution = Promise.withResolvers<IExecutionResponse>();
			const workflowStore = mockedStore(useWorkflowsStore);
			workflowStore.getExecution.mockReturnValueOnce(pendingExecution.promise);
			const setWorkflowExecutionData = vi.spyOn(executionStateStore, 'setWorkflowExecutionData');

			const scope = effectScope();
			try {
				const scopedDebugging = scope.run(() => useExecutionDebugging())!;
				const pendingCall = scopedDebugging.applyExecutionData('1');
				await vi.waitFor(() => {
					expect(workflowStore.getExecution).toHaveBeenCalledTimes(1);
				});

				// Leave the debug route and immediately return before the execution fetch resolves.
				mockCurrentRoute.value = {
					name: VIEWS.WORKFLOW,
					params: { workflowId: 'other-workflow' },
				};
				mockCurrentRoute.value = {
					name: VIEWS.EXECUTION_DEBUG,
					params: { workflowId: 'test-workflow', executionId: '1' },
				};

				pendingExecution.resolve(mockExecution);
				await pendingCall;

				expect(setWorkflowExecutionData).not.toHaveBeenCalled();
				expect(mockWorkflowDocumentStore.pinNodeData).not.toHaveBeenCalled();
				expect(toast.showToast).not.toHaveBeenCalled();
				expect(mockRouterReplace).not.toHaveBeenCalled();
				expect(mockRouterPush).not.toHaveBeenCalled();
			} finally {
				scope.stop();
			}
		});

		it('falls back to workflow list scopes when document store scopes are empty', () => {
			mockWorkflowDocumentStore.scopes = [];
			seedWorkflowListEntry(false);

			expect(executionDebugging.getNotEditableReason()).toBeUndefined();

			const workflowsListStore = mockedStore(useWorkflowsListStore);
			workflowsListStore.getWorkflowById.mockReturnValue({
				id: 'test-workflow',
				scopes: ['workflow:read'],
				isArchived: false,
			} as IWorkflowDb);

			expect(executionDebugging.getNotEditableReason()).toBe(
				"You don't have permission to edit this workflow",
			);
		});

		it('resolves existing document store when checking a different workflowId', () => {
			mockUseExistingWorkflowDocumentStore.mockReturnValueOnce({
				scopes: ['workflow:update'],
				isArchived: true,
			});

			expect(executionDebugging.getNotEditableReason('other-workflow')).toBe(
				'This workflow is archived. Unarchive it to make changes.',
			);
		});
	});
});
