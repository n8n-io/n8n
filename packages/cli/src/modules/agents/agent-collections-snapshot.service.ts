import { Service } from '@n8n/di';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';

import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import { KnowledgeCollectionRepository } from '@/modules/knowledge/repositories/knowledge-collection.repository';
import {
	KnowledgeFileRepository,
	type KnowledgeFileTotals,
} from '@/modules/knowledge/repositories/knowledge-file.repository';

import { AgentRepository } from './repositories/agent.repository';
import { average, max, median } from './utils/number-stats';
import { pagesAfterId } from './utils/pages-after-id';

const PAGE_SIZE = 500;

export type CollectionsSnapshot = InferTelemetryProps<
	typeof TELEMETRY_EVENT.AGENTS.KNOWLEDGE_COLLECTIONS_SNAPSHOT
>;

interface CollectionStats {
	fileCounts: number[];
	bytes: number[];
	agentCounts: number[];
	publishedAgentCounts: number[];
	withDescription: number;
}

interface AgentStats {
	collectionCounts: number[];
	ownFileCounts: number[];
	vectorStoreCounts: number[];
	withCollections: number;
	publishedWithCollections: number;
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

		const agents = await this.collectAgentStats(isModuleActive, signal);
		const withCollections = agents.collectionCounts;
		const withOwnFiles = agents.ownFileCounts;

		return {
			collections_enabled: collectionsEnabled,
			collection_count: collectionCount,
			files_in_collections_count: sum(collections.fileCounts),
			files_per_collection_count_max: max(collections.fileCounts),
			files_per_collection_count_median: median(collections.fileCounts),
			files_per_collection_count_avg: average(collections.fileCounts),
			empty_collection_count: collections.fileCounts.filter((count) => count === 0).length,
			total_bytes_in_collections: sum(collections.bytes),
			bytes_per_collection_max: max(collections.bytes),
			bytes_per_collection_median: median(collections.bytes),
			bytes_per_collection_avg: average(collections.bytes),
			collections_with_description_count: collections.withDescription,
			agents_per_collection_count_max: max(collections.agentCounts),
			agents_per_collection_count_median: median(collections.agentCounts),
			collections_on_no_agent_count: collections.agentCounts.filter((count) => count === 0).length,
			collections_on_multiple_agents_count: collections.agentCounts.filter((count) => count >= 2)
				.length,
			published_agents_per_collection_count_max: max(collections.publishedAgentCounts),
			published_agents_per_collection_count_median: median(collections.publishedAgentCounts),
			agents_with_collections_count: agents.withCollections,
			published_agents_with_collections_count: agents.publishedWithCollections,
			collections_per_agent_count_max: max(withCollections),
			collections_per_agent_count_median: median(withCollections),
			agents_with_own_files_count: withOwnFiles.length,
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
			withDescription: 0,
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

				stats.fileCounts.push(files?.fileCount ?? 0);
				stats.bytes.push(files?.totalFileSizeBytes ?? 0);
				stats.agentCounts.push(agents?.agentCount ?? 0);
				stats.publishedAgentCounts.push(agents?.publishedAgentCount ?? 0);
				if (collection.hasDescription) stats.withDescription++;
			}
		}

		return stats;
	}

	private async collectAgentStats(
		isModuleActive: boolean,
		signal?: AbortSignal,
	): Promise<AgentStats> {
		const stats: AgentStats = {
			collectionCounts: [],
			ownFileCounts: [],
			vectorStoreCounts: [],
			withCollections: 0,
			publishedWithCollections: 0,
		};

		for await (const page of pagesAfterId(
			async (afterId, limit) =>
				await this.agentRepository.findUnarchivedVectorStoreCountsPage(afterId, limit),
			(agent) => agent.agentId,
			PAGE_SIZE,
			signal,
		)) {
			const agentIds = page.map((agent) => agent.agentId);
			const [fileTotals, collectionCounts] = isModuleActive
				? await Promise.all([
						this.knowledgeFileRepository.getKnowledgeTotalsByAgentIds(agentIds, {}),
						this.knowledgeCollectionRepository.countByAgentIds(agentIds, {}),
					])
				: [new Map<string, KnowledgeFileTotals>(), new Map<string, number>()];

			for (const agent of page) {
				const collectionCount = collectionCounts.get(agent.agentId) ?? 0;
				const ownFileCount = fileTotals.get(agent.agentId)?.fileCount ?? 0;

				if (collectionCount > 0) {
					stats.collectionCounts.push(collectionCount);
					stats.withCollections++;
					if (agent.published) stats.publishedWithCollections++;
				}
				if (ownFileCount > 0) stats.ownFileCounts.push(ownFileCount);
				if (agent.vectorStoreCount > 0) stats.vectorStoreCounts.push(agent.vectorStoreCount);
			}
		}

		return stats;
	}
}

function sum(values: number[]): number {
	return values.reduce((total, value) => total + value, 0);
}
