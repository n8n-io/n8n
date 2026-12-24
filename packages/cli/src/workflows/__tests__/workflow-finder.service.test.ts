/* eslint-disable @typescript-eslint/unbound-method -- vi mocks */
import type {
	FolderRepository,
	OperationContext,
	RoleRepository,
	SharedWorkflow,
	SharedWorkflowRepository,
	User,
	WorkflowEntity,
	WorkflowRepository,
} from '@n8n/db';
import type { EntityManager } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import type { RoleService } from '@n8n/backend-services';

import { WorkflowFinderService } from '../workflow-finder.service';

/** Minimal projection of the row shape `findWorkflowIdsByFolder` selects. */
type FolderRow = { workflow: { id: string; parentFolder: { id: string } | null } };

function makeService(rows?: FolderRow[]) {
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	if (rows) {
		sharedWorkflowRepository.find.mockResolvedValue(rows as unknown as SharedWorkflow[]);
	}
	const workflowRepository = mock<WorkflowRepository>();
	const folderRepository = mock<FolderRepository>();
	const roleService = mock<RoleService>();
	const roleRepository = mock<RoleRepository>();
	const service = new WorkflowFinderService(
		sharedWorkflowRepository,
		folderRepository,
		roleService,
		workflowRepository,
		roleRepository,
	);
	return {
		service,
		sharedWorkflowRepository,
		workflowRepository,
		folderRepository,
		roleService,
		roleRepository,
	};
}

