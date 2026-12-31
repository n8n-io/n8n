import type { UpdateKnowledgeCollectionDto } from '@n8n/api-types';
import type { EventService, ProjectScopeService, TelemetryProxy } from '@n8n/backend-services';
import type {
	OperationContext,
	Project,
	ProjectRepository,
	Transaction,
	TransactionRunner,
	User,
} from '@n8n/db';
import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	NotFoundError,
	UnexpectedError,
} from '@n8n/errors';
import type { Scope } from '@n8n/permissions';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { QueryFailedError } from '@n8n/typeorm';
import { mockLogger } from '@n8n/backend-test-utils';
import { mock } from 'vitest-mock-extended';

import { userHasScopes } from '@/permissions.ee/check-access';

import { makeKnowledgeAvailabilityService } from '../../__tests__/test-utils/knowledge-availability.service';
import type { KnowledgeCollection } from '../../entities';
import type { KnowledgeFileCleanupService } from '../../files/knowledge-file-cleanup.service';
import type { KnowledgeWriteRunner } from '../../files/knowledge-file.service';
import { agentStorageLimitError } from '../../files/knowledge-storage-limit.error';
import type { KnowledgeStorageUsageService } from '../../files/knowledge-storage-usage.service';
import type { KnowledgeCollectionFileRepository } from '../../repositories/knowledge-collection-file.repository';
import type {
	KnowledgeCollectionRepository,
	KnowledgeCollectionSummary,
} from '../../repositories/knowledge-collection.repository';
import type { KnowledgeProjectDeletionRepository } from '../../repositories/knowledge-project-deletion.repository';
import type { KnowledgeCollectionAgent } from '../../knowledge-collection-usage';
import { KnowledgeCollectionUsageProxy } from '../../knowledge-collection-usage-proxy';
import { KnowledgeCollectionCatalogService } from '../knowledge-collection-catalog.service';
import type { KnowledgeCollectionsSettingsService } from '../knowledge-collections-settings.service';
import { KnowledgeProjectBeingDeletedError } from '../knowledge-project-being-deleted.error';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

const user = mock<User>({ id: 'user-1' });
const projectId = 'project-1';
const input = {
	name: 'Returns playbook',
	description: 'How we handle returns and refunds',
};

const createdAt = new Date('2026-11-20T10:00:00.000Z');
const updatedAt = new Date('2026-11-20T11:00:00.000Z');
const summary: KnowledgeCollectionSummary = {
	collection: mock<KnowledgeCollection>({
		id: 'collection-1',
		name: input.name,
		description: input.description,
		slug: 'returns_playbook',
		createdAt,
		updatedAt,
	}),
	homeProject: { id: 'project-1', name: 'Docs', type: 'team' },
	fileCount: 2,
	totalFileSizeBytes: 300,
};

const ref = { projectId, collectionId: 'collection-1' };
const collection = mock<KnowledgeCollection>({
	id: 'collection-1',
	name: 'Returns playbook',
	projectId,
});
const transactionCtx: OperationContext = { trx: mock<Transaction>() };

function makeService({ collectionsFlag = true }: { collectionsFlag?: boolean } = {}) {
	const collectionRepository = mock<KnowledgeCollectionRepository>();
	collectionRepository.existsByProjectIdAndName.mockResolvedValue(false);
	collectionRepository.existsBySlug.mockResolvedValue(false);
	collectionRepository.insertShared.mockResolvedValue(
		mock<KnowledgeCollection>({ id: 'collection-1' }),
	);
	collectionRepository.findSharedSummaryById.mockResolvedValue(summary);
	collectionRepository.findSharedByIdAndProjectId.mockResolvedValue(collection);
	collectionRepository.findSharedSummaries.mockResolvedValue([summary]);
	collectionRepository.isNameTakenInProject.mockResolvedValue(false);
	collectionRepository.findFileTotals.mockResolvedValue(new Map());
	collectionRepository.lockSharedInProject.mockResolvedValue(true);
	collectionRepository.findAgentIds.mockResolvedValue([]);
	collectionRepository.findAgentCollectionIds.mockResolvedValue([]);

	const projectRepository = mock<ProjectRepository>();
	projectRepository.existsBy.mockResolvedValue(true);

	const projectScopeService = mock<ProjectScopeService>();
	projectScopeService.getProjectIds.mockResolvedValue(['project-1', 'personal-1']);

	const fileCleanupService = mock<KnowledgeFileCleanupService>();
	const eventService = mock<EventService>();

	const fileRepository = mock<KnowledgeCollectionFileRepository>();
	fileRepository.findStorageReferencesByCollectionId.mockResolvedValue([]);

	const transactions = mock<TransactionRunner>();
	transactions.run.mockImplementation(async (_ctx, run) => await run(transactionCtx));

	// Stands in for the agents module: one agent uses collection-1.
	const countAgentsByCollection = vi.fn().mockResolvedValue(new Map([['collection-1', 1]]));
	const findAgents = vi
		.fn<(agentIds: string[], ctx: OperationContext) => Promise<KnowledgeCollectionAgent[]>>()
		.mockResolvedValue([]);
	const collectionUsage = new KnowledgeCollectionUsageProxy();
	collectionUsage.register({
		countAgentsByCollection,
		findAgents,
		isAgentsEnabled: async () => true,
	});

	const projectDeletionRepository = mock<KnowledgeProjectDeletionRepository>();
	projectDeletionRepository.withWritableProject.mockImplementation(
		async (_projectId, write) => await write(transactionCtx),
	);

	const telemetry = mock<TelemetryProxy>();
	const storageUsage = mock<KnowledgeStorageUsageService>();

	return {
		service: new KnowledgeCollectionCatalogService(
			collectionRepository,
			makeKnowledgeAvailabilityService({ collectionsFlag }),
			projectRepository,
			projectScopeService,
			fileCleanupService,
			eventService,
			fileRepository,
			transactions,
			collectionUsage,
			projectDeletionRepository,
			telemetry,
			mock<KnowledgeCollectionsSettingsService>(),
			storageUsage,
			mockLogger(),
		),
		storageUsage,
		countAgentsByCollection,
		findAgents,
		projectDeletionRepository,
		telemetry,
		collectionRepository,
		projectRepository,
		projectScopeService,
		fileCleanupService,
		eventService,
		fileRepository,
	};
}

function uniqueConstraintError() {
	return new QueryFailedError(
		'INSERT',
		[],
		Object.assign(new Error('UNIQUE constraint failed'), { code: 'SQLITE_CONSTRAINT_UNIQUE' }),
	);
}

/** The user has exactly these scopes in project-1. */
function grantScopes(...granted: Scope[]) {
	vi.mocked(userHasScopes).mockImplementation(
		async (_user, scopes, _globalOnly, options) =>
			options?.projectId === projectId && scopes.every((scope) => granted.includes(scope)),
	);
}

const destinationProjectId = 'project-2';

