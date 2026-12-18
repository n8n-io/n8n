import { Service } from '@n8n/di';

import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';
import {
	KnowledgeFileRepository,
	type KnowledgeFileTotals,
} from '@/modules/knowledge/repositories/knowledge-file.repository';

import { AgentRepository, type PublishedAgentVectorStores } from './repositories/agent.repository';
import { pagesAfterId } from './utils/pages-after-id';

const PAGE_SIZE = 500;

export interface AgentKnowledgeSnapshot {
	collections_enabled: boolean;
	published_agent_count: number;
	published_with_files_count: number;
	published_with_vector_stores_count: number;
	published_with_both_count: number;
	knowledge_file_count: number;
	knowledge_total_bytes: number;
	vector_store_count: number;
	vector_store_providers: Record<string, number>;
}

/** Counts the knowledge that the published agents of this instance use. */
@Service()
export class AgentKnowledgeSnapshotService {
	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly knowledgeFileRepository: KnowledgeFileRepository,
		private readonly knowledgeAvailabilityService: KnowledgeAvailabilityService,
	) {}

	/** Stops reading pages once `signal` aborts. The counts are then incomplete. */
	async collect(signal?: AbortSignal): Promise<AgentKnowledgeSnapshot> {
		const snapshot = emptySnapshot(await this.knowledgeAvailabilityService.isCollectionsEnabled());

		for await (const page of pagesAfterId(
			async (afterId, limit) =>
				await this.agentRepository.findPublishedVectorStoreProvidersPage(afterId, limit),
			(agent) => agent.agentId,
			PAGE_SIZE,
			signal,
		)) {
			const agentIds = page.map((agent) => agent.agentId);
			const totalsByAgentId = await this.readFileTotals(agentIds);

			for (const agent of page) {
				const fileTotals = totalsByAgentId.get(agent.agentId);
				addAgentDataToSnapshot(snapshot, agent, fileTotals);
			}
		}

		return snapshot;
	}

	/** With the knowledge module off no file is reachable, so the snapshot counts none. */
	private async readFileTotals(agentIds: string[]): Promise<Map<string, KnowledgeFileTotals>> {
		if (!this.knowledgeAvailabilityService.isModuleActive()) {
			return new Map();
		}

		return await this.knowledgeFileRepository.getKnowledgeTotalsByAgentIds(agentIds, {});
	}
}

function emptySnapshot(collectionsEnabled: boolean): AgentKnowledgeSnapshot {
	return {
		collections_enabled: collectionsEnabled,
		published_agent_count: 0,
		published_with_files_count: 0,
		published_with_vector_stores_count: 0,
		published_with_both_count: 0,
		knowledge_file_count: 0,
		knowledge_total_bytes: 0,
		vector_store_count: 0,
		vector_store_providers: {},
	};
}

function addAgentDataToSnapshot(
	snapshot: AgentKnowledgeSnapshot,
	{ vectorStoreProviders }: PublishedAgentVectorStores,
	fileTotals: KnowledgeFileTotals | undefined,
) {
	const hasFiles = fileTotals !== undefined && fileTotals.fileCount > 0;
	const hasVectorStores = vectorStoreProviders.length > 0;

	snapshot.published_agent_count++;

	if (hasFiles) {
		snapshot.published_with_files_count++;
		snapshot.knowledge_file_count += fileTotals.fileCount;
		snapshot.knowledge_total_bytes += fileTotals.totalBytes;
	}

	if (hasVectorStores) {
		snapshot.published_with_vector_stores_count++;
		snapshot.vector_store_count += vectorStoreProviders.length;
	}

	if (hasFiles && hasVectorStores) {
		snapshot.published_with_both_count++;
	}

	for (const provider of vectorStoreProviders) {
		snapshot.vector_store_providers[provider] =
			(snapshot.vector_store_providers[provider] ?? 0) + 1;
	}
}
