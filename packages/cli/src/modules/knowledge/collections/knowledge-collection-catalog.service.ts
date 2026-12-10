import type {
	AgentKnowledgeCollectionDto,
	CreateKnowledgeCollectionDto,
	KnowledgeCollectionDto,
	KnowledgeCollectionListResponse,
	UpdateKnowledgeCollectionDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, ProjectScopeService } from '@n8n/backend-services';
import { isUniqueConstraintError, ProjectRepository, TransactionRunner, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, ForbiddenError, NotFoundError, UnexpectedError } from '@n8n/errors';
import type { Scope } from '@n8n/permissions';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { customAlphabet } from 'nanoid';

import { userHasScopes } from '@/permissions.ee/check-access';

import type { KnowledgeCollection } from '../entities';
import { KnowledgeFileCleanupService } from '../files/knowledge-file-cleanup.service';
import type { KnowledgeWriteRunner } from '../files/knowledge-file.service';
import { separateDatabaseContent } from '../files/knowledge-file-store';
import { KnowledgeAvailabilityService } from '../knowledge-availability.service';
import { KnowledgeCollectionUsageProxy } from '../knowledge-collection-usage-proxy';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import {
	KnowledgeCollectionRepository,
	type KnowledgeCollectionSummary,
} from '../repositories/knowledge-collection.repository';
import { SLUG_SUFFIX_LENGTH, slugFromName, slugWithSuffix } from './collection-slug';

const MAX_SLUG_ATTEMPTS = 5;
const MAX_INSERT_ATTEMPTS = 2;
const randomSlugSuffix = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', SLUG_SUFFIX_LENGTH);

/** A collection as a route addresses it: by its id and the project in the path. */
export interface KnowledgeCollectionRef {
	projectId: string;
	collectionId: string;
}

export interface KnowledgeCollectionLinkCounts {
	collectionAgentCount: number;
	agentCollectionCount: number;
	collectionFileCount: number;
}

/** The result of a link write between a collection and an agent, with the counts after it. */
export interface KnowledgeCollectionLinkChange {
	/**
	 * False when the link was already there (add) or was not there (remove).
	 * Undefined when the state before the write could not be read.
	 */
	changed?: boolean;
	/** Undefined when the counts could not be read. The write is saved all the same. */
	counts?: KnowledgeCollectionLinkCounts;
}

/** Collections have no scopes of their own yet, so these agent scopes decide. */
type CollectionScope = Extract<Scope, 'agent:read' | 'agent:update'>;

/**
 * Creates, lists, changes and deletes shared knowledge collections, in the
 * shape that the collection list shows. Also gives the collection routes
 * access to one collection through its home project.
 */
@Service()
export class KnowledgeCollectionCatalogService {
	constructor(
		private readonly collectionRepository: KnowledgeCollectionRepository,
		private readonly availabilityService: KnowledgeAvailabilityService,
		private readonly projectRepository: ProjectRepository,
		private readonly projectScopeService: ProjectScopeService,
		private readonly fileCleanupService: KnowledgeFileCleanupService,
		private readonly eventService: EventService,
		private readonly fileRepository: KnowledgeCollectionFileRepository,
		private readonly transactions: TransactionRunner,
		private readonly collectionUsage: KnowledgeCollectionUsageProxy,
		private readonly logger: Logger,
	) {}

