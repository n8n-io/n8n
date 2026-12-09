import { DataSource, type QueryRunner } from '@n8n/typeorm';
import { DriverFactory } from '@n8n/typeorm/driver/DriverFactory';
import { mock } from 'vitest-mock-extended';

import { KnowledgeFileCleanupRepository } from '../knowledge-file-cleanup.repository';

describe('KnowledgeFileCleanupRepository', () => {
	it('reads both tables with the PostgreSQL schema and table prefix, and binds the agent ID without entity metadata', async () => {
		const dataSource = new DataSource({
			type: 'postgres',
			schema: 'knowledge_schema',
			entityPrefix: 'test_',
		});
		dataSource.driver = await DriverFactory.create(dataSource);
		const agentFiles = [{ storedAt: 's3', storageKey: 'agent-key' }];
		const privateCollectionFiles = [{ storedAt: 'fs', storageKey: 'collection-key' }];
		const queryRunner = mock<QueryRunner>();
		queryRunner.query.mockImplementation(async (sql: string) => ({
			records: sql.includes('agent_files') ? agentFiles : privateCollectionFiles,
		}));
		vi.spyOn(dataSource, 'createQueryRunner').mockReturnValue(queryRunner);
		const repository = new KnowledgeFileCleanupRepository(dataSource);
		const agentId = "agent'1";

		expect(dataSource.entityMetadatas).toEqual([]);
		await expect(repository.findStorageReferencesByAgentId(agentId)).resolves.toEqual([
			...agentFiles,
			...privateCollectionFiles,
		]);
		expect(queryRunner.query).toHaveBeenCalledTimes(2);
		expect(queryRunner.query).toHaveBeenCalledWith(
			'SELECT "storedAt" AS "storedAt", "storageKey" AS "storageKey" FROM "knowledge_schema"."test_agent_files" "file" WHERE "agentId" = $1',
			[agentId],
			true,
		);
		expect(queryRunner.query).toHaveBeenCalledWith(
			'SELECT "storedAt" AS "storedAt", "storageKey" AS "storageKey" FROM "knowledge_schema"."test_knowledge_file" "file" WHERE "knowledgeCollectionId" IN (SELECT "id" FROM "knowledge_schema"."test_knowledge_collection" "collection" WHERE "agentId" = $1)',
			[agentId],
			true,
		);
	});
});
