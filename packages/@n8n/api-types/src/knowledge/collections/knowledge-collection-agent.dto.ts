import type { KnowledgeStorageLimitAgent } from '../knowledge-storage-limit.schema';

/** An agent that uses a knowledge collection. */
export interface KnowledgeCollectionAgentDto {
	id: string;
	name: string;
	projectId: string;
}

/**
 * An agent that uses a knowledge collection, with the storage that the agent uses: its own
 * files plus the files of its collections. A storage refusal lists agents in the same shape.
 */
export type KnowledgeCollectionAgentUsageDto = KnowledgeStorageLimitAgent;
