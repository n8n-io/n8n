import type {
	AgentKnowledgeCollectionDto,
	CreateKnowledgeCollectionDto,
	KnowledgeCollectionAgentUsageDto,
	KnowledgeCollectionDto,
	KnowledgeCollectionListResponse,
	KnowledgeCollectionTransferPreviewDto,
	UpdateKnowledgeCollectionDto,
} from '@n8n/api-types';
import { KNOWLEDGE_COLLECTION_NAME_MAX_LENGTH } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, ProjectScopeService, TelemetryProxy } from '@n8n/backend-services';
import type { AfterCommitCallback } from '@n8n/backend-services';
import {
	isUniqueConstraintError,
	ProjectRepository,
	TransactionRunner,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	NotFoundError,
	UnexpectedError,
} from '@n8n/errors';
import type { Scope } from '@n8n/permissions';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { customAlphabet } from 'nanoid';

import { userHasScopes } from '@/permissions.ee/check-access';

import type { KnowledgeCollection } from '../entities';
import { KnowledgeFileCleanupService } from '../files/knowledge-file-cleanup.service';
import type { KnowledgeWriteRunner } from '../files/knowledge-file.service';
import { separateDatabaseContent } from '../files/knowledge-file-store';
import { KnowledgeStorageUsageService } from '../files/knowledge-storage-usage.service';
import { KnowledgeAvailabilityService } from '../knowledge-availability.service';
import type { KnowledgeCollectionAgent } from '../knowledge-collection-usage';
import { KnowledgeCollectionUsageProxy } from '../knowledge-collection-usage-proxy';
import type { KnowledgeEventMap } from '../knowledge-events';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import {
	KnowledgeCollectionRepository,
	type KnowledgeCollectionSummary,
} from '../repositories/knowledge-collection.repository';
import { KnowledgeProjectDeletionRepository } from '../repositories/knowledge-project-deletion.repository';
import { SLUG_SUFFIX_LENGTH, slugFromName, slugWithSuffix } from './collection-slug';
import { KnowledgeCollectionsSettingsService } from './knowledge-collections-settings.service';
import { KnowledgeProjectBeingDeletedError } from './knowledge-project-being-deleted.error';

const MAX_SLUG_ATTEMPTS = 5;
const MAX_INSERT_ATTEMPTS = 2;
const randomSlugSuffix = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', SLUG_SUFFIX_LENGTH);

type RemovedFromAgentsEvent = KnowledgeEventMap['knowledge-collection-removed-from-agents'];

/** A collection as a route addresses it: by its id and the project in the path. */
export interface KnowledgeCollectionRef {
	projectId: string;
	collectionId: string;
}

/** Optional changes to a collection when it moves to a different project. */
interface KnowledgeCollectionMoveChanges {
	/**
	 * What to do when the destination project has a collection with the same name.
	 * If true, the slug is added to the name.
	 * Example: "Sales docs" becomes "Sales docs (unique_sales_docs_slug)".
	 * If false, the move fails.
	 */
	renameOnClash?: boolean;
	/** The "last updated" time to save. If it is not set, the current time is used. */
	updatedAt?: Date;
}

/** The agents that lost a collection in a move. */
interface RemovedAgents {
	collectionId: string;
	agentIds: string[];
}

interface TransferAllInProjectOptions {
	/**
	 * Set to true only when the source project is already marked as "being deleted".
	 * With false, the move refuses a project with this mark.
	 */
	sourceIsBeingDeleted: boolean;
}

export interface KnowledgeCollectionLinkCounts {
	collectionAgentCount: number;
	agentCollectionCount: number;
	collectionFileCount: number;
}

