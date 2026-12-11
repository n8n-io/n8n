import type { AgentJsonVectorStoreConfig, StoredAgentConfig } from '@n8n/api-types';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { v4 as uuid } from 'uuid';

import { createAgent, ensureInstanceAgent } from '@test-integration/db/agents';

import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import {
	AgentKnowledgeDependency,
	KnowledgeCollection,
	KnowledgeFile,
} from '@/modules/knowledge/entities';
import { KnowledgeCollectionRepository } from '@/modules/knowledge/repositories/knowledge-collection.repository';

const pinecone: AgentJsonVectorStoreConfig = {
	provider: 'pinecone',
	name: 'docs',
	credential: 'pinecone-credential',
	useWhen: 'Search the product docs',
	embedding: { model: 'openai/text-embedding-3-small', credential: 'openai-credential' },
	indexName: 'docs-index',
};

const qdrant: AgentJsonVectorStoreConfig = {
	provider: 'qdrant',
	name: 'tickets',
	credential: 'qdrant-credential',
	useWhen: 'Search old tickets',
	embedding: { model: 'openai/text-embedding-3-small', credential: 'openai-credential' },
	collectionName: 'tickets',
};

function schemaWith(vectorStores: AgentJsonVectorStoreConfig[]): StoredAgentConfig {
	return { name: 'Agent', model: 'm', instructions: 'i', vectorStores };
}

