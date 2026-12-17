/* eslint-disable @typescript-eslint/unbound-method */
import type { Logger } from '@n8n/backend-common';
import { type OperationContext, type TransactionRunner, WorkflowEntity } from '@n8n/db';
import { type DataSource, type EntityManager, In, type SelectQueryBuilder } from '@n8n/typeorm';
import { createRequire } from 'node:module';
import { mock, type MockProxy } from 'vitest-mock-extended';

import { mockEntityManager } from '@test/mocking';

import type { AgentHistory } from '../entities/agent-history.entity';
import { AgentWorkflowDependency } from '../entities/agent-workflow-dependency.entity';
import { Agent } from '../entities/agent.entity';
import { AgentWorkflowDependencyRepository } from '../repositories/agent-workflow-dependency.repository';

// Share the transaction adapter loaded by the built BaseRepository.
const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

const entityManager = mockEntityManager(AgentWorkflowDependency);
const mockDataSource = { manager: entityManager };

const makeAgent = (): Agent =>
	({
		id: 'agent-1',
		projectId: 'project-1',
		schema: {
			name: 'Tool Agent',
			model: 'openai/gpt-4.1-mini',
			instructions: 'Help the user',
			tools: [
				{ type: 'workflow', workflow: 'Draft WF', workflowId: 'wf-draft' },
				{ type: 'workflow', workflow: 'Legacy WF' },
			],
		},
		activeVersionId: 'published-version-1',
	}) as Agent;

const makePublishedVersion = (): AgentHistory =>
	({
		versionId: 'published-version-1',
		agentId: 'agent-1',
		schema: {
			name: 'Tool Agent',
			model: 'openai/gpt-4.1-mini',
			instructions: 'Help the user',
			tools: [{ type: 'workflow', workflow: 'Published WF', workflowId: 'wf-published' }],
		},
	}) as unknown as AgentHistory;

const workflows = (...ids: string[]) => ids.map((id) => mock<WorkflowEntity>({ id }));