describe('WorkflowFinderService', () => {
	it.each(['manager', 'context'])(
		'keeps the history scope with the transaction %s',
		async (kind) => {
			const { service, roleService, roleRepository, sharedWorkflowRepository } = makeService();
			const transaction =
				kind === 'manager' ? { em: mock<EntityManager>() } : { ctx: mock<OperationContext>() };
			roleService.rolesWithScope.mockResolvedValue([]);
			roleRepository.findAll.mockResolvedValue([]);

			await service.findWorkflowForUser(
				'workflow-1',
				{ id: 'user-1', role: { slug: 'global:member', scopes: [] } } as never,
				['workflow:read'],
				{ ...transaction, includeActiveVersion: true, publishHistory: 'latestActivation' },
			);

			const loadRoles = roleService.rolesWithScope.mock.calls[0][2];
			await loadRoles?.();
			expect(roleRepository.findAll).toHaveBeenCalledWith(transaction.em ?? transaction.ctx);
			expect(sharedWorkflowRepository.findWorkflowWithOptions).toHaveBeenCalledWith(
				'workflow-1',
				expect.objectContaining({
					...transaction,
					includeActiveVersion: true,
					publishHistory: 'latestActivation',
				}),
			);
		},
	);

	describe('findWorkflowIdsByFolder', () => {
		it('returns an empty map without querying when no folder ids are given', async () => {
			const { service, sharedWorkflowRepository } = makeService();

			const result = await service.findWorkflowIdsByFolder([]);

			expect(result.size).toBe(0);
			expect(sharedWorkflowRepository.find).not.toHaveBeenCalled();
		});

		it('groups workflow ids by their parent folder', async () => {
			const { service, sharedWorkflowRepository } = makeService([
				{ workflow: { id: 'w1', parentFolder: { id: 'f1' } } },
				{ workflow: { id: 'w2', parentFolder: { id: 'f1' } } },
				{ workflow: { id: 'w3', parentFolder: { id: 'f2' } } },
			]);

			const result = await service.findWorkflowIdsByFolder(['f1', 'f2']);

			expect(result.get('f1')).toEqual(['w1', 'w2']);
			expect(result.get('f2')).toEqual(['w3']);
			expect(sharedWorkflowRepository.find).toHaveBeenCalledWith(
				expect.objectContaining({
					where: { workflow: expect.objectContaining({ isArchived: false }) },
				}),
			);
		});

		it('includes archived workflows when requested', async () => {
			const { service, sharedWorkflowRepository } = makeService([]);

			await service.findWorkflowIdsByFolder(['f1'], { includeArchived: true });

			const where = sharedWorkflowRepository.find.mock.calls[0][0]?.where;
			expect(where).toEqual({ workflow: { parentFolder: expect.anything() } });
		});

		it('dedupes a workflow that surfaces via several share rows', async () => {
			const { service } = makeService([
				{ workflow: { id: 'w1', parentFolder: { id: 'f1' } } },
				{ workflow: { id: 'w1', parentFolder: { id: 'f1' } } },
			]);

			const result = await service.findWorkflowIdsByFolder(['f1']);

			expect(result.get('f1')).toEqual(['w1']);
		});

		it('skips rows whose workflow has no parent folder', async () => {
			const { service } = makeService([
				{ workflow: { id: 'w1', parentFolder: null } },
				{ workflow: { id: 'w2', parentFolder: { id: 'f1' } } },
			]);

			const result = await service.findWorkflowIdsByFolder(['f1']);

			expect([...result.keys()]).toEqual(['f1']);
			expect(result.get('f1')).toEqual(['w2']);
		});
	});

	describe('findExistingWorkflowIds', () => {
		it('returns an empty set without querying when no ids are given', async () => {
			const { service, workflowRepository } = makeService();

			const result = await service.findExistingWorkflowIds([]);

			expect(result.size).toBe(0);
			expect(workflowRepository.findByIds).not.toHaveBeenCalled();
		});

		it('returns the ids that exist in the database, unscoped by access', async () => {
			const { service, workflowRepository } = makeService();
			workflowRepository.findByIds.mockResolvedValue([{ id: 'wf-1' }] as never);

			const result = await service.findExistingWorkflowIds(['wf-1', 'wf-missing']);

			expect(result).toEqual(new Set(['wf-1']));
			expect(workflowRepository.findByIds).toHaveBeenCalledWith(['wf-1', 'wf-missing'], {
				fields: ['id'],
			});
		});
	});

	describe('findOwnedWorkflowsBySourceWorkflowIds', () => {
		it('merges workflows returned from different chunks', async () => {
			const { service, sharedWorkflowRepository } = makeService();
			sharedWorkflowRepository.find
				.mockResolvedValueOnce([{ workflow: { id: 'first' } }] as never)
				.mockResolvedValueOnce([{ workflow: { id: 'last' } }] as never);
			const sourceWorkflowIds = Array.from({ length: 10_001 }, (_, index) => `source-${index}`);

			const result = await service.findOwnedWorkflowsBySourceWorkflowIds(
				'project-1',
				sourceWorkflowIds,
			);

			expect(sharedWorkflowRepository.find).toHaveBeenCalledTimes(2);
			expect(result.map(({ id }) => id)).toEqual(['first', 'last']);
			const secondChunkWhere = sharedWorkflowRepository.find.mock.calls[1][0]?.where as Array<{
				workflow: { id?: { value: string[] }; sourceWorkflowId?: { value: string[] } };
			}>;
			expect(secondChunkWhere[0].workflow.sourceWorkflowId?.value).toEqual(['source-10000']);
			expect(secondChunkWhere[1].workflow.id?.value).toEqual(['source-10000']);
		});
	});

	describe('findWorkflowsByIdsForUser', () => {
		const user = { id: 'user-1', role: { slug: 'global:member', scopes: [] } } as unknown as User;

		it('reads the workflows with the access check in the same query', async () => {
			const { service, workflowRepository, sharedWorkflowRepository, roleService } = makeService();
			roleService.rolesWithScope.mockImplementation(async (namespace) =>
				namespace === 'project' ? ['project:editor'] : ['workflow:editor'],
			);
			const found = [mock<WorkflowEntity>({ id: 'wf-1' })];
			workflowRepository.findAccessibleByIds.mockResolvedValue(found);
			const options = { includeTags: true, includeActiveVersion: true };

			const result = await service.findWorkflowsByIdsForUser(
				['wf-1', 'wf-2'],
				user,
				['workflow:read'],
				options,
			);

			expect(result).toBe(found);
			expect(workflowRepository.findAccessibleByIds).toHaveBeenCalledWith(
				user,
				{
					scopes: ['workflow:read'],
					projectRoles: ['project:editor'],
					workflowRoles: ['workflow:editor'],
				},
				['wf-1', 'wf-2'],
				options,
			);
			// A separate access query could let a share revoked in between return the workflow.
			expect(sharedWorkflowRepository.find).not.toHaveBeenCalled();
		});

		it('looks up no roles for a user with the scopes globally', async () => {
			const { service, workflowRepository, roleService } = makeService();
			const owner = {
				id: 'owner-1',
				role: { slug: 'global:owner', scopes: [{ slug: 'workflow:read' }] },
			} as unknown as User;
			workflowRepository.findAccessibleByIds.mockResolvedValue([]);

			await service.findWorkflowsByIdsForUser(['wf-1'], owner, ['workflow:read']);

			expect(roleService.rolesWithScope).not.toHaveBeenCalled();
			expect(workflowRepository.findAccessibleByIds).toHaveBeenCalledWith(
				owner,
				{ scopes: ['workflow:read'], projectRoles: [], workflowRoles: [] },
				['wf-1'],
				{},
			);
		});

		it('runs no query for an empty list', async () => {
			const { service, workflowRepository, roleService } = makeService();

			expect(await service.findWorkflowsByIdsForUser([], user, ['workflow:read'])).toEqual([]);
			expect(roleService.rolesWithScope).not.toHaveBeenCalled();
			expect(workflowRepository.findAccessibleByIds).not.toHaveBeenCalled();
		});
	});

	describe('findWorkflowsForUser', () => {
		const user = {
			id: 'user-1',
			role: { slug: 'global:member', scopes: [] },
		} as never;

		function setup() {
			const ctx = makeService();
			ctx.roleService.rolesWithScope.mockImplementation(async (namespace) =>
				namespace === 'project' ? ['project:admin'] : ['workflow:owner'],
			);
			ctx.workflowRepository.getManyAndCountWithSharingSubquery.mockResolvedValue({
				workflows: [],
				count: 0,
			});
			return ctx;
		}

		it('resolves the roles for the requested scopes instead of materialising workflow ids', async () => {
			const { service, workflowRepository, sharedWorkflowRepository, roleService } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read'], { offset: 0, limit: 10 });

			expect(roleService.rolesWithScope).toHaveBeenCalledWith('project', ['workflow:read']);
			expect(roleService.rolesWithScope).toHaveBeenCalledWith('workflow', ['workflow:read']);
			expect(workflowRepository.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				{
					scopes: ['workflow:read'],
					projectRoles: ['project:admin'],
					workflowRoles: ['workflow:owner'],
				},
				expect.objectContaining({ skip: 0, take: 10 }),
				expect.anything(),
			);
			// The whole point: no `shared_workflow` scan feeding a `WHERE id IN (...)`.
			expect(sharedWorkflowRepository.find).not.toHaveBeenCalled();
			expect(workflowRepository.getManyAndCount).not.toHaveBeenCalled();
		});

		it('passes tag names through ListQuery filters', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read'], {
				filters: { tagNames: ['prod'] },
				offset: 0,
				limit: 10,
			});

			expect(workflowRepository.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				expect.anything(),
				expect.objectContaining({
					filter: expect.objectContaining({ tags: ['prod'] }),
				}),
				expect.anything(),
			);
		});

		it('passes isArchived through as a filter', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read'], {
				filters: { isArchived: false },
			});

			expect(workflowRepository.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				expect.anything(),
				expect.objectContaining({ filter: { isArchived: false } }),
				expect.anything(),
			);
		});

		it('passes projectId through as a filter', async () => {
			const { service, workflowRepository, folderRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read'], {
				filters: { projectId: 'project-1' },
			});

			expect(workflowRepository.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				expect.anything(),
				expect.objectContaining({ filter: { projectId: 'project-1' } }),
				expect.anything(),
			);
			expect(folderRepository.getAllFolderIdsInHierarchy).not.toHaveBeenCalled();
		});

		it('expands folderId into the folder hierarchy as a parentFolderIds filter', async () => {
			const { service, workflowRepository, folderRepository } = setup();
			folderRepository.getAllFolderIdsInHierarchy.mockResolvedValue(['folder-2', 'folder-3']);

			await service.findWorkflowsForUser(user, ['workflow:read'], {
				filters: { folderId: 'folder-1', projectId: 'project-1' },
			});

			expect(folderRepository.getAllFolderIdsInHierarchy).toHaveBeenCalledWith(
				'folder-1',
				'project-1',
			);
			expect(workflowRepository.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				expect.anything(),
				expect.objectContaining({
					filter: {
						projectId: 'project-1',
						parentFolderIds: ['folder-1', 'folder-2', 'folder-3'],
					},
				}),
				expect.anything(),
			);
		});

		it('passes name/active/pagination and select through to the repository', async () => {
			const { service, workflowRepository } = setup();
			workflowRepository.getManyAndCountWithSharingSubquery.mockResolvedValue({
				workflows: [{ id: 'wf-1' }] as never,
				count: 1,
			});

			const result = await service.findWorkflowsForUser(user, ['workflow:read'], {
				filters: { name: 'Invoice', active: true },
				offset: 20,
				limit: 5,
				includePinnedData: false,
				includeTags: true,
				includeActiveVersion: true,
			});

			expect(workflowRepository.getManyAndCountWithSharingSubquery).toHaveBeenCalledWith(
				user,
				expect.anything(),
				expect.objectContaining({
					filter: { name: 'Invoice', active: true },
					skip: 20,
					take: 5,
					select: expect.objectContaining({
						nodes: true,
						activeVersion: true,
					}),
				}),
				expect.anything(),
			);
			const [, , options] = workflowRepository.getManyAndCountWithSharingSubquery.mock.calls[0];
			assert(options);
			expect(options.select).not.toHaveProperty('pinData');
			expect(workflowRepository.getManyAndCountWithSharingSubquery.mock.calls[0][3]).toEqual({
				shared: true,
				tags: true,
				sharedProjectId: undefined,
			});
			expect(result.count).toBe(1);
		});

		it('aggregates shares and tags instead of selecting them through joins', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read'], { includeTags: true });

			const [, , options] = workflowRepository.getManyAndCountWithSharingSubquery.mock.calls[0];
			assert(options);
			// Joining them would repeat each workflow's nodes JSON once per share and tag.
			expect(options.select).not.toHaveProperty('tags');
			expect(options.select).not.toHaveProperty('shared');
			expect(options.select).not.toHaveProperty('ownedBy');
		});

		it('asks for bare share rows by default and the home project on request', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read']);
			await service.findWorkflowsForUser(user, ['workflow:read'], { includeProjects: true });

			const [first, second] = workflowRepository.getManyAndCountWithSharingSubquery.mock.calls;
			expect(first[3]).toMatchObject({ shared: true, tags: false });
			expect(second[3]).toMatchObject({ shared: { project: true }, tags: false });
		});

		it('keeps only the filtered project share when filtering by project', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read'], {
				filters: { projectId: 'project-b' },
			});
			await service.findWorkflowsForUser(user, ['workflow:read'], { filters: { projectId: '' } });

			const [filtered, unfiltered] =
				workflowRepository.getManyAndCountWithSharingSubquery.mock.calls;
			expect(filtered[3]).toMatchObject({ sharedProjectId: 'project-b' });
			expect(unfiltered[3]).toMatchObject({ sharedProjectId: undefined });
		});

		it('sorts by id by default for public-list compatibility', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read']);

			const [, , options] = workflowRepository.getManyAndCountWithSharingSubquery.mock.calls[0];
			assert(options);
			expect(options.sortBy).toBe('id:asc');
		});

		it('passes a requested sort through to the repository', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read'], { sortBy: 'updatedAt:desc' });

			const [, , options] = workflowRepository.getManyAndCountWithSharingSubquery.mock.calls[0];
			assert(options);
			expect(options.sortBy).toBe('updatedAt:desc');
		});

		it('selects the sort column so the page query can order by it', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read'], {
				sortBy: 'sourceWorkflowId:asc',
			});

			const [, , options] = workflowRepository.getManyAndCountWithSharingSubquery.mock.calls[0];
			assert(options);
			expect(options.select).toMatchObject({ sourceWorkflowId: true });
		});

		it('omits pinned data unless asked for it', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read']);
			await service.findWorkflowsForUser(user, ['workflow:read'], { includePinnedData: true });

			const [first, second] = workflowRepository.getManyAndCountWithSharingSubquery.mock.calls;
			assert(first?.[2] && second?.[2]);
			expect(first[2].select).not.toHaveProperty('pinData');
			expect(second[2].select).toMatchObject({ pinData: true });
		});

		it('omits the activeVersion join unless asked for it', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read']);
			await service.findWorkflowsForUser(user, ['workflow:read'], { includeActiveVersion: true });

			const [first, second] = workflowRepository.getManyAndCountWithSharingSubquery.mock.calls;
			assert(first?.[2] && second?.[2]);
			// Callers that never read it shouldn't pay for its nodes/connections.
			expect(first[2].select).not.toHaveProperty('activeVersion');
			expect(second[2].select).toMatchObject({ activeVersion: true });
		});

		it('omits pagination when no limit is given', async () => {
			const { service, workflowRepository } = setup();

			await service.findWorkflowsForUser(user, ['workflow:read']);

			const [, , options] = workflowRepository.getManyAndCountWithSharingSubquery.mock.calls[0];
			assert(options);
			expect(options).not.toHaveProperty('skip');
			expect(options).not.toHaveProperty('take');
		});
	});
});
