import { Service } from '@n8n/di';

import { KnowledgeCollectionRepository } from '../repositories/knowledge-collection.repository';

export interface KnowledgeCollectionSnapshotRow {
	id: string;
	fileCount: number;
	totalBytes: number;
}

/** Read-only collection counts for instance telemetry, with no user or project checks. */
@Service()
export class KnowledgeCollectionStatsService {
	constructor(private readonly collectionRepository: KnowledgeCollectionRepository) {}

	async findSnapshotPage(
		afterId: string | null,
		limit: number,
	): Promise<KnowledgeCollectionSnapshotRow[]> {
		const page = await this.collectionRepository.findSharedSnapshotPage(afterId, limit, {});
		if (page.length === 0) return [];

		const totals = await this.collectionRepository.findFileTotals(
			page.map((collection) => collection.id),
			{},
		);

		return page.map(({ id }) => ({
			id,
			fileCount: totals.get(id)?.fileCount ?? 0,
			totalBytes: totals.get(id)?.totalFileSizeBytes ?? 0,
		}));
	}

	async findCollectionIdsByAgentIds(agentIds: string[]): Promise<Map<string, string[]>> {
		return await this.collectionRepository.findCollectionIdsByAgentIds(agentIds, {});
	}
}