describe('Collections snapshot repository methods', () => {
	let agentRepo: AgentRepository;
	let agentHistoryRepo: AgentHistoryRepository;
	let collectionRepo: KnowledgeCollectionRepository;
	let projectId: string;

	beforeAll(async () => {
		await testModules.loadModules(['knowledge', 'agents']);
		await testDb.init();
		agentRepo = Container.get(AgentRepository);
		agentHistoryRepo = Container.get(AgentHistoryRepository);
		collectionRepo = Container.get(KnowledgeCollectionRepository);
	});

	beforeEach(async () => {
		projectId = (await createTeamProject()).id;
	});

	afterEach(async () => {
		const dataSource = Container.get(DataSource);
		// The files and the agent links go with their collection.
		await dataSource.getRepository(KnowledgeCollection).delete({});
		await dataSource.getRepository(AgentHistory).delete({});
		await agentRepo.delete({});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	async function createCollection(
		id: string = generateNanoId(),
		overrides: Partial<KnowledgeCollection> = {},
	): Promise<string> {
		await Container.get(DataSource)
			.getRepository(KnowledgeCollection)
			.insert({
				id,
				name: `Collection ${id}`,
				description: 'Product documents',
				slug: `collection_${id}`.slice(0, 24),
				kind: 'shared',
				projectId,
				...overrides,
			});

		return id;
	}

	async function link(agentId: string, collectionId: string) {
		await Container.get(DataSource)
			.getRepository(AgentKnowledgeDependency)
			.insert({ agentId, knowledgeCollectionId: collectionId });
	}

	async function addFile(collectionId: string, sizeBytes: number) {
		const id = generateNanoId();
		await Container.get(DataSource)
			.getRepository(KnowledgeFile)
			.insert({
				id,
				knowledgeCollectionId: collectionId,
				name: `${id}.txt`,
				storedAt: 'db',
				storageKey: `knowledge-collections/${collectionId}/files/${id}/content`,
				mimeType: 'text/plain',
				fileSizeBytes: sizeBytes,
				createdById: null,
			});
	}

	async function publish(agentId: string, schema: StoredAgentConfig) {
		const versionId = uuid();
		await agentHistoryRepo.saveVersion(
			{ versionId, agentId, schema, tools: {}, publishedBy: 'test' },
			{},
		);
		await agentRepo.update({ id: agentId }, { activeVersionId: versionId });
	}

	describe('KnowledgeCollectionRepository.findSharedSnapshotPage', () => {
		it('returns shared collections with a home project, ordered by id', async () => {
			await createCollection('col-b', { description: null });
			await createCollection('col-a', { description: '   ' });
			await createCollection('col-c', { description: 'Text' });
			const agent = await createAgent({ projectId });
			await createCollection('col-private', {
				kind: 'agent',
				agentId: agent.id,
				projectId: null,
			});

			await expect(collectionRepo.findSharedSnapshotPage(null, 10, {})).resolves.toEqual([
				{ id: 'col-a', projectId, hasDescription: false },
				{ id: 'col-b', projectId, hasDescription: false },
				{ id: 'col-c', projectId, hasDescription: true },
			]);
		});

		it('reads one page after the other', async () => {
			for (const id of ['col-c', 'col-a', 'col-b']) await createCollection(id);

			const first = await collectionRepo.findSharedSnapshotPage(null, 2, {});
			const second = await collectionRepo.findSharedSnapshotPage('col-b', 2, {});

			expect(first.map(({ id }) => id)).toEqual(['col-a', 'col-b']);
			expect(second.map(({ id }) => id)).toEqual(['col-c']);
		});
	});

	describe('KnowledgeCollectionRepository.countByAgentIds', () => {
		it('counts the collection links of each agent', async () => {
			const one = await createAgent({ projectId });
			const two = await createAgent({ projectId });
			const none = await createAgent({ projectId });
			const c1 = await createCollection();
			const c2 = await createCollection();
			await link(one.id, c1);
			await link(two.id, c1);
			await link(two.id, c2);

			const counts = await collectionRepo.countByAgentIds([one.id, two.id, none.id], {});

			expect(counts).toEqual(
				new Map([
					[one.id, 1],
					[two.id, 2],
				]),
			);
		});

		it('returns an empty map for an empty list', async () => {
			await expect(collectionRepo.countByAgentIds([], {})).resolves.toEqual(new Map());
		});
	});

	describe('AgentRepository.countUnarchivedAndPublishedByKnowledgeCollection', () => {
		it('counts unarchived agents and published agents of each collection', async () => {
			const draft = await createAgent({ projectId });
			const published = await createAgent({ projectId });
			const archived = await createAgent({ projectId, isArchived: true });
			const collectionId = await createCollection();
			const unusedId = await createCollection();
			for (const agent of [draft, published, archived]) await link(agent.id, collectionId);
			await publish(published.id, schemaWith([]));

			const counts = await agentRepo.countUnarchivedAndPublishedByKnowledgeCollection([
				collectionId,
				unusedId,
			]);

			expect(counts).toEqual(new Map([[collectionId, { agentCount: 2, publishedAgentCount: 1 }]]));
		});

		it('returns an empty map for an empty list', async () => {
			await expect(agentRepo.countUnarchivedAndPublishedByKnowledgeCollection([])).resolves.toEqual(
				new Map(),
			);
		});
	});

	describe('AgentRepository.findUnarchivedVectorStoreCountsPage', () => {
		it('counts the published version for a published agent and the draft for an unpublished one', async () => {
			await createAgent({ id: 'agent-a', projectId, schema: schemaWith([pinecone, qdrant]) });
			await publish('agent-a', schemaWith([pinecone]));
			await createAgent({ id: 'agent-b', projectId, schema: schemaWith([qdrant, pinecone]) });
			await createAgent({ id: 'agent-c', projectId, schema: schemaWith([]) });

			await expect(agentRepo.findUnarchivedVectorStoreCountsPage(null, 10)).resolves.toEqual([
				{ agentId: 'agent-a', published: true, vectorStoreCount: 1 },
				{ agentId: 'agent-b', published: false, vectorStoreCount: 2 },
				{ agentId: 'agent-c', published: false, vectorStoreCount: 0 },
			]);
		});

		it('leaves out archived agents and instance agents', async () => {
			await createAgent({ id: 'agent-a', projectId, schema: schemaWith([pinecone]) });
			await createAgent({
				id: 'agent-archived',
				projectId,
				schema: schemaWith([pinecone]),
				isArchived: true,
			});
			await ensureInstanceAgent('instance-agent', 'Instance agent', schemaWith([pinecone]));

			const page = await agentRepo.findUnarchivedVectorStoreCountsPage(null, 10);

			expect(page.map(({ agentId }) => agentId)).toEqual(['agent-a']);
		});

		it('reads one page after the other', async () => {
			for (const id of ['agent-c', 'agent-a', 'agent-b']) {
				await createAgent({ id, projectId, schema: schemaWith([]) });
			}

			const first = await agentRepo.findUnarchivedVectorStoreCountsPage(null, 2);
			const second = await agentRepo.findUnarchivedVectorStoreCountsPage('agent-b', 2);

			expect(first.map(({ agentId }) => agentId)).toEqual(['agent-a', 'agent-b']);
			expect(second.map(({ agentId }) => agentId)).toEqual(['agent-c']);
		});
	});

	it('sums the file totals of a collection that findSharedSnapshotPage returns', async () => {
		const collectionId = await createCollection();
		await addFile(collectionId, 10);
		await addFile(collectionId, 20);

		const totals = await collectionRepo.findFileTotals([collectionId], {});

		expect(totals.get(collectionId)).toEqual({ fileCount: 2, totalFileSizeBytes: 30 });
	});
});
