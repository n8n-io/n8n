import type { KnowledgeStorageLimitAgent, KnowledgeStorageLimitMeta } from '@n8n/api-types';
import { BadRequestError } from '@n8n/errors';
import { formatMbOrGb, formatStorageSize } from '@n8n/utils/number/bytes';

import type { KnowledgeUploadFailureReason } from './knowledge-upload.error';

/** The most agent names that the message of a refusal lists. */
const MAX_AGENT_NAMES_IN_MESSAGE = 5;

/**
 * A change to knowledge that a storage limit refuses. The message is what the user
 * sees. `meta` is in the response, so the editor can show the refusal in its own way.
 */
export class KnowledgeStorageLimitError extends BadRequestError {
	constructor(
		message: string,
		readonly meta: KnowledgeStorageLimitMeta,
	) {
		super(message);
	}

	/** The reason for the "User failed agent knowledge upload" event. */
	get reason(): KnowledgeUploadFailureReason {
		return this.meta.scope === 'agents' ? 'agent_total_limit' : 'total_limit';
	}
}

export function collectionStorageLimitError(limitBytes: number): KnowledgeStorageLimitError {
	return new KnowledgeStorageLimitError(
		`Collection limit reached. The total size can't be larger than ${formatMbOrGb(limitBytes)}.`,
		{ limit: 'storage', scope: 'collection', limitBytes },
	);
}

/** What an agent tries to add when its storage limit refuses it. */
export type AgentStorageAddition = 'files' | 'collection';

const ADDITION_SUBJECT: Record<AgentStorageAddition, string> = {
	files: 'These files need',
	collection: 'This collection needs',
};

/** An agent that cannot take `requiredBytes` more, from an upload or from a collection it adds. */
export function agentStorageLimitError({
	limitBytes,
	usedBytes,
	requiredBytes,
	addition,
}: {
	limitBytes: number;
	usedBytes: number;
	requiredBytes: number;
	addition: AgentStorageAddition;
}): KnowledgeStorageLimitError {
	const availableBytes = Math.max(0, limitBytes - usedBytes);
	return new KnowledgeStorageLimitError(
		`Not enough storage. ${ADDITION_SUBJECT[addition]} ${formatStorageSize(requiredBytes, { roundUp: true })}, but this agent has ${formatStorageSize(availableBytes)} left of its ${formatMbOrGb(limitBytes)}. Remove files or collections to make room.`,
		{ limit: 'storage', scope: 'agent', limitBytes, requiredBytes, availableBytes },
	);
}

/** A publish that an agent over its limit cannot do. */
export function agentOverStorageLimitError({
	limitBytes,
	usedBytes,
}: {
	limitBytes: number;
	usedBytes: number;
}): KnowledgeStorageLimitError {
	return new KnowledgeStorageLimitError(
		`This agent is over its ${formatMbOrGb(limitBytes)} storage limit. Remove files or collections to publish.`,
		{ limit: 'storage', scope: 'agentOverLimit', limitBytes, usedBytes },
	);
}

/** An upload to a collection that puts agents over their limit. `usedBytes` is before the upload. */
export function agentsStorageLimitError(
	limitBytes: number,
	agents: KnowledgeStorageLimitAgent[],
): KnowledgeStorageLimitError {
	const count = agents.length === 1 ? '1 agent over its' : `${agents.length} agents over their`;
	const names =
		agents.length <= MAX_AGENT_NAMES_IN_MESSAGE
			? ` Agents: ${agents.map(({ name }) => name).join(', ')}.`
			: '';
	return new KnowledgeStorageLimitError(
		`This upload puts ${count} ${formatMbOrGb(limitBytes)} storage limit.${names}`,
		{ limit: 'storage', scope: 'agents', limitBytes, agents },
	);
}

/** The text of the error result that a knowledge tool returns to the model. It is not thrown. */
export function knowledgeOffOverLimitMessage(limitBytes: number): string {
	return `Knowledge is off: this agent is over its ${formatMbOrGb(limitBytes)} storage limit. Remove files or collections to use it.`;
}
