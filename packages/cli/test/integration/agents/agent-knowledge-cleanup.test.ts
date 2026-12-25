import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { BinaryDataRepository, ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { FsByteStoreService, StorageConfig } from 'n8n-core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { v4 as uuid } from 'uuid';

import { createAgent as createTestAgent } from '@test-integration/db/agents';

import { AgentKnowledgeService } from '@/modules/agents/agent-knowledge.service';
import { AgentsService } from '@/modules/agents/agents.service';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { AgentFile } from '@/modules/knowledge/entities';
import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import { ProjectService } from '@/services/project.service.ee';

import { createOwner } from '../shared/db/users';

describe('Knowledge cleanup with the module disabled', () => {
	let dataSource: DataSource;
	let fileTable: string;
	let collectionTable: string;
	let collectionFileTable: string;
	let agents: AgentRepository;
	let binaryData: BinaryDataRepository;
	let fsByteStore: FsByteStoreService;
	let storagePath: string;

	beforeAll(async () => {
		storagePath = await mkdtemp(join(tmpdir(), 'knowledge-cleanup-'));
		Container.get(StorageConfig).storagePath = storagePath;
		fsByteStore = Container.get(FsByteStoreService);
		await testModules.loadModules(['agents']);
		await testDb.init();
		dataSource = Container.get(DataSource);
		const { driver, options } = dataSource;
		const tableName = (name: string) =>
			driver.buildTableName(
				`${options.entityPrefix ?? ''}${name}`,
				options.type === 'postgres' ? options.schema : undefined,
			);
		fileTable = tableName('agent_files');
		collectionTable = tableName('knowledge_collection');
		collectionFileTable = tableName('knowledge_file');
		agents = Container.get(AgentRepository);
		binaryData = Container.get(BinaryDataRepository);
	});

	beforeEach(() => {
		expect(Container.get(KnowledgeAvailabilityService).isModuleActive()).toBe(false);
		expect(dataSource.hasMetadata(AgentFile)).toBe(false);
		vi.spyOn(Container.get(AgentKnowledgeService), 'destroyKnowledgeSandbox').mockResolvedValue();
	});

	afterEach(() => vi.restoreAllMocks());

	afterAll(async () => {
		await testDb.terminate();
		await rm(storagePath, { recursive: true, force: true });
	});

	async function storeContent(storedAt: 'db' | 'fs', fileId: string, storageKey: string) {
		const content = Buffer.from(`Stored knowledge ${fileId}`);
		if (storedAt === 'db') {
			await binaryData.insert({
				fileId: storageKey,
				sourceType: 'agent_file',
				sourceId: fileId,
				data: content,
				mimeType: 'text/plain',
				fileName: 'notes.txt',
				fileSize: content.length,
			});
		} else {
			await fsByteStore.write(storageKey, content);
		}
		return { storedAt, storageKey, content };
	}

	/** An agent with one file in `agent_files` and one in its private collection. */
	async function createAgentWithFiles(projectId: string, storedAt: 'db' | 'fs') {
		const agent = await createTestAgent({
			name: 'Knowledge agent',
			projectId,
			schema: null,
			integrations: [],
		});

		const fileId = generateNanoId();
		const agentFile = await storeContent(
			storedAt,
			fileId,
			storedAt === 'db' ? uuid() : `agents/${agent.id}/knowledge-files/${fileId}/content`,
		);
		await dataSource
			.createQueryBuilder()
			.insert()
			.into(fileTable)
			.values({
				id: fileId,
				agentId: agent.id,
				storedAt,
				storageKey: agentFile.storageKey,
				fileName: 'notes.txt',
				mimeType: 'text/plain',
				fileSizeBytes: agentFile.content.length,
			})
			.execute();

		const { id: personalProjectId } = await Container.get(
			ProjectRepository,
		).getPersonalProjectForUserOrFail(agent.identityId);
		const collectionId = generateNanoId();
		await dataSource
			.createQueryBuilder()
			.insert()
			.into(collectionTable)
			.values({
				id: collectionId,
				name: `agent-${agent.id}`,
				slug: `agent_${collectionId}`.toLowerCase(),
				kind: 'agent',
				projectId: personalProjectId,
				agentId: agent.id,
				isGlobal: false,
			})
			.execute();
		const privateFileId = generateNanoId();
		const privateFile = await storeContent(
			storedAt,
			privateFileId,
			storedAt === 'db'
				? uuid()
				: `knowledge-collections/${collectionId}/files/${privateFileId}/content`,
		);
		await dataSource
			.createQueryBuilder()
			.insert()
			.into(collectionFileTable)
			.values({
				id: privateFileId,
				knowledgeCollectionId: collectionId,
				name: 'private.txt',
				storedAt,
				storageKey: privateFile.storageKey,
				mimeType: 'text/plain',
				fileSizeBytes: privateFile.content.length,
			})
			.execute();

		return { agentId: agent.id, files: [agentFile, privateFile] };
	}

	async function storedContent(file: { storedAt: 'db' | 'fs'; storageKey: string }) {
		return file.storedAt === 'db'
			? await binaryData.findContentByFileId(file.storageKey)
			: await fsByteStore.read(file.storageKey);
	}

	/** The rows of the files and the private collection of the agent. */
	async function rowsForAgent(agentId: string) {
		const where = `${dataSource.driver.escape('agentId')} = :agentId`;
		const count = async (table: string) =>
			(
				await dataSource
					.createQueryBuilder()
					.select('id')
					.from(table, 'row')
					.where(where, { agentId })
					.getRawMany()
			).length;
		return { agentFiles: await count(fileTable), collections: await count(collectionTable) };
	}

	async function expectStored(agent: Awaited<ReturnType<typeof createAgentWithFiles>>) {
		expect(await rowsForAgent(agent.agentId)).toEqual({ agentFiles: 1, collections: 1 });
		for (const file of agent.files) {
			expect(await storedContent(file)).toEqual(file.content);
		}
	}

	async function expectDeleted(agent: Awaited<ReturnType<typeof createAgentWithFiles>>) {
		expect(await agents.findById(agent.agentId)).toBeNull();
		expect(await rowsForAgent(agent.agentId)).toEqual({ agentFiles: 0, collections: 0 });
		for (const file of agent.files) {
			expect(await storedContent(file)).toBeNull();
		}
	}

	it.each(['db', 'fs'] as const)(
		'deletes the agent and the %s content of its own and private collection files while preserving another agent in the same project',
		async (storedAt) => {
			const owner = await createOwner();
			const project = await createTeamProject('Agent deletion', owner);
			const deleted = await createAgentWithFiles(project.id, storedAt);
			const kept = await createAgentWithFiles(project.id, storedAt);
			await expectStored(deleted);

			await Container.get(AgentsService).delete(deleted.agentId, owner, project.id);

			await expectDeleted(deleted);
			await expectStored(kept);
		},
	);

	it.each(['db', 'fs'] as const)(
		'deletes the %s content of the own and private collection files of every agent in a project while preserving another project',
		async (storedAt) => {
			const owner = await createOwner();
			const project = await createTeamProject('Deleted project', owner);
			const otherProject = await createTeamProject('Kept project', owner);
			const deleted = [
				await createAgentWithFiles(project.id, storedAt),
				await createAgentWithFiles(project.id, storedAt),
			];
			const kept = await createAgentWithFiles(otherProject.id, storedAt);
			for (const agent of deleted) {
				await expectStored(agent);
			}

			await Container.get(ProjectService).deleteProject(owner, project.id);

			expect(await Container.get(ProjectRepository).findOneBy({ id: project.id })).toBeNull();
			for (const agent of deleted) {
				await expectDeleted(agent);
			}
			await expectStored(kept);
		},
	);
});
