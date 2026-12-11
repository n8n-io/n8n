import { z } from 'zod';

import { Z } from '../../zod-class';
import type { KnowledgeCollectionAgentDto } from './knowledge-collection-agent.dto';

export class TransferKnowledgeCollectionDto extends Z.class({
	destinationProjectId: z.string().min(1),
}) {}

/** What a move of the collection to the destination project changes. */
export interface KnowledgeCollectionTransferPreviewDto {
	/** The agents that lose the collection, without archived agents, as the agent count shows. */
	agents: KnowledgeCollectionAgentDto[];
	/** The destination has a collection with the same name, so the move is refused. */
	nameInUse: boolean;
}
