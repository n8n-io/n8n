import { NodesConfig } from '@n8n/config';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { WorkflowRepository } from '@n8n/db';
import type { Project, User } from '@n8n/db';
import { InstanceSettings } from 'n8n-core';
import type { INodeType, INodeTypeDescription, IRunExecutionData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import {
	CredentialsFinderService,
	EventService,
	ExecutionRedactionServiceProxy,
} from '@n8n/backend-services';
import { BadRequestError, ForbiddenError, UserError } from '@n8n/errors';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { NodeTypes } from '@/node-types';
import { OwnershipService } from '@/services/ownership.service';
import { DeprecatedNodesError } from '@/errors/response-errors/deprecated-nodes.error';
import { WorkflowRunner } from '@/workflow-runner';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import { ExecuteNodeService } from '../execute-node.service';
import type { ExecuteNodeRequest } from '../execute-node.service';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

const testNodeDescription: INodeTypeDescription = {
	displayName: 'Test',
	name: 'test',
	group: [],
	version: 1,
	description: '',
	defaults: { name: 'Test' },
	inputs: [],
	outputs: [],
	properties: [],
};

// Assign onto an empty mock instead of passing overrides to mock(): the latter
// deep-wraps nested objects in proxies. `description` must be a real object.
const mockNodeType = (overrides: object = {}) =>
	Object.assign(mock<INodeType>(), { description: testNodeDescription }, overrides);

const baseRequest = (overrides: Partial<ExecuteNodeRequest> = {}): ExecuteNodeRequest => ({
	type: 'n8n-nodes-base.set',
	version: 3,
	config: { parameters: {} },
	projectId: 'project-1',
	...overrides,
});

const successExecution = (runDataForNode: unknown) => ({
	workflowId: 'temp-wf',
	data: { resultData: { runData: { Node: runDataForNode } } } as unknown as IRunExecutionData,
});

describe('ExecuteNodeService', () => {
	const nodeTypes = mockInstance(NodeTypes);
	const credentialsFinderService = mockInstance(CredentialsFinderService);
	const logger = mockInstance(Logger);
	const workflowRepository = mockInstance(WorkflowRepository);
	const workflowRunner = mockInstance(WorkflowRunner);
	const activeExecutions = mockInstance(ActiveExecutions);
	const executionPersistence = mockInstance(ExecutionPersistence);
	const instanceSettings = mockInstance(InstanceSettings);
	const executionRedactionServiceProxy = mockInstance(ExecutionRedactionServiceProxy);
	const credentialsPermissionChecker = mockInstance(CredentialsPermissionChecker);
	const eventService = mockInstance(EventService);
	const ownershipService = mockInstance(OwnershipService);
	const deprecatedNodesValidationService = new DeprecatedNodesValidationService(
		logger,
		mock<NodesConfig>({ blockDeprecated: true }),
		nodeTypes,
		new NodeSoftExcludeService(mock(), new NodesConfig()),
	);

	const service = new ExecuteNodeService(
		nodeTypes,
		credentialsFinderService,
		logger,
		workflowRepository,
		workflowRunner,
		activeExecutions,
		executionPersistence,
		instanceSettings,
		deprecatedNodesValidationService,
		eventService,
		ownershipService,
	);

	const user = mock<User>({ id: 'user-1' });

	beforeEach(() => {
		vi.clearAllMocks();

		Object.defineProperty(instanceSettings, 'isMultiMain', { value: false, configurable: true });
		nodeTypes.getByNameAndVersion.mockReturnValue(mockNodeType());
		workflowRepository.createWorkflowWithOwner.mockImplementation(async (workflow) => {
			workflow.id = 'temp-wf-1';
			return await Promise.resolve(workflow);
		});
		workflowRunner.run.mockResolvedValue('exec-1');
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project One', type: 'team' }),
		);
		activeExecutions.has.mockReturnValue(true);
		activeExecutions.getPostExecutePromise.mockResolvedValue(undefined);
		executionPersistence.findSingleExecution.mockResolvedValue(
			successExecution([{ data: { main: [[{ json: { done: true } }]] } }]) as never,
		);
	});

	describe('pre-flight validation', () => {
		it('rejects a deprecated node type before creating any workflow row', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: { ...testNodeDescription, deprecated: true } }),
			);

			await expect(
				service.run(user, baseRequest({ type: 'n8n-nodes-base.function', version: 1 })),
			).rejects.toThrow(DeprecatedNodesError);
			expect(workflowRepository.createWorkflowWithOwner).not.toHaveBeenCalled();
		});

		it('rejects an unknown node type before creating any workflow row', async () => {
			nodeTypes.getByNameAndVersion.mockImplementation(() => {
				throw new Error('unknown');
			});

			await expect(service.run(user, baseRequest())).rejects.toThrow(BadRequestError);
			expect(workflowRepository.createWorkflowWithOwner).not.toHaveBeenCalled();
		});

		it('rejects a trigger/webhook-only node before creating any workflow row', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(mockNodeType({ execute: undefined }));

			await expect(service.run(user, baseRequest())).rejects.toThrow(BadRequestError);
			expect(workflowRepository.createWorkflowWithOwner).not.toHaveBeenCalled();
		});

		it('accepts a declarative node without execute (requestDefaults present)', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					execute: undefined,
					description: { ...testNodeDescription, requestDefaults: { baseURL: 'https://x' } },
				}),
			);

			const result = await service.run(user, baseRequest());

			expect(result.status).toBe('success');
		});

		it('rejects a credential reference without id', async () => {
			await expect(
				service.run(
					user,
					baseRequest({
						config: { parameters: {}, credentials: { slackApi: { id: null, name: 'Slack' } } },
					}),
				),
			).rejects.toThrow(BadRequestError);
			expect(workflowRepository.createWorkflowWithOwner).not.toHaveBeenCalled();
		});

		it('rejects a credential the user cannot read', async () => {
			credentialsFinderService.findCredentialForUser.mockResolvedValue(null);

			await expect(
				service.run(
					user,
					baseRequest({
						config: { parameters: {}, credentials: { slackApi: { id: 'cred-1', name: 'Slack' } } },
					}),
				),
			).rejects.toThrow(ForbiddenError);
			expect(workflowRepository.createWorkflowWithOwner).not.toHaveBeenCalled();
		});

		it('forces id null on managed credentials and skips the access check for them', async () => {
			await service.run(
				user,
				baseRequest({
					config: {
						parameters: {},
						credentials: {
							aiGateway: { id: 'stale-id', name: 'Managed', __aiGatewayManaged: true },
						},
					},
				}),
			);

			expect(credentialsFinderService.findCredentialForUser).not.toHaveBeenCalled();
			const runData = workflowRunner.run.mock.calls[0][0];
			expect(runData.workflowData.nodes[0].credentials).toEqual({
				aiGateway: { id: null, name: 'Managed', __aiGatewayManaged: true },
			});
		});
	});

	describe('engine execution', () => {
		it('creates an archived single-node workflow owned by the requested project', async () => {
			await service.run(user, baseRequest({ timeoutMs: 10_000 }));

			const savedWorkflow = workflowRepository.createWorkflowWithOwner.mock.calls[0][0];
			expect(savedWorkflow.isArchived).toBe(true);
			expect(savedWorkflow.active).toBe(false);
			expect(savedWorkflow.nodes).toHaveLength(1);
			expect(savedWorkflow.connections).toEqual({});
			expect(savedWorkflow.settings).toEqual(
				expect.objectContaining({
					saveManualExecutions: true,
					saveDataSuccessExecution: 'all',
					saveDataErrorExecution: 'all',
					executionTimeout: 10,
				}),
			);
			expect(workflowRepository.createWorkflowWithOwner).toHaveBeenCalledWith(
				savedWorkflow,
				'project-1',
			);
		});

		it('clamps the timeout to the maximum', async () => {
			await service.run(user, baseRequest({ timeoutMs: 900_000 }));

			const savedWorkflow = workflowRepository.createWorkflowWithOwner.mock.calls[0][0];
			expect(savedWorkflow.settings?.executionTimeout).toBe(600);
		});

		it('runs through WorkflowRunner in manual mode with a seeded execution stack', async () => {
			const input = [{ json: { text: 'hi' } }];
			await service.run(user, baseRequest({ input }));

			const runData = workflowRunner.run.mock.calls[0][0];
			expect(runData.executionMode).toBe('manual');
			expect(runData.userId).toBe('user-1');
			expect(runData.workflowData.id).toBe('temp-wf-1');
			expect(runData.executionData?.manualData).toEqual({ userId: 'user-1' });
			const stack = runData.executionData?.executionData?.nodeExecutionStack;
			expect(stack).toHaveLength(1);
			expect(stack?.[0]).toEqual(
				expect.objectContaining({
					node: expect.objectContaining({ name: 'Node', type: 'n8n-nodes-base.set' }),
					data: { main: [input] },
					source: null,
				}),
			);
		});

		it('records the run in the audit log under the user', async () => {
			await service.run(user, baseRequest());

			expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('temp-wf-1');
			expect(eventService.emit).toHaveBeenCalledWith('workflow-executed', {
				user: expect.objectContaining({ id: 'user-1' }),
				workflowId: 'temp-wf-1',
				workflowName: 'Execute node n8n-nodes-base.set',
				executionId: 'exec-1',
				projectId: 'project-1',
				projectName: 'Project One',
				source: 'assistant',
			});
		});

		it('defaults to a single empty input item', async () => {
			await service.run(user, baseRequest());

			const runData = workflowRunner.run.mock.calls[0][0];
			expect(runData.executionData?.executionData?.nodeExecutionStack[0].data).toEqual({
				main: [[{ json: {} }]],
			});
		});

		it('maps the persisted output of the last node run, reducing binary to metadata', async () => {
			executionPersistence.findSingleExecution.mockResolvedValue(
				successExecution([
					{ data: { main: [[{ json: { attempt: 1 } }]] } },
					{
						data: {
							main: [
								[
									{
										json: { attempt: 2 },
										binary: {
											file: {
												data: 'x'.repeat(1000),
												fileName: 'a.pdf',
												mimeType: 'application/pdf',
												fileSize: '1 kB',
											},
										},
									},
								],
							],
						},
					},
				]) as never,
			);

			const result = await service.run(user, baseRequest());

			expect(result).toEqual({
				status: 'success',
				output: [
					[
						{
							json: { attempt: 2 },
							binary: {
								file: { fileName: 'a.pdf', mimeType: 'application/pdf', fileSize: '1 kB' },
							},
						},
					],
				],
			});
		});

		it('gives each input item its binary data', async () => {
			const binary = {
				data: { id: 'filesystem-v2:a', data: 'filesystem-v2', mimeType: 'image/png' },
			};
			const input = [{ json: { n: 1 } }, { json: { n: 2 }, binary }];

			await service.run(user, baseRequest({ input }));

			const runData = workflowRunner.run.mock.calls[0][0];
			expect(runData.executionData?.executionData?.nodeExecutionStack[0].data).toEqual({
				main: [input],
			});
		});

		it('grants the run read access to the given binaries only', async () => {
			await service.run(user, baseRequest({ binaryDataAccess: ['filesystem-v2:a'] }));
			await service.run(user, baseRequest());

			const [granted, notGranted] = workflowRunner.run.mock.calls.map(([data]) => data);
			// The engine and a queue worker read the grant from the execution data.
			expect(granted.executionData?.binaryDataAccess).toEqual(['filesystem-v2:a']);
			expect(notGranted.executionData?.binaryDataAccess).toBeUndefined();
		});

		it('stores the output files before it deletes the temporary execution', async () => {
			const item = {
				json: {},
				binary: { data: { id: 'filesystem-v2:b', data: 'filesystem-v2', mimeType: 'image/png' } },
			};
			executionPersistence.findSingleExecution.mockResolvedValue(
				successExecution([{ data: { main: [[item]] } }]) as never,
			);
			const files = [{ fileId: 'f-1', fileName: 'b.png', mimeType: 'image/png', sizeBytes: 3 }];
			const storeOutputFiles = vi.fn(async () => ({ files }));

			const result = await service.run(user, baseRequest({ storeOutputFiles }));

			// Only binaries of the temporary workflow are kept.
			expect(storeOutputFiles).toHaveBeenCalledWith([item], { workflowId: 'temp-wf' });
			expect(result).toMatchObject({ status: 'success', files });
			expect(storeOutputFiles.mock.invocationCallOrder[0]).toBeLessThan(
				executionPersistence.hardDeleteByWorkflowId.mock.invocationCallOrder[0],
			);
		});

		it('passes the request grant to the store, not the grant saved on the execution', async () => {
			const execution = successExecution([{ data: { main: [[{ json: {} }]] } }]);
			execution.data.binaryDataAccess = ['filesystem-v2:a', 'filesystem-v2:saved'];
			executionPersistence.findSingleExecution.mockResolvedValue(execution as never);
			const storeOutputFiles = vi.fn(async () => ({}));

			await service.run(
				user,
				baseRequest({ binaryDataAccess: ['filesystem-v2:a'], storeOutputFiles }),
			);

			expect(storeOutputFiles).toHaveBeenCalledWith(expect.anything(), {
				workflowId: 'temp-wf',
				grantedBinaryIds: ['filesystem-v2:a'],
			});
		});

		it('names the stored file of each output binary on its item', async () => {
			const stored = { id: 'filesystem-v2:b', data: 'filesystem-v2', mimeType: 'image/png' };
			const notStored = { id: 'filesystem-v2:c', data: 'filesystem-v2', mimeType: 'image/png' };
			executionPersistence.findSingleExecution.mockResolvedValue(
				successExecution([
					{ data: { main: [[{ json: {}, binary: { data: stored, thumb: notStored } }]] } },
				]) as never,
			);
			const storeOutputFiles = vi.fn(async () => ({
				fileIdOf: (binary: { id?: string }) => (binary.id === stored.id ? 'f-1' : undefined),
			}));

			const result = await service.run(user, baseRequest({ storeOutputFiles }));

			expect(result).toEqual({
				status: 'success',
				output: [
					[
						{
							json: {},
							binary: {
								data: { mimeType: 'image/png', fileId: 'f-1' },
								thumb: { mimeType: 'image/png' },
							},
						},
					],
				],
			});
		});

		it('keeps the metadata of a binary whose key is __proto__', async () => {
			// JSON.parse defines `__proto__` as an own key, as a node output can.
			const item = JSON.parse(
				'{"json":{},"binary":{"__proto__":{"id":"filesystem-v2:p","data":"filesystem-v2","mimeType":"image/png"}}}',
			);
			executionPersistence.findSingleExecution.mockResolvedValue(
				successExecution([{ data: { main: [[item]] } }]) as never,
			);
			const storeOutputFiles = vi.fn(async () => ({ fileIdOf: () => 'f-1' }));

			const result = await service.run(user, baseRequest({ storeOutputFiles }));

			expect(result.status).toBe('success');
			const { output } = result as Extract<typeof result, { status: 'success' }>;
			const binary = output[0][0].binary ?? {};
			expect(Object.getOwnPropertyDescriptor(binary, '__proto__')?.value).toEqual({
				mimeType: 'image/png',
				fileId: 'f-1',
			});
		});

		it('succeeds without files when storing them fails, because the node already ran', async () => {
			executionPersistence.findSingleExecution.mockResolvedValue(
				successExecution([{ data: { main: [[{ json: { sent: true } }]] } }]) as never,
			);
			const storeOutputFiles = vi.fn(async () => {
				throw new Error('database down');
			});

			const result = await service.run(user, baseRequest({ storeOutputFiles }));

			expect(result).toEqual({ status: 'success', output: [[{ json: { sent: true } }]] });
			expect(executionPersistence.hardDeleteByWorkflowId).toHaveBeenCalled();
		});

		it('stores no output files of a redacted run', async () => {
			executionRedactionServiceProxy.processExecution.mockImplementationOnce(async (execution) => {
				execution.data.redactionInfo = {
					isRedacted: true,
					reason: 'workflow_redaction_policy',
					canReveal: false,
				};
				return execution;
			});
			const storeOutputFiles = vi.fn();

			const result = await service.run(user, baseRequest({ storeOutputFiles }));

			expect(result).toMatchObject({ status: 'redacted' });
			expect(storeOutputFiles).not.toHaveBeenCalled();
		});

		it('stores no output files of a failed run', async () => {
			executionPersistence.findSingleExecution.mockResolvedValue({
				data: { resultData: { runData: {}, error: { message: 'boom' } } },
			} as never);
			const storeOutputFiles = vi.fn();

			await service.run(user, baseRequest({ storeOutputFiles }));

			expect(storeOutputFiles).not.toHaveBeenCalled();
		});

		it('maps an execution error to an error result', async () => {
			executionPersistence.findSingleExecution.mockResolvedValue({
				data: {
					resultData: {
						runData: {},
						error: { message: 'boom', description: 'details', name: 'NodeOperationError' },
					},
				},
			} as never);

			const result = await service.run(user, baseRequest());

			expect(result).toEqual({
				status: 'error',
				error: { message: 'boom', description: 'details', nodeErrorType: 'NodeOperationError' },
			});
		});

		it('maps an error recorded on the node run itself to an error result', async () => {
			executionPersistence.findSingleExecution.mockResolvedValue(
				successExecution([
					{ error: { message: 'node failed', name: 'NodeApiError' }, data: undefined },
				]) as never,
			);

			const result = await service.run(user, baseRequest());

			expect(result).toEqual({
				status: 'error',
				error: { message: 'node failed', nodeErrorType: 'NodeApiError' },
			});
		});

		it('refuses a credential the user cannot use, with the reason, before running', async () => {
			credentialsPermissionChecker.check.mockRejectedValueOnce(
				new UserError('Node "Node" uses the credential "Bot", which you cannot use', {
					description: 'Ask its owner to share this credential with you.',
				}),
			);

			const result = await service.run(user, baseRequest());

			expect(credentialsPermissionChecker.check).toHaveBeenCalledWith(
				'temp-wf-1',
				[expect.objectContaining({ name: 'Node' })],
				'user-1',
			);
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(result).toEqual({
				status: 'error',
				error: {
					message: 'Node "Node" uses the credential "Bot", which you cannot use',
					description: 'Ask its owner to share this credential with you.',
					refused: true,
				},
			});
			expect(workflowRepository.delete).toHaveBeenCalledWith('temp-wf-1');
		});

		it('refuses a credential the user can use only through an instance-wide grant, before running', async () => {
			credentialsPermissionChecker.checkForUser.mockRejectedValueOnce(
				new UserError('Node "Node" uses the credential "Bot", which you cannot use'),
			);

			const result = await service.run(user, baseRequest());

			expect(credentialsPermissionChecker.checkForUser).toHaveBeenCalledWith(
				'user-1',
				[expect.objectContaining({ name: 'Node' })],
				{ ignoreGlobalUseScope: true },
			);
			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(result).toMatchObject({ status: 'error', error: { refused: true } });
		});

		it('does not run when the own-access check fails for another reason', async () => {
			credentialsPermissionChecker.checkForUser.mockRejectedValueOnce(new Error('connection lost'));

			const result = await service.run(user, baseRequest());

			expect(workflowRunner.run).not.toHaveBeenCalled();
			expect(result).toMatchObject({ status: 'error' });
		});

		it('lets the runner decide when the credential check fails for another reason', async () => {
			credentialsPermissionChecker.check.mockRejectedValueOnce(new Error('connection lost'));

			await service.run(user, baseRequest());

			expect(workflowRunner.run).toHaveBeenCalled();
		});

		it('reads the result back redacted for the user', async () => {
			await service.run(user, baseRequest());

			expect(executionRedactionServiceProxy.processExecution).toHaveBeenCalledWith(
				expect.anything(),
				{ user },
			);
		});

		it('reports a redacted run without its output', async () => {
			executionRedactionServiceProxy.processExecution.mockImplementationOnce(async (execution) => {
				execution.data.redactionInfo = {
					isRedacted: true,
					reason: 'workflow_redaction_policy',
					canReveal: false,
				};
				return execution;
			});

			const result = await service.run(user, baseRequest());

			expect(result).toEqual({
				status: 'redacted',
				failed: false,
				reason: 'workflow_redaction_policy',
			});
		});

		it('reports a failed redacted run with only the error type', async () => {
			executionPersistence.findSingleExecution.mockResolvedValue({
				status: 'error',
				...successExecution([{ data: undefined }]),
			} as never);
			executionRedactionServiceProxy.processExecution.mockImplementationOnce(async (execution) => {
				const [run] = execution.data.resultData.runData.Node;
				run.redactedError = { type: 'NodeApiError', httpCode: '404' };
				execution.data.redactionInfo = {
					isRedacted: true,
					reason: 'workflow_redaction_policy',
					canReveal: false,
				};
				return execution;
			});

			const result = await service.run(user, baseRequest());

			expect(result).toEqual({
				status: 'redacted',
				failed: true,
				reason: 'workflow_redaction_policy',
				error: { type: 'NodeApiError', httpCode: '404' },
			});
		});

		it('returns an error result when the execution entered a wait state', async () => {
			executionPersistence.findSingleExecution.mockResolvedValue({
				status: 'waiting',
				...successExecution([{ data: { main: [[{ json: {} }]] } }]),
			} as never);

			const result = await service.run(user, baseRequest());

			expect(result).toEqual({
				status: 'error',
				error: { message: expect.stringContaining('wait state') },
			});
			expect(workflowRepository.delete).toHaveBeenCalledWith('temp-wf-1');
		});

		it('returns an error result when the node produced no output', async () => {
			executionPersistence.findSingleExecution.mockResolvedValue(
				successExecution(undefined) as never,
			);

			const result = await service.run(user, baseRequest());

			expect(result).toEqual({
				status: 'error',
				error: { message: expect.stringContaining('produced no output') },
			});
		});

		it('deletes the temporary workflow after a successful run', async () => {
			await service.run(user, baseRequest());

			expect(workflowRepository.delete).toHaveBeenCalledWith('temp-wf-1');
		});

		it('hard-deletes the executions before the workflow row, so their stored data goes too', async () => {
			await service.run(user, baseRequest());

			expect(executionPersistence.hardDeleteByWorkflowId).toHaveBeenCalledWith('temp-wf-1');
			expect(executionPersistence.hardDeleteByWorkflowId.mock.invocationCallOrder[0]).toBeLessThan(
				workflowRepository.delete.mock.invocationCallOrder[0],
			);
		});

		it('still deletes the workflow row when hard-deleting the executions fails', async () => {
			executionPersistence.hardDeleteByWorkflowId.mockRejectedValue(new Error('blob store down'));

			const result = await service.run(user, baseRequest());

			expect(result.status).toBe('success');
			expect(workflowRepository.delete).toHaveBeenCalledWith('temp-wf-1');
		});

		it('deletes the temporary workflow when the launch fails and returns an error result', async () => {
			workflowRunner.run.mockRejectedValue(new Error('launch failed'));

			const result = await service.run(user, baseRequest());

			expect(result).toEqual({ status: 'error', error: { message: 'launch failed' } });
			expect(workflowRepository.delete).toHaveBeenCalledWith('temp-wf-1');
		});

		it('keeps the description of an n8n error that stops the launch', async () => {
			workflowRunner.run.mockRejectedValueOnce(
				new UserError('Workflow cannot run', { description: 'Enable the node first.' }),
			);

			const result = await service.run(user, baseRequest());

			expect(result).toEqual({
				status: 'error',
				error: { message: 'Workflow cannot run', description: 'Enable the node first.' },
			});
		});

		it('cancels the execution and reports a timeout when it never settles', async () => {
			vi.useFakeTimers();
			try {
				activeExecutions.getPostExecutePromise.mockReturnValue(new Promise(() => {}));

				const promise = service.run(user, baseRequest({ timeoutMs: 5_000 }));
				await vi.advanceTimersByTimeAsync(7_000);
				const result = await promise;

				expect(result).toEqual({
					status: 'error',
					error: { message: 'Execution timed out after 5000ms and was cancelled' },
				});
				expect(activeExecutions.stopExecution).toHaveBeenCalledWith('exec-1', expect.any(Error));
				expect(workflowRepository.delete).toHaveBeenCalledWith('temp-wf-1');
			} finally {
				vi.useRealTimers();
			}
		});

		it('polls the execution row instead of the post-execute promise on multi-main', async () => {
			Object.defineProperty(instanceSettings, 'isMultiMain', { value: true, configurable: true });
			vi.useFakeTimers();
			try {
				executionPersistence.findSingleExecution
					.mockResolvedValueOnce({ status: 'running' } as never)
					.mockResolvedValueOnce({ status: 'success' } as never);

				const promise = service.run(user, baseRequest());
				await vi.advanceTimersByTimeAsync(1_500);
				const result = await promise;

				expect(activeExecutions.getPostExecutePromise).not.toHaveBeenCalled();
				expect(executionPersistence.findSingleExecution).toHaveBeenCalledTimes(3);
				expect(result).toEqual({ status: 'success', output: [[{ json: { done: true } }]] });
			} finally {
				vi.useRealTimers();
			}
		});
	});
});
