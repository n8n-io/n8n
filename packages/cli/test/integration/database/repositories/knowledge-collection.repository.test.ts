import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner, type OperationContext } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { createAgent } from '@test-integration/db/agents';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { AgentKnowledgeDependency, KnowledgeCollection } from '@/modules/knowledge/entities';
import { KnowledgeCollectionRepository } from '@/modules/knowledge/repositories/knowledge-collection.repository';

describe('KnowledgeCollectionRepository agent links', () => {
	let collectionRepo: KnowledgeCollectionRepository;
	let collectionTable: Repository<KnowledgeCollection>;
	let dependencyTable: Repository<AgentKnowledgeDependency>;
	let projectId: string;

	beforeAll(async () => {
		await testModules.loadModules(['knowledge', 'agents']);
		await testDb.init();
		collectionRepo = Container.get(KnowledgeCollectionRepository);
		const dataSource = Container.get(DataSource);
		collectionTable = dataSource.getRepository(KnowledgeCollection);
		dependencyTable = dataSource.getRepository(AgentKnowledgeDependency);
	});

	beforeEach(async () => {
		projectId = (await createTeamProject()).id;
	});

	afterEach(async () => {
		// The agent dependencies go with their collection.
		await collectionTable.delete({});
		await Container.get(AgentRepository).delete({});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	async function createCollection(): Promise<string> {
		const id = generateNanoId();
		await collectionTable.insert({
			id,
			name: `Collection ${id}`,
			description: 'Product documents',
			slug: `collection_${id}`.slice(0, 24),
			kind: 'shared',
			projectId,
		});

		return id;
	}

	const inTransaction = async (write: (ctx: OperationContext) => Promise<boolean>) =>
		await Container.get(TransactionRunner).run({}, write);

	describe('addAgent', () => {
		it('returns true for the first add and false for the same link again', async () => {
			const collectionId = await createCollection();
			const agent = await createAgent({ projectId });

			const first = await inTransaction(
				async (ctx) => await collectionRepo.addAgent(collectionId, agent.id, ctx),
			);
			const second = await inTransaction(
				async (ctx) => await collectionRepo.addAgent(collectionId, agent.id, ctx),
			);

			expect(first).toBe(true);
			expect(second).toBe(false);
			expect(await dependencyTable.countBy({ knowledgeCollectionId: collectionId })).toBe(1);
		});

		it('opens its own transaction when the context has none', async () => {
			const collectionId = await createCollection();
			const agent = await createAgent({ projectId });

			const first = await collectionRepo.addAgent(collectionId, agent.id, {});
			const second = await collectionRepo.addAgent(collectionId, agent.id, {});

			expect(first).toBe(true);
			expect(second).toBe(false);
			expect(await dependencyTable.countBy({ knowledgeCollectionId: collectionId })).toBe(1);
		});
	});

	describe('removeAgent', () => {
		it('returns true when the link exists and false when it does not', async () => {
			const collectionId = await createCollection();
			const agent = await createAgent({ projectId });
			await dependencyTable.insert({ agentId: agent.id, knowledgeCollectionId: collectionId });

			const first = await inTransaction(
				async (ctx) => await collectionRepo.removeAgent(collectionId, agent.id, ctx),
			);
			const second = await inTransaction(
				async (ctx) => await collectionRepo.removeAgent(collectionId, agent.id, ctx),
			);

			expect(first).toBe(true);
			expect(second).toBe(false);
		});
	});
});
