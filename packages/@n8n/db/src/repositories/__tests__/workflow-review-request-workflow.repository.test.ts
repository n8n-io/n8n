import { Container } from '@n8n/di';
import type { EntityManager, SelectQueryBuilder } from '@n8n/typeorm';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { WorkflowEntity } from '../../entities/workflow-entity';
import { WorkflowReviewRequestWorkflow } from '../../entities/workflow-review-request-workflow.ee';
import { WorkflowReviewRequest } from '../../entities/workflow-review-request.ee';
import { TypeOrmTransaction } from '../../services/typeorm-transaction';
import { mockEntityManager } from '../../utils/test-utils/mock-entity-manager';
import { WorkflowReviewRequestWorkflowRepository } from '../workflow-review-request-workflow.repository';

describe('WorkflowReviewRequestWorkflowRepository', () => {
	const entityManager = mockEntityManager(WorkflowReviewRequestWorkflow);
	const repo = Container.get(WorkflowReviewRequestWorkflowRepository);

	beforeEach(() => {
		vi.resetAllMocks();
	});

	describe('createWorkflowRow', () => {
		it('persists a child row with the pinned workflow version', async () => {
			(entityManager.create as Mock).mockImplementation(
				(_target: unknown, entityLike: unknown) => entityLike as WorkflowReviewRequestWorkflow,
			);
			entityManager.save.mockImplementationOnce(async (_target, entity) => entity);

			await repo.createWorkflowRow(
				{
					id: 'child-1',
					workflowReviewRequestId: 'req-1',
					workflowId: 'wf-1',
					workflowVersionId: 'ver-1',
				},
				{},
			);

			const savedEntity = entityManager.save.mock.calls[0]?.[1];
			expect(savedEntity).toMatchObject({
				id: 'child-1',
				workflowReviewRequestId: 'req-1',
				workflowId: 'wf-1',
				workflowVersionId: 'ver-1',
			});
		});

		it('allows a null workflowVersionId for future git-backed reviews', async () => {
			(entityManager.create as Mock).mockImplementation(
				(_target: unknown, entityLike: unknown) => entityLike as WorkflowReviewRequestWorkflow,
			);
			entityManager.save.mockImplementationOnce(async (_target, entity) => entity);

			await repo.createWorkflowRow(
				{
					workflowReviewRequestId: 'req-1',
					workflowId: 'wf-1',
				},
				{},
			);

			const savedEntity = entityManager.save.mock.calls[0]?.[1];
			expect(savedEntity).toMatchObject({
				workflowVersionId: null,
			});
		});
	});

	describe('updateWorkflowVersion', () => {
		it('updates only the row matching the (requestId, workflowId) pair', async () => {
			await repo.updateWorkflowVersion(
				{
					workflowReviewRequestId: 'req-1',
					workflowId: 'wf-1',
					workflowVersionId: 'ver-2',
				},
				{},
			);

			expect(entityManager.update).toHaveBeenCalledWith(
				WorkflowReviewRequestWorkflow,
				{ workflowReviewRequestId: 'req-1', workflowId: 'wf-1' },
				{ workflowVersionId: 'ver-2' },
			);
		});

		it("writes through the context's transaction manager", async () => {
			const transactionManager = mock<EntityManager>();

			await repo.updateWorkflowVersion(
				{ workflowReviewRequestId: 'req-1', workflowId: 'wf-1', workflowVersionId: 'ver-2' },
				{ trx: new TypeOrmTransaction(transactionManager) },
			);

			expect(transactionManager.update).toHaveBeenCalledWith(
				WorkflowReviewRequestWorkflow,
				{ workflowReviewRequestId: 'req-1', workflowId: 'wf-1' },
				{ workflowVersionId: 'ver-2' },
			);
			expect(entityManager.update).not.toHaveBeenCalled();
		});
	});

	describe('captureApprovalBaseline', () => {
		// From the workflow row, which both publication paths maintain — not the
		// publication-service table, which only the outbox path writes.
		it('stores the workflow row published version id on the child row', async () => {
			entityManager.findOne.mockResolvedValueOnce({ activeVersionId: 'ver-published' });

			await repo.captureApprovalBaseline(
				{ workflowReviewRequestId: 'req-1', workflowId: 'wf-1' },
				{},
			);

			expect(entityManager.findOne).toHaveBeenCalledWith(
				WorkflowEntity,
				expect.objectContaining({ where: { id: 'wf-1' } }),
			);
			expect(entityManager.update).toHaveBeenCalledWith(
				WorkflowReviewRequestWorkflow,
				{ workflowReviewRequestId: 'req-1', workflowId: 'wf-1' },
				{ baselineVersionId: 'ver-published' },
			);
		});

		it('stores null when the workflow was never published', async () => {
			entityManager.findOne.mockResolvedValueOnce({ activeVersionId: null });

			await repo.captureApprovalBaseline(
				{ workflowReviewRequestId: 'req-1', workflowId: 'wf-1' },
				{},
			);

			expect(entityManager.update).toHaveBeenCalledWith(
				WorkflowReviewRequestWorkflow,
				{ workflowReviewRequestId: 'req-1', workflowId: 'wf-1' },
				{ baselineVersionId: null },
			);
		});
	});

	describe('findLinkedWorkflowsByRequestIds', () => {
		it("queries linked workflows with the 'wrw' alias through the context's transaction manager", async () => {
			const queryBuilder = mock<SelectQueryBuilder<WorkflowReviewRequestWorkflow>>();
			queryBuilder.innerJoin.mockReturnThis();
			queryBuilder.select.mockReturnThis();
			queryBuilder.addSelect.mockReturnThis();
			queryBuilder.where.mockReturnThis();
			queryBuilder.getRawMany.mockResolvedValueOnce([
				{ requestId: 'req-1', workflowName: 'Workflow One', workflowVersionId: 'ver-1' },
				{ requestId: 'req-2', workflowName: 'Workflow Two', workflowVersionId: null },
			]);

			const transactionManager = mock<EntityManager>();
			(transactionManager.createQueryBuilder as Mock).mockReturnValue(queryBuilder);

			const result = await repo.findLinkedWorkflowsByRequestIds(['req-1', 'req-2'], {
				trx: new TypeOrmTransaction(transactionManager),
			});

			expect(transactionManager.createQueryBuilder).toHaveBeenCalledWith(
				WorkflowReviewRequestWorkflow,
				'wrw',
			);
			expect(entityManager.createQueryBuilder).not.toHaveBeenCalled();
			expect(queryBuilder.innerJoin).toHaveBeenCalledWith(
				WorkflowEntity,
				'workflow',
				'workflow.id = wrw.workflowId',
			);
			expect(queryBuilder.where).toHaveBeenCalledWith(
				'wrw.workflowReviewRequestId IN (:...requestIds)',
				{ requestIds: ['req-1', 'req-2'] },
			);
			expect(result).toEqual(
				new Map([
					['req-1', { workflowName: 'Workflow One', workflowVersionId: 'ver-1' }],
					['req-2', { workflowName: 'Workflow Two', workflowVersionId: null }],
				]),
			);
		});
	});

	describe('findLinkedWorkflowDetailsByRequestId', () => {
		it("queries linked workflow details with the 'wrw' alias through the context's transaction manager", async () => {
			const queryBuilder = mock<SelectQueryBuilder<WorkflowReviewRequestWorkflow>>();
			queryBuilder.innerJoin.mockReturnThis();
			queryBuilder.select.mockReturnThis();
			queryBuilder.addSelect.mockReturnThis();
			queryBuilder.where.mockReturnThis();
			queryBuilder.orderBy.mockReturnThis();
			queryBuilder.getRawMany.mockResolvedValueOnce([
				{
					workflowId: 'wf-1',
					workflowName: 'Workflow One',
					workflowVersionId: 'ver-1',
					activeVersionId: 'ver-0',
					baselineVersionId: null,
					requestState: 'open',
				},
			]);

			const transactionManager = mock<EntityManager>();
			(transactionManager.createQueryBuilder as Mock).mockReturnValue(queryBuilder);

			const result = await repo.findLinkedWorkflowDetailsByRequestId('req-1', {
				trx: new TypeOrmTransaction(transactionManager),
			});

			expect(transactionManager.createQueryBuilder).toHaveBeenCalledWith(
				WorkflowReviewRequestWorkflow,
				'wrw',
			);
			expect(entityManager.createQueryBuilder).not.toHaveBeenCalled();
			expect(queryBuilder.innerJoin).toHaveBeenCalledWith(
				WorkflowEntity,
				'workflow',
				'workflow.id = wrw.workflowId',
			);
			expect(queryBuilder.innerJoin).toHaveBeenCalledWith(
				WorkflowReviewRequest,
				'request',
				'request.id = wrw.workflowReviewRequestId',
			);
			expect(queryBuilder.where).toHaveBeenCalledWith('wrw.workflowReviewRequestId = :requestId', {
				requestId: 'req-1',
			});
			expect(result).toEqual([
				{
					workflowId: 'wf-1',
					workflowName: 'Workflow One',
					workflowVersionId: 'ver-1',
					activeVersionId: 'ver-0',
					baselineVersionId: null,
					requestState: 'open',
				},
			]);
		});
	});
});