describe('AgentWorkflowDependencyRepository', () => {
	let repository: AgentWorkflowDependencyRepository;
	let txRunner: MockProxy<TransactionRunner>;
	let lockQuery: MockProxy<SelectQueryBuilder<WorkflowEntity>>;

	beforeEach(() => {
		vi.clearAllMocks();
		Object.assign(entityManager.connection, { options: { type: 'sqlite' } });
		txRunner = mock<TransactionRunner>();
		txRunner.run.mockImplementation(
			async <T>(ctx: OperationContext, fn: (ctx: OperationContext) => Promise<T>) => await fn(ctx),
		);
		lockQuery = mock<SelectQueryBuilder<WorkflowEntity>>();
		lockQuery.select.mockReturnValue(lockQuery);
		lockQuery.where.mockReturnValue(lockQuery);
		lockQuery.orderBy.mockReturnValue(lockQuery);
		lockQuery.setLock.mockReturnValue(lockQuery);
		entityManager.createQueryBuilder.mockReturnValue(lockQuery);
		repository = new AgentWorkflowDependencyRepository(
			mockDataSource as unknown as DataSource,
			txRunner,
		);
	});

	it('rebuilds the union of draft and published workflow references, by id and by legacy name', async () => {
		const agent = makeAgent();
		entityManager.findOne.mockImplementation(async (entity) => {
			if (entity === Agent) return agent;
			return makePublishedVersion();
		});
		entityManager.find.mockResolvedValue(workflows('wf-draft', 'wf-legacy', 'wf-published'));

		await repository.refreshForAgent(agent.id, {});

		expect(txRunner.run).toHaveBeenCalledWith({}, expect.any(Function));
		expect(entityManager.find).toHaveBeenCalledWith(WorkflowEntity, {
			where: [
				{ id: In(['wf-draft', 'wf-published']), shared: { projectId: 'project-1' } },
				{ name: In(['Legacy WF']), shared: { projectId: 'project-1' } },
			],
			select: ['id'],
		});
		expect(entityManager.delete).toHaveBeenCalledWith(AgentWorkflowDependency, {
			agentId: agent.id,
		});
		expect(entityManager.insert).toHaveBeenCalledWith(AgentWorkflowDependency, [
			{ agentId: agent.id, workflowId: 'wf-draft' },
			{ agentId: agent.id, workflowId: 'wf-legacy' },
			{ agentId: agent.id, workflowId: 'wf-published' },
		]);
	});

	it('tracks decision workflows in the draft and published definition', async () => {
		const agent = makeAgent();
		const published = makePublishedVersion();
		agent.schema!.hitlConfigurations = [
			{
				id: 'draft-review',
				name: 'Draft review',
				method: 'workflow',
				workflowId: 'decision-draft',
			},
		];
		published.schema!.hitlConfigurations = [
			{
				id: 'published-review',
				name: 'Published review',
				method: 'workflow',
				workflowId: 'decision-published',
			},
		];
		entityManager.findOne.mockImplementation(async (entity) =>
			entity === Agent ? agent : published,
		);
		entityManager.find.mockResolvedValue(workflows('decision-draft', 'decision-published'));
		await repository.refreshForAgent(agent.id, {});
		expect(entityManager.find).toHaveBeenCalledWith(WorkflowEntity, {
			where: [
				{
					id: In(['wf-draft', 'wf-published', 'decision-draft', 'decision-published']),
					shared: { projectId: 'project-1' },
				},
				{ name: In(['Legacy WF']), shared: { projectId: 'project-1' } },
			],
			select: ['id'],
		});
		expect(entityManager.insert).toHaveBeenCalledWith(AgentWorkflowDependency, [
			{ agentId: agent.id, workflowId: 'decision-draft' },
			{ agentId: agent.id, workflowId: 'decision-published' },
		]);
	});

	it('only inserts rows for workflows that resolve inside the agent project', async () => {
		const agent = makeAgent();
		agent.activeVersionId = null;
		entityManager.findOne.mockResolvedValue(agent);
		entityManager.find.mockResolvedValue(workflows('wf-draft'));

		await repository.refreshForAgent(agent.id, {});

		expect(entityManager.insert).toHaveBeenCalledWith(AgentWorkflowDependency, [
			{ agentId: agent.id, workflowId: 'wf-draft' },
		]);
	});

	it('includes a workflow guardrail check workflow in the dependency ids', async () => {
		const agent = makeAgent();
		agent.activeVersionId = null;
		agent.schema = {
			...agent.schema,
			config: {
				guardrails: {
					tools: [{ kind: 'workflow', id: 'g1', workflowId: 'wf-check' }],
				},
			},
		} as Agent['schema'];
		entityManager.findOne.mockResolvedValue(agent);
		entityManager.find.mockResolvedValue(workflows('wf-draft', 'wf-legacy', 'wf-check'));

		await repository.refreshForAgent(agent.id, {});

		expect(entityManager.find).toHaveBeenCalledWith(WorkflowEntity, {
			where: [
				{ id: In(['wf-draft', 'wf-check']), shared: { projectId: 'project-1' } },
				{ name: In(['Legacy WF']), shared: { projectId: 'project-1' } },
			],
			select: ['id'],
		});
	});

	it('leaves the replacement empty when the agent no longer exists', async () => {
		entityManager.findOne.mockResolvedValue(null);

		await repository.refreshForAgent('deleted-agent', {});

		expect(entityManager.delete).toHaveBeenCalledWith(AgentWorkflowDependency, {
			agentId: 'deleted-agent',
		});
		expect(entityManager.find).not.toHaveBeenCalled();
		expect(entityManager.insert).not.toHaveBeenCalled();
	});

	it.each(['sqlite', 'postgres'])(
		'removes the rows of an instance agent and does not rebuild them on %s',
		async (type) => {
			Object.assign(entityManager.connection, { options: { type } });
			entityManager.findOne.mockResolvedValue({
				...makeAgent(),
				scope: 'instance',
				projectId: null,
			} as Agent);

			await repository.refreshForAgent('agent-1', {});

			expect(entityManager.delete).toHaveBeenCalledWith(AgentWorkflowDependency, {
				agentId: 'agent-1',
			});
			expect(entityManager.find).not.toHaveBeenCalled();
			expect(entityManager.insert).not.toHaveBeenCalled();
		},
	);

	it('locks the agent and the resolved workflows before replacing rows on Postgres', async () => {
		Object.assign(entityManager.connection, { options: { type: 'postgres' } });
		const agent = makeAgent();
		agent.activeVersionId = null;
		entityManager.findOne.mockResolvedValue(agent);
		entityManager.find.mockResolvedValue(workflows('wf-draft'));
		lockQuery.getMany.mockResolvedValue(workflows('wf-draft'));

		await repository.refreshForAgent(agent.id, {});

		expect(entityManager.findOne).toHaveBeenCalledWith(Agent, {
			where: { id: agent.id },
			lock: { mode: 'pessimistic_write' },
		});
		expect(lockQuery.setLock).toHaveBeenCalledWith('pessimistic_write');
		expect(lockQuery.getMany.mock.invocationCallOrder[0]).toBeLessThan(
			entityManager.delete.mock.invocationCallOrder[0],
		);
		expect(entityManager.insert).toHaveBeenCalledWith(AgentWorkflowDependency, [
			{ agentId: agent.id, workflowId: 'wf-draft' },
		]);
	});

	it('uses the active transaction for refresh, lookup and removal', async () => {
		const transactionManager = mock<EntityManager>();
		Object.assign(transactionManager, { connection: entityManager.connection });
		transactionManager.findOne.mockResolvedValue(null);
		const dependencies = [{ agentId: 'agent-1', workflowId: 'wf-1' }];
		transactionManager.find.mockResolvedValue(dependencies);
		const transaction = vi.fn(
			async (fn: (manager: EntityManager) => Promise<unknown>) => await fn(transactionManager),
		);
		const dataSource = mock<DataSource>();
		Object.assign(dataSource, {
			manager: entityManager,
			transaction,
		});
		const runner = new TypeOrmTransactionRunner(dataSource, mock<Logger>());
		repository = new AgentWorkflowDependencyRepository(dataSource, runner);

		await runner.run({}, async (ctx) => {
			await repository.refreshForAgent('agent-1', ctx);
			expect(await repository.findByWorkflowIds(['wf-1'], ctx)).toEqual(dependencies);
			await repository.removeForAgent('agent-2', ctx);
		});

		expect(transaction).toHaveBeenCalledTimes(1);
		expect(transactionManager.findOne).toHaveBeenCalledWith(Agent, { where: { id: 'agent-1' } });
		expect(transactionManager.find).toHaveBeenCalledWith(AgentWorkflowDependency, {
			select: ['agentId', 'workflowId'],
			where: { workflowId: In(['wf-1']) },
		});
		expect(transactionManager.delete).toHaveBeenCalledTimes(2);
		expect(transactionManager.delete).toHaveBeenNthCalledWith(1, AgentWorkflowDependency, {
			agentId: 'agent-1',
		});
		expect(transactionManager.delete).toHaveBeenNthCalledWith(2, AgentWorkflowDependency, {
			agentId: 'agent-2',
		});
		expect(entityManager.findOne).not.toHaveBeenCalled();
		expect(entityManager.find).not.toHaveBeenCalled();
		expect(entityManager.delete).not.toHaveBeenCalled();
	});
});
