import type { TelemetryProxy } from '@n8n/backend-services';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { DbConnection, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';
import { mock } from 'vitest-mock-extended';

import { createAgent } from '@test-integration/db/agents';

import { AgentToolApprovalService } from '@/modules/agents/agent-tool-approval.service';
import { buildAgentConfigurationTelemetryFromConfig } from '@/modules/agents/agent-telemetry';
import { AgentThreadGrant } from '@/modules/agents/entities/agent-thread-grant.entity';
import { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import { AgentThreadGrantRepository } from '@/modules/agents/repositories/agent-thread-grant.repository';

const telemetry = mock<TelemetryProxy>();
const configuration = buildAgentConfigurationTelemetryFromConfig(null);

describe('Agent thread grants', () => {
	let source: DataSource;
	let peer: DataSource;
	let grants: AgentThreadGrantRepository;
	let grantTable: Repository<AgentThreadGrant>;
	let peerGrants: AgentThreadGrantRepository;
	let threads: AgentExecutionThreadRepository;

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
		source = Container.get(DataSource);
		grants = Container.get(AgentThreadGrantRepository);
		grantTable = source.getRepository(AgentThreadGrant);
		threads = Container.get(AgentExecutionThreadRepository);
		peer = await new DataSource({
			...source.options,
			synchronize: false,
			migrationsRun: false,
			dropSchema: false,
		}).initialize();
		peerGrants = new AgentThreadGrantRepository(peer, Container.get(TransactionRunner));
	}, 60_000);

	afterAll(async () => {
		if (peer?.isInitialized) await peer.destroy();
		await testDb.terminate();
	});

	it('persists shared allowances, isolates threads, and cascades deletion across connections', async () => {
		const project = await createTeamProject();
		const agent = await createAgent({
			id: randomUUID(),
			name: 'Agent',
			projectId: project.id,
			integrations: [],
			tools: {},
		});
		for (const id of ['parent', 'child', 'sibling', 'new-thread']) {
			await threads.save(
				threads.create({
					id,
					agentId: agent.id,
					agentName: agent.name,
					projectId: project.id,
					accessScope: 'project',
					ownerId: null,
					parentThreadId: id === 'child' || id === 'sibling' ? 'parent' : null,
				}),
			);
		}
		const params = {
			threadId: 'child',
			agentId: agent.id,
			telemetry: { userId: 'first-participant', runType: 'test' as const, configuration },
		};
		const service = new AgentToolApprovalService(grants, telemetry);
		const peerService = new AgentToolApprovalService(peerGrants, telemetry);
		const context = await service.createContext(params);
		const peerContext = await peerService.createContext(params);
		const key = '["tool","notion_search"]';
		await Promise.all([
			context.onDecision(key, { approved: true, scope: 'session' }),
			peerContext.onDecision(key, { approved: true, scope: 'session' }),
		]);
		expect(await grantTable.countBy({ threadId: 'child' })).toBe(1);

		const reloaded = await peerService.createContext({
			...params,
			telemetry: { ...params.telemetry, userId: 'second-participant' },
		});
		expect([...reloaded.approvedKeys]).toEqual([key]);
		for (const threadId of ['parent', 'sibling', 'new-thread']) {
			const isolated = await service.createContext({ ...params, threadId });
			expect(isolated.approvedKeys.size).toBe(0);
		}
		await threads.delete('child');
		expect(await peerGrants.findKeys('child', {})).toEqual(new Set());

		// Exercise down and up with existing conversations on both database engines.
		await peer.destroy();
		// Template databases skip the migration wrapper setup.
		await Container.get(DbConnection).migrate();
		const migration = source.migrations.find(
			(migration) => migration.constructor.name === 'CreateAgentThreadGrantTable1790837340960',
		)!;
		const runner = source.createQueryRunner();
		try {
			await migration.down(runner);
			expect(await runner.hasTable(grantTable.metadata.tablePath)).toBe(false);
			expect(await runner.manager.existsBy(threads.target, { id: 'parent' })).toBe(true);
			await migration.up(runner);
		} finally {
			await runner.release();
		}
		expect(await grants.findKeys('parent', {})).toEqual(new Set());
	});

	it('uses the supplied transaction for every query and rolls back writes on failure', async () => {
		const project = await createTeamProject();
		const agent = await createAgent({
			id: randomUUID(),
			name: 'Transaction Agent',
			projectId: project.id,
			integrations: [],
			tools: {},
		});
		const threadId = randomUUID();
		await threads.save(
			threads.create({
				id: threadId,
				agentId: agent.id,
				agentName: agent.name,
				projectId: project.id,
				accessScope: 'project',
				ownerId: null,
				parentThreadId: null,
			}),
		);
		await grants.grant(threadId, 'tool:existing', {});
		const failure = new Error('Roll back grant changes');

		await expect(
			Container.get(TransactionRunner).run({}, async (ctx) => {
				await grants.grant(threadId, 'tool:pending', ctx);
				await expect(grants.findKeys(threadId, ctx)).resolves.toEqual(
					new Set(['tool:existing', 'tool:pending']),
				);
				await grants.revoke(threadId, 'tool:existing', ctx);
				await expect(grants.findKeys(threadId, ctx)).resolves.toEqual(new Set(['tool:pending']));
				throw failure;
			}),
		).rejects.toBe(failure);

		await expect(grants.findKeys(threadId, {})).resolves.toEqual(new Set(['tool:existing']));
	});
});
