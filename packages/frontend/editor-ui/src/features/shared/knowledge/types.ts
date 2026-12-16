import type { KnowledgeCollectionDto } from '@n8n/api-types';
import type { IconOrEmoji } from '@n8n/design-system';

/** A collection, as the project badge reads it. The API sends no project icon, so the page adds it. */
export type KnowledgeCollectionResource = KnowledgeCollectionDto & {
	resourceType: 'knowledgeCollection';
	homeProject: KnowledgeCollectionDto['homeProject'] & { icon?: IconOrEmoji | null };
};