	async create(
		user: User,
		projectId: string,
		{ name, description }: CreateKnowledgeCollectionDto,
	): Promise<KnowledgeCollectionDto> {
		const trimmedName = name.trim();
		const trimmedDescription = description.trim();

		if (!(await this.availabilityService.isCollectionsEnabled())) {
			throw new NotFoundError('Knowledge collections are not enabled');
		}

		/**
		 * Collections have no scopes of their own yet (TBD), so a create needs
		 * `agent:update` on the home project. The route checks it, and this method
		 * checks it again for callers that do not go through the route.
		 */
		const scopes: Scope[] = ['agent:update'];
		if (!(await userHasScopes(user, scopes, false, { projectId }))) {
			throw new ForbiddenError(
				'You do not have permission to create a knowledge collection in this project.',
			);
		}

		// A global scope passes the scope check for any id, so make sure the project exists.
		if (!(await this.projectRepository.existsBy({ id: projectId }))) {
			throw new NotFoundError('Project not found');
		}

		// The unique index also holds this rule. The check gives a clear error first.
		if (await this.collectionRepository.existsByProjectIdAndName(projectId, trimmedName, {})) {
			throw this.nameTakenError();
		}

		for (let attempt = 1; ; attempt++) {
			const slug = await this.findFreeSlug(trimmedName);

			try {
				const collection = await this.collectionRepository.insertShared(
					{
						name: trimmedName,
						description: trimmedDescription,
						slug,
						projectId,
						createdById: user.id,
					},
					{},
				);

				return await this.getDtoOrThrow(collection.id);
			} catch (error) {
				if (!isUniqueConstraintError(error)) {
					throw error;
				}

				// Make sure a create that loses the race for the name gets the same error.
				if (await this.collectionRepository.existsByProjectIdAndName(projectId, trimmedName, {})) {
					throw this.nameTakenError();
				}

				// Another create took the slug after the check. Try again with a new slug.
				if (attempt >= MAX_INSERT_ATTEMPTS) {
					throw error;
				}
			}
		}
	}

	async update(
		user: User,
		projectId: string,
		collectionId: string,
		{ name, description }: UpdateKnowledgeCollectionDto,
	): Promise<KnowledgeCollectionDto> {
		const collection = await this.getInProject(user, { projectId, collectionId }, 'agent:update');

		const trimmedName = name?.trim();
		const trimmedDescription = description?.trim();

		const inputNameIsDefined = trimmedName !== undefined && trimmedName !== '';
		const inputDescriptionIsDefined = trimmedDescription !== undefined;

		// The current name of the same collection is not a conflict.
		const isNameTakenWithinProject =
			inputNameIsDefined &&
			(await this.collectionRepository.isNameTakenInProject(
				projectId,
				trimmedName,
				collection.id,
				{},
			));

		if (isNameTakenWithinProject) {
			throw this.nameTakenError();
		}

		const changes: { name?: string; description?: string } = {
			...(inputNameIsDefined ? { name: trimmedName } : {}),
			...(inputDescriptionIsDefined ? { description: trimmedDescription } : {}),
		};

		if (Object.keys(changes).length > 0) {
			try {
				await this.collectionRepository.updateNameAndDescription(collection.id, changes, {});
			} catch (error) {
				// Make sure a rename that loses the race for the name gets the same error.
				if (isUniqueConstraintError(error)) {
					throw this.nameTakenError();
				}

				throw error;
			}
		}

		return await this.getDtoOrThrow(collection.id);
	}

	/**
	 * Deletes the collection, its file rows and the stored content of its files.
	 * A missing collection, or one of another project, also answers success and
	 * nothing is deleted, as the delete of a missing knowledge file does.
	 */
	async delete(user: User, projectId: string, collectionId: string): Promise<{ success: true }> {
		await this.assertCanAccessProject(user, projectId, 'agent:update');

		const { agentIds, filesStoredOutsideDatabase } = await this.transactions.run(
			{},
			async (ctx) => {
				const collectionExists = await this.collectionRepository.lockSharedInProject(
					collectionId,
					projectId,
					ctx,
				);
				if (!collectionExists) {
					return { agentIds: [], filesStoredOutsideDatabase: [] };
				}

				// Read before the delete: the database cascade removes the agent links.
				const agentIds = await this.collectionRepository.findAgentIds(collectionId, ctx);
				const files = await this.fileRepository.findStorageReferencesByCollectionId(
					collectionId,
					ctx,
				);
				const { databaseKeys, filesStoredOutsideDatabase } = separateDatabaseContent(files);
				await this.fileRepository.deleteDatabaseContent(databaseKeys, ctx);
				await this.collectionRepository.deleteSharedInProject(collectionId, projectId, ctx);

				return { agentIds, filesStoredOutsideDatabase };
			},
		);

		// After the delete, so a runtime rebuilt in between does not keep the collection.
		if (agentIds.length > 0) {
			this.eventService.emit('knowledge-collection-deleted', { agentIds });
		}

		await this.fileCleanupService.deleteStoredFiles(filesStoredOutsideDatabase, { collectionId });

		return { success: true };
	}

