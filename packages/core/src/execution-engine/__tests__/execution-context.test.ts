import type { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import {
	createEmptyRunExecutionData,
	createRunExecutionData,
	type IExecutionContext,
	type IN8NOAuthMetadata,
	type INode,
	type IWorkflowExecuteAdditionalData,
	type RelatedExecution,
	type Workflow,
	type WorkflowExecuteMode,
} from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { Cipher } from '@/encryption';

import { establishExecutionContext } from '../execution-context';
import type { ExecutionContextHookRegistry } from '../execution-context-hook-registry.service';
import { ExecutionContextService } from '../execution-context.service';

describe('establishExecutionContext', () => {
	const mockWorkflow = mock<Workflow>({ id: 'test-workflow-id' });
	const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>({
		webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
		formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
		encryptedRunnerIdentity: undefined,
		// No executionId at establishment time; the real (unmocked) maybeBindExecutionId
		// is then a no-op and never tries to decrypt these tests' fake credentials.
		executionId: undefined,
	});
	const mockMode: WorkflowExecuteMode = 'manual';

	describe('successful context establishment', () => {
		it('should establish context with version 1 and timestamp', async () => {
			const startNode = mock<INode>({ name: 'Start', type: 'n8n-nodes-base.manualTrigger' });
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: {
								main: [[{ json: {} }]],
							},
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			const beforeTimestamp = Date.now();
			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, mockMode);
			const afterTimestamp = Date.now();

			expect(runExecutionData.executionData!.runtimeData).toBeDefined();
			expect(runExecutionData.executionData!.runtimeData).toHaveProperty('version', 1);
			expect(runExecutionData.executionData!.runtimeData).toHaveProperty('establishedAt');
			expect(runExecutionData.executionData!.runtimeData).toHaveProperty('source', 'manual');
			expect(runExecutionData.startData?.triggerNodeType).toBe(startNode.type);

			const establishedAt = runExecutionData.executionData!.runtimeData!.establishedAt;
			expect(establishedAt).toBeGreaterThanOrEqual(beforeTimestamp);
			expect(establishedAt).toBeLessThanOrEqual(afterTimestamp);
		});

		it('should mutate the provided runExecutionData object', async () => {
			const startNode = mock<INode>({ name: 'Start', type: 'n8n-nodes-base.manualTrigger' });
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: {
								main: [[{ json: {} }]],
							},
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			const referenceBefore = runExecutionData.executionData;
			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, mockMode);
			const referenceAfter = runExecutionData.executionData;

			// Verify the same object reference is used (mutation, not replacement)
			expect(referenceBefore).toBe(referenceAfter);
			expect(runExecutionData.executionData!.runtimeData).toBeDefined();
		});

		it('should establish context when execution stack has multiple nodes', async () => {
			const startNode = mock<INode>({ name: 'Start', type: 'n8n-nodes-base.manualTrigger' });
			const secondNode = mock<INode>({ name: 'Second', type: 'n8n-nodes-base.set' });
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: {
								main: [[{ json: {} }]],
							},
							source: null,
						},
						{
							node: secondNode,
							data: {
								main: [[{ json: {} }]],
							},
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, mockMode);

			expect(runExecutionData.executionData!.runtimeData).toBeDefined();
			expect(runExecutionData.executionData!.runtimeData!.version).toBe(1);
		});
	});

	it.each(['n8n-nodes-base.webhook', null])(
		'preserves the recorded trigger %s when an execution resumes at another node',
		async (triggerNodeType) => {
			const runExecutionData = createRunExecutionData({
				startData: { triggerNodeType },
				executionData: {
					runtimeData: { version: 1, establishedAt: 0, source: 'webhook' },
					nodeExecutionStack: [
						{
							node: mock<INode>({ type: 'n8n-nodes-base.scheduleTrigger' }),
							data: { main: [[{ json: {} }]] },
							source: null,
						},
					],
				},
			});

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'webhook',
			);

			expect(runExecutionData.startData?.triggerNodeType).toBe(triggerNodeType);
		},
	);

	it('records no trigger when a partial execution starts at a regular node', async () => {
		const runExecutionData = createRunExecutionData({
			executionData: {
				runtimeData: { version: 1, establishedAt: 0, source: 'manual' },
				nodeExecutionStack: [
					{
						node: mock<INode>({ type: 'n8n-nodes-base.set' }),
						data: { main: [[{ json: {} }]] },
						source: null,
					},
				],
			},
		});

		await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'manual');

		expect(runExecutionData.startData?.triggerNodeType).toBeNull();
	});

	describe('Chat Trigger workflow support', () => {
		it('should establish basic context for empty execution stack (Chat Trigger)', async () => {
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [], // Empty stack - Chat Trigger workflow
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			const beforeTimestamp = Date.now();
			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, mockMode);
			const afterTimestamp = Date.now();

			// Should establish basic context even with empty stack
			expect(runExecutionData.startData?.triggerNodeType).toBeNull();
			expect(runExecutionData.executionData!.runtimeData).toBeDefined();
			expect(runExecutionData.executionData!.runtimeData!.version).toBe(1);
			expect(runExecutionData.executionData!.runtimeData!.source).toBe('manual');
			expect(runExecutionData.executionData!.runtimeData!.establishedAt).toBeGreaterThanOrEqual(
				beforeTimestamp,
			);
			expect(runExecutionData.executionData!.runtimeData!.establishedAt).toBeLessThanOrEqual(
				afterTimestamp,
			);
		});

		it('should establish basic context without start node extraction for Chat Trigger', async () => {
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [], // Empty stack
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, mockMode);

			const context = runExecutionData.executionData!.runtimeData;

			// Verify context has only basic properties (no start-node-specific extraction)
			expect(Object.keys(context!)).toEqual(['version', 'establishedAt', 'source']);
			expect(typeof context!.version).toBe('number');
			expect(typeof context!.establishedAt).toBe('number');
			expect(context!.source).toBe('manual');
		});
	});

	describe('error handling', () => {
		it('should throw error when executionData is missing', async () => {
			const runExecutionData = createEmptyRunExecutionData();
			delete runExecutionData.executionData;

			await expect(
				establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, mockMode),
			).rejects.toThrow(UnexpectedError);
		});

		it('should throw error when executionData is undefined', async () => {
			const runExecutionData = createEmptyRunExecutionData();
			runExecutionData.executionData = undefined;

			await expect(
				establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, mockMode),
			).rejects.toThrow(UnexpectedError);
		});
	});

	describe('context structure validation', () => {
		it('should create context with correct structure', async () => {
			const startNode = mock<INode>({ name: 'Webhook', type: 'n8n-nodes-base.webhook' });
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: {
								main: [[{ json: { test: 'data' } }]],
							},
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, mockMode);

			const context = runExecutionData.executionData!.runtimeData;

			// Verify context has only expected properties
			expect(Object.keys(context!)).toEqual(['version', 'establishedAt', 'source', 'triggerNode']);
			expect(typeof context!.version).toBe('number');
			expect(typeof context!.establishedAt).toBe('number');
			expect(context!.source).toBe('manual');
		});

		it('should create unique timestamps for different executions', async () => {
			const startNode = mock<INode>({ name: 'Start', type: 'n8n-nodes-base.manualTrigger' });

			const runExecutionData1 = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: { main: [[{ json: {} }]] },
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			const runExecutionData2 = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: { main: [[{ json: {} }]] },
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData1,
				mockAdditionalData,
				mockMode,
			);
			// Small delay to ensure different timestamps
			await new Promise((resolve) => setTimeout(resolve, 5));
			await establishExecutionContext(
				mockWorkflow,
				runExecutionData2,
				mockAdditionalData,
				mockMode,
			);

			const timestamp1 = runExecutionData1.executionData!.runtimeData!.establishedAt;
			const timestamp2 = runExecutionData2.executionData!.runtimeData!.establishedAt;

			expect(timestamp1).toBeLessThan(timestamp2);
		});

		it('should work with different execution modes', async () => {
			const startNode = mock<INode>({ name: 'Trigger', type: 'n8n-nodes-base.scheduleTrigger' });
			const modes: WorkflowExecuteMode[] = ['manual', 'trigger', 'webhook'];

			for (const mode of modes) {
				const runExecutionData = createRunExecutionData({
					startData: {},
					resultData: { runData: {} },
					executionData: {
						contextData: {},
						nodeExecutionStack: [
							{
								node: startNode,
								data: { main: [[{ json: {} }]] },
								source: null,
							},
						],
						metadata: {},
						waitingExecution: {},
						waitingExecutionSource: {},
					},
				});

				await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, mode);

				expect(runExecutionData.executionData!.runtimeData).toBeDefined();
				expect(runExecutionData.executionData!.runtimeData!.version).toBe(1);
				expect(runExecutionData.executionData!.runtimeData!.source).toBe(mode);
			}
		});
	});

	describe('webhook resume context preservation', () => {
		it('should preserve existing context when runtimeData already exists', async () => {
			const existingContext: IExecutionContext = {
				version: 1,
				establishedAt: 1234567890,
				source: 'webhook',
				credentials: 'encrypted-credentials-data',
			};

			const startNode = mock<INode>({ name: 'Wait', type: 'n8n-nodes-base.wait' });
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: {
								main: [[{ json: {} }]],
							},
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
					runtimeData: existingContext, // Already has context from database
				},
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'manual');

			// Context should remain unchanged
			expect(runExecutionData.executionData!.runtimeData).toEqual(existingContext);
			expect(runExecutionData.executionData!.runtimeData!.establishedAt).toBe(1234567890);
			expect(runExecutionData.executionData!.runtimeData!.source).toBe('webhook');
			expect(runExecutionData.executionData!.runtimeData!.credentials).toBe(
				'encrypted-credentials-data',
			);
		});

		it('should not modify existing context even when mode differs', async () => {
			const existingContext: IExecutionContext = {
				version: 1,
				establishedAt: 9876543210,
				source: 'trigger',
				credentials: 'original-credentials',
			};

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
					runtimeData: existingContext,
				},
			});

			// Try to establish with different mode
			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'manual');

			// Original context should be completely preserved
			expect(runExecutionData.executionData!.runtimeData).toEqual(existingContext);
			expect(runExecutionData.executionData!.runtimeData!.source).toBe('trigger'); // NOT 'manual'
		});

		it('should preserve context with parentExecutionId field', async () => {
			const existingContext: IExecutionContext = {
				version: 1,
				establishedAt: 1111111111,
				source: 'webhook',
				parentExecutionId: 'parent-exec-123',
				credentials: 'webhook-credentials',
			};

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
					runtimeData: existingContext,
				},
			});

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'webhook',
			);

			expect(runExecutionData.executionData!.runtimeData).toEqual(existingContext);
			expect(runExecutionData.executionData!.runtimeData!.parentExecutionId).toBe(
				'parent-exec-123',
			);
		});

		it('should skip hook augmentation when runtimeData is already set (queue-mode worker resume)', async () => {
			// When the main process established the context before persisting,
			// the worker fetches the execution with runtimeData already populated.
			// The function must return immediately without re-running hook augmentation.
			const existingContext: IExecutionContext = {
				version: 1,
				establishedAt: 1234567890,
				source: 'webhook',
				credentials: 'encrypted-credentials-blob',
			};

			const webhookNode = mock<INode>({
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				parameters: {},
			});

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: webhookNode,
							data: {
								main: [
									[
										{
											json: {
												headers: { authorization: 'original-header-value' },
											},
										},
									],
								],
							},
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
					runtimeData: existingContext,
				},
			});

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'webhook',
			);

			// runtimeData reference is preserved — same object, same values
			expect(runExecutionData.executionData!.runtimeData).toBe(existingContext);
			expect(runExecutionData.executionData!.runtimeData!.credentials).toBe(
				'encrypted-credentials-blob',
			);

			// Trigger items are left untouched (hook augmentation was skipped).
			// The main process already applied any transformations before persisting;
			// this assertion just verifies the worker-side call is a no-op.
			const headers = runExecutionData.executionData!.nodeExecutionStack[0].data.main[0]![0].json
				.headers as Record<string, string>;
			expect(headers.authorization).toBe('original-header-value');
		});
	});

	describe('sub-workflow context inheritance', () => {
		it('should inherit parent context with fresh establishedAt and source', async () => {
			const parentContext: IExecutionContext = {
				version: 1,
				establishedAt: 1000000000,
				source: 'manual',
				credentials: 'parent-credentials',
				triggerNode: { name: 'Webhook', type: 'n8n-nodes-base.webhook' },
			};

			const parentExecution: RelatedExecution = {
				executionId: 'parent-execution-id',
				workflowId: 'parent-workflow-id',
				executionContext: parentContext,
			};

			const startNode = mock<INode>({ name: 'Start', type: 'n8n-nodes-base.manualTrigger' });
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: {
								main: [[{ json: {} }]],
							},
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
				parentExecution,
			});

			const beforeTimestamp = Date.now();
			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'trigger',
			);
			const afterTimestamp = Date.now();

			const childContext = runExecutionData.executionData!.runtimeData!;

			// Should inherit credentials from parent
			expect(childContext.credentials).toBe('parent-credentials');
			expect(childContext.triggerNode).toEqual(parentContext.triggerNode);
			expect(runExecutionData.startData?.triggerNodeType).toBe(startNode.type);
			expect(childContext.version).toBe(1);

			// Should have fresh establishedAt
			expect(childContext.establishedAt).toBeGreaterThanOrEqual(beforeTimestamp);
			expect(childContext.establishedAt).toBeLessThanOrEqual(afterTimestamp);
			expect(childContext.establishedAt).not.toBe(parentContext.establishedAt);

			// Should have fresh source matching current mode
			expect(childContext.source).toBe('trigger');
			expect(childContext.source).not.toBe(parentContext.source);

			// Should track parent execution ID
			expect(childContext.parentExecutionId).toBe('parent-execution-id');
		});

		it('should handle missing parent context gracefully', async () => {
			const parentExecution: RelatedExecution = {
				executionId: 'parent-execution-id',
				workflowId: 'parent-workflow-id',
				// executionContext is undefined
			};

			const startNode = mock<INode>({ name: 'Start', type: 'n8n-nodes-base.manualTrigger' });
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: {
								main: [[{ json: {} }]],
							},
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
				parentExecution,
			});

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'trigger',
			);

			const context = runExecutionData.executionData!.runtimeData!;

			// Should create basic context without inherited fields
			expect(context.version).toBe(1);
			expect(context.source).toBe('trigger');
			expect(context.establishedAt).toBeDefined();
			expect(context.parentExecutionId).toBe('parent-execution-id');
		});

		it('should inherit custom fields from parent context', async () => {
			const parentContext: IExecutionContext = {
				version: 1,
				establishedAt: 2000000000,
				source: 'webhook',
				credentials: 'parent-creds',
				// Custom field that should be inherited
				customField: 'custom-value',
			} as IExecutionContext & { customField: string };

			const parentExecution: RelatedExecution = {
				executionId: 'parent-id',
				workflowId: 'parent-wf-id',
				executionContext: parentContext,
			};

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
				parentExecution,
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'manual');

			const childContext = runExecutionData.executionData!.runtimeData! as IExecutionContext & {
				customField: string;
			};

			// Custom fields should be inherited
			expect(childContext.customField).toBe('custom-value');
			expect(childContext.credentials).toBe('parent-creds');
		});

		it('should work with nested sub-workflows (grandchild)', async () => {
			// Parent context (already has parentExecutionId from grandparent)
			const parentContext: IExecutionContext = {
				version: 1,
				establishedAt: 2000000000,
				source: 'trigger',
				credentials: 'grandparent-credentials', // Inherited
				parentExecutionId: 'grandparent-execution-id',
			};

			const parentExecution: RelatedExecution = {
				executionId: 'parent-execution-id',
				workflowId: 'parent-workflow-id',
				executionContext: parentContext,
			};

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
				parentExecution,
			});

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'webhook',
			);

			const grandchildContext = runExecutionData.executionData!.runtimeData!;

			// Should inherit credentials from ancestor
			expect(grandchildContext.credentials).toBe('grandparent-credentials');

			// Should have fresh values
			expect(grandchildContext.source).toBe('webhook');
			expect(grandchildContext.establishedAt).toBeGreaterThan(parentContext.establishedAt);

			// Should track immediate parent
			expect(grandchildContext.parentExecutionId).toBe('parent-execution-id');
		});
	});

	describe('sub-workflow re-runs global context hooks against the inherited context', () => {
		let mockExecutionContextService: ReturnType<typeof mock<ExecutionContextService>>;

		const buildSubWorkflowRunData = (withStartItem = true) =>
			createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: withStartItem
						? [
								{
									node: mock<INode>({
										name: 'Execute Workflow Trigger',
										type: 'n8n-nodes-base.executeWorkflowTrigger',
									}),
									data: { main: [[{ json: { fromParent: true } }]] },
									source: null,
								},
							]
						: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
				parentExecution: {
					executionId: 'parent-execution-id',
					workflowId: 'parent-workflow-id',
					executionContext: {
						version: 1,
						establishedAt: 1000,
						source: 'manual',
						redaction: { version: 2, production: false, manual: false },
					},
				},
			});

		beforeEach(() => {
			mockExecutionContextService = mock<ExecutionContextService>();
			// maybeBindExecutionId runs on every branch; pass through so this describe only
			// asserts sub-execution augmentation (binding is covered in its own tests).
			mockExecutionContextService.maybeBindExecutionId.mockImplementation(
				async (context) => context,
			);
			Container.set(ExecutionContextService, mockExecutionContextService);
		});

		afterEach(() => {
			Container.reset();
		});

		it('passes the inherited context to augmentSubExecutionContext and assigns its result', async () => {
			const runExecutionData = buildSubWorkflowRunData();
			const rederived: IExecutionContext = {
				version: 1,
				establishedAt: 2000,
				source: 'integrated',
				parentExecutionId: 'parent-execution-id',
				redaction: { version: 2, production: true, manual: true, source: 'workflow' },
			};
			mockExecutionContextService.augmentSubExecutionContext.mockResolvedValue(rederived);

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'integrated',
			);

			expect(mockExecutionContextService.augmentSubExecutionContext).toHaveBeenCalledWith(
				mockWorkflow,
				runExecutionData.executionData!.nodeExecutionStack[0],
				expect.objectContaining({
					parentExecutionId: 'parent-execution-id',
					redaction: { version: 2, production: false, manual: false },
				}),
			);
			expect(runExecutionData.executionData!.runtimeData).toBe(rederived);
		});

		it('skips augmentation when the child sub-execution has no start item', async () => {
			const runExecutionData = buildSubWorkflowRunData(false);

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'integrated',
			);

			expect(mockExecutionContextService.augmentSubExecutionContext).not.toHaveBeenCalled();
			expect(runExecutionData.executionData!.runtimeData!.parentExecutionId).toBe(
				'parent-execution-id',
			);
		});

		it('re-runs sub-execution hooks for inheritance via start-item metadata (error workflow)', async () => {
			// Error workflows inherit through `startItem.metadata.parentExecution`, not
			// the top-level `parentExecution`, so the child's own hooks must still run.
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: mock<INode>({
								name: 'Error Trigger',
								type: 'n8n-nodes-base.errorTrigger',
							}),
							data: { main: [[{ json: {} }]] },
							source: null,
							metadata: {
								parentExecution: {
									executionId: 'parent-execution-id',
									workflowId: 'parent-workflow-id',
									executionContext: {
										version: 1,
										establishedAt: 1000,
										source: 'manual',
										redaction: { version: 2, production: false, manual: false },
									},
								},
							},
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});
			const rederived: IExecutionContext = {
				version: 1,
				establishedAt: 2000,
				source: 'error',
				parentExecutionId: 'parent-execution-id',
				usesDynamicCredentials: true,
			};
			mockExecutionContextService.augmentSubExecutionContext.mockResolvedValue(rederived);

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'error');

			expect(mockExecutionContextService.augmentSubExecutionContext).toHaveBeenCalledWith(
				mockWorkflow,
				runExecutionData.executionData!.nodeExecutionStack[0],
				expect.objectContaining({ parentExecutionId: 'parent-execution-id' }),
			);
			expect(runExecutionData.executionData!.runtimeData).toBe(rederived);
		});
	});

	describe('error workflow context inheritance', () => {
		it('should inherit context from start item metadata', async () => {
			const parentContext: IExecutionContext = {
				version: 1,
				establishedAt: 3000000000,
				source: 'trigger',
				credentials: 'original-workflow-credentials',
			};

			const errorTriggerNode = mock<INode>({
				name: 'ErrorTrigger',
				type: 'n8n-nodes-base.errorTrigger',
			});
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: errorTriggerNode,
							data: {
								main: [[{ json: { error: 'test error' } }]],
							},
							source: null,
							metadata: {
								parentExecution: {
									executionId: 'failed-execution-id',
									workflowId: 'failed-workflow-id',
									executionContext: parentContext,
								},
							},
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			const beforeTimestamp = Date.now();
			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'error');
			const afterTimestamp = Date.now();

			const errorContext = runExecutionData.executionData!.runtimeData!;

			// Must NOT inherit the failed run's identity carrier: the error workflow
			// reports the failure, it does not act as that run's user.
			expect(errorContext.credentials).toBeUndefined();

			// Should have fresh establishedAt
			expect(errorContext.establishedAt).toBeGreaterThanOrEqual(beforeTimestamp);
			expect(errorContext.establishedAt).toBeLessThanOrEqual(afterTimestamp);
			expect(errorContext.establishedAt).not.toBe(parentContext.establishedAt);

			// Should have 'error' as source
			expect(errorContext.source).toBe('error');
			expect(errorContext.source).not.toBe(parentContext.source);

			// Should track parent execution ID
			expect(errorContext.parentExecutionId).toBe('failed-execution-id');
		});

		it('should handle error workflow without parent context', async () => {
			const errorTriggerNode = mock<INode>({
				name: 'ErrorTrigger',
				type: 'n8n-nodes-base.errorTrigger',
			});
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: errorTriggerNode,
							data: {
								main: [[{ json: { error: 'test error' } }]],
							},
							source: null,
							// No metadata with parentExecution
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'error');

			const context = runExecutionData.executionData!.runtimeData!;

			// Should create basic context
			expect(context.version).toBe(1);
			expect(context.source).toBe('error');
			expect(context.establishedAt).toBeDefined();
			expect(context.parentExecutionId).toBeUndefined();
		});

		it('should inherit context when sub-workflow fails', async () => {
			// Sub-workflow already had inherited context from parent
			const subWorkflowContext: IExecutionContext = {
				version: 1,
				establishedAt: 4000000000,
				source: 'trigger',
				credentials: 'root-workflow-credentials',
				parentExecutionId: 'root-execution-id',
			};

			const errorTriggerNode = mock<INode>({
				name: 'ErrorTrigger',
				type: 'n8n-nodes-base.errorTrigger',
			});
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: errorTriggerNode,
							data: {
								main: [[{ json: { error: 'sub-workflow error' } }]],
							},
							source: null,
							metadata: {
								parentExecution: {
									executionId: 'failed-sub-workflow-id',
									workflowId: 'sub-workflow-id',
									executionContext: subWorkflowContext,
								},
							},
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'error');

			const errorContext = runExecutionData.executionData!.runtimeData!;

			// The carrier is dropped at every depth, so a failure nested under a
			// sub-workflow cannot hand the root run's identity on either.
			expect(errorContext.credentials).toBeUndefined();

			// Should track the failed sub-workflow
			expect(errorContext.parentExecutionId).toBe('failed-sub-workflow-id');

			// Should have fresh timing
			expect(errorContext.source).toBe('error');
			expect(errorContext.establishedAt).toBeGreaterThan(subWorkflowContext.establishedAt);
		});
	});

	describe('error workflow identity isolation', () => {
		// `executeErrorWorkflow` populates BOTH `runExecutionData.parentExecution`
		// and the start item's metadata, and the first wins. Each case below drives
		// one of the two branches so neither can regress on its own.
		const sealedParentContext: IExecutionContext = {
			version: 1,
			establishedAt: 2000000000,
			source: 'webhook',
			credentials: 'sealed-identity-carrier',
			secureArtifacts: 'stripped-trigger-values',
			redaction: { version: 2, production: true, manual: false },
			executedByUserId: 'user-who-ran-the-failed-workflow',
			usesDynamicCredentials: true,
		};

		const errorTriggerNode = mock<INode>({
			name: 'ErrorTrigger',
			type: 'n8n-nodes-base.errorTrigger',
		});

		const buildErrorRun = (source: 'parentExecution' | 'startItemMetadata') => {
			const parentExecution: RelatedExecution = {
				executionId: 'failed-execution-id',
				workflowId: 'failed-workflow-id',
				executionContext: sealedParentContext,
			};

			return createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: errorTriggerNode,
							data: { main: [[{ json: { error: 'boom' } }]] },
							source: null,
							...(source === 'startItemMetadata' && { metadata: { parentExecution } }),
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
				...(source === 'parentExecution' && { parentExecution }),
			});
		};

		it.each(['parentExecution', 'startItemMetadata'] as const)(
			'does not pass the identity carrier to an error workflow (via %s)',
			async (source) => {
				const runExecutionData = buildErrorRun(source);

				await establishExecutionContext(
					mockWorkflow,
					runExecutionData,
					mockAdditionalData,
					'error',
				);

				const errorContext = runExecutionData.executionData!.runtimeData!;

				expect(errorContext.credentials).toBeUndefined();
				expect(errorContext.secureArtifacts).toBeUndefined();
			},
		);

		it.each(['parentExecution', 'startItemMetadata'] as const)(
			'still inherits the fields the error execution needs (via %s)',
			async (source) => {
				const runExecutionData = buildErrorRun(source);

				await establishExecutionContext(
					mockWorkflow,
					runExecutionData,
					mockAdditionalData,
					'error',
				);

				const errorContext = runExecutionData.executionData!.runtimeData!;

				// Redaction escalates top-down, so a failure of a redacted run must not
				// produce an unredacted error record.
				expect(errorContext.redaction).toEqual(sealedParentContext.redaction);
				expect(errorContext.usesDynamicCredentials).toBe(true);
				expect(errorContext.executedByUserId).toBe('user-who-ran-the-failed-workflow');
				expect(errorContext.parentExecutionId).toBe('failed-execution-id');
				expect(errorContext.source).toBe('error');
			},
		);

		it('keeps passing the carrier to a sub-workflow, which is a different relationship', async () => {
			const runExecutionData = buildErrorRun('parentExecution');

			// Same shape, but an 'integrated' run: a sub-workflow the parent's own
			// graph calls, not a handler named in an unversioned setting.
			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'integrated',
			);

			const childContext = runExecutionData.executionData!.runtimeData!;

			expect(childContext.credentials).toBe('sealed-identity-carrier');
			expect(childContext.secureArtifacts).toBe('stripped-trigger-values');
		});

		// The two branches above are skipped when the run data already carries a
		// context — a persisted error run that resumes after a Wait, or the second
		// establish call once the main process has populated `runtimeData`.
		it('strips a carrier from a context the error run already carries', async () => {
			const runExecutionData = buildErrorRun('parentExecution');
			runExecutionData.executionData!.runtimeData = { ...sealedParentContext };

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'error');

			const errorContext = runExecutionData.executionData!.runtimeData!;

			expect(errorContext.credentials).toBeUndefined();
			expect(errorContext.secureArtifacts).toBeUndefined();
			// The rest of the established context survives untouched — this is the
			// error run's own context, not an inheritance point.
			expect(errorContext.establishedAt).toBe(sealedParentContext.establishedAt);
			expect(errorContext.source).toBe('webhook');
			expect(errorContext.redaction).toEqual(sealedParentContext.redaction);
			expect(errorContext.executedByUserId).toBe('user-who-ran-the-failed-workflow');
			expect(errorContext.usesDynamicCredentials).toBe(true);
		});

		it('leaves an already-established context alone for a non-error resume', async () => {
			const runExecutionData = buildErrorRun('parentExecution');
			runExecutionData.executionData!.runtimeData = { ...sealedParentContext };

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'webhook',
			);

			expect(runExecutionData.executionData!.runtimeData).toEqual(sealedParentContext);
		});

		// `encryptedRunnerIdentity` is a carrier, so it cannot be filtered — and it
		// is spread onto the context AFTER the inheritance gate, so refusing it at
		// the source is the only place the gate holds.
		it('does not take the runner identity from additionalData on an error run', async () => {
			const runExecutionData = buildErrorRun('parentExecution');
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				encryptedRunnerIdentity: 'encrypted-credential-blob',
				executionId: undefined,
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData, 'error');

			expect(runExecutionData.executionData!.runtimeData!.credentials).toBeUndefined();
		});
	});

	describe('context propagation priority and edge cases', () => {
		it('should prefer runExecutionData.parentExecution over startItem.metadata', async () => {
			// Both sources provide context, runExecutionData.parentExecution should win
			const runDataParentContext: IExecutionContext = {
				version: 1,
				establishedAt: 5000000000,
				source: 'manual',
				credentials: 'rundata-credentials',
			};

			const metadataParentContext: IExecutionContext = {
				version: 1,
				establishedAt: 6000000000,
				source: 'trigger',
				credentials: 'metadata-credentials',
			};

			const startNode = mock<INode>({ name: 'Start', type: 'n8n-nodes-base.manualTrigger' });
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: startNode,
							data: {
								main: [[{ json: {} }]],
							},
							source: null,
							metadata: {
								parentExecution: {
									executionId: 'metadata-parent-id',
									workflowId: 'metadata-workflow-id',
									executionContext: metadataParentContext,
								},
							},
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
				parentExecution: {
					executionId: 'rundata-parent-id',
					workflowId: 'rundata-workflow-id',
					executionContext: runDataParentContext,
				},
			});

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'webhook',
			);

			const context = runExecutionData.executionData!.runtimeData!;

			// Should use runExecutionData.parentExecution (higher priority)
			expect(context.credentials).toBe('rundata-credentials');
			expect(context.parentExecutionId).toBe('rundata-parent-id');
		});

		it('should handle empty parent execution object', async () => {
			const parentExecution: RelatedExecution = {
				executionId: '',
				workflowId: '',
			};

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
				parentExecution,
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'manual');

			const context = runExecutionData.executionData!.runtimeData!;

			// Should create context with empty parentExecutionId
			expect(context.version).toBe(1);
			expect(context.source).toBe('manual');
			expect(context.parentExecutionId).toBe('');
		});

		it('should not override existing runtimeData even with parent execution', async () => {
			const existingContext: IExecutionContext = {
				version: 1,
				establishedAt: 7000000000,
				source: 'webhook',
				credentials: 'existing-credentials',
			};

			const parentContext: IExecutionContext = {
				version: 1,
				establishedAt: 8000000000,
				source: 'manual',
				credentials: 'parent-credentials',
			};

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
					runtimeData: existingContext, // Already exists
				},
				parentExecution: {
					executionId: 'parent-id',
					workflowId: 'parent-wf-id',
					executionContext: parentContext,
				},
			});

			await establishExecutionContext(
				mockWorkflow,
				runExecutionData,
				mockAdditionalData,
				'trigger',
			);

			// Existing context takes precedence (webhook resume scenario)
			expect(runExecutionData.executionData!.runtimeData).toEqual(existingContext);
			expect(runExecutionData.executionData!.runtimeData!.credentials).toBe('existing-credentials');
		});
	});

	describe('redaction policy on resume', () => {
		it('should preserve an existing V1 redaction setting on webhook resume', async () => {
			const existingContext: IExecutionContext = {
				version: 1,
				establishedAt: 1234567890,
				source: 'webhook',
				redaction: { version: 1, policy: 'all' },
			};

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
					runtimeData: existingContext,
				},
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'manual');

			expect(runExecutionData.executionData!.runtimeData!.redaction).toEqual({
				version: 1,
				policy: 'all',
			});
		});

		it('should preserve an existing V2 redaction setting on webhook resume', async () => {
			const existingContext: IExecutionContext = {
				version: 1,
				establishedAt: 1234567890,
				source: 'webhook',
				redaction: { version: 2, production: true, manual: false },
			};

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
					runtimeData: existingContext,
				},
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, mockAdditionalData, 'manual');

			expect(runExecutionData.executionData!.runtimeData!.redaction).toEqual({
				version: 2,
				production: true,
				manual: false,
			});
		});
	});

	describe('manual execution credential context', () => {
		let mockExecutionContextService: ReturnType<typeof mock<ExecutionContextService>>;

		const buildRunDataWithManualTrigger = () =>
			createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: mock<INode>({ name: 'Manual', type: 'n8n-nodes-base.manualTrigger' }),
							data: { main: [[{ json: {} }]] },
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

		beforeEach(() => {
			mockExecutionContextService = mock<ExecutionContextService>();
			// The end of establishExecutionContext calls augmentExecutionContextWithHooks for any
			// start item that isn't gated by an early return. Stub it to a no-op pass-through so the
			// tests below only assert the manual-injection branch.
			mockExecutionContextService.augmentExecutionContextWithHooks.mockImplementation(
				async (_workflow, _startItem, context) => ({
					context,
					triggerItems: null,
				}),
			);
			// maybeBindExecutionId runs on every branch; pass through so these tests assert
			// only the manual-injection branch (binding is covered in its own tests).
			mockExecutionContextService.maybeBindExecutionId.mockImplementation(
				async (context) => context,
			);
			Container.set(ExecutionContextService, mockExecutionContextService);
		});

		afterEach(() => {
			Container.reset();
		});

		it('should assign the pre-built encryptedRunnerIdentity to credentials for manual runs', async () => {
			const runExecutionData = buildRunDataWithManualTrigger();
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				encryptedRunnerIdentity: 'encrypted-credential-blob',
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData, 'manual');

			expect(mockExecutionContextService.buildManualExecutionCredentials).not.toHaveBeenCalled();
			expect(runExecutionData.executionData!.runtimeData!.credentials).toBe(
				'encrypted-credential-blob',
			);
		});

		it('should NOT inject credentials when encryptedRunnerIdentity is missing', async () => {
			const runExecutionData = buildRunDataWithManualTrigger();
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				encryptedRunnerIdentity: undefined,
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData, 'manual');

			expect(mockExecutionContextService.buildManualExecutionCredentials).not.toHaveBeenCalled();
			expect(runExecutionData.executionData!.runtimeData!.credentials).toBeUndefined();
		});

		it('should NOT inject credentials when additionalData is undefined', async () => {
			const runExecutionData = buildRunDataWithManualTrigger();

			await establishExecutionContext(mockWorkflow, runExecutionData, undefined, 'manual');

			expect(mockExecutionContextService.buildManualExecutionCredentials).not.toHaveBeenCalled();
			expect(runExecutionData.executionData!.runtimeData!.credentials).toBeUndefined();
		});

		// The identity channel is not manual-only: identity-bearing triggers (Form, MCP)
		// run in webhook/trigger mode and must resolve the submitter's credentials too.
		it.each(['webhook', 'trigger'] as const)(
			'should inject credentials for %s mode when ciphertext is present',
			async (mode) => {
				const runExecutionData = buildRunDataWithManualTrigger();
				const additionalData = mock<IWorkflowExecuteAdditionalData>({
					encryptedRunnerIdentity: 'encrypted-credential-blob',
				});

				await establishExecutionContext(mockWorkflow, runExecutionData, additionalData, mode);

				expect(mockExecutionContextService.buildManualExecutionCredentials).not.toHaveBeenCalled();
				expect(runExecutionData.executionData!.runtimeData!.credentials).toBe(
					'encrypted-credential-blob',
				);
			},
		);

		it('should not overwrite existing runtimeData when it is already established', async () => {
			const runExecutionData = buildRunDataWithManualTrigger();
			const existingContext: IExecutionContext = {
				version: 1,
				establishedAt: 12345,
				source: 'manual',
				credentials: 'pre-existing-credentials',
			};
			runExecutionData.executionData!.runtimeData = existingContext;
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				encryptedRunnerIdentity: 'encrypted-credential-blob',
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData, 'manual');

			expect(mockExecutionContextService.buildManualExecutionCredentials).not.toHaveBeenCalled();
			expect(runExecutionData.executionData!.runtimeData).toEqual(existingContext);
		});
	});

	// End-to-end binding through the REAL service (with a symmetric fake cipher so the
	// carrier round-trips): proves that a sealed carrier established before the real
	// executionId existed actually gets bound to it, so credential resolution can gate
	// on executionPath. Without the bind-on-early-return fix, executionPath stays empty.
	describe('execution id binding (real service)', () => {
		// Symmetric fake: encrypt is JSON.stringify, decrypt is identity — the real
		// toCredentialContext then parses/validates the JSON back into a context.
		const fakeCipher = {
			encryptV2: async (data: unknown) => JSON.stringify(data),
			decryptV2: async (data: string) => data,
		} as unknown as Cipher;

		let service: ExecutionContextService;

		beforeEach(() => {
			service = new ExecutionContextService(
				mock<Logger>(),
				mock<ExecutionContextHookRegistry>(),
				fakeCipher,
			);
			Container.set(ExecutionContextService, service);
		});

		afterEach(() => {
			Container.reset();
		});

		const grant = { audiences: ['https://host/mcp/wf'], executeAccessWorkflowId: 'wf' };

		const pathOf = async (context: IExecutionContext) => {
			const decrypted = await service.decryptExecutionContext(context);
			return (decrypted.credentials!.metadata as IN8NOAuthMetadata).executionPath;
		};

		it('binds the real execution id onto a seal established before it existed', async () => {
			const sealed = await service.buildTriggerIdentityCredentials(
				'oauth-token',
				'https://host/mcp/wf',
				grant,
				'user-123',
			);
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});
			// Pre-established carrier, as the webhook mint leaves it (unbound, path []).
			runExecutionData.executionData!.runtimeData = {
				version: 1,
				establishedAt: 1,
				source: 'webhook',
				credentials: sealed,
			};
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				executionId: 'exec-real',
				encryptedRunnerIdentity: undefined,
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData, 'webhook');

			expect(await pathOf(runExecutionData.executionData!.runtimeData)).toEqual(['exec-real']);
		});

		it('does not extend a populated path when the carrier belongs to another execution', async () => {
			const sealed = await service.buildTriggerIdentityCredentials(
				'oauth-token',
				'https://host/mcp/wf',
				grant,
				'user-123',
			);
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});
			// Carrier already bound to a different execution, re-attached to this run.
			const carried = await service.maybeBindExecutionId(
				{ version: 1, establishedAt: 1, source: 'webhook', credentials: sealed },
				'exec-other',
			);
			runExecutionData.executionData!.runtimeData = carried;
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				executionId: 'exec-real',
				encryptedRunnerIdentity: undefined,
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData, 'webhook');

			// Path stays pinned to its own execution, so resolution rejects this run.
			expect(await pathOf(runExecutionData.executionData!.runtimeData)).toEqual(['exec-other']);
		});

		it('appends the retry execution id, keeping the carrier resolvable on retry', async () => {
			const sealed = await service.buildTriggerIdentityCredentials(
				'oauth-token',
				'https://host/mcp/wf',
				grant,
				'user-123',
			);
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});
			// Original run's carrier, bound to its own execution, reloaded verbatim for the retry.
			const carried = await service.maybeBindExecutionId(
				{ version: 1, establishedAt: 1, source: 'webhook', credentials: sealed },
				'exec-root',
			);
			runExecutionData.executionData!.runtimeData = carried;
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				executionId: 'exec-retry',
				encryptedRunnerIdentity: undefined,
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData, 'retry');

			// Retry id joins the path, so resolution accepts the run.
			expect(await pathOf(runExecutionData.executionData!.runtimeData)).toEqual([
				'exec-root',
				'exec-retry',
			]);
		});

		it('leaves a subject-less carrier untouched', async () => {
			const subjectless = await service.buildTriggerIdentityCredentials(
				'oauth-token',
				'https://host/mcp/wf',
				grant,
			);
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});
			runExecutionData.executionData!.runtimeData = {
				version: 1,
				establishedAt: 1,
				source: 'webhook',
				credentials: subjectless,
			};
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				executionId: 'exec-real',
				encryptedRunnerIdentity: undefined,
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData, 'webhook');

			// No subject → not sealed → executionPath stays as minted (empty), never gated.
			expect(await pathOf(runExecutionData.executionData!.runtimeData)).toEqual([]);
		});
	});

	// A trigger that establishes the caller's identity from inside its webhook gets a
	// context before it produces items. The hooks must still process the real items.
	describe('context established before the trigger items exist', () => {
		let mockExecutionContextService: ReturnType<typeof mock<ExecutionContextService>>;
		const triggerNode = mock<INode>({ name: 'Webhook', type: 'n8n-nodes-base.webhook' });

		const buildSeededRunData = () =>
			createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [{ node: triggerNode, data: { main: [] }, source: null }],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

		const realItems = () => [{ json: { headers: { authorization: 'secret-value' } } }];

		beforeEach(() => {
			mockExecutionContextService = mock<ExecutionContextService>();
			// Behaves like a field-stripping hook: it removes the header from the items it
			// gets and records that it saw one.
			mockExecutionContextService.augmentExecutionContextWithHooks.mockImplementation(
				async (_workflow, startItem, context) => {
					const items = startItem.data.main[0];
					if (!items) return { context, triggerItems: [] };
					let found = false;
					for (const item of items) {
						const headers = item.json.headers as Record<string, unknown>;
						if (headers.authorization !== undefined) found = true;
						headers.authorization = undefined;
					}
					return {
						context: found ? { ...context, secureArtifacts: 'encrypted-artifacts' } : context,
						triggerItems: items,
					};
				},
			);
			mockExecutionContextService.maybeBindExecutionId.mockImplementation(
				async (context) => context,
			);
			Container.set(ExecutionContextService, mockExecutionContextService);
		});

		afterEach(() => {
			Container.reset();
		});

		const additionalData = () =>
			mock<IWorkflowExecuteAdditionalData>({
				encryptedRunnerIdentity: 'sealed-identity',
				executionId: undefined,
			});

		it('should run the hooks and mark the context as pending when the start item has no items', async () => {
			const runExecutionData = buildSeededRunData();

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData(), 'webhook');

			const context = runExecutionData.executionData!.runtimeData!;
			expect(mockExecutionContextService.augmentExecutionContextWithHooks).toHaveBeenCalledTimes(1);
			expect(context.triggerItemHooksPending).toBe(true);
			expect(context.credentials).toBe('sealed-identity');
		});

		it('should run the hooks against the real items once they replace the placeholder', async () => {
			const runExecutionData = buildSeededRunData();
			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData(), 'webhook');

			const items = realItems();
			runExecutionData.executionData!.nodeExecutionStack = [
				{ node: triggerNode, data: { main: [items] }, source: null },
			];
			await establishExecutionContext(mockWorkflow, runExecutionData, undefined, 'webhook');

			const context = runExecutionData.executionData!.runtimeData!;
			expect(mockExecutionContextService.augmentExecutionContextWithHooks).toHaveBeenCalledTimes(2);
			expect(items[0].json.headers.authorization).toBeUndefined();
			expect(context.secureArtifacts).toBe('encrypted-artifacts');
			expect(context.credentials).toBe('sealed-identity');
			expect(context.triggerItemHooksPending).toBeUndefined();
		});

		it('should not run the hooks again after the pending items were processed', async () => {
			const runExecutionData = buildSeededRunData();
			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData(), 'webhook');
			runExecutionData.executionData!.nodeExecutionStack = [
				{ node: triggerNode, data: { main: [realItems()] }, source: null },
			];
			await establishExecutionContext(mockWorkflow, runExecutionData, undefined, 'webhook');

			await establishExecutionContext(mockWorkflow, runExecutionData, undefined, 'webhook');

			expect(mockExecutionContextService.augmentExecutionContextWithHooks).toHaveBeenCalledTimes(2);
		});

		it('should keep the context pending while the start item still has no items', async () => {
			const runExecutionData = buildSeededRunData();
			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData(), 'webhook');
			runExecutionData.executionData!.nodeExecutionStack = [
				{ node: triggerNode, data: { main: [] }, source: null },
			];

			await establishExecutionContext(mockWorkflow, runExecutionData, undefined, 'webhook');

			expect(mockExecutionContextService.augmentExecutionContextWithHooks).toHaveBeenCalledTimes(1);
			expect(runExecutionData.executionData!.runtimeData!.triggerItemHooksPending).toBe(true);
		});

		it('should not run the hooks for an existing context that is not pending', async () => {
			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [{ node: triggerNode, data: { main: [realItems()] }, source: null }],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
					runtimeData: { version: 1, establishedAt: 1, source: 'webhook' },
				},
			});

			await establishExecutionContext(mockWorkflow, runExecutionData, undefined, 'webhook');

			expect(mockExecutionContextService.augmentExecutionContextWithHooks).not.toHaveBeenCalled();
		});

		it('should not mark the context as pending when the start item has items', async () => {
			const runExecutionData = buildSeededRunData();
			runExecutionData.executionData!.nodeExecutionStack[0].data.main = [realItems()];

			await establishExecutionContext(mockWorkflow, runExecutionData, additionalData(), 'webhook');

			expect(runExecutionData.executionData!.runtimeData!.triggerItemHooksPending).toBeUndefined();
		});
	});
});