/** The result of a link write between a collection and an agent, with the counts after it. */
export interface KnowledgeCollectionLinkChange {
	/** False when the link was already there (add) or was not there (remove). */
	changed: boolean;
	/** Undefined when the link did not change or the counts could not be read. The write is saved all the same. */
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
	private readonly logger: Logger;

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
		private readonly projectDeletionRepository: KnowledgeProjectDeletionRepository,
		private readonly telemetry: TelemetryProxy,
		private readonly collectionsSettings: KnowledgeCollectionsSettingsService,
		private readonly storageUsage: KnowledgeStorageUsageService,
		logger: Logger,
	) {
		this.logger = logger.scoped('knowledge');
	}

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

		await this.collectionsSettings.saveOnIfUnset();

		for (let attempt = 1; ; attempt++) {
			const slug = await this.findFreeSlug(trimmedName);

			try {
				// A project delete that moves the collections refuses new ones.
				const collection = await this.projectDeletionRepository.withWritableProject(
					projectId,
					async (ctx) =>
						await this.collectionRepository.insertShared(
							{
								name: trimmedName,
								description: trimmedDescription,
								slug,
								projectId,
								createdById: user.id,
							},
							ctx,
						),
					{},
				);

				return await this.getDtoOrThrow(collection.id);
			} catch (error) {
				if (error instanceof KnowledgeProjectBeingDeletedError) {
					throw new BadRequestError(
						"This project is being deleted. Knowledge collections can't be created in it.",
					);
				}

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

	/**
	 * Returns the private collection of the agent. The first call creates it, with
	 * its owner row, in the personal project of the service account of the agent.
	 * The caller checks access to the agent: the project routes do not show this collection.
	 */
	async getOrCreatePrivateAgentCollection({
		agentId,
		agentName,
		identityId,
		createdById,
	}: {
		agentId: string;
		agentName: string;
		identityId: string;
		createdById: string | null;
	}): Promise<KnowledgeCollection> {
		const existing = await this.collectionRepository.findPrivateByAgentId(agentId, {});
		if (existing) {
			return existing;
		}

		const { id: projectId } =
			await this.projectRepository.getPersonalProjectForUserOrFail(identityId);
		await this.collectionsSettings.saveOnIfUnset();

		for (let attempt = 1; ; attempt++) {
			const slug = await this.findFreeSlug(agentName);
			await this.collectionRepository.insertPrivateOrIgnore(
				{ name: `agent-${agentId}`, slug, projectId, agentId, createdById },
				{},
			);

			// A concurrent first upload can insert the collection first. The insert then does nothing.
			const collection = await this.collectionRepository.findPrivateByAgentId(agentId, {});
			if (collection) {
				return collection;
			}

			// Another collection took the slug after the check. Try again with a new slug.
			if (attempt >= MAX_INSERT_ATTEMPTS) {
				throw new UnexpectedError('Could not create the private knowledge collection of the agent');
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
			this.eventService.emit('knowledge-collection-removed-from-agents', {
				collectionId,
				agentIds,
				reason: 'deleted',
			});
		}

		await this.fileCleanupService.deleteStoredFiles(filesStoredOutsideDatabase, { collectionId });

		return { success: true };
	}

	/** What a move to the destination project changes, for the move dialog. */
	async previewTransfer(
		user: User,
		ref: KnowledgeCollectionRef,
		destinationProjectId: string,
	): Promise<KnowledgeCollectionTransferPreviewDto> {
		const collection = await this.getInProject(user, ref, 'agent:update');
		await this.assertCanMoveTo(user, ref.projectId, destinationProjectId);

		const [agentsOutside, nameInUse] = await Promise.all([
			this.findAgentsOutsideProject(collection.id, destinationProjectId, {}),
			this.collectionRepository.existsByProjectIdAndName(destinationProjectId, collection.name, {}),
		]);

		// Archived agents lose the collection too, but the agent count leaves them out.
		const agents = agentsOutside.known
			.filter(({ isArchived }) => !isArchived)
			.map(({ id, name, projectId }) => ({ id, name, projectId }))
			.sort((a, b) => a.name.localeCompare(b.name));

		return { agents, nameInUse };
	}

	/**
	 * Gives the collection to the destination project. The agents outside that
	 * project lose the collection. The stored files and the slug do not change.
	 */
	async transfer(
		user: User,
		ref: KnowledgeCollectionRef,
		destinationProjectId: string,
	): Promise<KnowledgeCollectionDto> {
		const collection = await this.getInProject(user, ref, 'agent:update');
		await this.assertCanMoveTo(user, ref.projectId, destinationProjectId);

		let removedAgentIds: string[];
		try {
			// The fences keep a project delete from cascading a collection that moves in or out.
			removedAgentIds = await this.projectDeletionRepository.withWritableProject(
				ref.projectId,
				async (sourceCtx) =>
					await this.projectDeletionRepository.withWritableProject(
						destinationProjectId,
						async (ctx) =>
							await this.transferInTransaction(collection, ref, destinationProjectId, ctx),
						sourceCtx,
					),
				{},
			);
		} catch (error) {
			throw this.toMoveError(error);
		}

		// After the commit, so a runtime rebuilt in between does not keep the collection.
		if (removedAgentIds.length > 0) {
			this.eventService.emit('knowledge-collection-removed-from-agents', {
				collectionId: collection.id,
				agentIds: removedAgentIds,
				reason: 'moved',
			});
		}

		this.telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_MOVED_KNOWLEDGE_COLLECTION, {
			user_id: user.id,
			collection_id: collection.id,
			source_project_id: ref.projectId,
			destination_project_id: destinationProjectId,
			agents_removed_count: removedAgentIds.length,
		});

		return await this.getDtoOrThrow(collection.id);
	}

	/**
	 * Returns true if the project has at least one shared collection.
	 * Shared collections move with the project.
	 */
	/** Counts the shared collections of a project, also when collections are off. */
	async countSharedCollections(projectId: string): Promise<number> {
		return await this.collectionRepository.countSharedByProjectId(projectId, {});
	}

	async hasSharedCollections(projectId: string): Promise<boolean> {
		return await this.collectionRepository.existsSharedByProjectId(projectId, {});
	}

	/**
	 * Throws an error if collections cannot move into this project.
	 * This happens when the project does not exist, or when someone is deleting it.
	 */
	async assertCanReceiveCollections(projectId: string): Promise<void> {
		try {
			await this.projectDeletionRepository.withWritableProject(projectId, async () => {}, {});
		} catch (error) {
			throw this.toMoveError(error);
		}
	}

	/**
	 * Moves all shared collections from the source project to the destination project.
	 * Private collections of agents do not move.
	 *
	 * If the destination project already has a collection with the same name, the moved
	 * collection gets a new name: the old name plus the slug.
	 * Example: "Sales docs" becomes "Sales docs (unique_sales_docs_slug)".
	 *
	 * The "last updated" time of each collection does not change.
	 *
	 * An agent in another project cannot use a collection of the destination project.
	 * So the move removes each moved collection from these agents.
	 *
	 * The returned function sends an event about these agents, so that other modules can
	 * react. For example, the agents module can delete the sandbox of an agent that has
	 * no files left.
	 * Call the returned function only after the transaction is saved.
	 */
	async transferAllInProject(
		fromProjectId: string,
		toProjectId: string,
		ctx: OperationContext,
		{ sourceIsBeingDeleted }: TransferAllInProjectOptions,
	): Promise<AfterCommitCallback> {
		let removedAgents: RemovedAgents[];
		try {
			// Lock both projects: no one can delete them while the collections move.
			// Read the collections after the lock, so a collection created before the
			// lock still moves.
			removedAgents = await this.withSourceProjectLocked(
				fromProjectId,
				sourceIsBeingDeleted,
				async (sourceCtx) =>
					await this.projectDeletionRepository.withWritableProject(
						toProjectId,
						async (moveCtx) => {
							const collections = await this.collectionRepository.findSharedByProjectId(
								fromProjectId,
								moveCtx,
							);
							if (collections.length === 0) {
								return [];
							}

							return await this.moveCollections(collections, fromProjectId, toProjectId, moveCtx);
						},
						sourceCtx,
					),
				ctx,
			);
		} catch (error) {
			throw this.toMoveError(error);
		}

		const events = this.buildEventsWithEachAgentOnce(removedAgents);

		// Send the events only after the move is saved. Before the save, a module that
		// listens to the event still sees the old data.
		return async () => {
			for (const event of events) {
				this.eventService.emit('knowledge-collection-removed-from-agents', event);
			}
		};
	}

	private async moveCollections(
		collections: KnowledgeCollection[],
		fromProjectId: string,
		toProjectId: string,
		ctx: OperationContext,
	): Promise<RemovedAgents[]> {
		const removedAgents: RemovedAgents[] = [];

		for (const collection of collections) {
			const agentIds = await this.transferInTransaction(
				collection,
				{ projectId: fromProjectId, collectionId: collection.id },
				toProjectId,
				ctx,
				{ renameOnClash: true, updatedAt: collection.updatedAt },
			);
			removedAgents.push({ collectionId: collection.id, agentIds });
		}

		return removedAgents;
	}

	/** Makes one event for each moved collection that agents lost. Each agent is in one event only. */
	private buildEventsWithEachAgentOnce(removedAgents: RemovedAgents[]): RemovedFromAgentsEvent[] {
		// An agent can lose more than one collection. Put it only in the event of the
		// first collection, so that the listeners react to it only once.
		// Example: agent a1 lost c1 and c3. Only the event of c1 has a1.
		const agentIdsWithEvent = new Set<string>();
		const events: RemovedFromAgentsEvent[] = [];

		for (const { collectionId, agentIds } of removedAgents) {
			const newAgentIds = agentIds.filter((agentId) => !agentIdsWithEvent.has(agentId));
			if (newAgentIds.length === 0) {
				continue;
			}

			for (const agentId of newAgentIds) {
				agentIdsWithEvent.add(agentId);
			}

			events.push({ collectionId, agentIds: newAgentIds, reason: 'moved' });
		}

		return events;
	}

	/**
	 * Runs `write` while no one can delete the source project.
	 *
	 * If the caller is already deleting the source project, the normal check refuses the
	 * project. In this case, the function only locks the project.
	 */
	private async withSourceProjectLocked<T>(
		projectId: string,
		sourceIsBeingDeleted: boolean,
		write: (ctx: OperationContext) => Promise<T>,
		ctx: OperationContext,
	): Promise<T> {
		if (!sourceIsBeingDeleted) {
			return await this.projectDeletionRepository.withWritableProject(projectId, write, ctx);
		}

		return await this.transactions.run(ctx, async (lockCtx) => {
			await this.projectDeletionRepository.lockProject(projectId, lockCtx);
			return await write(lockCtx);
		});
	}

	/** Changes the error of a failed move into an error that the user can understand. */
	private toMoveError(error: unknown): unknown {
		if (isUniqueConstraintError(error)) {
			// Another collection got the same name in the destination project after our check.
			return this.nameTakenInDestinationError();
		}

		if (error instanceof KnowledgeProjectBeingDeletedError) {
			return new BadRequestError(
				"This project is being deleted. Knowledge collections can't be moved to or from it.",
			);
		}

		return error;
	}

	/** Returns the agents that lost the collection. */
	private async transferInTransaction(
		collection: KnowledgeCollection,
		{ projectId }: KnowledgeCollectionRef,
		destinationProjectId: string,
		ctx: OperationContext,
		changes: KnowledgeCollectionMoveChanges = {},
	): Promise<string[]> {
		const collectionExists = await this.collectionRepository.lockSharedInProject(
			collection.id,
			projectId,
			ctx,
		);
		if (!collectionExists) {
			throw new NotFoundError('Knowledge collection not found');
		}

		// The database also refuses a duplicate name. This check comes first, so the user
		// gets a clear error message.
		const nameIsTaken = await this.collectionRepository.existsByProjectIdAndName(
			destinationProjectId,
			collection.name,
			ctx,
		);

		if (nameIsTaken && !changes.renameOnClash) {
			throw this.nameTakenInDestinationError();
		}

		const { ids: agentIds } = await this.findAgentsOutsideProject(
			collection.id,
			destinationProjectId,
			ctx,
		);

		const newName = nameIsTaken
			? await this.findFreeNameWithSlug(collection, destinationProjectId, ctx)
			: undefined;

		await this.collectionRepository.transferShared(collection.id, destinationProjectId, ctx, {
			name: newName,
			updatedAt: changes.updatedAt,
		});

		await this.collectionRepository.removeAgents(collection.id, agentIds, ctx);

		return agentIds;
	}

	/** `<name> (<slug>)`. If the destination project has this name, `<name> (<slug>) 2`, then 3, and so on. */
	private async findFreeNameWithSlug(
		collection: KnowledgeCollection,
		destinationProjectId: string,
		ctx: OperationContext,
	): Promise<string> {
		for (let copyNumber = 1; ; copyNumber++) {
			const name = nameWithSlug(collection, copyNumber);
			const nameIsTaken = await this.collectionRepository.existsByProjectIdAndName(
				destinationProjectId,
				name,
				ctx,
			);

			if (!nameIsTaken) {
				return name;
			}
		}
	}

	/**
	 * The agents of the collection whose project is not the destination. `ids` also
	 * holds the agents that the agents module does not know (it is off), because
	 * nothing shows that they are in the destination. `known` holds the rest.
	 */
	private async findAgentsOutsideProject(
		collectionId: string,
		destinationProjectId: string,
		ctx: OperationContext,
	): Promise<{ ids: string[]; known: KnowledgeCollectionAgent[] }> {
		const agentIds = await this.collectionRepository.findAgentIds(collectionId, ctx);
		const agents = await this.collectionUsage.findAgents(agentIds, ctx);
		const projectOf = new Map(agents.map((agent) => [agent.id, agent.projectId]));

		return {
			ids: agentIds.filter((id) => projectOf.get(id) !== destinationProjectId),
			known: agents.filter(({ projectId }) => projectId !== destinationProjectId),
		};
	}

	/**
	 * A destination where the user cannot change agents answers the same as a missing
	 * project, so the error does not show which projects exist.
	 */
	private async assertCanMoveTo(
		user: User,
		sourceProjectId: string,
		destinationProjectId: string,
	): Promise<void> {
		if (destinationProjectId === sourceProjectId) {
			throw new BadRequestError('The collection is already in this project.');
		}

		const scopes: Scope[] = ['agent:update'];
		const canChangeDestination = await userHasScopes(user, scopes, false, {
			projectId: destinationProjectId,
		});

		// A global scope passes the scope check for any id, so make sure the project exists.
		if (
			!canChangeDestination ||
			!(await this.projectRepository.existsBy({ id: destinationProjectId }))
		) {
			throw new NotFoundError('Project not found');
		}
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

		const collection = await this.collectionRepository.findSharedByIdAndProjectId(
			collectionId,
			projectId,
			{},
		);
		if (!collection) {
			throw new NotFoundError('Knowledge collection not found');
		}

		return collection;
	}

	/** The agents that use the collection and are not archived, with their storage use, by name. */
	async listAgentsWithUsage(
		user: User,
		ref: KnowledgeCollectionRef,
	): Promise<KnowledgeCollectionAgentUsageDto[]> {
		await this.getInProject(user, ref, 'agent:read');
		const agents = await this.storageUsage.getUsageOfCollectionAgents(ref.collectionId, {});
		return agents.sort((a, b) => a.name.localeCompare(b.name));
	}

	/** Counts the collections that an agent can search, without a permission check. */
	async countAgentCollections(agentId: string, projectId: string): Promise<number> {
		return await this.collectionRepository.countSearchableByAgent(agentId, projectId, {});
	}

	/**
	 * The collections that the project owns, by name, each with its file count and size and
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
				totalSizeBytes: fileTotals.get(id)?.totalFileSizeBytes ?? 0,
				usedByAgent: usedIds.has(id),
			}))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	/**
	 * Adds the agent to the collection. A repeat add changes nothing and has no storage
	 * check. The caller checks that the agent is in the project and is not archived.
	 */
	async addAgent(
		user: User,
		ref: KnowledgeCollectionRef,
		agentId: string,
		writeFence: KnowledgeWriteRunner,
	): Promise<KnowledgeCollectionLinkChange> {
		await this.getInProject(user, ref, 'agent:update');
		const { collectionId } = ref;
		const changed = await writeFence(async (ctx) => {
			// A move that commits after the check above keeps the collection, so the
			// foreign key does not refuse the link. The move holds this lock until it commits.
			if (
				!(await this.collectionRepository.lockSharedInProject(collectionId, ref.projectId, ctx))
			) {
				throw new NotFoundError('Knowledge collection not found');
			}

			// `getInProject` refuses while collections are off, so here they count.
			await this.storageUsage.assertAgentHasRoomForCollection(agentId, collectionId, ctx);

			return await this.collectionRepository.addAgent(collectionId, agentId, ctx);
		});
		return {
			changed,
			counts: changed ? await this.readLinkCounts(collectionId, agentId) : undefined,
		};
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
		const changed = await writeFence(
			async (ctx) => await this.collectionRepository.removeAgent(collectionId, agentId, ctx),
		);
		return {
			changed,
			counts: changed ? await this.readLinkCounts(collectionId, agentId) : undefined,
		};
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

	private nameTakenInDestinationError() {
		return new ConflictError(
			'A collection with this name already exists in the destination project. Rename the collection first.',
		);
	}
}

/**
 * Returns the name plus the slug, for example "Sales docs (unique_sales_docs_slug)".
 * A number above 1 goes at the end: "Sales docs (unique_sales_docs_slug) 2".
 * If the result is too long, the name is shortened.
 */
function nameWithSlug({ name, slug }: KnowledgeCollection, copyNumber = 1): string {
	const suffix = copyNumber === 1 ? ` (${slug})` : ` (${slug}) ${copyNumber}`;
	const maxNameLength = KNOWLEDGE_COLLECTION_NAME_MAX_LENGTH - suffix.length;

	let cutName = '';
	// Count length as the API does, and never cut an emoji in half.
	// for-of gives one whole emoji per loop, but its length is 2.
	for (const character of name) {
		if (cutName.length + character.length > maxNameLength) {
			break;
		}

		cutName += character;
	}

	return `${cutName}${suffix}`;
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