/** The user has these scopes in each project, and none in the others. */
function grantScopesIn(granted: Record<string, Scope[]>) {
	vi.mocked(userHasScopes).mockImplementation(async (_user, scopes, _globalOnly, options) => {
		const inProject = granted[options?.projectId ?? ''] ?? [];
		return scopes.every((scope) => inProject.includes(scope));
	});
}

function agent(
	id: string,
	name: string,
	agentProjectId: string,
	isArchived = false,
): KnowledgeCollectionAgent {
	return { id, name, projectId: agentProjectId, isArchived };
}

describe('KnowledgeCollectionCatalogService', () => {
	beforeEach(() => {
		vi.mocked(userHasScopes).mockReset();
		grantScopes('agent:read', 'agent:update');
	});

	describe('create', () => {
		it('creates a shared collection with a slug from its name and returns it', async () => {
			const { service, collectionRepository } = makeService();

			const result = await service.create(user, projectId, input);

			expect(collectionRepository.insertShared).toHaveBeenCalledWith(
				{
					name: input.name,
					description: input.description,
					slug: 'returns_playbook',
					projectId: 'project-1',
					createdById: 'user-1',
				},
				expect.anything(),
			);
			expect(result).toEqual({
				id: 'collection-1',
				name: input.name,
				description: input.description,
				slug: 'returns_playbook',
				homeProject: { id: 'project-1', name: 'Docs', type: 'team' },
				fileCount: 2,
				totalFileSizeBytes: 300,
				agentCount: 1,
				createdAt: '2026-11-20T10:00:00.000Z',
				updatedAt: '2026-11-20T11:00:00.000Z',
			});
		});

		it('trims the name and the description before it checks and saves them', async () => {
			const { service, collectionRepository } = makeService();

			await service.create(user, projectId, {
				name: '  Returns playbook ',
				description: ' How we handle returns and refunds  ',
			});

			expect(collectionRepository.existsByProjectIdAndName).toHaveBeenCalledWith(
				'project-1',
				'Returns playbook',
				{},
			);
			expect(collectionRepository.insertShared).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'Returns playbook',
					description: 'How we handle returns and refunds',
					slug: 'returns_playbook',
				}),
				expect.anything(),
			);
		});

		it('answers conflict for a name with spaces when another create takes the name first', async () => {
			const { service, collectionRepository } = makeService();
			// The first check finds nothing. The check after the failed insert finds the trimmed name.
			let checks = 0;
			collectionRepository.existsByProjectIdAndName.mockImplementation(async (_projectId, name) => {
				checks += 1;
				return checks > 1 && name === 'Returns playbook';
			});
			collectionRepository.insertShared.mockRejectedValue(uniqueConstraintError());

			await expect(
				service.create(user, projectId, { ...input, name: '  Returns playbook ' }),
			).rejects.toThrow(ConflictError);
		});

		it('adds a suffix to the slug when another collection has it', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.existsBySlug.mockImplementation(
				async (slug) => slug === 'returns_playbook',
			);

			await service.create(user, projectId, input);

			const [{ slug }] = collectionRepository.insertShared.mock.calls[0];
			expect(slug).toMatch(/^returns_playbook_[a-z0-9]{6}$/);
		});

		it('answers not found and writes nothing when collections are off', async () => {
			const { service, collectionRepository } = makeService({ collectionsFlag: false });

			await expect(service.create(user, projectId, input)).rejects.toThrow(NotFoundError);
			expect(collectionRepository.insertShared).not.toHaveBeenCalled();
		});

		it('answers forbidden to a user who cannot update agents in the project', async () => {
			grantScopes('agent:read');
			const { service, collectionRepository } = makeService();

			await expect(service.create(user, projectId, input)).rejects.toThrow(ForbiddenError);
			expect(collectionRepository.insertShared).not.toHaveBeenCalled();
		});

		it('answers not found for a project that does not exist', async () => {
			const { service, collectionRepository, projectRepository } = makeService();
			projectRepository.existsBy.mockResolvedValue(false);

			await expect(service.create(user, projectId, input)).rejects.toThrow(NotFoundError);
			expect(projectRepository.existsBy).toHaveBeenCalledWith({ id: 'project-1' });
			expect(collectionRepository.insertShared).not.toHaveBeenCalled();
		});

		it('answers conflict when the project has a collection with the name', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.existsByProjectIdAndName.mockResolvedValue(true);

			await expect(service.create(user, projectId, input)).rejects.toThrow(ConflictError);
			expect(collectionRepository.insertShared).not.toHaveBeenCalled();
		});

		it('answers conflict when another create takes the name first', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.existsByProjectIdAndName
				.mockResolvedValueOnce(false)
				.mockResolvedValueOnce(true);
			collectionRepository.insertShared.mockRejectedValue(uniqueConstraintError());

			await expect(service.create(user, projectId, input)).rejects.toThrow(ConflictError);
		});

		it('tries a new slug when another create takes the slug first', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.existsBySlug
				.mockResolvedValueOnce(false)
				.mockImplementation(async (slug) => slug === 'returns_playbook');
			collectionRepository.insertShared.mockRejectedValueOnce(uniqueConstraintError());

			const result = await service.create(user, projectId, input);

			expect(collectionRepository.insertShared).toHaveBeenCalledTimes(2);
			const [[first], [second]] = collectionRepository.insertShared.mock.calls;
			expect(first.slug).toBe('returns_playbook');
			expect(second.slug).toMatch(/^returns_playbook_[a-z0-9]{6}$/);
			expect(result.id).toBe('collection-1');
		});

		it('stops after a second slug conflict', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.insertShared.mockRejectedValue(uniqueConstraintError());

			await expect(service.create(user, projectId, input)).rejects.toThrow(QueryFailedError);
			expect(collectionRepository.insertShared).toHaveBeenCalledTimes(2);
		});
	});

	describe('getOrCreatePrivateAgentCollection', () => {
		const agent = {
			agentId: 'agent-1',
			agentName: 'Support agent',
			identityId: 'service-account-1',
			createdById: 'user-1',
		};
		const privateCollection = mock<KnowledgeCollection>({ id: 'private-1', kind: 'agent' });

		function makePrivateService() {
			const services = makeService();
			services.projectRepository.getPersonalProjectForUserOrFail.mockResolvedValue(
				mock<Project>({ id: 'personal-1' }),
			);
			return services;
		}

		it('returns the private collection of the agent and creates nothing when it exists', async () => {
			const { service, collectionRepository } = makePrivateService();
			collectionRepository.findPrivateByAgentId.mockResolvedValue(privateCollection);

			await expect(service.getOrCreatePrivateAgentCollection(agent)).resolves.toBe(
				privateCollection,
			);

			expect(collectionRepository.insertPrivateOrIgnore).not.toHaveBeenCalled();
		});

		it('creates the collection in the personal project of the service account', async () => {
			const { service, collectionRepository } = makePrivateService();
			collectionRepository.findPrivateByAgentId
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce(privateCollection);

			await expect(service.getOrCreatePrivateAgentCollection(agent)).resolves.toBe(
				privateCollection,
			);

			expect(collectionRepository.insertPrivateOrIgnore).toHaveBeenCalledExactlyOnceWith(
				{
					name: 'agent-agent-1',
					slug: 'support_agent',
					projectId: 'personal-1',
					agentId: 'agent-1',
					createdById: 'user-1',
				},
				{},
			);
		});

		it('tries a new slug when another collection took the slug, then gives up', async () => {
			const { service, collectionRepository } = makePrivateService();
			// The insert does nothing and no private collection appears.
			collectionRepository.findPrivateByAgentId.mockResolvedValue(null);
			collectionRepository.existsBySlug
				.mockResolvedValueOnce(false)
				.mockResolvedValueOnce(true)
				.mockResolvedValue(false);

			await expect(service.getOrCreatePrivateAgentCollection(agent)).rejects.toThrow(
				UnexpectedError,
			);

			const slugs = collectionRepository.insertPrivateOrIgnore.mock.calls.map(([row]) => row.slug);
			expect(slugs).toHaveLength(2);
			expect(slugs[0]).toBe('support_agent');
			expect(slugs[1]).toMatch(/^support_agent_[a-z0-9]{6}$/);
		});
	});

	describe('get', () => {
		it('returns the collection of the project with its totals', async () => {
			const { service, collectionRepository } = makeService();

			await expect(service.get(user, ref)).resolves.toMatchObject({
				id: 'collection-1',
				homeProject: { id: 'project-1', name: 'Docs', type: 'team' },
				fileCount: 2,
				totalFileSizeBytes: 300,
				agentCount: 1,
			});
			expect(collectionRepository.findSharedSummaryById).toHaveBeenCalledWith('collection-1', {});
		});

		it('answers not found and reads no totals when the collection is not in the project', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedByIdAndProjectId.mockResolvedValue(null);

			await expect(service.get(user, ref)).rejects.toThrow(NotFoundError);
			expect(collectionRepository.findSharedSummaryById).not.toHaveBeenCalled();
		});
	});

	describe('getInProject', () => {
		it('returns the collection that the repository finds in the project', async () => {
			const { service, collectionRepository } = makeService();

			await expect(service.getInProject(user, ref, 'agent:read')).resolves.toBe(collection);
			expect(collectionRepository.findSharedByIdAndProjectId).toHaveBeenCalledWith(
				ref.collectionId,
				ref.projectId,
				{},
			);
		});

		it('answers not found and reads nothing when collections are off', async () => {
			const { service, collectionRepository } = makeService({ collectionsFlag: false });

			await expect(service.getInProject(user, ref, 'agent:read')).rejects.toThrow(NotFoundError);
			expect(collectionRepository.findSharedByIdAndProjectId).not.toHaveBeenCalled();
		});

		it('refuses a user without the scope and reads nothing', async () => {
			const { service, collectionRepository } = makeService();
			grantScopes('agent:read');

			await expect(service.getInProject(user, ref, 'agent:update')).rejects.toThrow(ForbiddenError);
			expect(userHasScopes).toHaveBeenCalledWith(user, ['agent:update'], false, { projectId });
			expect(collectionRepository.findSharedByIdAndProjectId).not.toHaveBeenCalled();
		});

		// The repository finds a collection only in its home project.
		it('answers not found when the repository finds no collection in the project', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedByIdAndProjectId.mockResolvedValue(null);

			await expect(service.getInProject(user, ref, 'agent:read')).rejects.toThrow(NotFoundError);
		});
	});

	describe('listAgentsWithUsage', () => {
		it('returns the agents of a collection of the project with their usage, by name', async () => {
			const { service, storageUsage } = makeService();
			storageUsage.getUsageOfCollectionAgents.mockResolvedValue([
				{ id: 'agent-2', name: 'Beta', projectId, usedBytes: 20 },
				{ id: 'agent-1', name: 'Alpha', projectId, usedBytes: 10 },
			]);

			await expect(service.listAgentsWithUsage(user, ref)).resolves.toEqual([
				{ id: 'agent-1', name: 'Alpha', projectId, usedBytes: 10 },
				{ id: 'agent-2', name: 'Beta', projectId, usedBytes: 20 },
			]);
			expect(storageUsage.getUsageOfCollectionAgents).toHaveBeenCalledWith('collection-1', {});
		});

		it('reads no agents when the collection is not in the project', async () => {
			const { service, collectionRepository, storageUsage } = makeService();
			collectionRepository.findSharedByIdAndProjectId.mockResolvedValue(null);

			await expect(service.listAgentsWithUsage(user, ref)).rejects.toThrow(NotFoundError);
			expect(storageUsage.getUsageOfCollectionAgents).not.toHaveBeenCalled();
		});
	});

	describe('listForUser', () => {
		const member = mock<User>({ id: 'member-1' });
		const instanceOwner = mock<User>({ id: 'owner-1' });

		it('lists the collections of the projects where the member can list agents', async () => {
			const { service, collectionRepository, projectScopeService } = makeService();

			const result = await service.listForUser(member);

			expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(member, ['agent:list']);

			expect(collectionRepository.findSharedSummaries).toHaveBeenCalledWith(
				['project-1', 'personal-1'],
				{},
			);

			expect(result).toEqual({
				count: 1,
				data: [
					{
						id: 'collection-1',
						name: input.name,
						description: input.description,
						slug: 'returns_playbook',
						homeProject: { id: 'project-1', name: 'Docs', type: 'team' },
						fileCount: 2,
						totalFileSizeBytes: 300,
						agentCount: 1,
						createdAt: '2026-11-20T10:00:00.000Z',
						updatedAt: '2026-11-20T11:00:00.000Z',
					},
				],
			});
		});

		it('gives each collection its agent count from the agents module, with one lookup', async () => {
			const { service, collectionRepository, countAgentsByCollection } = makeService();
			const unused = {
				...summary,
				collection: mock<KnowledgeCollection>({ ...summary.collection, id: 'collection-2' }),
			};
			collectionRepository.findSharedSummaries.mockResolvedValue([summary, unused]);

			const result = await service.listForUser(member);

			// The agents module leaves out a collection that nobody uses.
			expect(result.data.map(({ id, agentCount }) => ({ id, agentCount }))).toEqual([
				{ id: 'collection-1', agentCount: 1 },
				{ id: 'collection-2', agentCount: 0 },
			]);
			expect(countAgentsByCollection).toHaveBeenCalledTimes(1);
			expect(countAgentsByCollection).toHaveBeenCalledWith(['collection-1', 'collection-2']);
		});

		it('lists the collections of every project for a global agent:list scope', async () => {
			const { service, collectionRepository, projectScopeService } = makeService();
			// `getProjectIds` answers `null` for a global scope.
			projectScopeService.getProjectIds.mockResolvedValue(null);

			await service.listForUser(instanceOwner);

			expect(collectionRepository.findSharedSummaries).toHaveBeenCalledWith('all', {});
		});

		it('answers an empty list when no collection matches', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedSummaries.mockResolvedValue([]);

			await expect(service.listForUser(member)).resolves.toEqual({ count: 0, data: [] });
		});

		it('answers not found and reads nothing when collections are off', async () => {
			const { service, collectionRepository } = makeService({ collectionsFlag: false });

			await expect(service.listForUser(member)).rejects.toThrow(NotFoundError);
			expect(collectionRepository.findSharedSummaries).not.toHaveBeenCalled();
		});
	});

	describe('update', () => {
		const changes = { name: 'Refunds playbook', description: 'How we refund' };

		it('can change the name and the description, and returns the collection', async () => {
			const { service, collectionRepository } = makeService();

			await service.update(user, projectId, 'collection-1', changes);

			expect(collectionRepository.findSharedByIdAndProjectId).toHaveBeenCalledWith(
				'collection-1',
				'project-1',
				{},
			);
			expect(collectionRepository.updateNameAndDescription).toHaveBeenCalledWith(
				'collection-1',
				changes,
				{},
			);
		});

		it('returns the updated collection', async () => {
			const { service, collectionRepository } = makeService();
			const updatedSummary: KnowledgeCollectionSummary = {
				...summary,
				collection: mock<KnowledgeCollection>({ ...summary.collection, ...changes }),
			};
			collectionRepository.findSharedSummaryById.mockResolvedValue(updatedSummary);

			const result = await service.update(user, projectId, 'collection-1', changes);

			expect(collectionRepository.updateNameAndDescription).toHaveBeenCalledWith(
				'collection-1',
				changes,
				{},
			);
			expect(collectionRepository.findSharedSummaryById).toHaveBeenCalledWith('collection-1', {});
			expect(result).toMatchObject({
				id: 'collection-1',
				name: 'Refunds playbook',
				description: 'How we refund',
				slug: 'returns_playbook',
			});
		});

		it('changes only the fields in the body', async () => {
			const { service, collectionRepository } = makeService();

			await service.update(user, projectId, 'collection-1', { description: 'How we refund' });

			expect(collectionRepository.isNameTakenInProject).not.toHaveBeenCalled();
			expect(collectionRepository.updateNameAndDescription).toHaveBeenCalledWith(
				'collection-1',
				{ description: 'How we refund' },
				{},
			);
		});

		it('writes only the name and the description, also when a caller passes other fields', async () => {
			const { service, collectionRepository } = makeService();
			// A caller that skips the DTO can pass any field, such as the slug or the project.
			const body = {
				name: 'Refunds playbook',
				slug: 'new_slug',
				projectId: 'other-project',
			} as UpdateKnowledgeCollectionDto;

			await service.update(user, projectId, 'collection-1', body);

			expect(collectionRepository.updateNameAndDescription).toHaveBeenCalledWith(
				'collection-1',
				{ name: 'Refunds playbook' },
				{},
			);
		});

		it('trims the name and the description before it checks and saves them', async () => {
			const { service, collectionRepository } = makeService();

			await service.update(user, projectId, 'collection-1', {
				name: '  Refunds playbook ',
				description: ' How we refund  ',
			});

			expect(collectionRepository.isNameTakenInProject).toHaveBeenCalledWith(
				'project-1',
				'Refunds playbook',
				'collection-1',
				{},
			);
			expect(collectionRepository.updateNameAndDescription).toHaveBeenCalledWith(
				'collection-1',
				{ name: 'Refunds playbook', description: 'How we refund' },
				{},
			);
		});

		it('ignores a name of only spaces', async () => {
			const { service, collectionRepository } = makeService();

			await service.update(user, projectId, 'collection-1', { name: '   ' });

			expect(collectionRepository.isNameTakenInProject).not.toHaveBeenCalled();
			expect(collectionRepository.updateNameAndDescription).not.toHaveBeenCalled();
		});

		it('writes nothing for an empty body and returns the collection', async () => {
			const { service, collectionRepository } = makeService();

			const result = await service.update(user, projectId, 'collection-1', {});

			expect(collectionRepository.updateNameAndDescription).not.toHaveBeenCalled();
			expect(result.id).toBe('collection-1');
		});

		it('checks the name against the other collections of the project only', async () => {
			const { service, collectionRepository } = makeService();

			await service.update(user, projectId, 'collection-1', changes);

			expect(collectionRepository.isNameTakenInProject).toHaveBeenCalledWith(
				'project-1',
				'Refunds playbook',
				'collection-1',
				{},
			);
		});

		it('returns a conflict errorwhen another collection of the project has the name', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.isNameTakenInProject.mockResolvedValue(true);

			await expect(service.update(user, projectId, 'collection-1', changes)).rejects.toThrow(
				ConflictError,
			);
			expect(collectionRepository.updateNameAndDescription).not.toHaveBeenCalled();
		});

		it('returns a conflict error when another rename takes the name first', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.updateNameAndDescription.mockRejectedValue(uniqueConstraintError());

			await expect(service.update(user, projectId, 'collection-1', changes)).rejects.toThrow(
				ConflictError,
			);
		});

		it('returns not found for a collection that is not in the project', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedByIdAndProjectId.mockResolvedValue(null);

			await expect(service.update(user, projectId, 'collection-1', changes)).rejects.toThrow(
				NotFoundError,
			);
			expect(collectionRepository.updateNameAndDescription).not.toHaveBeenCalled();
		});

		it('returns forbidden for a user who cannot update agents in the project', async () => {
			grantScopes('agent:read');
			const { service, collectionRepository } = makeService();

			await expect(service.update(user, projectId, 'collection-1', changes)).rejects.toThrow(
				ForbiddenError,
			);
			expect(collectionRepository.findSharedByIdAndProjectId).not.toHaveBeenCalled();
		});

		it('returns not found when collections are off', async () => {
			const { service, collectionRepository } = makeService({ collectionsFlag: false });

			await expect(service.update(user, projectId, 'collection-1', changes)).rejects.toThrow(
				NotFoundError,
			);
			expect(collectionRepository.updateNameAndDescription).not.toHaveBeenCalled();
		});
	});

	describe('delete', () => {
		it('deletes the rows and the database content in one transaction, then the other content', async () => {
			const { service, collectionRepository, fileRepository, fileCleanupService } = makeService();
			const s3File = {
				storedAt: 's3' as const,
				storageKey: 'knowledge-collections/collection-1/files/f2/content',
			};
			fileRepository.findStorageReferencesByCollectionId.mockResolvedValue([
				{ storedAt: 'db', storageKey: 'uuid-1' },
				s3File,
			]);

			await expect(service.delete(user, projectId, 'collection-1')).resolves.toEqual({
				success: true,
			});
			expect(fileRepository.deleteDatabaseContent).toHaveBeenCalledWith(['uuid-1'], transactionCtx);
			expect(collectionRepository.deleteSharedInProject).toHaveBeenCalledWith(
				'collection-1',
				projectId,
				transactionCtx,
			);
			expect(fileCleanupService.deleteStoredFiles).toHaveBeenCalledExactlyOnceWith([s3File], {
				collectionId: 'collection-1',
			});
			const callOrder = [
				collectionRepository.lockSharedInProject,
				fileRepository.findStorageReferencesByCollectionId,
				fileRepository.deleteDatabaseContent,
				collectionRepository.deleteSharedInProject,
				fileCleanupService.deleteStoredFiles,
			].map((step) => step.mock.invocationCallOrder[0]);
			expect(callOrder).toEqual([...callOrder].sort((a, b) => a - b));
		});

		it('emits the agents that used the collection, after the delete', async () => {
			const { service, collectionRepository, eventService } = makeService();
			collectionRepository.findAgentIds.mockResolvedValue(['agent-1', 'agent-2']);

			await service.delete(user, projectId, 'collection-1');

			expect(eventService.emit).toHaveBeenCalledExactlyOnceWith(
				'knowledge-collection-removed-from-agents',
				{ collectionId: 'collection-1', agentIds: ['agent-1', 'agent-2'], reason: 'deleted' },
			);
			expect(collectionRepository.deleteSharedInProject.mock.invocationCallOrder[0]).toBeLessThan(
				eventService.emit.mock.invocationCallOrder[0],
			);
		});

		it('answers success and deletes nothing for a missing collection', async () => {
			const { service, collectionRepository, fileRepository, eventService } = makeService();
			collectionRepository.lockSharedInProject.mockResolvedValue(false);

			await expect(service.delete(user, projectId, 'missing')).resolves.toEqual({
				success: true,
			});
			expect(fileRepository.deleteDatabaseContent).not.toHaveBeenCalled();
			expect(collectionRepository.deleteSharedInProject).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('returns forbidden for a user who cannot update agents in the project', async () => {
			grantScopes('agent:read');
			const { service, collectionRepository, fileCleanupService, eventService } = makeService();

			await expect(service.delete(user, projectId, 'collection-1')).rejects.toThrow(ForbiddenError);
			expect(collectionRepository.deleteSharedInProject).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(fileCleanupService.deleteStoredFiles).not.toHaveBeenCalled();
		});

		it('returns not found when collections are off', async () => {
			const { service, collectionRepository, eventService } = makeService({
				collectionsFlag: false,
			});

			await expect(service.delete(user, projectId, 'collection-1')).rejects.toThrow(NotFoundError);
			expect(collectionRepository.deleteSharedInProject).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	describe('countAgentCollections', () => {
		it('counts the collections that the agent can search', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.countSearchableByAgent.mockResolvedValue(2);

			await expect(service.countAgentCollections('agent-1', 'project-1')).resolves.toBe(2);
			expect(collectionRepository.countSearchableByAgent).toHaveBeenCalledWith(
				'agent-1',
				'project-1',
				{},
			);
		});
	});

	describe('previewTransfer', () => {
		beforeEach(() => {
			grantScopesIn({ [projectId]: ['agent:update'], [destinationProjectId]: ['agent:update'] });
		});

		it('names the active agents outside the destination by name, and tells whether the destination has the name', async () => {
			const { service, collectionRepository, findAgents } = makeService();
			collectionRepository.findAgentIds.mockResolvedValue(['zed', 'archived', 'inside', 'ann']);
			findAgents.mockResolvedValue([
				agent('zed', 'Zed', projectId),
				agent('archived', 'Old', projectId, true),
				agent('inside', 'Inside', destinationProjectId),
				agent('ann', 'Ann', projectId),
			]);
			collectionRepository.existsByProjectIdAndName.mockResolvedValue(true);

			await expect(service.previewTransfer(user, ref, destinationProjectId)).resolves.toEqual({
				agents: [
					{ id: 'ann', name: 'Ann', projectId },
					{ id: 'zed', name: 'Zed', projectId },
				],
				nameInUse: true,
			});
			expect(collectionRepository.existsByProjectIdAndName).toHaveBeenCalledWith(
				destinationProjectId,
				'Returns playbook',
				{},
			);
		});

		it('answers not found for a destination where the user cannot update agents', async () => {
			grantScopesIn({ [projectId]: ['agent:update'], [destinationProjectId]: ['agent:read'] });
			const { service, collectionRepository } = makeService();

			await expect(service.previewTransfer(user, ref, destinationProjectId)).rejects.toThrow(
				NotFoundError,
			);
			expect(collectionRepository.findAgentIds).not.toHaveBeenCalled();
		});

		it('answers not found for a destination that does not exist', async () => {
			const { service, projectRepository } = makeService();
			projectRepository.existsBy.mockResolvedValue(false);

			await expect(service.previewTransfer(user, ref, destinationProjectId)).rejects.toThrow(
				NotFoundError,
			);
		});

		it('refuses the home project as the destination', async () => {
			const { service } = makeService();

			await expect(service.previewTransfer(user, ref, projectId)).rejects.toThrow(BadRequestError);
		});

		it('refuses a user who cannot update agents in the home project', async () => {
			grantScopesIn({ [projectId]: ['agent:read'], [destinationProjectId]: ['agent:update'] });
			const { service, collectionRepository } = makeService();

			await expect(service.previewTransfer(user, ref, destinationProjectId)).rejects.toThrow(
				ForbiddenError,
			);
			expect(collectionRepository.findAgentIds).not.toHaveBeenCalled();
		});
	});

	describe('transfer', () => {
		beforeEach(() => {
			grantScopesIn({ [projectId]: ['agent:update'], [destinationProjectId]: ['agent:update'] });
		});

		it('moves the collection inside the fences of both projects and removes it from every agent outside the destination', async () => {
			const { service, collectionRepository, findAgents, projectDeletionRepository } =
				makeService();
			collectionRepository.findAgentIds.mockResolvedValue([
				'agent-1',
				'archived',
				'inside',
				'unknown',
			]);
			findAgents.mockResolvedValue([
				agent('agent-1', 'Support', projectId),
				agent('archived', 'Old', projectId, true),
				agent('inside', 'Inside', destinationProjectId),
			]);

			await expect(service.transfer(user, ref, destinationProjectId)).resolves.toMatchObject({
				id: 'collection-1',
			});

			expect(projectDeletionRepository.withWritableProject.mock.calls.map(([id]) => id)).toEqual([
				projectId,
				destinationProjectId,
			]);
			expect(collectionRepository.transferShared).toHaveBeenCalledExactlyOnceWith(
				'collection-1',
				destinationProjectId,
				transactionCtx,
				{},
			);
			// An agent that the agents module does not know has no sign of being in the destination.
			expect(collectionRepository.removeAgents).toHaveBeenCalledExactlyOnceWith(
				'collection-1',
				['agent-1', 'archived', 'unknown'],
				transactionCtx,
			);
			expect(collectionRepository.lockSharedInProject.mock.invocationCallOrder[0]).toBeLessThan(
				collectionRepository.transferShared.mock.invocationCallOrder[0],
			);
		});

		it('tells the agents module and records the move after the commit', async () => {
			const { service, collectionRepository, findAgents, eventService, telemetry } = makeService();
			collectionRepository.findAgentIds.mockResolvedValue(['agent-1', 'agent-2']);
			findAgents.mockResolvedValue([
				agent('agent-1', 'Support', projectId),
				agent('agent-2', 'Sales', projectId),
			]);

			await service.transfer(user, ref, destinationProjectId);

			expect(eventService.emit).toHaveBeenCalledExactlyOnceWith(
				'knowledge-collection-removed-from-agents',
				{ collectionId: 'collection-1', agentIds: ['agent-1', 'agent-2'], reason: 'moved' },
			);
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CONTEXT.USER_MOVED_KNOWLEDGE_COLLECTION,
				{
					user_id: 'user-1',
					collection_id: 'collection-1',
					source_project_id: projectId,
					destination_project_id: destinationProjectId,
					agents_removed_count: 2,
				},
			);
			expect(collectionRepository.transferShared.mock.invocationCallOrder[0]).toBeLessThan(
				eventService.emit.mock.invocationCallOrder[0],
			);
		});

		it('records a move of a collection without agents, and emits no event', async () => {
			const { service, eventService, telemetry } = makeService();

			await service.transfer(user, ref, destinationProjectId);

			expect(eventService.emit).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CONTEXT.USER_MOVED_KNOWLEDGE_COLLECTION,
				expect.objectContaining({ agents_removed_count: 0 }),
			);
		});

		it('answers conflict and moves nothing when the destination has a collection with the name', async () => {
			const { service, collectionRepository, telemetry } = makeService();
			collectionRepository.existsByProjectIdAndName.mockResolvedValue(true);

			await expect(service.transfer(user, ref, destinationProjectId)).rejects.toThrow(
				ConflictError,
			);
			expect(collectionRepository.transferShared).not.toHaveBeenCalled();
			expect(collectionRepository.removeAgents).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('answers conflict when another collection takes the name in the destination first', async () => {
			const { service, collectionRepository, eventService } = makeService();
			collectionRepository.transferShared.mockRejectedValue(uniqueConstraintError());

			await expect(service.transfer(user, ref, destinationProjectId)).rejects.toThrow(
				ConflictError,
			);
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('answers not found when the collection left the project before the lock', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.lockSharedInProject.mockResolvedValue(false);

			await expect(service.transfer(user, ref, destinationProjectId)).rejects.toThrow(
				NotFoundError,
			);
			expect(collectionRepository.transferShared).not.toHaveBeenCalled();
		});

		it('refuses a move while one of the projects is being deleted', async () => {
			const { service, collectionRepository, projectDeletionRepository } = makeService();
			projectDeletionRepository.withWritableProject.mockRejectedValue(
				new KnowledgeProjectBeingDeletedError(),
			);

			await expect(service.transfer(user, ref, destinationProjectId)).rejects.toThrow(
				"This project is being deleted. Knowledge collections can't be moved to or from it.",
			);
			expect(collectionRepository.transferShared).not.toHaveBeenCalled();
		});

		it('answers not found and moves nothing for a destination where the user cannot update agents', async () => {
			grantScopesIn({ [projectId]: ['agent:update'] });
			const { service, collectionRepository } = makeService();

			await expect(service.transfer(user, ref, destinationProjectId)).rejects.toThrow(
				NotFoundError,
			);
			expect(collectionRepository.transferShared).not.toHaveBeenCalled();
		});

		it('refuses the home project as the destination', async () => {
			const { service, collectionRepository } = makeService();

			await expect(service.transfer(user, ref, projectId)).rejects.toThrow(BadRequestError);
			expect(collectionRepository.transferShared).not.toHaveBeenCalled();
		});
	});

	describe('transferAllInProject', () => {
		const sourceId = 'personal-1';
		const targetId = 'project-2';
		const oldUpdatedAt = new Date('2026-01-01T00:00:00.000Z');

		function sharedCollection(id: string, name = `Collection ${id}`, slug = `slug_${id}`) {
			// Use a plain object. `mock()` changes the date into a proxy object.
			return { id, name, slug, updatedAt: oldUpdatedAt } as KnowledgeCollection;
		}

		it('does nothing when the source project has no shared collections', async () => {
			const { service, collectionRepository, eventService } = makeService();
			collectionRepository.findSharedByProjectId.mockResolvedValue([]);

			const sendEvents = await service.transferAllInProject(sourceId, targetId, transactionCtx, {
				sourceIsBeingDeleted: false,
			});
			await sendEvents();

			expect(collectionRepository.transferShared).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('keeps the last updated time of each collection', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedByProjectId.mockResolvedValue([
				sharedCollection('c1'),
				sharedCollection('c2'),
			]);

			await service.transferAllInProject(sourceId, targetId, transactionCtx, {
				sourceIsBeingDeleted: false,
			});

			const savedTimes = collectionRepository.transferShared.mock.calls.map(
				([, , , changes]) => changes?.updatedAt,
			);
			expect(savedTimes).toEqual([oldUpdatedAt, oldUpdatedAt]);
		});

		it('moves the collections out of a project that is already being deleted', async () => {
			const { service, collectionRepository, projectDeletionRepository } = makeService();
			collectionRepository.findSharedByProjectId.mockResolvedValue([
				sharedCollection('c1'),
				sharedCollection('c2'),
			]);
			// The source project has its deletion mark, so the normal check refuses it.
			projectDeletionRepository.withWritableProject.mockImplementation(async (projectId, write) => {
				if (projectId === sourceId) {
					throw new KnowledgeProjectBeingDeletedError();
				}

				return await write(transactionCtx);
			});

			await service.transferAllInProject(sourceId, targetId, transactionCtx, {
				sourceIsBeingDeleted: true,
			});

			expect(collectionRepository.transferShared).toHaveBeenCalledTimes(2);
		});

		it('adds the slug to a name that the target project already has', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedByProjectId.mockResolvedValue([
				sharedCollection('c1', 'HR policies', 'hr_policies_slug'),
			]);
			collectionRepository.existsByProjectIdAndName.mockImplementation(
				async (_projectId, name) => name === 'HR policies',
			);

			await service.transferAllInProject(sourceId, targetId, transactionCtx, {
				sourceIsBeingDeleted: false,
			});

			const [, , , changes] = collectionRepository.transferShared.mock.calls[0];
			expect(changes?.name).toBe('HR policies (hr_policies_slug)');
		});

		it('shortens a long name to fit the API limit without splitting an emoji', async () => {
			const { service, collectionRepository } = makeService();
			// 64 emojis are 128 characters for the API, the longest valid name.
			collectionRepository.findSharedByProjectId.mockResolvedValue([
				sharedCollection('c1', '😀'.repeat(64), 'hr_policies_slug'),
			]);

			// We force the name to be taken in the target project, so the service will try to append the slug.
			collectionRepository.existsByProjectIdAndName.mockImplementation(
				async (_projectId, name) => name === '😀'.repeat(64),
			);

			await service.transferAllInProject(sourceId, targetId, transactionCtx, {
				sourceIsBeingDeleted: false,
			});

			const [, , , changes] = collectionRepository.transferShared.mock.calls[0];
			const newName = changes?.name ?? '';

			// The suffix " (hr_policies_slug)" is 19 characters, so 128 - 19 = 109 are left for the name.
			// Each emoji is 2 characters: 54 emojis (108) fit, 55 (110) do not. The name has 64 emojis,
			// so the service must cut it to 54 emojis and append the suffix. The total is 127 characters.
			expect(newName).toBe(`${'😀'.repeat(54)} (hr_policies_slug)`);
			expect(newName.length).toBe(127);
		});

		it('sends no event before the returned function runs', async () => {
			const { service, collectionRepository, eventService } = makeService();
			collectionRepository.findSharedByProjectId.mockResolvedValue([sharedCollection('c1')]);
			collectionRepository.findAgentIds.mockResolvedValue(['a1']);

			const sendEvents = await service.transferAllInProject(sourceId, targetId, transactionCtx, {
				sourceIsBeingDeleted: false,
			});
			expect(eventService.emit).not.toHaveBeenCalled();

			await sendEvents();
			expect(eventService.emit).toHaveBeenCalledOnce();
		});

		it('sends one event for each agent, also when the agent lost more than one collection', async () => {
			const { service, collectionRepository, eventService } = makeService();
			collectionRepository.findSharedByProjectId.mockResolvedValue([
				sharedCollection('c1'),
				sharedCollection('c2'),
				sharedCollection('c3'),
			]);
			const agentsOf: Record<string, string[]> = {
				c1: ['a1', 'a2'],
				c2: ['a2', 'a3'],
				c3: ['a1'],
			};
			collectionRepository.findAgentIds.mockImplementation(async (id) => agentsOf[id]);

			const sendEvents = await service.transferAllInProject(sourceId, targetId, transactionCtx, {
				sourceIsBeingDeleted: false,
			});
			await sendEvents();

			expect(eventService.emit.mock.calls).toEqual([
				[
					'knowledge-collection-removed-from-agents',
					{ collectionId: 'c1', agentIds: ['a1', 'a2'], reason: 'moved' },
				],
				[
					'knowledge-collection-removed-from-agents',
					{ collectionId: 'c2', agentIds: ['a3'], reason: 'moved' },
				],
			]);
		});

		it.each([
			{
				case: 'a project is being deleted',
				failure: new KnowledgeProjectBeingDeletedError(),
				expected: BadRequestError,
			},
			{
				case: 'the database refuses the duplicate name',
				failure: uniqueConstraintError(),
				expected: ConflictError,
			},
		])('throws a clear error when $case', async ({ failure, expected }) => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedByProjectId.mockResolvedValue([sharedCollection('c1')]);
			collectionRepository.transferShared.mockRejectedValue(failure);

			const error = await service
				.transferAllInProject(sourceId, targetId, transactionCtx, { sourceIsBeingDeleted: false })
				.catch((caught: unknown) => caught);

			expect(error).toBeInstanceOf(expected);
			expect((error as Error).message).toMatch(/collection/i);
		});

		it('throws any other error as it is', async () => {
			const { service, collectionRepository } = makeService();
			const failure = new Error('Connection lost');
			collectionRepository.findSharedByProjectId.mockResolvedValue([sharedCollection('c1')]);
			collectionRepository.removeAgents.mockRejectedValue(failure);

			await expect(
				service.transferAllInProject(sourceId, targetId, transactionCtx, {
					sourceIsBeingDeleted: false,
				}),
			).rejects.toBe(failure);
		});
	});

	describe('listForAgent', () => {
		it('lists the collections of the project by name, with the collections of the agent marked', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedByProjectId.mockResolvedValue([
				mock<KnowledgeCollection>({ id: 'c-2', name: 'Returns', description: 'Refunds' }),
				mock<KnowledgeCollection>({ id: 'c-1', name: 'Pricing', description: null }),
			]);
			collectionRepository.findAgentCollectionIds.mockResolvedValue(['c-2']);
			collectionRepository.findFileTotals.mockResolvedValue(
				new Map([['c-2', { fileCount: 3, totalFileSizeBytes: 300 }]]),
			);

			await expect(service.listForAgent(user, projectId, 'agent-1')).resolves.toEqual([
				{
					id: 'c-1',
					name: 'Pricing',
					description: '',
					fileCount: 0,
					totalSizeBytes: 0,
					usedByAgent: false,
				},
				{
					id: 'c-2',
					name: 'Returns',
					description: 'Refunds',
					fileCount: 3,
					totalSizeBytes: 300,
					usedByAgent: true,
				},
			]);
			expect(collectionRepository.findFileTotals).toHaveBeenCalledOnce();
			expect(collectionRepository.findFileTotals).toHaveBeenCalledWith(['c-2', 'c-1'], {});
			expect(collectionRepository.findSharedByProjectId).toHaveBeenCalledWith(projectId, {});
			expect(collectionRepository.findAgentCollectionIds).toHaveBeenCalledWith('agent-1', {});
		});

		it('marks no collection as used, and reads no agent links, without an agent', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedByProjectId.mockResolvedValue([
				mock<KnowledgeCollection>({ id: 'c-1', name: 'Pricing', description: 'Prices' }),
			]);

			await expect(service.listForAgent(user, projectId)).resolves.toEqual([
				{
					id: 'c-1',
					name: 'Pricing',
					description: 'Prices',
					fileCount: 0,
					totalSizeBytes: 0,
					usedByAgent: false,
				},
			]);
			expect(collectionRepository.findAgentCollectionIds).not.toHaveBeenCalled();
		});

		it('answers not found and reads nothing when collections are off', async () => {
			const { service, collectionRepository } = makeService({ collectionsFlag: false });

			await expect(service.listForAgent(user, projectId, 'agent-1')).rejects.toThrow(NotFoundError);
			expect(collectionRepository.findSharedByProjectId).not.toHaveBeenCalled();
		});

		it('refuses a user who cannot read agents in the project', async () => {
			grantScopes();
			const { service, collectionRepository } = makeService();

			await expect(service.listForAgent(user, projectId, 'agent-1')).rejects.toThrow(
				ForbiddenError,
			);
			expect(collectionRepository.findSharedByProjectId).not.toHaveBeenCalled();
		});
	});

	describe.each(['addAgent', 'removeAgent'] as const)('%s', (method) => {
		const ctx = { trx: undefined };
		const writeFence = vi.fn(async (write) => await write(ctx)) as KnowledgeWriteRunner;

		beforeEach(() => {
			vi.mocked(writeFence).mockClear();
		});

		it('writes the dependency row inside the fence', async () => {
			const { service, collectionRepository } = makeService();

			await service[method](user, ref, 'agent-1', writeFence);

			expect(writeFence).toHaveBeenCalledOnce();
			expect(collectionRepository[method]).toHaveBeenCalledWith('collection-1', 'agent-1', ctx);
		});

		it('answers not found and writes nothing when the collection is not in the project', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.findSharedByIdAndProjectId.mockResolvedValue(null);

			await expect(service[method](user, ref, 'agent-1', writeFence)).rejects.toThrow(
				NotFoundError,
			);
			expect(writeFence).not.toHaveBeenCalled();
			expect(collectionRepository[method]).not.toHaveBeenCalled();
		});
	});

	describe('link changes', () => {
		const ctx = { trx: undefined };
		const writeFence = vi.fn(async (write) => await write(ctx)) as KnowledgeWriteRunner;

		function makeLinkService({
			linked,
			agentCount,
			agentCollectionIds,
			fileCount,
		}: {
			linked: boolean;
			/** Agents of the collection as the usage count reports them, without archived agents. */
			agentCount: number;
			agentCollectionIds: string[];
			fileCount?: number;
		}) {
			const made = makeService();
			made.collectionRepository.addAgent.mockResolvedValue(!linked);
			made.collectionRepository.removeAgent.mockResolvedValue(linked);
			made.collectionRepository.findAgentCollectionIds.mockResolvedValue(agentCollectionIds);
			made.countAgentsByCollection.mockResolvedValue(
				agentCount === 0 ? new Map() : new Map([['collection-1', agentCount]]),
			);
			made.collectionRepository.findFileTotals.mockResolvedValue(
				fileCount === undefined
					? new Map()
					: new Map([['collection-1', { fileCount, totalFileSizeBytes: 1 }]]),
			);
			return made;
		}

		it('reports a new link with the counts after the add', async () => {
			const { service, collectionRepository, countAgentsByCollection } = makeLinkService({
				linked: false,
				agentCount: 2,
				agentCollectionIds: ['collection-1', 'collection-2', 'collection-3'],
				fileCount: 4,
			});

			await expect(service.addAgent(user, ref, 'agent-1', writeFence)).resolves.toEqual({
				changed: true,
				counts: { collectionAgentCount: 2, agentCollectionCount: 3, collectionFileCount: 4 },
			});
			expect(collectionRepository.addAgent).toHaveBeenCalledWith('collection-1', 'agent-1', ctx);
			expect(countAgentsByCollection).toHaveBeenCalledWith(['collection-1']);
		});

		it('reports no change for a repeated add without reading the counts', async () => {
			const { service, collectionRepository, countAgentsByCollection } = makeLinkService({
				linked: true,
				agentCount: 1,
				agentCollectionIds: ['collection-1'],
			});

			await expect(service.addAgent(user, ref, 'agent-1', writeFence)).resolves.toEqual({
				changed: false,
				counts: undefined,
			});
			expect(countAgentsByCollection).not.toHaveBeenCalled();
			expect(collectionRepository.findAgentCollectionIds).not.toHaveBeenCalled();
		});

		it('reports a removed link with the counts after the remove', async () => {
			const { service, collectionRepository } = makeLinkService({
				linked: true,
				agentCount: 0,
				agentCollectionIds: [],
				fileCount: 2,
			});

			await expect(service.removeAgent(user, ref, 'agent-1', writeFence)).resolves.toEqual({
				changed: true,
				counts: { collectionAgentCount: 0, agentCollectionCount: 0, collectionFileCount: 2 },
			});
			expect(collectionRepository.removeAgent).toHaveBeenCalledWith('collection-1', 'agent-1', ctx);
		});

		it('reports no change for a remove of a missing link without reading the counts', async () => {
			const { service, collectionRepository, countAgentsByCollection } = makeLinkService({
				linked: false,
				agentCount: 1,
				agentCollectionIds: ['collection-2'],
			});

			await expect(service.removeAgent(user, ref, 'agent-1', writeFence)).resolves.toEqual({
				changed: false,
				counts: undefined,
			});
			expect(countAgentsByCollection).not.toHaveBeenCalled();
			expect(collectionRepository.findAgentCollectionIds).not.toHaveBeenCalled();
			expect(collectionRepository.findFileTotals).not.toHaveBeenCalled();
		});

		it('saves the link without counts when a count fails', async () => {
			const { service, collectionRepository, countAgentsByCollection } = makeLinkService({
				linked: false,
				agentCount: 1,
				agentCollectionIds: ['collection-1'],
			});
			countAgentsByCollection.mockRejectedValue(new Error('db down'));

			await expect(service.addAgent(user, ref, 'agent-1', writeFence)).resolves.toEqual({
				changed: true,
				counts: undefined,
			});
			expect(collectionRepository.addAgent).toHaveBeenCalledWith('collection-1', 'agent-1', ctx);
		});
	});

	describe('addAgent', () => {
		const ctx = { trx: undefined };
		const writeFence = vi.fn(async (write) => await write(ctx)) as KnowledgeWriteRunner;

		it('checks the project again under the collection lock, before it writes the link', async () => {
			const { service, collectionRepository } = makeService();

			await service.addAgent(user, ref, 'agent-1', writeFence);

			expect(collectionRepository.lockSharedInProject).toHaveBeenCalledWith(
				'collection-1',
				projectId,
				ctx,
			);
			expect(collectionRepository.lockSharedInProject.mock.invocationCallOrder[0]).toBeLessThan(
				collectionRepository.addAgent.mock.invocationCallOrder[0],
			);
		});

		it('answers not found and writes no link when a move took the collection out of the project first', async () => {
			const { service, collectionRepository } = makeService();
			collectionRepository.lockSharedInProject.mockResolvedValue(false);

			await expect(service.addAgent(user, ref, 'agent-1', writeFence)).rejects.toThrow(
				NotFoundError,
			);
			expect(collectionRepository.addAgent).not.toHaveBeenCalled();
		});

		it('checks that the agent has room for the collection before it writes the link', async () => {
			const { service, collectionRepository, storageUsage } = makeService();

			await service.addAgent(user, ref, 'agent-1', writeFence);

			expect(storageUsage.assertAgentHasRoomForCollection).toHaveBeenCalledWith(
				'agent-1',
				'collection-1',
				ctx,
			);
			expect(storageUsage.assertAgentHasRoomForCollection.mock.invocationCallOrder[0]).toBeLessThan(
				collectionRepository.addAgent.mock.invocationCallOrder[0],
			);
		});

		it('writes no link when the collection does not fit', async () => {
			const { service, collectionRepository, storageUsage } = makeService();
			const refusal = agentStorageLimitError({
				limitBytes: 500,
				usedBytes: 300,
				requiredBytes: 400,
				addition: 'collection',
			});
			storageUsage.assertAgentHasRoomForCollection.mockRejectedValue(refusal);

			await expect(service.addAgent(user, ref, 'agent-1', writeFence)).rejects.toBe(refusal);
			expect(collectionRepository.addAgent).not.toHaveBeenCalled();
		});
	});
});
