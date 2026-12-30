import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import type { KnowledgeFileStorageReference } from '../files/knowledge-file-store';

/** Reads storage references even when the module has not registered its entities. */
@Service()
export class KnowledgeFileCleanupRepository {
	constructor(private readonly dataSource: DataSource) {}

	async findStorageReferencesByAgentId(agentId: string): Promise<KnowledgeFileStorageReference[]> {
		const { driver } = this.dataSource;

		return await this.dataSource
			.createQueryBuilder()
			.select(driver.escape('storedAt'), 'storedAt')
			.addSelect(driver.escape('storageKey'), 'storageKey')
			.from(this.tableName('agent_files'), 'file')
			.where(`${driver.escape('agentId')} = :agentId`, { agentId })
			.getRawMany<KnowledgeFileStorageReference>();
	}

	/** The files of the private collection of the agent. */
	async findPrivateCollectionStorageReferencesByAgentId(
		agentId: string,
	): Promise<KnowledgeFileStorageReference[]> {
		const { driver } = this.dataSource;
		const privateCollectionIds = this.dataSource
			.createQueryBuilder()
			.subQuery()
			.select(driver.escape('id'))
			.from(this.tableName('knowledge_collection'), 'collection')
			.where(`${driver.escape('agentId')} = :agentId`)
			.andWhere(`${driver.escape('kind')} = :kind`)
			.getQuery();

		return await this.dataSource
			.createQueryBuilder()
			.select(driver.escape('storedAt'), 'storedAt')
			.addSelect(driver.escape('storageKey'), 'storageKey')
			.from(this.tableName('knowledge_file'), 'file')
			.where(`${driver.escape('knowledgeCollectionId')} IN ${privateCollectionIds}`, {
				agentId,
				kind: 'agent',
			})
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
