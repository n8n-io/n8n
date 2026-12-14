import { Service } from '@n8n/di';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';

import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import { KnowledgeCollectionRepository } from '@/modules/knowledge/repositories/knowledge-collection.repository';
import {
	KnowledgeFileRepository,
	type KnowledgeFileTotals,
} from '@/modules/knowledge/repositories/knowledge-file.repository';

import { AgentRepository } from './repositories/agent.repository';
import { max, median } from './utils/number-stats';
import { pagesAfterId } from './utils/pages-after-id';

const PAGE_SIZE = 500;
const MANY_KNOWLEDGE_ITEMS = 50;

/** Inclusive file-count ranges of the size buckets. */
const FILE_COUNT_BUCKETS = [
	[1, 1],
	[2, 5],
	[6, 20],
	[21, 100],
	[101, 500],
	[501, Number.POSITIVE_INFINITY],
] as const;

export type CollectionsSnapshot = InferTelemetryProps<
	typeof TELEMETRY_EVENT.AGENTS.KNOWLEDGE_COLLECTIONS_SNAPSHOT
>;

interface CollectionStats {
	fileCounts: number[];
	bytes: number[];
	agentCounts: number[];
	publishedAgentCounts: number[];
	fileCountByCollectionId: Map<string, number>;
}

interface AgentStats {
	agentCount: number;
	publishedAgentCount: number;
	collectionCounts: number[];
	ownFileCounts: number[];
	vectorStoreCounts: number[];
	withCollections: number;
	withMultipleCollections: number;
	publishedWithCollections: number;
	publishedWithKnowledge: number;
	publishedWithOver50Items: number;
	ownFilesTotal: number;
	ownBytesTotal: number;
}

