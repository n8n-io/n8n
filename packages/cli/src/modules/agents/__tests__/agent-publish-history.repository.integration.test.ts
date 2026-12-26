import type { StoredAgentConfig } from '@n8n/api-types';
import { testDb, testModules, createTeamProject } from '@n8n/backend-test-utils';
import { GLOBAL_OWNER_ROLE, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { createAgent } from '@test-integration/db/agents';
import { createUserShell } from '@test-integration/db/users';

import { AgentHistory } from '../entities/agent-history.entity';
import { AgentPublishHistory } from '../entities/agent-publish-history.entity';
import { AgentPublishHistoryRepository } from '../repositories/agent-publish-history.repository';

const storedConfig = (model: string, credential: string): StoredAgentConfig => ({
	name: 'agent',
	model,
	credential,
	instructions: 'test',
});

let owner: User;
let repository: AgentPublishHistoryRepository;

beforeAll(async () => {
	await testModules.loadModules(['agents']);
	await testDb.init();
	owner = await createUserShell(GLOBAL_OWNER_ROLE);
	repository = Container.get(AgentPublishHistoryRepository);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('AgentPublishHistoryRepository.listActivations (integration)', () => {
	it('returns activated rows oldest first with the model and credential of each version', async () => {
		const dataSource = Container.get(DataSource);
		const project = await createTeamProject();
		const agent = await createAgent({ name: 'test agent', projectId: project.id });

		const addVersion = async (schema: AgentHistory['schema']) => {
			const versionId = randomUUID();
			await dataSource.getRepository(AgentHistory).save(
				Object.assign(new AgentHistory(), {
					versionId,
					agentId: agent.id,
					schema,
					name: 'v',
					description: null,
					author: 'a',
				}),
			);
			return versionId;
		};
		const addEvent = async (
			versionId: string | null,
			event: 'activated' | 'deactivated',
			at: Date,
		) =>
			await dataSource.getRepository(AgentPublishHistory).insert({
				agentId: agent.id,
				versionId,
				event,
				userId: owner.id,
				author: 'Owner',
				createdAt: at,
			});

		const v1 = await addVersion(storedConfig('openai/gpt-4o', 'c1'));
		const v2 = await addVersion(storedConfig('anthropic/claude', 'c2'));
		const v3 = await addVersion(storedConfig('x/y', 'c3'));

		await addEvent(v1, 'activated', new Date('2026-01-01T00:00:00Z'));
		await addEvent(v1, 'deactivated', new Date('2026-01-02T00:00:00Z'));
		await addEvent(v2, 'activated', new Date('2026-01-03T00:00:00Z'));
		await addEvent(v3, 'activated', new Date('2026-01-04T00:00:00Z'));
		await dataSource.getRepository(AgentHistory).delete({ versionId: v3 });

		const rows = await repository.listActivations(agent.id);

		expect(rows).toEqual([
			{
				userId: owner.id,
				author: 'Owner',
				createdAt: new Date('2026-01-01T00:00:00Z'),
				model: 'openai/gpt-4o',
				credential: 'c1',
			},
			{
				userId: owner.id,
				author: 'Owner',
				createdAt: new Date('2026-01-03T00:00:00Z'),
				model: 'anthropic/claude',
				credential: 'c2',
			},
			{
				userId: owner.id,
				author: 'Owner',
				createdAt: new Date('2026-01-04T00:00:00Z'),
				model: null,
				credential: null,
			},
		]);
	});
});
