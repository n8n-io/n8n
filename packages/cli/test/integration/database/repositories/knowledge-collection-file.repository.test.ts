import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { isUniqueConstraintError, ProjectRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import { DataSource, In, type Repository } from '@n8n/typeorm';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { createAgent } from '@test-integration/db/agents';

import type { ProjectAgent } from '@/modules/agents/entities/agent.entity';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import {
	AgentKnowledgeDependency,
	KnowledgeCollection,
	KnowledgeFile,
	SharedKnowledgeCollection,
} from '@/modules/knowledge/entities';
import { KnowledgeCollectionFileRepository } from '@/modules/knowledge/repositories/knowledge-collection-file.repository';
import { KnowledgeCollectionRepository } from '@/modules/knowledge/repositories/knowledge-collection.repository';

describe('Knowledge collection repositories', () => {
	let collectionRepo: KnowledgeCollectionRepository;
	let fileRepo: KnowledgeCollectionFileRepository;
	let collectionTable: Repository<KnowledgeCollection>;
	let fileTable: Repository<KnowledgeFile>;
	let dependencyTable: Repository<AgentKnowledgeDependency>;
	let shareTable: Repository<SharedKnowledgeCollection>;
	let projectId: string;

	beforeAll(async () => {
		await testModules.loadModules(['knowledge', 'agents']);
		await testDb.init();
		collectionRepo = Container.get(KnowledgeCollectionRepository);
		fileRepo = Container.get(KnowledgeCollectionFileRepository);
		const dataSource = Container.get(DataSource);
		collectionTable = dataSource.getRepository(KnowledgeCollection);
		fileTable = dataSource.getRepository(KnowledgeFile);
		dependencyTable = dataSource.getRepository(AgentKnowledgeDependency);
		shareTable = dataSource.getRepository(SharedKnowledgeCollection);
	});

	beforeEach(async () => {
		projectId = (await createTeamProject()).id;
	});

	afterEach(async () => {
		// The files and the agent dependencies go with their collection.
		await collectionTable.delete({});
		await Container.get(AgentRepository).delete({});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	async function createCollection(
		overrides: Partial<Pick<KnowledgeCollection, 'name' | 'projectId' | 'slug'>> = {},
	): Promise<string> {
		const id = generateNanoId();
		await collectionTable.insert({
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

	async function personalProjectIdOf(agent: ProjectAgent): Promise<string> {
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			agent.identityId,
		);

		return personalProject.id;
	}

	/** The private collection of the agent, in the personal project of its service account. */
	async function createPrivateCollection(agent: ProjectAgent): Promise<string> {
		const id = generateNanoId();
		await collectionTable.insert({
			id,
			name: `Private ${id}`,
			slug: `agent_${id}`.slice(0, 24),
			kind: 'agent',
			agentId: agent.id,
			projectId: await personalProjectIdOf(agent),
		});

		return id;
	}

	async function insertPrivate(
		params: Parameters<KnowledgeCollectionRepository['insertPrivateIfMissing']>[0],
	): Promise<KnowledgeCollection> {
		const result = await collectionRepo.insertPrivateIfMissing(params, {});
		if (result.status !== 'ok') {
			throw new Error(`Expected the private collection to be inserted, got ${result.status}`);
		}

		return result.collection;
	}

	function privateCollectionParams(agent: ProjectAgent, personalProjectId: string) {
		return {
			agentId: agent.id,
			projectId: personalProjectId,
			name: `agent-${agent.id}`,
			slug: `agent_${agent.id}`.slice(0, 24),
		};
	}

	function fileParams(collectionId: string, name: string) {
		const fileId = generateNanoId();
		return {
			id: fileId,
			knowledgeCollectionId: collectionId,
			name,
			storedAt: 'db' as const,
			storageKey: `knowledge-collections/${collectionId}/files/${fileId}/content`,
			mimeType: 'text/plain',
			fileSizeBytes: 10,
			createdById: null,
		};
	}

	describe('KnowledgeCollectionRepository', () => {
		it('finds a collection by id in its home project only', async () => {
			const collectionId = await createCollection();
			const otherProjectId = (await createTeamProject()).id;

			await expect(
				collectionRepo.findByIdAndProjectId(collectionId, projectId, {}),
			).resolves.toMatchObject({ id: collectionId, projectId });
			await expect(
				collectionRepo.findByIdAndProjectId(collectionId, otherProjectId, {}),
			).resolves.toBeNull();
			await expect(
				collectionRepo.findByIdAndProjectId('missing', projectId, {}),
			).resolves.toBeNull();
		});

		it('finds the agents that use a collection', async () => {
			const collectionId = await createCollection();
			const otherCollectionId = await createCollection();
			const createAgentId = async () => (await createAgent({ projectId })).id;
			const firstAgentId = await createAgentId();
			const secondAgentId = await createAgentId();
			const otherAgentId = await createAgentId();
			await dependencyTable.insert([
				{ agentId: firstAgentId, knowledgeCollectionId: collectionId },
				{ agentId: secondAgentId, knowledgeCollectionId: collectionId },
				{ agentId: otherAgentId, knowledgeCollectionId: otherCollectionId },
			]);

			const agentIds = await collectionRepo.findAgentIds(collectionId, {});

			expect(agentIds.sort()).toEqual([firstAgentId, secondAgentId].sort());
		});

		it('throws not found when it adds an agent that does not exist to a collection', async () => {
			const collectionId = await createCollection();

			await expect(collectionRepo.addAgent(collectionId, 'missing-agent', {})).rejects.toThrow(
				NotFoundError,
			);
		});

		describe('findSearchableByAgent', () => {
			it('finds the linked collections that the project of the agent owns, by name', async () => {
				const agent = await createAgent({ projectId });
				const secondId = await createCollection({ name: 'B docs' });
				const firstId = await createCollection({ name: 'A docs' });
				await createCollection({ name: 'Not linked' });
				await dependencyTable.insert([
					{ agentId: agent.id, knowledgeCollectionId: secondId },
					{ agentId: agent.id, knowledgeCollectionId: firstId },
				]);

				const collections = await collectionRepo.findSearchableByAgent(agent.id, projectId, {});

				expect(collections.map(({ id }) => id)).toEqual([firstId, secondId]);
				expect(collections[0]).toBeInstanceOf(KnowledgeCollection);
				expect(await collectionRepo.hasSearchableByAgent(agent.id, projectId, {})).toBe(true);
			});

			it('leaves out a linked collection that another project owns', async () => {
				const agent = await createAgent({ projectId });
				const otherProjectId = (await createTeamProject()).id;
				const foreignId = await createCollection({ projectId: otherProjectId });
				await dependencyTable.insert({ agentId: agent.id, knowledgeCollectionId: foreignId });

				await expect(
					collectionRepo.findSearchableByAgent(agent.id, projectId, {}),
				).resolves.toEqual([]);
				expect(await collectionRepo.hasSearchableByAgent(agent.id, projectId, {})).toBe(false);
			});

			it('leaves out the private collection of the agent and the collections of other agents', async () => {
				const agent = await createAgent({ projectId });
				const otherAgent = await createAgent({ projectId });
				const privateId = await createPrivateCollection(agent);
				const otherAgentCollectionId = await createCollection();
				await dependencyTable.insert([
					{ agentId: agent.id, knowledgeCollectionId: privateId },
					{ agentId: otherAgent.id, knowledgeCollectionId: otherAgentCollectionId },
				]);

				await expect(
					collectionRepo.findSearchableByAgent(agent.id, projectId, {}),
				).resolves.toEqual([]);
				expect(await collectionRepo.hasSearchableByAgent(agent.id, projectId, {})).toBe(false);
			});
		});

		describe('hasSearchableFileByAgent', () => {
			it('is true only when a linked collection of the project has a file', async () => {
				const agent = await createAgent({ projectId });
				const emptyId = await createCollection({ name: 'Empty' });
				await dependencyTable.insert({ agentId: agent.id, knowledgeCollectionId: emptyId });
				const unlinkedId = await createCollection({ name: 'Not linked' });
				await fileRepo.saveUploadedFile(fileParams(unlinkedId, 'unlinked.txt'), {});

				expect(await collectionRepo.hasSearchableByAgent(agent.id, projectId, {})).toBe(true);
				expect(await collectionRepo.hasSearchableFileByAgent(agent.id, projectId, {})).toBe(false);

				await fileRepo.saveUploadedFile(fileParams(emptyId, 'first.txt'), {});

				expect(await collectionRepo.hasSearchableFileByAgent(agent.id, projectId, {})).toBe(true);
			});

			it('ignores the file of a linked collection that another project owns', async () => {
				const agent = await createAgent({ projectId });
				const otherProjectId = (await createTeamProject()).id;
				const foreignId = await createCollection({ projectId: otherProjectId });
				await dependencyTable.insert({ agentId: agent.id, knowledgeCollectionId: foreignId });
				await fileRepo.saveUploadedFile(fileParams(foreignId, 'foreign.txt'), {});

				expect(await collectionRepo.hasSearchableFileByAgent(agent.id, projectId, {})).toBe(false);
			});
		});

		describe('the private collection of an agent', () => {
			it('inserts the private collection with one owner row and finds it by agent', async () => {
				const agent = await createAgent({ projectId });
				const personalProjectId = await personalProjectIdOf(agent);
				const params = privateCollectionParams(agent, personalProjectId);

				const collection = await insertPrivate(params);

				expect(collection).toMatchObject({
					...params,
					kind: 'agent',
					description: null,
					isGlobal: false,
					createdById: null,
				});
				expect(collection.createdAt).toBeInstanceOf(Date);
				await expect(collectionRepo.findPrivateByAgentId(agent.id, {})).resolves.toMatchObject({
					id: collection.id,
				});
				await expect(shareTable.findBy({ knowledgeCollectionId: collection.id })).resolves.toEqual([
					expect.objectContaining({
						projectId: personalProjectId,
						role: 'knowledgeCollection:owner',
					}),
				]);
				// Hidden from the project routes, which serve shared collections.
				await expect(
					collectionRepo.findByIdAndProjectId(collection.id, personalProjectId, {}),
				).resolves.toBeNull();
			});

			it('returns the existing private collection on a second insert', async () => {
				const agent = await createAgent({ projectId });
				const params = privateCollectionParams(agent, await personalProjectIdOf(agent));
				const first = await insertPrivate(params);

				const second = await insertPrivate({ ...params, slug: 'another_slug' });

				expect(second.id).toBe(first.id);
				expect(second.slug).toBe(params.slug);
				expect(await collectionTable.countBy({ agentId: agent.id })).toBe(1);
				expect(await shareTable.countBy({ knowledgeCollectionId: first.id })).toBe(1);
			});

			it('keeps one private collection when two first inserts run at the same time', async () => {
				const agent = await createAgent({ projectId });
				const params = privateCollectionParams(agent, await personalProjectIdOf(agent));

				const [first, second] = await Promise.all([
					insertPrivate(params),
					insertPrivate({ ...params, slug: 'second_slug' }),
				]);

				expect(first.id).toBeDefined();
				expect(second.id).toBe(first.id);
				expect(await collectionTable.countBy({ agentId: agent.id })).toBe(1);
				expect(await shareTable.countBy({ knowledgeCollectionId: first.id })).toBe(1);
			});

			it('throws not found when the agent or the project does not exist', async () => {
				const agent = await createAgent({ projectId });
				const params = privateCollectionParams(agent, await personalProjectIdOf(agent));

				await expect(
					collectionRepo.insertPrivateIfMissing({ ...params, agentId: 'missing-agent' }, {}),
				).rejects.toThrow(NotFoundError);
				await expect(
					collectionRepo.insertPrivateIfMissing({ ...params, projectId: 'missing-project' }, {}),
				).rejects.toThrow(NotFoundError);
				expect(await collectionTable.countBy({ agentId: agent.id })).toBe(0);
			});

			it('reports a taken slug and inserts nothing', async () => {
				const agent = await createAgent({ projectId });
				const params = privateCollectionParams(agent, await personalProjectIdOf(agent));
				await createCollection({ slug: params.slug });

				await expect(collectionRepo.insertPrivateIfMissing(params, {})).resolves.toEqual({
					status: 'slug_taken',
				});

				expect(await collectionTable.countBy({ agentId: agent.id })).toBe(0);
				await expect(collectionRepo.findPrivateByAgentId(agent.id, {})).resolves.toBeNull();
			});

			it('reports a taken name over a taken slug, because a new slug does not free the name', async () => {
				const agent = await createAgent({ projectId });
				const personalProjectId = await personalProjectIdOf(agent);
				const params = privateCollectionParams(agent, personalProjectId);
				await createCollection({ name: params.name, projectId: personalProjectId });

				await expect(collectionRepo.insertPrivateIfMissing(params, {})).resolves.toEqual({
					status: 'name_taken',
				});
				await expect(
					collectionRepo.insertPrivateIfMissing({ ...params, slug: 'another_slug' }, {}),
				).resolves.toEqual({ status: 'name_taken' });
				await createCollection({ slug: params.slug });
				await expect(collectionRepo.insertPrivateIfMissing(params, {})).resolves.toEqual({
					status: 'name_taken',
				});

				expect(await collectionTable.countBy({ agentId: agent.id })).toBe(0);
			});

			it('locks and deletes the private collection of the agent only', async () => {
				const agent = await createAgent({ projectId });
				const otherAgent = await createAgent({ projectId });
				const privateId = await createPrivateCollection(agent);
				const otherPrivateId = await createPrivateCollection(otherAgent);
				await shareTable.insert({
					knowledgeCollectionId: privateId,
					projectId: await personalProjectIdOf(agent),
					role: 'knowledgeCollection:owner',
				});
				await fileRepo.saveUploadedFile(fileParams(privateId, 'own.txt'), {});

				await Container.get(TransactionRunner).run({}, async (ctx) => {
					await expect(collectionRepo.lockPrivateByAgentId(agent.id, ctx)).resolves.toBe(true);
					await expect(collectionRepo.lockPrivateByAgentId('missing-agent', ctx)).resolves.toBe(
						false,
					);
					await collectionRepo.deletePrivateByAgentId(agent.id, ctx);
				});

				expect(await collectionTable.existsBy({ id: privateId })).toBe(false);
				expect(await collectionTable.existsBy({ id: otherPrivateId })).toBe(true);
				expect(await fileTable.countBy({ knowledgeCollectionId: privateId })).toBe(0);
				expect(await shareTable.countBy({ knowledgeCollectionId: privateId })).toBe(0);
			});
		});
	});

	describe('KnowledgeCollectionFileRepository', () => {
		it('saves a file and lists the files of a collection in upload order', async () => {
			const collectionId = await createCollection();
			const otherCollectionId = await createCollection();
			const first = await fileRepo.saveUploadedFile(fileParams(collectionId, 'first.txt'), {});
			await fileTable.update(first.id, { createdAt: new Date('2020-01-01T00:00:00.000Z') });
			const second = await fileRepo.saveUploadedFile(fileParams(collectionId, 'second.txt'), {});
			await fileRepo.saveUploadedFile(fileParams(otherCollectionId, 'other.txt'), {});

			expect(first).toBeInstanceOf(KnowledgeFile);
			const files = await fileRepo.findByCollectionId(collectionId, {});

			expect(files.map((file) => file.id)).toEqual([first.id, second.id]);
			expect(files[1]).toMatchObject({ name: 'second.txt', fileSizeBytes: 10 });
		});

		it('lists the files of several collections, grouped by collection in upload order', async () => {
			const firstCollectionId = await createCollection();
			const secondCollectionId = await createCollection();
			await fileRepo.saveUploadedFile(fileParams(await createCollection(), 'other.txt'), {});
			const [earlierId, laterId] = [firstCollectionId, secondCollectionId].sort();
			const laterFirst = await fileRepo.saveUploadedFile(fileParams(laterId, 'first.txt'), {});
			await fileTable.update(laterFirst.id, { createdAt: new Date('2020-01-01T00:00:00.000Z') });
			const laterSecond = await fileRepo.saveUploadedFile(fileParams(laterId, 'second.txt'), {});
			const earlier = await fileRepo.saveUploadedFile(fileParams(earlierId, 'only.txt'), {});

			const files = await fileRepo.findByCollectionIds([firstCollectionId, secondCollectionId], {});

			expect(files.map((file) => file.id)).toEqual([earlier.id, laterFirst.id, laterSecond.id]);
			await expect(fileRepo.findByCollectionIds([], {})).resolves.toEqual([]);
		});

		it('rejects a second file with the same name in one collection', async () => {
			const collectionId = await createCollection();
			await fileRepo.saveUploadedFile(fileParams(collectionId, 'same.txt'), {});

			const error = await fileRepo
				.saveUploadedFile(fileParams(collectionId, 'same.txt'), {})
				.catch((caught: unknown) => caught);

			expect(isUniqueConstraintError(error)).toBe(true);
			expect(await fileTable.countBy({ knowledgeCollectionId: collectionId })).toBe(1);
		});

		it('accepts the same file name in another collection', async () => {
			const collectionId = await createCollection();
			const otherCollectionId = await createCollection();
			await fileRepo.saveUploadedFile(fileParams(collectionId, 'same.txt'), {});

			await expect(
				fileRepo.saveUploadedFile(fileParams(otherCollectionId, 'same.txt'), {}),
			).resolves.toMatchObject({ name: 'same.txt' });
		});

		it('finds and deletes a file only in its own collection', async () => {
			const collectionId = await createCollection();
			const otherCollectionId = await createCollection();
			const file = await fileRepo.saveUploadedFile(fileParams(collectionId, 'file.txt'), {});

			await expect(
				fileRepo.findByIdAndCollectionId({ fileId: file.id, collectionId: otherCollectionId }, {}),
			).resolves.toBeNull();
			await fileRepo.deleteByIdAndCollectionId(
				{ fileId: file.id, collectionId: otherCollectionId },
				{},
			);
			await expect(
				fileRepo.findByIdAndCollectionId({ fileId: file.id, collectionId }, {}),
			).resolves.toMatchObject({ id: file.id });

			await fileRepo.deleteByIdAndCollectionId({ fileId: file.id, collectionId }, {});

			await expect(
				fileRepo.findByIdAndCollectionId({ fileId: file.id, collectionId }, {}),
			).resolves.toBeNull();
		});

		describe('the files of the private collection of an agent', () => {
			let agent: ProjectAgent;
			let otherAgent: ProjectAgent;
			let privateId: string;
			let otherPrivateId: string;
			let sharedId: string;

			beforeEach(async () => {
				agent = await createAgent({ projectId });
				otherAgent = await createAgent({ projectId });
				privateId = await createPrivateCollection(agent);
				otherPrivateId = await createPrivateCollection(otherAgent);
				sharedId = await createCollection();
				await dependencyTable.insert({ agentId: agent.id, knowledgeCollectionId: sharedId });
			});

			it('lists the files of the private collection in upload order, and nothing else', async () => {
				await expect(fileRepo.findByAgentId(agent.id, {})).resolves.toEqual([]);
				expect(await fileRepo.hasFilesByAgentId(agent.id, {})).toBe(false);
				await fileRepo.saveUploadedFile(fileParams(otherPrivateId, 'other-agent.txt'), {});
				await fileRepo.saveUploadedFile(fileParams(sharedId, 'shared.txt'), {});
				const first = await fileRepo.saveUploadedFile(fileParams(privateId, 'first.txt'), {});
				await fileTable.update(first.id, { createdAt: new Date('2020-01-01T00:00:00.000Z') });
				const second = await fileRepo.saveUploadedFile(fileParams(privateId, 'second.txt'), {});

				const files = await fileRepo.findByAgentId(agent.id, {});

				expect(files.map((file) => file.id)).toEqual([first.id, second.id]);
				expect(files[0]).toBeInstanceOf(KnowledgeFile);
				expect(await fileRepo.hasFilesByAgentId(agent.id, {})).toBe(true);
				await expect(fileRepo.findByAgentId('agent-without-collection', {})).resolves.toEqual([]);
			});

			it('finds and deletes a file of the private collection of the agent only', async () => {
				const own = await fileRepo.saveUploadedFile(fileParams(privateId, 'own.txt'), {});
				const shared = await fileRepo.saveUploadedFile(fileParams(sharedId, 'shared.txt'), {});

				await expect(
					fileRepo.findByIdAndAgentId({ fileId: own.id, agentId: agent.id }, {}),
				).resolves.toMatchObject({ id: own.id, knowledgeCollectionId: privateId });
				await expect(
					fileRepo.findByIdAndAgentId({ fileId: own.id, agentId: otherAgent.id }, {}),
				).resolves.toBeNull();
				await expect(
					fileRepo.findByIdAndAgentId({ fileId: shared.id, agentId: agent.id }, {}),
				).resolves.toBeNull();

				await fileRepo.deleteByIdAndAgentId({ fileId: own.id, agentId: otherAgent.id }, {});
				await fileRepo.deleteByIdAndAgentId({ fileId: shared.id, agentId: agent.id }, {});
				expect(await fileTable.countBy({ id: In([own.id, shared.id]) })).toBe(2);

				await fileRepo.deleteByIdAndAgentId({ fileId: own.id, agentId: agent.id }, {});

				expect(await fileTable.existsBy({ id: own.id })).toBe(false);
				expect(await fileTable.existsBy({ id: shared.id })).toBe(true);
			});

			it('reads the storage references and the totals of the private collection', async () => {
				const own = fileParams(privateId, 'own.txt');
				await fileRepo.saveUploadedFile(own, {});
				await fileRepo.saveUploadedFile(
					{ ...fileParams(privateId, 'more.txt'), fileSizeBytes: 5 },
					{},
				);
				await fileRepo.saveUploadedFile(fileParams(otherPrivateId, 'other-agent.txt'), {});
				await fileRepo.saveUploadedFile(fileParams(sharedId, 'shared.txt'), {});

				const references = await fileRepo.findStorageReferencesByAgentId(agent.id, {});
				const totals = await fileRepo.getTotalsByAgentIds(
					[agent.id, otherAgent.id, 'agent-without-collection'],
					{},
				);

				expect(references).toHaveLength(2);
				expect(references).toContainEqual({ storedAt: own.storedAt, storageKey: own.storageKey });
				expect(totals.get(agent.id)).toEqual({ fileCount: 2, totalBytes: 15 });
				expect(totals.get(otherAgent.id)).toEqual({ fileCount: 1, totalBytes: 10 });
				expect(totals.has('agent-without-collection')).toBe(false);
				await expect(fileRepo.getTotalsByAgentIds([], {})).resolves.toEqual(new Map());
			});
		});
	});
});