/** Counts the shared collections of this instance and the knowledge of each agent. */
@Service()
export class AgentCollectionsSnapshotService {
	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly knowledgeFileRepository: KnowledgeFileRepository,
		private readonly knowledgeCollectionRepository: KnowledgeCollectionRepository,
		private readonly knowledgeAvailabilityService: KnowledgeAvailabilityService,
	) {}

	/**
	 * Returns `undefined` when collections are off and the instance has none.
	 * Stops reading pages once `signal` aborts. The counts are then incomplete.
	 */
	async collect(signal?: AbortSignal): Promise<CollectionsSnapshot | undefined> {
		// With the knowledge module off, its tables are not reachable.
		const isModuleActive = this.knowledgeAvailabilityService.isModuleActive();
		const collections = await this.collectCollectionStats(isModuleActive, signal);
		const collectionsEnabled = await this.knowledgeAvailabilityService.isCollectionsEnabled();
		const collectionCount = collections.fileCounts.length;

		if (!collectionsEnabled && collectionCount === 0) {
			return undefined;
		}

		const agents = await this.collectAgentStats(isModuleActive, collections, signal);
		const withCollections = agents.collectionCounts;
		const withOwnFiles = agents.ownFileCounts;
		const [filesIn1, filesIn2To5, filesIn6To20, filesIn21To100, filesIn101To500, filesOver500] =
			countByFileBuckets(collections.fileCounts);

		return {
			collections_enabled: collectionsEnabled,
			agent_count: agents.agentCount,
			published_agent_count: agents.publishedAgentCount,
			collection_count: collectionCount,
			files_in_collections_count: sum(collections.fileCounts),
			files_per_collection_count_max: max(collections.fileCounts),
			files_per_collection_count_median: median(collections.fileCounts),
			empty_collection_count: collections.fileCounts.filter((count) => count === 0).length,
			collections_with_1_file_count: filesIn1,
			collections_with_2_to_5_files_count: filesIn2To5,
			collections_with_6_to_20_files_count: filesIn6To20,
			collections_with_21_to_100_files_count: filesIn21To100,
			collections_with_101_to_500_files_count: filesIn101To500,
			collections_with_over_500_files_count: filesOver500,
			total_bytes_in_collections: sum(collections.bytes),
			bytes_per_collection_max: max(collections.bytes),
			bytes_per_collection_median: median(collections.bytes),
			agents_per_collection_count_sum: sum(collections.agentCounts),
			agents_per_collection_count_max: max(collections.agentCounts),
			agents_per_collection_count_median: median(collections.agentCounts),
			collections_on_no_agent_count: collections.agentCounts.filter((count) => count === 0).length,
			collections_on_multiple_agents_count: collections.agentCounts.filter((count) => count >= 2)
				.length,
			collections_on_published_agent_count: collections.publishedAgentCounts.filter(
				(count) => count >= 1,
			).length,
			collections_on_multiple_published_agents_count: collections.publishedAgentCounts.filter(
				(count) => count >= 2,
			).length,
			published_agents_per_collection_count_max: max(collections.publishedAgentCounts),
			published_agents_per_collection_count_median: median(collections.publishedAgentCounts),
			agents_with_collections_count: agents.withCollections,
			agents_with_multiple_collections_count: agents.withMultipleCollections,
			published_agents_with_collections_count: agents.publishedWithCollections,
			collections_per_agent_count_max: max(withCollections),
			collections_per_agent_count_median: median(withCollections),
			published_agents_with_knowledge_count: agents.publishedWithKnowledge,
			published_agents_with_over_50_knowledge_items_count: agents.publishedWithOver50Items,
			agents_with_own_files_count: withOwnFiles.length,
			own_files_in_agents_count: agents.ownFilesTotal,
			total_bytes_in_own_files: agents.ownBytesTotal,
			own_files_per_agent_count_max: max(withOwnFiles),
			own_files_per_agent_count_median: median(withOwnFiles),
			agents_with_own_vector_stores_count: agents.vectorStoreCounts.length,
			own_vector_stores_per_agent_count_max: max(agents.vectorStoreCounts),
		};
	}

	private async collectCollectionStats(
		isModuleActive: boolean,
		signal?: AbortSignal,
	): Promise<CollectionStats> {
		const stats: CollectionStats = {
			fileCounts: [],
			bytes: [],
			agentCounts: [],
			publishedAgentCounts: [],
			fileCountByCollectionId: new Map(),
		};

		if (!isModuleActive) return stats;

		for await (const page of pagesAfterId(
			async (afterId, limit) =>
				await this.knowledgeCollectionRepository.findSharedSnapshotPage(afterId, limit, {}),
			(collection) => collection.id,
			PAGE_SIZE,
			signal,
		)) {
			const collectionIds = page.map((collection) => collection.id);
			const [fileTotals, agentCounts] = await Promise.all([
				this.knowledgeCollectionRepository.findFileTotals(collectionIds, {}),
				this.agentRepository.countUnarchivedAndPublishedByKnowledgeCollection(collectionIds),
			]);

			for (const collection of page) {
				const files = fileTotals.get(collection.id);
				const agents = agentCounts.get(collection.id);

				const fileCount = files?.fileCount ?? 0;

				stats.fileCounts.push(fileCount);
				stats.fileCountByCollectionId.set(collection.id, fileCount);
				stats.bytes.push(files?.totalFileSizeBytes ?? 0);
				stats.agentCounts.push(agents?.agentCount ?? 0);
				stats.publishedAgentCounts.push(agents?.publishedAgentCount ?? 0);
			}
		}

		return stats;
	}

	private async collectAgentStats(
		isModuleActive: boolean,
		collections: CollectionStats,
		signal?: AbortSignal,
	): Promise<AgentStats> {
		const stats: AgentStats = {
			agentCount: 0,
			publishedAgentCount: 0,
			collectionCounts: [],
			ownFileCounts: [],
			vectorStoreCounts: [],
			withCollections: 0,
			withMultipleCollections: 0,
			publishedWithCollections: 0,
			publishedWithKnowledge: 0,
			publishedWithOver50Items: 0,
			ownFilesTotal: 0,
			ownBytesTotal: 0,
		};

		for await (const page of pagesAfterId(
			async (afterId, limit) =>
				await this.agentRepository.findUnarchivedVectorStoreCountsPage(afterId, limit),
			(agent) => agent.agentId,
			PAGE_SIZE,
			signal,
		)) {
			const agentIds = page.map((agent) => agent.agentId);
			const [fileTotals, collectionIdsByAgentId] = isModuleActive
				? await Promise.all([
						this.knowledgeFileRepository.getKnowledgeTotalsByAgentIds(agentIds, {}),
						this.knowledgeCollectionRepository.findCollectionIdsByAgentIds(agentIds, {}),
					])
				: [new Map<string, KnowledgeFileTotals>(), new Map<string, string[]>()];

			for (const agent of page) {
				const collectionIds = collectionIdsByAgentId.get(agent.agentId) ?? [];
				const collectionCount = collectionIds.length;
				const ownFileCount = fileTotals.get(agent.agentId)?.fileCount ?? 0;
				const ownBytes = fileTotals.get(agent.agentId)?.totalBytes ?? 0;

				stats.agentCount++;
				if (agent.published) stats.publishedAgentCount++;
				stats.ownFilesTotal += ownFileCount;
				stats.ownBytesTotal += ownBytes;

				if (collectionCount > 0) {
					stats.collectionCounts.push(collectionCount);
					stats.withCollections++;
					if (agent.published) stats.publishedWithCollections++;
				}
				if (collectionCount >= 2) stats.withMultipleCollections++;
				if (ownFileCount > 0) stats.ownFileCounts.push(ownFileCount);
				if (agent.vectorStoreCount > 0) stats.vectorStoreCounts.push(agent.vectorStoreCount);

				if (!agent.published) continue;

				if (ownFileCount > 0 || agent.vectorStoreCount > 0 || collectionCount > 0) {
					stats.publishedWithKnowledge++;
				}
				const items =
					ownFileCount +
					sum(collectionIds.map((id) => collections.fileCountByCollectionId.get(id) ?? 0));
				if (items > MANY_KNOWLEDGE_ITEMS) stats.publishedWithOver50Items++;
			}
		}

		return stats;
	}
}

function sum(values: number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

function countByFileBuckets(fileCounts: number[]): number[] {
	return FILE_COUNT_BUCKETS.map(
		([min, maxCount]) => fileCounts.filter((count) => count >= min && count <= maxCount).length,
	);
}
