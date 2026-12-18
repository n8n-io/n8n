import { DeleteExecutionsDto } from '@n8n/api-types';
import type { AuthenticatedRequest, ExecutionSummaries, User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { BadRequestError, NotFoundError, NotImplementedError } from '@n8n/errors';
import type { EngineV2ExecutionReader } from '@/executions/engine-v2-execution-reader.service';
import type { ExecutionCursor } from '@/executions/execution-cursor';
import type { ExecutionListService } from '@/executions/execution-list.service';
import type { ExecutionService } from '@/executions/execution.service';
import type { ExecutionRequest } from '@/executions/execution.types';
import type { IExecutionFlattedResponse } from '@/interfaces';
import { ExecutionsController } from '@/executions/executions.controller';
import type { WorkflowSharingService } from '@n8n/backend-services';

const V2_EXECUTION_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa';

describe('ExecutionsController', () => {
	const executionService = mock<ExecutionService>();
	const executionListService = mock<ExecutionListService>();
	const workflowSharingService = mock<WorkflowSharingService>();
	const engineV2ExecutionReader = mock<EngineV2ExecutionReader>();

	const executionsController = new ExecutionsController(
		executionService,
		mock(),
		workflowSharingService,
		mock(),
		executionListService,
		engineV2ExecutionReader,
	);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('getOne', () => {
		it('should 400 when the id is neither a positive integer nor a uuid', async () => {
			const req = mock<ExecutionRequest.GetOne>({ params: { id: 'test' } });

			await expect(executionsController.getOne(req)).rejects.toThrow(BadRequestError);
		});

		it('should pass an engine v2 id through to the service', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['wf-1']);
			const req = mock<ExecutionRequest.GetOne>({ params: { id: V2_EXECUTION_ID } });

			await executionsController.getOne(req);

			expect(executionService.findOne).toHaveBeenCalledWith(req, ['wf-1']);
		});

		it('names who started the execution, as the lists do, so the header needs no list entry', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['wf-1']);
			const execution = mock<IExecutionFlattedResponse>({ id: '1', startedById: 'person-1' });
			executionService.findOne.mockResolvedValue(execution);
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '1' } });

			await expect(executionsController.getOne(req)).resolves.toBe(execution);

			expect(executionListService.addRunBy).toHaveBeenCalledWith(req.user, [execution]);
		});

		it('names no one when the execution is not found', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['wf-1']);
			executionService.findOne.mockResolvedValue(undefined);
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '1' } });

			await expect(executionsController.getOne(req)).resolves.toBeUndefined();

			expect(executionListService.addRunBy).not.toHaveBeenCalled();
		});
	});

	describe('getProgress', () => {
		it('should return the progress of an engine v2 execution that the user can read', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['wf-1']);
			const progress = {
				id: V2_EXECUTION_ID,
				workflowId: 'wf-1',
				status: 'running' as const,
				runsByNodeId: {},
			};
			engineV2ExecutionReader.findProgress.mockResolvedValue(progress);
			const req = mock<ExecutionRequest.GetOne>({ params: { id: V2_EXECUTION_ID } });

			await expect(executionsController.getProgress(req)).resolves.toBe(progress);

			expect(workflowSharingService.getSharedWorkflowIds).toHaveBeenCalledWith(req.user, {
				scopes: ['execution:read'],
			});
			expect(engineV2ExecutionReader.findProgress).toHaveBeenCalledWith(V2_EXECUTION_ID, ['wf-1']);
		});

		/** The answer is the same 404 for each reason, so none reveals another. */
		async function expectNotFound(req: ExecutionRequest.GetOne) {
			const error: unknown = await executionsController.getProgress(req).catch((e: unknown) => e);
			expect(error).toBeInstanceOf(NotFoundError);
			expect(error).toHaveProperty('message', 'Execution not found');
		}

		it('should 404 when the reader reports no execution', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['wf-1']);
			engineV2ExecutionReader.findProgress.mockResolvedValue(undefined);

			await expectNotFound(mock<ExecutionRequest.GetOne>({ params: { id: V2_EXECUTION_ID } }));
		});

		it('should 404 without a read when the user can read the executions of no workflow', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue([]);

			await expectNotFound(mock<ExecutionRequest.GetOne>({ params: { id: V2_EXECUTION_ID } }));
			expect(engineV2ExecutionReader.findProgress).not.toHaveBeenCalled();
		});

		it('should 501 for an engine v1 id, without a read', async () => {
			const req = mock<ExecutionRequest.GetOne>({ params: { id: '123' } });

			await expect(executionsController.getProgress(req)).rejects.toThrow(NotImplementedError);
			expect(workflowSharingService.getSharedWorkflowIds).not.toHaveBeenCalled();
			expect(engineV2ExecutionReader.findProgress).not.toHaveBeenCalled();
		});

		it('should 400 when the id is neither a positive integer nor a uuid', async () => {
			const req = mock<ExecutionRequest.GetOne>({ params: { id: 'test' } });

			await expect(executionsController.getProgress(req)).rejects.toThrow(BadRequestError);
			expect(engineV2ExecutionReader.findProgress).not.toHaveBeenCalled();
		});
	});

	describe('update', () => {
		it('should 400 when the id is neither a positive integer nor a uuid', async () => {
			const req = mock<ExecutionRequest.Update>({ params: { id: 'test' } });

			await expect(executionsController.update(req)).rejects.toThrow(BadRequestError);
		});

		it('should 501 for an engine v2 id, which has no annotation store', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['wf-1']);
			const req = mock<ExecutionRequest.Update>({ params: { id: V2_EXECUTION_ID } });

			await expect(executionsController.update(req)).rejects.toThrow(NotImplementedError);
			expect(executionService.annotate).not.toHaveBeenCalled();
		});

		it('should 404 for an engine v2 id when no workflows are accessible', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue([]);
			const req = mock<ExecutionRequest.Update>({ params: { id: V2_EXECUTION_ID } });

			await expect(executionsController.update(req)).rejects.toThrow(NotFoundError);
			expect(executionService.annotate).not.toHaveBeenCalled();
		});

		it('names who started the execution it returns, so the header keeps the name', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['wf-1']);
			const execution = mock<IExecutionFlattedResponse>({ id: '1', startedById: 'person-1' });
			executionService.findOne.mockResolvedValue(execution);
			// A plain object: a deep mock would give `body.tags` a value, and validation rejects it.
			const req = {
				params: { id: '1' },
				body: { vote: 'up' },
				user: mock<User>(),
			} as unknown as ExecutionRequest.Update;

			await expect(executionsController.update(req)).resolves.toBe(execution);

			expect(executionListService.addRunBy).toHaveBeenCalledWith(req.user, [execution]);
		});
	});

	describe('delete', () => {
		it('should 404 when no workflows are accessible', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue([]);

			await expect(
				executionsController.delete(mock(), mock(), DeleteExecutionsDto.parse({ ids: ['1'] })),
			).rejects.toThrow(NotFoundError);

			expect(executionService.delete).not.toHaveBeenCalled();
		});

		it('should pass the user, payload and accessible workflow ids to the service', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['wf-1']);
			const user = mock<User>({ id: 'user-1' });
			const payload = DeleteExecutionsDto.parse({ deleteBefore: '2026-01-01T00:00:00.000Z' });

			await executionsController.delete(mock<AuthenticatedRequest>({ user }), mock(), payload);

			expect(executionService.delete).toHaveBeenCalledWith(user, payload, ['wf-1']);
		});
	});

	describe('getMany', () => {
		it.each([undefined, [], ['success']] as const)(
			'passes filters and cursor to the editor list for %s',
			async (status) => {
				const rangeQuery: ExecutionSummaries.RangeQuery = {
					kind: 'range',
					range: { limit: 20 },
					status: status ? [...status] : undefined,
				};
				const user = mock<User>({ id: 'member' });
				const sharingOptions = {
					scopes: ['workflow:read' as const],
					workflowRoles: ['workflow:editor'],
					projectRoles: ['project:viewer'],
				};
				executionListService.buildSharingOptions.mockResolvedValue(sharingOptions);
				executionListService.listExecutionsForUI.mockResolvedValue({
					results: [],
					count: 0,
					estimated: false,
					nextCursor: null,
				});
				// The middleware decodes the cursor, so the controller forwards the
				// decoded object rather than the query param.
				const cursor: ExecutionCursor = {
					version: 1,
					v1: { id: '10', timestamp: '2026-09-07T12:00:00.000Z' },
				};
				const req = mock<ExecutionRequest.GetMany>({ rangeQuery, user, cursor });

				await expect(executionsController.getMany(req)).resolves.toMatchObject({
					results: [],
					nextCursor: null,
				});
				expect(executionListService.listExecutionsForUI).toHaveBeenCalledWith(
					expect.objectContaining({ user, sharingOptions, status: rangeQuery.status }),
					cursor,
				);
				expect(executionListService.addScopes).toHaveBeenCalledWith(user, []);
			},
		);
	});

	describe('stop', () => {
		const executionId = '999';
		const req = mock<ExecutionRequest.Stop>({ params: { id: executionId } });

		it('should throw expected NotFoundError when all workflows are inaccessible for user', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue([]);

			const promise = executionsController.stop(req);

			await expect(promise).rejects.toThrow(NotFoundError);
			expect(executionService.stop).not.toHaveBeenCalled();
		});

		it('should call execution service with expected data when user has accessible workflows', async () => {
			const mockAccessibleWorkflowIds = ['1234', '999'];
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(mockAccessibleWorkflowIds);

			await executionsController.stop(req);
			expect(executionService.stop).toHaveBeenCalledWith(req.params.id, mockAccessibleWorkflowIds);
		});
	});

	describe('retry', () => {
		const req = mock<ExecutionRequest.Retry>({ params: { id: '999' }, query: {}, body: {} });

		it('should retry the workflows the user can execute', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['1234']);

			await executionsController.retry(req);

			expect(workflowSharingService.getSharedWorkflowIds).toHaveBeenCalledWith(req.user, {
				scopes: ['workflow:execute'],
			});
			expect(executionService.retry).toHaveBeenCalledWith(
				expect.objectContaining({ executionId: '999', sharedWorkflowIds: ['1234'] }),
			);
		});

		it('should throw NotFoundError when no workflow grants workflow:execute', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue([]);

			await expect(executionsController.retry(req)).rejects.toThrow(NotFoundError);
			expect(executionService.retry).not.toHaveBeenCalled();
		});
	});

	describe('getVersions', () => {
		const workflowId = 'workflow-123';
		const req = mock<ExecutionRequest.GetVersions>({ params: { workflowId } });

		it('should return empty array when workflow is not accessible', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(['other-workflow']);

			const result = await executionsController.getVersions(req);

			expect(result).toEqual([]);
			expect(executionService.getExecutedVersions).not.toHaveBeenCalled();
		});

		it('should return empty array when user has no accessible workflows', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue([]);

			const result = await executionsController.getVersions(req);

			expect(result).toEqual([]);
			expect(executionService.getExecutedVersions).not.toHaveBeenCalled();
		});

		it('should delegate to execution service when workflow is accessible', async () => {
			const versions = [
				{ versionId: 'v1', name: 'Version 1', createdAt: new Date() },
				{ versionId: 'v2', name: null, createdAt: new Date() },
			];
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue([workflowId]);
			executionService.getExecutedVersions.mockResolvedValue(versions);

			const result = await executionsController.getVersions(req);

			expect(result).toEqual(versions);
			expect(executionService.getExecutedVersions).toHaveBeenCalledWith(workflowId);
		});
	});

	describe('stopMany', () => {
		const req = mock<ExecutionRequest.StopMany>({ body: { filter: { status: ['waiting'] } } });

		it('should not call mock if no workflows are accessible', async () => {
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue([]);

			await executionsController.stopMany(req);

			expect(executionService.stopMany).not.toHaveBeenCalled();
		});

		it('should call execution service with expected data when user has accessible workflows', async () => {
			const mockAccessibleWorkflowIds = ['1234', '999'];
			workflowSharingService.getSharedWorkflowIds.mockResolvedValue(mockAccessibleWorkflowIds);

			await executionsController.stopMany(req);

			expect(executionService.stopMany).toHaveBeenCalledWith(
				req.body.filter,
				mockAccessibleWorkflowIds,
			);
		});
	});
});
