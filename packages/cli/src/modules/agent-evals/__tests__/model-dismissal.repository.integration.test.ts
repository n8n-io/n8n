import { testDb, testModules, createTeamProject } from '@n8n/backend-test-utils';
import { GLOBAL_OWNER_ROLE, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { Agent } from '@/modules/agents/entities/agent.entity';
import { createAgent } from '@test-integration/db/agents';
import { createUserShell } from '@test-integration/db/users';

import { ModelDismissalRepository } from '../repositories/model-dismissal.repository';

let owner: User;
let repository: ModelDismissalRepository;

async function newAgentId(): Promise<string> {
	const project = await createTeamProject();
	return (await createAgent({ name: 'test agent', projectId: project.id })).id;
}

beforeAll(async () => {
	await testModules.loadModules(['agents', 'agent-evals']);
	await testDb.init();
	owner = await createUserShell(GLOBAL_OWNER_ROLE);
	repository = Container.get(ModelDismissalRepository);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('ModelDismissalRepository (integration)', () => {
	it('stores a dismissal and lists it', async () => {
		const agentId = await newAgentId();
		const comparisonId = randomUUID();
		await repository.upsert({
			agentId,
			baselineKey: 'a@1',
			modelKey: 'b@2',
			comparisonId,
			userId: owner.id,
		});

		const rows = await repository.listByAgent(agentId);

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			agentId,
			baselineKey: 'a@1',
			modelKey: 'b@2',
			comparisonId,
			userId: owner.id,
		});
	});

	it('updates the row when the same three keys are stored again', async () => {
		const agentId = await newAgentId();
		const other = await createUserShell(GLOBAL_OWNER_ROLE);
		const key = { agentId, baselineKey: 'a@1', modelKey: 'b@2' };
		await repository.upsert({ ...key, comparisonId: randomUUID(), userId: owner.id });
		const [first] = await repository.listByAgent(agentId);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const newComparisonId = randomUUID();
		await repository.upsert({ ...key, comparisonId: newComparisonId, userId: other.id });

		const rows = await repository.listByAgent(agentId);

		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ comparisonId: newComparisonId, userId: other.id });
		expect(rows[0].updatedAt.getTime()).toBeGreaterThan(first.updatedAt.getTime());
	});

	it('keeps one row for each baseline', async () => {
		const agentId = await newAgentId();
		const base = { agentId, modelKey: 'b@2', comparisonId: randomUUID(), userId: owner.id };
		await repository.upsert({ ...base, baselineKey: 'a@1' });
		await repository.upsert({ ...base, baselineKey: 'c@1' });

		expect(await repository.listByAgent(agentId)).toHaveLength(2);
	});

	it('removes only the matching row and ignores a missing row', async () => {
		const agentId = await newAgentId();
		const base = { agentId, comparisonId: randomUUID(), userId: owner.id };
		await repository.upsert({ ...base, baselineKey: 'a@1', modelKey: 'b@2' });
		await repository.upsert({ ...base, baselineKey: 'a@1', modelKey: 'c@3' });

		await repository.remove(agentId, 'a@1', 'b@2');
		await expect(repository.remove(agentId, 'a@1', 'missing')).resolves.toBeUndefined();

		const rows = await repository.listByAgent(agentId);
		expect(rows.map((row) => row.modelKey)).toEqual(['c@3']);
	});

	it('deletes the rows with the agent', async () => {
		const agentId = await newAgentId();
		await repository.upsert({
			agentId,
			baselineKey: 'a@1',
			modelKey: 'b@2',
			comparisonId: randomUUID(),
			userId: owner.id,
		});

		await Container.get(DataSource).manager.delete(Agent, { id: agentId });

		expect(await repository.listByAgent(agentId)).toEqual([]);
	});
});
