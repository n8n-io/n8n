/* eslint-disable @typescript-eslint/unbound-method -- mock-based tests intentionally reference unbound methods */
<<<<<<< HEAD
import type { AgentIntegrationConfig } from '@n8n/api-types';
import type { GlobalConfig } from '@n8n/config';
=======
import { DEFAULT_AGENT_PERSONALISATION, type AgentIntegrationConfig } from '@n8n/api-types';
>>>>>>> d1a2ed89d (feat(core, editor): Show who started an execution in the execution lists (#46235))
import {
	AgentTagMapping,
	LIKE_ESCAPE_CLAUSE,
	type FolderRepository,
	type ServiceAccountRepository,
	type TransactionRunner,
} from '@n8n/db';
import { In } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { mockEntityManager } from '@test/mocking';

import { Agent } from '../entities/agent.entity';
import { AgentRepository } from '../repositories/agent.repository';

const entityManager = mockEntityManager(Agent);
const mockDataSource = { manager: entityManager };
const globalConfig = mock<GlobalConfig>({ tags: { disabled: false } });

describe('AgentRepository', () => {
	let repository: AgentRepository;
	const folderRepository = mock<FolderRepository>();

	beforeEach(() => {
		vi.clearAllMocks();
		globalConfig.tags.disabled = false;
		repository = new AgentRepository(
			mockDataSource as never,
			mock<TransactionRunner>(),
			globalConfig,
			folderRepository,
			mock<ServiceAccountRepository>(),
		);
	});

	describe('findByIdAndProjectId', () => {
		it('calls findOne with id, projectId, and the activeVersion relation', async () => {
			const agent = mock<Agent>({ id: 'agent-1', projectId: 'project-1' });
			vi.spyOn(repository, 'findOne').mockResolvedValue(agent);

			const result = await repository.findByIdAndProjectId('agent-1', 'project-1');

			expect(repository.findOne).toHaveBeenCalledWith({
				where: { id: 'agent-1', projectId: 'project-1', scope: 'project' },
				relations: { activeVersion: true, tags: true },
			});
			expect(result).toBe(agent);
		});

		it('returns null when no agent matches', async () => {
			vi.spyOn(repository, 'findOne').mockResolvedValue(null);

			const result = await repository.findByIdAndProjectId('agent-1', 'project-1');

			expect(result).toBeNull();
		});

		it('omits the tags relation when tags are disabled', async () => {
			globalConfig.tags.disabled = true;
			const agent = mock<Agent>({ id: 'agent-1', projectId: 'project-1' });
			vi.spyOn(repository, 'findOne').mockResolvedValue(agent);

			await repository.findByIdAndProjectId('agent-1', 'project-1');

			expect(repository.findOne).toHaveBeenCalledWith({
				where: { id: 'agent-1', projectId: 'project-1', scope: 'project' },
				relations: { activeVersion: true },
			});
		});
	});

	describe('findById', () => {
		it('calls findOne with the id, the project scope and the activeVersion relation', async () => {
			const agent = mock<Agent>({ id: 'agent-1' });
			entityManager.findOne.mockResolvedValue(agent);

			const result = await repository.findById('agent-1');

			expect(entityManager.findOne).toHaveBeenCalledWith(Agent, {
				where: { id: 'agent-1', scope: 'project' },
				relations: { activeVersion: true, tags: true },
			});
			expect(result).toBe(agent);
		});
	});

	describe('findNameAndProject', () => {
		const supportIcon = {
			icon: 'headset',
			gradient: { from: '#1E88E5', to: '#8E24AA', angle: 200, fromStop: 10, toStop: 90 },
		};

		it.each([
			['its id', { id: 'instance-agent' }],
			['its service account', { identityId: 'account-1' }],
		])(
			'reads an agent of any scope by %s, so an instance agent has no project',
			async (_case, by) => {
				vi.spyOn(repository, 'findOne').mockResolvedValue(
					Object.assign(new Agent(), {
						id: 'instance-agent',
						name: 'Builder',
						projectId: null,
						schema: null,
					}),
				);

				const result = await repository.findNameAndProject(by);

				expect(repository.findOne).toHaveBeenCalledWith({
					select: ['id', 'name', 'projectId', 'schema'],
					where: by,
				});
				expect(result).toEqual({
					id: 'instance-agent',
					name: 'Builder',
					projectId: null,
					personalisation: DEFAULT_AGENT_PERSONALISATION,
				});
			},
		);

		it('returns the project and the icon and gradient of a project agent', async () => {
			vi.spyOn(repository, 'findOne').mockResolvedValue(
				Object.assign(new Agent(), {
					id: 'agent-1',
					name: 'Support Agent',
					projectId: 'project-1',
					schema: { name: 'Support Agent', personalisation: supportIcon } as Agent['schema'],
				}),
			);

			await expect(repository.findNameAndProject({ id: 'agent-1' })).resolves.toEqual({
				id: 'agent-1',
				name: 'Support Agent',
				projectId: 'project-1',
				personalisation: supportIcon,
			});
		});

		it('returns null when no agent matches', async () => {
			vi.spyOn(repository, 'findOne').mockResolvedValue(null);

			await expect(repository.findNameAndProject({ identityId: 'gone' })).resolves.toBeNull();
		});
	});

	describe('findNamesAndProjectsByIdentityIds', () => {
		it('returns the icon and gradient of each agent with its account', async () => {
			const personalisation = {
				icon: 'headset',
				gradient: { from: '#1E88E5', to: '#8E24AA', angle: 200, fromStop: 10, toStop: 90 },
			};
			vi.spyOn(repository, 'find').mockResolvedValue([
				Object.assign(new Agent(), {
					identityId: 'account-1',
					id: 'agent-1',
					name: 'Support Agent',
					projectId: 'project-1',
					schema: { personalisation } as Agent['schema'],
				}),
			]);

			await expect(repository.findNamesAndProjectsByIdentityIds(['account-1'])).resolves.toEqual([
				{
					identityId: 'account-1',
					id: 'agent-1',
					name: 'Support Agent',
					projectId: 'project-1',
					personalisation,
				},
			]);
			expect(repository.find).toHaveBeenCalledWith({
				select: ['identityId', 'id', 'name', 'projectId', 'schema'],
				where: { identityId: In(['account-1']) },
			});
		});
	});

	describe('findByIdInProjects', () => {
		it('returns null without querying when projectIds is empty', async () => {
			const findOne = vi.spyOn(repository, 'findOne');

			const result = await repository.findByIdInProjects('agent-1', []);

			expect(result).toBeNull();
			expect(findOne).not.toHaveBeenCalled();
		});

		it('constrains the lookup to the given project ids', async () => {
			const agent = mock<Agent>({ id: 'agent-1' });
			vi.spyOn(repository, 'findOne').mockResolvedValue(agent);

			const result = await repository.findByIdInProjects('agent-1', ['project-1', 'project-2']);

			expect(repository.findOne).toHaveBeenCalledWith({
				where: { id: 'agent-1', projectId: In(['project-1', 'project-2']), scope: 'project' },
				relations: { activeVersion: true },
			});
			expect(result).toBe(agent);
		});
	});

	describe('findByProjectId', () => {
		it('calls find ordered by updatedAt descending with the activeVersion relation', async () => {
			const agents = [mock<Agent>(), mock<Agent>()];
			vi.spyOn(repository, 'find').mockResolvedValue(agents);

			const result = await repository.findByProjectId('project-1');

			expect(repository.find).toHaveBeenCalledWith({
				where: { projectId: 'project-1', scope: 'project' },
				relations: { activeVersion: true },
				order: { updatedAt: 'DESC' },
			});
			expect(result).toEqual(agents);
		});

		it('returns an empty array when the project has no agents', async () => {
			vi.spyOn(repository, 'find').mockResolvedValue([]);

			const result = await repository.findByProjectId('project-1');

			expect(result).toEqual([]);
		});
	});

	describe('findSummariesByProjectIds', () => {
		const makeQb = () => ({
			select: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			andWhere: vi.fn().mockReturnThis(),
			orderBy: vi.fn().mockReturnThis(),
			take: vi.fn().mockReturnThis(),
			getMany: vi.fn().mockResolvedValue([]),
		});

		it('returns [] without querying when projectIds is empty', async () => {
			const createQueryBuilder = vi.spyOn(repository, 'createQueryBuilder');

			const result = await repository.findSummariesByProjectIds([], { limit: 10 });

			expect(result).toEqual([]);
			expect(createQueryBuilder).not.toHaveBeenCalled();
		});

		it('selects only summary columns without the activeVersion join', async () => {
			const mockQb = makeQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findSummariesByProjectIds(['project-1']);

			expect(mockQb.select).toHaveBeenCalledWith([
				'agent.id',
				'agent.name',
				'agent.projectId',
				'agent.activeVersionId',
				'agent.availableInMCP',
				'agent.updatedAt',
				'agent.parentFolderId',
			]);
			expect(mockQb.where).toHaveBeenCalledWith("agent.scope = 'project'");
			expect(mockQb.andWhere).toHaveBeenCalledWith('agent.isArchived = :isArchived', {
				isArchived: false,
			});
			expect(mockQb.andWhere).toHaveBeenCalledWith('agent.projectId IN (:...projectIds)', {
				projectIds: ['project-1'],
			});
			expect(mockQb.andWhere).toHaveBeenCalledTimes(2);
			expect(mockQb.take).not.toHaveBeenCalled();
		});

		it('omits the project filter when project access is global', async () => {
			const mockQb = makeQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findSummariesByProjectIds(null);

			expect(mockQb.where).toHaveBeenCalledWith("agent.scope = 'project'");
			expect(mockQb.andWhere).not.toHaveBeenCalledWith(
				'agent.projectId IN (:...projectIds)',
				expect.anything(),
			);
		});

		it('pushes all filters and the limit into the query', async () => {
			const mockQb = makeQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findSummariesByProjectIds(['p1', 'p2'], {
				query: 'Sales',
				publishedOnly: true,
				excludeAgentId: 'agent-3',
				limit: 10,
			});

			expect(mockQb.andWhere).toHaveBeenCalledWith(
				`LOWER(agent.name) LIKE :query ${LIKE_ESCAPE_CLAUSE}`,
				{ query: '%sales%' },
			);
			expect(mockQb.andWhere).toHaveBeenCalledWith('agent.activeVersionId IS NOT NULL');
			expect(mockQb.andWhere).toHaveBeenCalledWith('agent.id != :excludeAgentId', {
				excludeAgentId: 'agent-3',
			});
			expect(mockQb.take).toHaveBeenCalledWith(10);
		});
	});

	describe('findByProjectIdsPaginated', () => {
		const makePaginationQb = (result: [Agent[], number] = [[], 0]) => ({
			leftJoinAndSelect: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			andWhere: vi.fn().mockReturnThis(),
			addSelect: vi.fn().mockReturnThis(),
			orderBy: vi.fn().mockReturnThis(),
			skip: vi.fn().mockReturnThis(),
			take: vi.fn().mockReturnThis(),
			getManyAndCount: vi.fn().mockResolvedValue(result),
			subQuery: vi.fn().mockReturnValue({
				select: vi.fn().mockReturnThis(),
				from: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				groupBy: vi.fn().mockReturnThis(),
				having: vi.fn().mockReturnThis(),
				getQuery: vi.fn().mockReturnValue('SUBQUERY_SQL'),
			}),
			setParameters: vi.fn().mockReturnThis(),
		});

		it('returns { count: 0, data: [] } immediately when projectIds is empty', async () => {
			const result = await repository.findByProjectIdsPaginated([], {
				offset: 0,
				limit: 10,
			});

			expect(result).toEqual({ count: 0, data: [] });
		});

		it('builds the expected query for a single project id', async () => {
			const agents = [mock<Agent>()];
			const mockQb = makePaginationQb([agents, 1]);
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			const result = await repository.findByProjectIdsPaginated(['project-1'], {
				offset: 0,
				limit: 25,
				sortBy: 'name:asc',
			});

			expect(mockQb.where).toHaveBeenCalledWith("agent.scope = 'project'");
			expect(mockQb.andWhere).toHaveBeenCalledWith('agent.projectId IN (:...projectIds)', {
				projectIds: ['project-1'],
			});
			expect(mockQb.skip).toHaveBeenCalledWith(0);
			expect(mockQb.take).toHaveBeenCalledWith(25);
			expect(result).toEqual({ count: 1, data: agents });
		});

		it('applies the default limit when the caller omits it', async () => {
			const mockQb = makePaginationQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findByProjectIdsPaginated(['p1'], { offset: 0 });

			expect(mockQb.skip).toHaveBeenCalledWith(0);
			expect(mockQb.take).toHaveBeenCalledWith(10);
		});

		it('omits the project filter when project access is global', async () => {
			const mockQb = makePaginationQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findByProjectIdsPaginated(null, {
				offset: 0,
				limit: 25,
			});

			expect(mockQb.where).toHaveBeenCalledWith("agent.scope = 'project'");
			expect(mockQb.andWhere).not.toHaveBeenCalledWith(
				'agent.projectId IN (:...projectIds)',
				expect.anything(),
			);
		});

		it('applies the name search filter', async () => {
			const mockQb = makePaginationQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findByProjectIdsPaginated(['p1', 'p2'], {
				offset: 0,
				limit: 10,
				filter: { query: 'support' },
			});

			expect(mockQb.andWhere).toHaveBeenCalledWith('LOWER(agent.name) LIKE LOWER(:query)', {
				query: '%support%',
			});
		});

		it('joins the tags relation when tags are enabled', async () => {
			const mockQb = makePaginationQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findByProjectIdsPaginated(['p1'], { offset: 0, limit: 10 });

			expect(mockQb.leftJoinAndSelect).toHaveBeenCalledWith('agent.tags', 'tags');
		});

		it('skips the tags join when tags are disabled', async () => {
			globalConfig.tags.disabled = true;
			const mockQb = makePaginationQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findByProjectIdsPaginated(['p1'], { offset: 0, limit: 10 });

			expect(mockQb.leftJoinAndSelect).not.toHaveBeenCalledWith('agent.tags', 'tags');
		});

		it('filters agents that carry all the requested tag ids', async () => {
			const mockQb = makePaginationQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findByProjectIdsPaginated(['p1'], {
				offset: 0,
				limit: 10,
				filter: { tags: ['tag-1', 'tag-2'] },
			});

			expect(mockQb.andWhere).toHaveBeenCalledWith('agent.id IN (SUBQUERY_SQL)');
			expect(mockQb.setParameters).toHaveBeenCalledWith({
				tagIds: ['tag-1', 'tag-2'],
				tagCount: 2,
			});
		});

		it('dedupes repeated tag ids before counting distinct mappings', async () => {
			const mockQb = makePaginationQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findByProjectIdsPaginated(['p1'], {
				offset: 0,
				limit: 10,
				filter: { tags: ['tag-1', 'tag-1', 'tag-2'] },
			});

			expect(mockQb.setParameters).toHaveBeenCalledWith({
				tagIds: ['tag-1', 'tag-2'],
				tagCount: 2,
			});
		});

		it('adds no tag filter clause when no tags are requested', async () => {
			const mockQb = makePaginationQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findByProjectIdsPaginated(['p1'], {
				offset: 0,
				limit: 10,
				filter: { query: 'support' },
			});

			expect(mockQb.andWhere).not.toHaveBeenCalledWith(
				'agent.id IN (SUBQUERY_SQL)',
				expect.anything(),
			);
		});

		describe('availableInChat filter', () => {
			it('adds the LIKE + published clause when true', async () => {
				const mockQb = makePaginationQb();
				vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

				await repository.findByProjectIdsPaginated(['p1'], {
					offset: 0,
					limit: 10,
					filter: { availableInChat: true },
				});

				expect(mockQb.andWhere).toHaveBeenCalledWith(
					"EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(\"activeVersion\".\"schema\", '$.integrations'), '[]')) AS integration WHERE json_extract(integration.value, '$.type') = :n8nChatType)",
					{ n8nChatType: 'n8n_chat' },
				);
			});

			it('adds the negated clause when false, reusing the same pattern', async () => {
				const mockQb = makePaginationQb();
				vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

				await repository.findByProjectIdsPaginated(['p1'], {
					offset: 0,
					limit: 10,
					filter: { availableInChat: false },
				});

				expect(mockQb.andWhere).toHaveBeenCalledWith(
					"NOT (EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(\"activeVersion\".\"schema\", '$.integrations'), '[]')) AS integration WHERE json_extract(integration.value, '$.type') = :n8nChatType))",
					{ n8nChatType: 'n8n_chat' },
				);
			});

			it('reads the json array with the postgres function on postgres', async () => {
				const mockQb = makePaginationQb();
				vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);
				Object.assign(entityManager.connection, { options: { type: 'postgres' } });

				try {
					await repository.findByProjectIdsPaginated(['p1'], {
						offset: 0,
						limit: 10,
						filter: { availableInChat: true },
					});
				} finally {
					Object.assign(entityManager.connection, { options: { type: 'sqlite' } });
				}

				expect(mockQb.andWhere).toHaveBeenCalledWith(
					"EXISTS (SELECT 1 FROM json_array_elements(COALESCE(\"activeVersion\".\"schema\"->'integrations', '[]'::json)) AS integration WHERE integration->>'type' = :n8nChatType)",
					{ n8nChatType: 'n8n_chat' },
				);
			});

			it('adds no clause when undefined', async () => {
				const mockQb = makePaginationQb();
				vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

				await repository.findByProjectIdsPaginated(['p1'], {
					offset: 0,
					limit: 10,
					filter: { query: 'support' },
				});

				expect(mockQb.andWhere).not.toHaveBeenCalledWith(
					expect.stringContaining('n8nChatType'),
					expect.anything(),
				);
			});
		});

		describe('active filter', () => {
			it('adds the published clause when true', async () => {
				const mockQb = makePaginationQb();
				vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

				await repository.findByProjectIdsPaginated(['p1'], {
					offset: 0,
					limit: 10,
					filter: { active: true },
				});

				expect(mockQb.andWhere).toHaveBeenCalledWith('agent.activeVersionId IS NOT NULL');
			});

			it('adds the unpublished clause when false', async () => {
				const mockQb = makePaginationQb();
				vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

				await repository.findByProjectIdsPaginated(['p1'], {
					offset: 0,
					limit: 10,
					filter: { active: false },
				});

				expect(mockQb.andWhere).toHaveBeenCalledWith('agent.activeVersionId IS NULL');
			});

			it('adds no published-state clause when undefined', async () => {
				const mockQb = makePaginationQb();
				vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

				await repository.findByProjectIdsPaginated(['p1'], { offset: 0, limit: 10 });

				expect(mockQb.andWhere).not.toHaveBeenCalledWith('agent.activeVersionId IS NOT NULL');
				expect(mockQb.andWhere).not.toHaveBeenCalledWith('agent.activeVersionId IS NULL');
			});
		});

		describe('projectId filter', () => {
			it('narrows the list to the given project', async () => {
				const mockQb = makePaginationQb();
				vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

				await repository.findByProjectIdsPaginated(['p1', 'p2'], {
					offset: 0,
					limit: 10,
					filter: { projectId: 'p2' },
				});

				expect(mockQb.andWhere).toHaveBeenCalledWith('agent.projectId = :filterProjectId', {
					filterProjectId: 'p2',
				});
			});

			it('adds no clause when undefined', async () => {
				const mockQb = makePaginationQb();
				vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

				await repository.findByProjectIdsPaginated(['p1'], { offset: 0, limit: 10 });

				expect(mockQb.andWhere).not.toHaveBeenCalledWith(
					'agent.projectId = :filterProjectId',
					expect.anything(),
				);
			});
		});
	});

	describe('overwriteTagMappings', () => {
		// `managerFor` falls back to the repository's manager when the ctx the
		// runner hands back carries no transaction, so the writes land on the
		// mocked entity manager this test asserts against.
		const makeTransactionRunner = () => {
			const transactionRunner = mock<TransactionRunner>();
			transactionRunner.run.mockImplementation(async (_ctx, cb) => await cb({ trx: undefined }));
			return transactionRunner;
		};

		it('replaces the mappings in one runner transaction, deduping ids', async () => {
			const transactionRunner = makeTransactionRunner();
			const repository = new AgentRepository(
				mockDataSource as never,
				transactionRunner,
				globalConfig,
				folderRepository,
				mock<ServiceAccountRepository>(),
			);

			await repository.overwriteTagMappings('agent-1', ['tag-1', 'tag-1', 'tag-2']);

			// The delete and the inserts share one transaction.
			expect(transactionRunner.run).toHaveBeenCalledTimes(1);
			expect(entityManager.delete).toHaveBeenCalledWith(AgentTagMapping, {
				agentId: 'agent-1',
			});
			expect(entityManager.insert).toHaveBeenCalledWith(AgentTagMapping, [
				{ agentId: 'agent-1', tagId: 'tag-1' },
				{ agentId: 'agent-1', tagId: 'tag-2' },
			]);
		});

		it('only deletes when the new tag list is empty', async () => {
			const repository = new AgentRepository(
				mockDataSource as never,
				makeTransactionRunner(),
				globalConfig,
				folderRepository,
				mock<ServiceAccountRepository>(),
			);

			await repository.overwriteTagMappings('agent-1', []);

			expect(entityManager.delete).toHaveBeenCalledWith(AgentTagMapping, {
				agentId: 'agent-1',
			});
			expect(entityManager.insert).not.toHaveBeenCalled();
		});
	});

	describe('findN8nChatListPaginated', () => {
		it('includes descendant folders while excluding archived chat agents', async () => {
			folderRepository.getAllFolderIdsInHierarchy.mockResolvedValue(['child-folder']);
			const mockQb = {
				leftJoinAndSelect: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				andWhere: vi.fn().mockReturnThis(),
				addSelect: vi.fn().mockReturnThis(),
				orderBy: vi.fn().mockReturnThis(),
				skip: vi.fn().mockReturnThis(),
				take: vi.fn().mockReturnThis(),
				getManyAndCount: vi.fn().mockResolvedValue([[], 0]),
			};
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findN8nChatListPaginated(null, ['p1'], {
				offset: 0,
				limit: 10,
				filter: {
					availableInChat: true,
					includeArchived: true,
					parentFolderId: 'parent-folder',
					includeDescendants: true,
				},
			});

			expect(mockQb.andWhere).toHaveBeenCalledWith('agent.parentFolderId IN (:...folderIds)', {
				folderIds: ['parent-folder', 'child-folder'],
			});
			expect(mockQb.andWhere).toHaveBeenCalledWith('agent.isArchived = :isArchived', {
				isArchived: false,
			});
		});

		it('applies the default limit when the caller omits it', async () => {
			const mockQb = {
				leftJoinAndSelect: vi.fn().mockReturnThis(),
				where: vi.fn().mockReturnThis(),
				andWhere: vi.fn().mockReturnThis(),
				addSelect: vi.fn().mockReturnThis(),
				orderBy: vi.fn().mockReturnThis(),
				skip: vi.fn().mockReturnThis(),
				take: vi.fn().mockReturnThis(),
				getManyAndCount: vi.fn().mockResolvedValue([[], 0]),
			};
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findN8nChatListPaginated(null, ['p1'], { offset: 5 });

			expect(mockQb.skip).toHaveBeenCalledWith(5);
			expect(mockQb.take).toHaveBeenCalledWith(10);
		});
	});

	describe('findChatReachableById', () => {
		const makeSingleQb = (result: Agent | null = null) => ({
			leftJoinAndSelect: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			andWhere: vi.fn().mockReturnThis(),
			getOne: vi.fn().mockResolvedValue(result),
		});

		it('returns null without querying when projectIds is empty', async () => {
			const createQueryBuilder = vi.spyOn(repository, 'createQueryBuilder');

			const result = await repository.findChatReachableById('agent-1', []);

			expect(result).toBeNull();
			expect(createQueryBuilder).not.toHaveBeenCalled();
		});

		it('filters by id and the availableInChat predicate, joining project and activeVersion', async () => {
			const agent = mock<Agent>({ id: 'agent-1' });
			const mockQb = makeSingleQb(agent);
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			const result = await repository.findChatReachableById('agent-1', ['project-1']);

			expect(mockQb.leftJoinAndSelect).toHaveBeenCalledWith('agent.activeVersion', 'activeVersion');
			expect(mockQb.leftJoinAndSelect).toHaveBeenCalledWith('agent.project', 'project');
			expect(mockQb.where).toHaveBeenCalledWith('agent.id = :id', { id: 'agent-1' });
			expect(mockQb.andWhere).toHaveBeenCalledWith('agent.projectId IN (:...projectIds)', {
				projectIds: ['project-1'],
			});
			expect(mockQb.andWhere).toHaveBeenCalledWith(
				expect.stringContaining('json_each'),
				expect.objectContaining({ n8nChatType: 'n8n_chat' }),
			);
			expect(result).toBe(agent);
		});

		it('omits the project filter when project access is global', async () => {
			const mockQb = makeSingleQb();
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findChatReachableById('agent-1', null);

			expect(mockQb.andWhere).toHaveBeenCalledWith(
				expect.stringContaining('json_each'),
				expect.anything(),
			);
			expect(mockQb.andWhere).not.toHaveBeenCalledWith(
				'agent.projectId IN (:...projectIds)',
				expect.anything(),
			);
		});
	});

	describe('findMcpAvailabilityCandidates', () => {
		it('filters on the project scope and the archive state when all agents are requested', async () => {
			const find = vi.spyOn(repository, 'find').mockResolvedValue([]);

			await repository.findMcpAvailabilityCandidates({ all: true });

			expect(find).toHaveBeenCalledWith({
				select: ['id', 'projectId', 'availableInMCP'],
				where: { scope: 'project', isArchived: false },
			});
		});
	});

	describe('setAvailableInMCP', () => {
		it('updates only agents that are not archived and returns the affected count', async () => {
			const update = vi
				.spyOn(repository, 'update')
				.mockResolvedValue({ affected: 1, raw: [], generatedMaps: [] });

			const result = await repository.setAvailableInMCP(['a1', 'a2'], true);

			expect(update).toHaveBeenCalledWith(
				{ id: In(['a1', 'a2']), scope: 'project', isArchived: false },
				expect.objectContaining({ availableInMCP: true }),
			);
			expect(result).toBe(1);
		});
	});

	describe('findWithIntegrationType', () => {
		const makeQb = (rows: unknown[]) => ({
			select: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			getMany: vi.fn().mockResolvedValue(rows),
		});

		it('pre-filters in SQL on the quoted type and selects only id and integrations', async () => {
			const mockQb = makeQb([]);
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findWithIntegrationType('whatsapp');

			expect(mockQb.select).toHaveBeenCalledWith(['agent.id', 'agent.integrations']);
			expect(mockQb.where).toHaveBeenCalledWith(
				expect.stringContaining('CAST(agent.integrations AS TEXT) LIKE :pattern'),
				{ pattern: '%"whatsapp"%' },
			);
		});

		it('escapes LIKE metacharacters in the type', async () => {
			const mockQb = makeQb([]);
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(mockQb as never);

			await repository.findWithIntegrationType('my_type%');

			expect(mockQb.where).toHaveBeenCalledWith(expect.any(String), {
				pattern: '%"my\\_type\\%"%',
			});
		});

		it('keeps only agents with an exactly matching integration type', async () => {
			const whatsAppAgent = {
				id: 'agent-whatsapp',
				integrations: [
					{ type: 'telegram', credentialId: 'cred-1' },
					{ type: 'whatsapp', credentialId: 'cred-2' },
				],
			} as Agent;
			vi.spyOn(repository, 'createQueryBuilder').mockReturnValue(
				makeQb([
					whatsAppAgent,
					// The SQL pre-filter can match the string in another field.
					{ id: 'agent-telegram', integrations: [{ type: 'telegram', credentialId: 'whatsapp' }] },
					{ id: 'agent-null', integrations: null },
				]) as never,
			);

			expect(await repository.findWithIntegrationType('whatsapp')).toEqual([whatsAppAgent]);
		});
	});

	describe('findByIntegrationCredential', () => {
		const makeAgent = (id: string, integrations: AgentIntegrationConfig[]) =>
			({ id, integrations }) as Agent;

		it('returns agents that have a matching type + credentialId, excluding the given agentId', async () => {
			const agents = [
				makeAgent('agent-self', [{ type: 'telegram', credentialId: 'cred-1' }]),
				makeAgent('agent-other', [{ type: 'telegram', credentialId: 'cred-1' }]),
				makeAgent('agent-slack', [{ type: 'slack', credentialId: 'cred-1' }]),
				makeAgent('agent-unrelated', [{ type: 'telegram', credentialId: 'cred-2' }]),
				makeAgent('agent-empty', []),
			];
			vi.spyOn(repository, 'find').mockResolvedValue(agents);

			const result = await repository.findByIntegrationCredential(
				'telegram',
				'cred-1',
				'project-1',
				'agent-self',
			);

			expect(result.map((a) => a.id)).toEqual(['agent-other']);
		});

		it('returns an empty array when no other agent uses the credential', async () => {
			vi.spyOn(repository, 'find').mockResolvedValue([
				makeAgent('agent-self', [{ type: 'telegram', credentialId: 'cred-1' }]),
			]);

			const result = await repository.findByIntegrationCredential(
				'telegram',
				'cred-1',
				'project-1',
				'agent-self',
			);

			expect(result).toEqual([]);
		});

		it('handles agents whose integrations column is null / undefined without crashing', async () => {
			const agents = [
				makeAgent('agent-a', [{ type: 'telegram', credentialId: 'cred-1' }]),
				{ id: 'agent-null', integrations: null } as unknown as Agent,
				{ id: 'agent-undef' } as unknown as Agent,
			];
			vi.spyOn(repository, 'find').mockResolvedValue(agents);

			const result = await repository.findByIntegrationCredential(
				'telegram',
				'cred-1',
				'project-1',
				'agent-self',
			);

			expect(result.map((a) => a.id)).toEqual(['agent-a']);
		});

		it('ignores integrations with a non-matching credentialId', async () => {
			const agents = [
				makeAgent('agent-other', [{ type: 'slack', credentialId: 'cred-other' }]),
				makeAgent('agent-match', [{ type: 'telegram', credentialId: 'cred-1' }]),
			];
			vi.spyOn(repository, 'find').mockResolvedValue(agents);

			const result = await repository.findByIntegrationCredential(
				'telegram',
				'cred-1',
				'project-1',
				'agent-self',
			);

			expect(result.map((a) => a.id)).toEqual(['agent-match']);
		});
	});
});
