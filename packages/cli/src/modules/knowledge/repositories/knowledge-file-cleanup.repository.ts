import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import type { KnowledgeFileStorageReference } from '../files/knowledge-file-store';

/** Reads storage references even when the module has not registered its entities. */
@Service()
export class KnowledgeFileCleanupRepository {
	constructor(private readonly dataSource: DataSource) {}

	/**
	 * The files of the agent in `agent_files` and in its private collection. Both
	 * are read, whatever the collections flag says: a file uploaded while the flag
	 * was on still has content.
	 */
	async findStorageReferencesByAgentId(agentId: string): Promise<KnowledgeFileStorageReference[]> {
		const [agentFiles, privateCollectionFiles] = await Promise.all([
			this.findAgentFileReferences(agentId),
			this.findPrivateCollectionFileReferences(agentId),
		]);

		return [...agentFiles, ...privateCollectionFiles];
	}

	private async findAgentFileReferences(agentId: string): Promise<KnowledgeFileStorageReference[]> {
		const { driver } = this.dataSource;

		return await this.dataSource
			.createQueryBuilder()
			.select(driver.escape('storedAt'), 'storedAt')
			.addSelect(driver.escape('storageKey'), 'storageKey')
			.from(this.tableName('agent_files'), 'file')
			.where(`${driver.escape('agentId')} = :agentId`, { agentId })
			.getRawMany<KnowledgeFileStorageReference>();
	}

	private async findPrivateCollectionFileReferences(
		agentId: string,
	): Promise<KnowledgeFileStorageReference[]> {
		const { driver } = this.dataSource;
		// A subquery instead of a join: a schema-qualified table name does not parse as a join target.
		const privateCollectionIds = this.dataSource
			.createQueryBuilder()
			.subQuery()
			.select(driver.escape('id'))
			.from(this.tableName('knowledge_collection'), 'collection')
			.where(`${driver.escape('agentId')} = :agentId`)
			.getQuery();

		return await this.dataSource
			.createQueryBuilder()
			.select(driver.escape('storedAt'), 'storedAt')
			.addSelect(driver.escape('storageKey'), 'storageKey')
			.from(this.tableName('knowledge_file'), 'file')
			.where(`${driver.escape('knowledgeCollectionId')} IN ${privateCollectionIds}`)
			.setParameter('agentId', agentId)
			.getRawMany<KnowledgeFileStorageReference>();
	}

	private tableName(name: string): string {
		const { driver, options } = this.dataSource;

		return driver.buildTableName(
			`${options.entityPrefix ?? ''}${name}`,
			options.type === 'postgres' ? options.schema : undefined,
		);
	}
}
