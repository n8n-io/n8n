import type { KnowledgeStorageLimitAgent } from '@n8n/api-types';
import type { OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import { KnowledgeConfig } from '../knowledge.config';
import { KnowledgeAvailabilityService } from '../knowledge-availability.service';
import type { KnowledgeCollectionAgent } from '../knowledge-collection-usage';
import { KnowledgeCollectionUsageProxy } from '../knowledge-collection-usage-proxy';
import { KnowledgeCollectionRepository } from '../repositories/knowledge-collection.repository';
import { KnowledgeFileRepository } from '../repositories/knowledge-file.repository';
import {
	agentOverStorageLimitError,
	agentsStorageLimitError,
	agentStorageLimitError,
	knowledgeOffOverLimitMessage,
} from './knowledge-storage-limit.error';

/**
 * The storage of an agent is its own files plus the files of each collection that it
 * uses. The total is calculated at each check and never stored. The same limit applies
 * to an agent and to a collection (`KnowledgeConfig.maxTotalSizeBytes`).
 *
 * Concurrent writes can put an agent over its limit, because no lock covers all agents
 * of a collection. The rules for an agent that is over its limit handle that state.
 */
@Service()
export class KnowledgeStorageUsageService {
	constructor(
		private readonly fileRepository: KnowledgeFileRepository,
		private readonly collectionRepository: KnowledgeCollectionRepository,
		private readonly collectionUsage: KnowledgeCollectionUsageProxy,
		private readonly availabilityService: KnowledgeAvailabilityService,
		private readonly config: KnowledgeConfig,
	) {}

	/** The own files of the agent, plus its linked collections while collections are on. */
	async getAgentUsedBytes(agentId: string, ctx: OperationContext): Promise<number> {
		const collectionsEnabled = await this.availabilityService.isCollectionsEnabled();
		const usedBytes = await this.getUsedBytesByAgentId([agentId], collectionsEnabled, ctx);
		return usedBytes.get(agentId) ?? 0;
	}

	/** Exactly at the limit is not over it. */
	async isOverLimit(agentId: string, ctx: OperationContext): Promise<boolean> {
		return (await this.getAgentUsedBytes(agentId, ctx)) > this.config.maxTotalSizeBytes;
	}

	/** The error text that knowledge tools give the model while the agent is over its limit. */
	async getOverLimitMessage(agentId: string, ctx: OperationContext): Promise<string | undefined> {
		return (await this.isOverLimit(agentId, ctx))
			? knowledgeOffOverLimitMessage(this.config.maxTotalSizeBytes)
			: undefined;
	}

	/** The agents that use the collection and are not archived. */
	async getUsageOfCollectionAgents(
		collectionId: string,
		ctx: OperationContext,
	): Promise<KnowledgeStorageLimitAgent[]> {
		const agents = await this.findActiveAgents(collectionId, ctx);
		if (agents.length === 0) return [];

		const collectionsEnabled = await this.availabilityService.isCollectionsEnabled();
		return await this.withUsedBytes(agents, collectionsEnabled, ctx);
	}

	/** Throws when the agent cannot take `requiredBytes` more of its own files. */
	async assertAgentHasRoomForFiles(
		agentId: string,
		requiredBytes: number,
		ctx: OperationContext,
	): Promise<void> {
		const limitBytes = this.config.maxTotalSizeBytes;
		const usedBytes = await this.getAgentUsedBytes(agentId, ctx);
		if (usedBytes + requiredBytes > limitBytes) {
			throw agentStorageLimitError({ limitBytes, usedBytes, requiredBytes, addition: 'files' });
		}
	}

	/**
	 * Throws when the collection does not fit in the storage left of the agent. A collection
	 * that the agent already uses adds nothing. It runs inside a transaction, so it reads no
	 * settings: the caller calls it only while collections are on.
	 */
	async assertAgentHasRoomForCollection(
		agentId: string,
		collectionId: string,
		ctx: OperationContext,
	): Promise<void> {
		const linkedIds = new Set(await this.collectionRepository.findAgentCollectionIds(agentId, ctx));
		if (linkedIds.has(collectionId)) return;

		const ownTotals = await this.fileRepository.getKnowledgeTotalsByAgentIds([agentId], ctx);
		const privateIds = await this.collectionRepository.findPrivateIdsByAgentIds([agentId], ctx);
		const usedIds = [...linkedIds, ...privateIds.values()];
		const fileTotals = await this.collectionRepository.findFileTotals(
			[...usedIds, collectionId],
			ctx,
		);
		const limitBytes = this.config.maxTotalSizeBytes;
		const usedBytes =
			(ownTotals.get(agentId)?.totalBytes ?? 0) + sumCollectionBytes(usedIds, fileTotals);
		const requiredBytes = sumCollectionBytes([collectionId], fileTotals);
		if (usedBytes + requiredBytes > limitBytes) {
			throw agentStorageLimitError({
				limitBytes,
				usedBytes,
				requiredBytes,
				addition: 'collection',
			});
		}
	}

	/**
	 * Throws when the collection cannot take `addedBytes` more without putting an agent that
	 * uses it over its limit. An agent that is over its limit already refuses any addition.
	 */
	async assertCollectionAgentsHaveRoom(
		collectionId: string,
		addedBytes: number,
		ctx: OperationContext,
	): Promise<void> {
		const agents = await this.findActiveAgents(collectionId, ctx);
		if (agents.length === 0) return;
		// While collections are off, they do not count toward any agent's storage.
		if (!(await this.availabilityService.isCollectionsEnabled())) return;

		const limitBytes = this.config.maxTotalSizeBytes;
		const usage = await this.withUsedBytes(agents, true, ctx);
		const agentsOverLimit = usage.filter(({ usedBytes }) => usedBytes + addedBytes > limitBytes);
		if (agentsOverLimit.length > 0) {
			throw agentsStorageLimitError(limitBytes, agentsOverLimit);
		}
	}

	/** Throws while the agent is over its limit, which blocks a publish. Exactly at the limit is not over it. */
	async assertAgentNotOverLimit(agentId: string, ctx: OperationContext): Promise<void> {
		const limitBytes = this.config.maxTotalSizeBytes;
		const usedBytes = await this.getAgentUsedBytes(agentId, ctx);
		if (usedBytes > limitBytes) {
			throw agentOverStorageLimitError({ limitBytes, usedBytes });
		}
	}

	private async findActiveAgents(
		collectionId: string,
		ctx: OperationContext,
	): Promise<KnowledgeCollectionAgent[]> {
		const agentIds = await this.collectionRepository.findAgentIds(collectionId, ctx);
		if (agentIds.length === 0) return [];

		const agents = await this.collectionUsage.findAgents(agentIds, ctx);
		return agents.filter(({ isArchived }) => !isArchived);
	}

	private async withUsedBytes(
		agents: KnowledgeCollectionAgent[],
		collectionsEnabled: boolean,
		ctx: OperationContext,
	): Promise<KnowledgeStorageLimitAgent[]> {
		const usedBytes = await this.getUsedBytesByAgentId(
			agents.map(({ id }) => id),
			collectionsEnabled,
			ctx,
		);
		return agents.map(({ id, name, projectId }) => ({
			id,
			name,
			projectId,
			usedBytes: usedBytes.get(id) ?? 0,
		}));
	}

	/**
	 * The private collection of each agent, plus its linked collections while collections are
	 * on. The private collection has own files, which count also while collections are off.
	 */
	private async findCountedCollectionIds(
		agentIds: string[],
		collectionsEnabled: boolean,
		ctx: OperationContext,
	): Promise<Map<string, string[]>> {
		const collectionIdsByAgentId = collectionsEnabled
			? await this.collectionRepository.findCollectionIdsByAgentIds(agentIds, ctx)
			: new Map<string, string[]>();
		const privateIds = await this.collectionRepository.findPrivateIdsByAgentIds(agentIds, ctx);
		for (const [agentId, privateId] of privateIds) {
			collectionIdsByAgentId.set(agentId, [
				...(collectionIdsByAgentId.get(agentId) ?? []),
				privateId,
			]);
		}
		return collectionIdsByAgentId;
	}

	/** The same few queries for any number of agents. A collection that two links reach counts once. */
	private async getUsedBytesByAgentId(
		agentIds: string[],
		collectionsEnabled: boolean,
		ctx: OperationContext,
	): Promise<Map<string, number>> {
		const ownTotals = await this.fileRepository.getKnowledgeTotalsByAgentIds(agentIds, ctx);
		const collectionIdsByAgentId = await this.findCountedCollectionIds(
			agentIds,
			collectionsEnabled,
			ctx,
		);
		const fileTotals = await this.collectionRepository.findFileTotals(
			[...new Set([...collectionIdsByAgentId.values()].flat())],
			ctx,
		);

		return new Map(
			agentIds.map((agentId) => [
				agentId,
				(ownTotals.get(agentId)?.totalBytes ?? 0) +
					sumCollectionBytes(new Set(collectionIdsByAgentId.get(agentId)), fileTotals),
			]),
		);
	}
}

function sumCollectionBytes(
	collectionIds: Iterable<string>,
	fileTotals: Map<string, { totalFileSizeBytes: number }>,
): number {
	let total = 0;
	for (const id of collectionIds) total += fileTotals.get(id)?.totalFileSizeBytes ?? 0;
	return total;
}