	/** Returns the collection as the collection page shows it. */
	async get(user: User, ref: KnowledgeCollectionRef): Promise<KnowledgeCollectionDto> {
		await this.getInProject(user, ref, 'agent:read');
		return await this.getDtoOrThrow(ref.collectionId);
	}

	/**
	 * Returns the collection when the project is its home project and the user
	 * has the scope on that project. The route checks the scope too, and this
	 * method checks it again for callers that do not go through the route.
	 *
	 * A collection of another project answers the same as a missing one.
	 */
	async getInProject(
		user: User,
		{ projectId, collectionId }: KnowledgeCollectionRef,
		scope: CollectionScope,
	): Promise<KnowledgeCollection> {
		await this.assertCanAccessProject(user, projectId, scope);

		const collection = await this.collectionRepository.findByIdAndProjectId(
			collectionId,
			projectId,
			{},
		);
		if (!collection) {
			throw new NotFoundError('Knowledge collection not found');
		}

		return collection;
	}

	/** The ids of the agents that use the collection. */
	async listAgentIds(user: User, ref: KnowledgeCollectionRef): Promise<string[]> {
		await this.getInProject(user, ref, 'agent:read');
		return await this.collectionRepository.findAgentIds(ref.collectionId, {});
	}

	/**
	 * The collections that the project owns, by name, each with its file count and
	 * whether the agent uses it. Without an agent, as for an agent that is not saved
	 * yet, no collection is used.
	 */
	async listForAgent(
		user: User,
		projectId: string,
		agentId?: string,
	): Promise<AgentKnowledgeCollectionDto[]> {
		await this.assertCanAccessProject(user, projectId, 'agent:read');

		const [collections, agentCollectionIds] = await Promise.all([
			this.collectionRepository.findSharedByProjectId(projectId, {}),
			agentId ? this.collectionRepository.findAgentCollectionIds(agentId, {}) : [],
		]);
		const usedIds = new Set(agentCollectionIds);
		const fileTotals = await this.collectionRepository.findFileTotals(
			collections.map(({ id }) => id),
			{},
		);

		return collections
			.map(({ id, name, description }) => ({
				id,
				name,
				description: description ?? '',
				fileCount: fileTotals.get(id)?.fileCount ?? 0,
				usedByAgent: usedIds.has(id),
			}))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	/**
	 * Adds the agent to the collection. A repeat add changes nothing. The caller
	 * checks that the agent is in the project and is not archived.
	 */
	async addAgent(
		user: User,
		ref: KnowledgeCollectionRef,
		agentId: string,
		writeFence: KnowledgeWriteRunner,
	): Promise<KnowledgeCollectionLinkChange> {
		await this.getInProject(user, ref, 'agent:update');
		const { collectionId } = ref;
		// Read before the write and outside the transaction, so a failed read cannot fail the write.
		const existed = await this.readAgentLink(collectionId, agentId);
		await writeFence(async (ctx) => {
			await this.collectionRepository.addAgent(collectionId, agentId, ctx);
		});
		const changed = existed === undefined ? undefined : !existed;
		return { changed, counts: await this.readLinkCounts(collectionId, agentId) };
	}

	/**
	 * Removes the agent from the collection. The caller checks that the agent is
	 * in the project and is not archived.
	 */
	async removeAgent(
		user: User,
		ref: KnowledgeCollectionRef,
		agentId: string,
		writeFence: KnowledgeWriteRunner,
	): Promise<KnowledgeCollectionLinkChange> {
		await this.getInProject(user, ref, 'agent:update');
		const { collectionId } = ref;
		// Read before the write and outside the transaction, so a failed read cannot fail the write.
		const changed = await this.readAgentLink(collectionId, agentId);
		await writeFence(async (ctx) => {
			await this.collectionRepository.removeAgent(collectionId, agentId, ctx);
		});
		return { changed, counts: await this.readLinkCounts(collectionId, agentId) };
	}

	/** Best effort: a failed read returns undefined, so the write still goes ahead. */
	private async readAgentLink(collectionId: string, agentId: string): Promise<boolean | undefined> {
		try {
			const collectionIds = await this.collectionRepository.findAgentCollectionIds(agentId, {});
			return collectionIds.includes(collectionId);
		} catch (error) {
			this.logger.warn('Could not read a collection link for telemetry', {
				collectionId,
				agentId,
				error: getErrorMessage(error),
			});
			return undefined;
		}
	}

	/**
	 * Counts for telemetry after a link write. Read after the write commits, because the
	 * agent count comes from the agents module outside the write. It skips archived agents,
	 * as the collection page does. The write is already saved, so a failed read must not
	 * fail the request.
	 */
	private async readLinkCounts(
		collectionId: string,
		agentId: string,
	): Promise<KnowledgeCollectionLinkCounts | undefined> {
		try {
			const [agentCounts, agentCollectionIds, fileTotals] = await Promise.all([
				this.collectionUsage.countAgentsByCollection([collectionId]),
				this.collectionRepository.findAgentCollectionIds(agentId, {}),
				this.collectionRepository.findFileTotals([collectionId], {}),
			]);

			return {
				collectionAgentCount: agentCounts.get(collectionId) ?? 0,
				agentCollectionCount: agentCollectionIds.length,
				collectionFileCount: fileTotals.get(collectionId)?.fileCount ?? 0,
			};
		} catch (error) {
			this.logger.warn('Could not count a collection link change for telemetry', {
				collectionId,
				agentId,
				error: getErrorMessage(error),
			});
			return undefined;
		}
	}

	/**
	 * Collections have no scopes of their own yet (TBD), so the list shows the
	 * collections of the projects where the user can list agents, as the agent
	 * list does.
	 */
	async listForUser(user: User): Promise<KnowledgeCollectionListResponse> {
		const collectionsEnabled = await this.availabilityService.isCollectionsEnabled();
		if (!collectionsEnabled) {
			throw new NotFoundError('Knowledge collections are not enabled');
		}

		// `null` means a global `agent:list` scope, which covers every project.
		const listableProjectIds = await this.projectScopeService.getProjectIds(user, ['agent:list']);
		const summaries = await this.collectionRepository.findSharedSummaries(
			listableProjectIds ?? 'all',
			{},
		);
		const agentCounts = await this.collectionUsage.countAgentsByCollection(
			summaries.map(({ collection }) => collection.id),
		);
		const data = summaries.map((summary) =>
			toDto(summary, agentCounts.get(summary.collection.id) ?? 0),
		);

		return { count: data.length, data };
	}

	/** Checks the collections flag and the scope of the user on the project in the path. */
	private async assertCanAccessProject(
		user: User,
		projectId: string,
		scope: CollectionScope,
	): Promise<void> {
		const collectionsEnabled = await this.availabilityService.isCollectionsEnabled();
		if (!collectionsEnabled) {
			throw new NotFoundError('Knowledge collection not found');
		}

		const hasScope = await userHasScopes(user, [scope], false, { projectId });
		if (!hasScope) {
			throw new ForbiddenError('You do not have permission to access this knowledge collection.');
		}
	}

	private async findFreeSlug(name: string): Promise<string> {
		const slug = slugFromName(name);

		if (!(await this.collectionRepository.existsBySlug(slug, {}))) {
			return slug;
		}

		for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
			const candidate = slugWithSuffix(slug, randomSlugSuffix());

			if (!(await this.collectionRepository.existsBySlug(candidate, {}))) {
				return candidate;
			}
		}

		throw new UnexpectedError('Could not find a free slug for the knowledge collection');
	}

	private async getDtoOrThrow(collectionId: string): Promise<KnowledgeCollectionDto> {
		const summary = await this.collectionRepository.findSharedSummaryById(collectionId, {});

		if (!summary) {
			throw new NotFoundError('Knowledge collection not found');
		}

		const agentCounts = await this.collectionUsage.countAgentsByCollection([collectionId]);
		return toDto(summary, agentCounts.get(collectionId) ?? 0);
	}

	private nameTakenError() {
		return new ConflictError('A collection with this name already exists in this project.');
	}
}

function toDto(
	{ collection, homeProject, fileCount, totalFileSizeBytes }: KnowledgeCollectionSummary,
	agentCount: number,
): KnowledgeCollectionDto {
	return {
		id: collection.id,
		name: collection.name,
		// Only a private collection of an agent has no description.
		description: collection.description ?? '',
		slug: collection.slug,
		homeProject,
		fileCount,
		totalFileSizeBytes,
		agentCount,
		createdAt: collection.createdAt.toISOString(),
		updatedAt: collection.updatedAt.toISOString(),
	};
}
