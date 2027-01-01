import {
	DEFAULT_WORKFLOW_LIST_SORT_FIELD,
	DEFAULT_WORKFLOW_LIST_SORT_ORDER,
	type CustomFieldsFilter,
	type WorkflowListSortField,
	type WorkflowListSortOrder,
} from '@n8n/api-types';
import { RoleService } from '@n8n/backend-services';
import type {
	SharedWorkflow,
	User,
	WorkflowEntity,
	ListQuery,
	PublishHistoryScope,
	OperationContext,
} from '@n8n/db';
import {
	SharedWorkflowRepository,
	FolderRepository,
	WorkflowRepository,
	RoleRepository,
	chunkIds,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { hasGlobalScope, type AuthPrincipal, type Scope } from '@n8n/permissions';
import type { EntityManager, FindOptionsWhere } from '@n8n/typeorm';
import { In, IsNull } from '@n8n/typeorm';

import { userHasScopes } from '@/permissions.ee/check-access';

export type FindWorkflowsForUserOptions = {
	filters?: {
		name?: string;
		active?: boolean;
		isArchived?: boolean;
		tagNames?: string[];
		folderId?: string;
		projectId?: string;
		customFields?: CustomFieldsFilter;
	};
	offset?: number;
	limit?: number;
	sortBy?: `${WorkflowListSortField}:${WorkflowListSortOrder}`;
	includePinnedData?: boolean;
	includeTags?: boolean;
	includeProjects?: boolean;
	includeActiveVersion?: boolean;
	includeParentFolder?: boolean;
};

@Service()
export class WorkflowFinderService {
	constructor(
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly folderRepository: FolderRepository,
		private readonly roleService: RoleService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly roleRepository: RoleRepository,
	) {}

	async findWorkflowForUser(
		workflowId: string,
		user: User,
		scopes: Scope[],
		options: {
			includeTags?: boolean;
			includeParentFolder?: boolean;
			includeActiveVersion?: boolean;
			publishHistory?: PublishHistoryScope;
		} & ({ em?: EntityManager; ctx?: never } | { ctx?: OperationContext; em?: never }) = {},
	) {
		const where = await this.buildSingleWorkflowReadWhere(user, scopes, options.em ?? options.ctx);

		const sharedWorkflow = await this.sharedWorkflowRepository.findWorkflowWithOptions(workflowId, {
			where,
			includeTags: options.includeTags,
			includeParentFolder: options.includeParentFolder,
			includeActiveVersion: options.includeActiveVersion,
			publishHistory: options.publishHistory,
			...(options.em ? { em: options.em } : { ctx: options.ctx }),
		});

		if (!sharedWorkflow) {
			return null;
		}

		return sharedWorkflow.workflow;
	}

	/**
	 * Read-access check that projects only `versionId` and `updatedAt` from the
	 * workflow row — skips the heavyweight `nodes`/`connections`/`settings` JSON
	 * columns. Use for cache-validity checks where the body isn't needed.
	 */
	async findWorkflowHeadForUser(
		workflowId: string,
		user: User,
		scopes: Scope[],
	): Promise<{ versionId: string; activeVersionId: string | null; updatedAt: Date } | null> {
		const where = await this.buildSingleWorkflowReadWhere(user, scopes);
		const sw = await this.sharedWorkflowRepository.findOne({
			where: { workflowId, ...where },
			relations: { workflow: true },
			select: {
				workflowId: true,
				projectId: true,
				workflow: { id: true, versionId: true, activeVersionId: true, updatedAt: true },
			},
		});
		if (!sw?.workflow) return null;
		return {
			versionId: sw.workflow.versionId,
			activeVersionId: sw.workflow.activeVersionId,
			updatedAt: sw.workflow.updatedAt,
		};
	}

	/** Read a batch of new workflows through their owner shares in the create transaction. */
	async findNewWorkflowMetadataForUser(user: User, workflowIds: string[], ctx: OperationContext) {
		const where = await this.buildSingleWorkflowReadWhere(user, ['workflow:read'], ctx);
		return await this.sharedWorkflowRepository.findNewWorkflowMetadata(workflowIds, where, ctx);
	}

	private async buildSingleWorkflowReadWhere(
		user: User,
		scopes: Scope[],
		context?: EntityManager | OperationContext,
	): Promise<FindOptionsWhere<SharedWorkflow>> {
		if (hasGlobalScope(user, scopes, { mode: 'allOf' })) return {};
		const { projectRoles, workflowRoles } = await this.rolesForScopes(scopes, context);

		return {
			role: In(workflowRoles),
			project: {
				projectRelations: {
					role: In(projectRoles),
					userId: user.id,
				},
			},
		};
	}

	private async findAllWhere(
		user: AuthPrincipal & Pick<User, 'id'>,
		scopes: Scope[],
		folderId?: string,
		projectId?: string,
	) {
		let where: FindOptionsWhere<SharedWorkflow> = {};

		if (folderId) {
			const subFolderIds = await this.folderRepository.getAllFolderIdsInHierarchy(
				folderId,
				projectId,
			);

			where = {
				...where,
				workflow: {
					parentFolder: In([folderId, ...subFolderIds]),
				},
			};
		}

		if (!hasGlobalScope(user, scopes, { mode: 'allOf' })) {
			const [projectRoles, workflowRoles] = await Promise.all([
				this.roleService.rolesWithScope('project', scopes),
				this.roleService.rolesWithScope('workflow', scopes),
			]);

			where = {
				...where,
				role: In(workflowRoles),
				project: {
					...(projectId && { id: projectId }),
					projectRelations: {
						role: In(projectRoles),
						userId: user.id,
					},
				},
			};
		} else if (projectId) {
			where = {
				...where,
				project: {
					id: projectId,
				},
			};
		}

		return where;
	}

	async findWorkflowIdsWithScopeForUser(
		workflowIds: string[],
		user: AuthPrincipal & Pick<User, 'id'>,
		scopes: Scope[],
		projectId?: string,
	): Promise<Set<string>> {
		if (workflowIds.length === 0) return new Set();
		const where = await this.findAllWhere(user, scopes, undefined, projectId);

		const found = new Set<string>();
		for (const chunk of chunkIds(workflowIds)) {
			const sharedWorkflows = await this.sharedWorkflowRepository.find({
				select: { workflowId: true },
				where: { ...where, workflowId: In(chunk) },
			});
			for (const sw of sharedWorkflows) found.add(sw.workflowId);
		}
		return found;
	}

	async findExistingWorkflowIds(workflowIds: string[]): Promise<Set<string>> {
		if (workflowIds.length === 0) return new Set();

		const workflows = await this.workflowRepository.findByIds(workflowIds, { fields: ['id'] });
		return new Set(workflows.map(({ id }) => id));
	}

	private async rolesForScopes(scopes: Scope[], ctx?: EntityManager | OperationContext) {
		const loadRoles = ctx ? async () => await this.roleRepository.findAll(ctx) : undefined;
		const roles = async (namespace: 'project' | 'workflow') =>
			loadRoles
				? await this.roleService.rolesWithScope(namespace, scopes, loadRoles)
				: await this.roleService.rolesWithScope(namespace, scopes);
		const [projectRoles, workflowRoles] = await Promise.all([roles('project'), roles('workflow')]);
		return { projectRoles, workflowRoles };
	}

	/** Resolve the roles for a scope. The write transaction checks the current membership. */
	async workflowAccessRoles(user: User, scopes: Scope[], ctx?: OperationContext) {
		if (hasGlobalScope(user, scopes, { mode: 'allOf' })) {
			return { user, projectRoles: [], workflowRoles: [] };
		}
		return { user, ...(await this.rolesForScopes(scopes, ctx)) };
	}

	async findWorkflowsByIdsForUser(
		workflowIds: string[],
		user: User,
		scopes: Scope[],
		options: {
			includeParentFolder?: boolean;
			includeTags?: boolean;
			includeShares?: boolean;
			includeActiveVersion?: boolean;
		} = {},
	): Promise<WorkflowEntity[]> {
		if (workflowIds.length === 0) return [];

		const { projectRoles, workflowRoles } = await this.workflowAccessRoles(user, scopes);

		// One read per workflow, with the access check in the same statement, rather than one
		// read per share the workflow is reachable through.
		return await this.workflowRepository.findAccessibleByIds(
			user,
			{ scopes, projectRoles, workflowRoles },
			workflowIds,
			options,
		);
	}

	async findWorkflowIdsByFolder(
		folderIds: string[],
		options: { includeArchived?: boolean } = {},
	): Promise<Map<string, string[]>> {
		if (folderIds.length === 0) return new Map();

		const byFolder = new Map<string, string[]>();
		const seen = new Set<string>();

		for (const chunk of chunkIds(folderIds)) {
			const rows = await this.sharedWorkflowRepository.find({
				where: {
					workflow: {
						parentFolder: In(chunk),
						...(options.includeArchived ? {} : { isArchived: false }),
					},
				},
				relations: { workflow: { parentFolder: true } },
				select: { workflowId: true, workflow: { id: true, parentFolder: { id: true } } },
			});

			for (const { workflow } of rows) {
				const folderId = workflow.parentFolder?.id;
				// A workflow may appear via several share rows; dedupe so it lands once.
				if (!folderId || seen.has(workflow.id)) continue;
				seen.add(workflow.id);
				const list = byFolder.get(folderId) ?? [];
				list.push(workflow.id);
				byFolder.set(folderId, list);
			}
		}

		return byFolder;
	}

	async findOwnedWorkflowRemovalCandidates(
		projectId: string,
		workflowIds: string[],
		options: { includeArchived?: boolean } = {},
	) {
		return await this.sharedWorkflowRepository.findOwnedWorkflowRemovalCandidates(
			projectId,
			workflowIds,
			options,
		);
	}

	/**
	 * Workflows a project owns, each paired with the folder holding it (`null` at the
	 * project root). Archived workflows are excluded unless asked for; a reconciling
	 * caller includes them so a folder holding only archived work still reads as occupied.
	 *
	 * The widest of the three scope lookups here — use {@link findRootWorkflowIdsInProject} when
	 * only the project root matters, or {@link findWorkflowIdsByFolder} for folders that need not
	 * belong to one project. For explicit removals, use {@link findOwnedWorkflowRemovalCandidates}.
	 */
	async findOwnedWorkflowPlacementsInProject(
		projectId: string,
		options: { includeArchived?: boolean } = {},
	): Promise<
		Array<{ id: string; name: string; parentFolderId: string | null; isArchived: boolean }>
	> {
		const rows = await this.sharedWorkflowRepository.find({
			where: {
				project: { id: projectId },
				role: 'workflow:owner',
				...(options.includeArchived ? {} : { workflow: { isArchived: false } }),
			},
			relations: { workflow: { parentFolder: true } },
			select: {
				workflowId: true,
				workflow: { id: true, name: true, isArchived: true, parentFolder: { id: true } },
			},
		});

		return rows.map(({ workflow }) => ({
			id: workflow.id,
			name: workflow.name,
			parentFolderId: workflow.parentFolder?.id ?? null,
			isArchived: workflow.isArchived,
		}));
	}

	/**
	 * List root workflows of a project only.
	 */
	async findRootWorkflowIdsInProject(
		projectId: string,
		options: { includeArchived?: boolean } = {},
	): Promise<string[]> {
		const rows = await this.sharedWorkflowRepository.find({
			where: {
				project: { id: projectId },
				role: 'workflow:owner',
				workflow: {
					parentFolder: IsNull(),
					...(options.includeArchived ? {} : { isArchived: false }),
				},
			},
			relations: { workflow: { parentFolder: true } },
			select: { workflowId: true, workflow: { id: true, parentFolder: { id: true } } },
		});

		return rows.map((row) => row.workflowId);
	}

	/**
	 * Finds owned workflows in a project that may match package workflows either
	 * by `sourceWorkflowId` or, when unset, by local id (re-import of workflows
	 * authored on this instance). Archived workflows are left out unless
	 * `includeArchived` is set.
	 */
	async findOwnedWorkflowsBySourceWorkflowIds(
		projectId: string,
		sourceWorkflowIds: string[],
		options: {
			includeActiveVersion?: boolean;
			includeParentFolder?: boolean;
			includeArchived?: boolean;
			metadataOnly?: boolean;
		} = {},
	): Promise<WorkflowEntity[]> {
		if (sourceWorkflowIds.length === 0) return [];

		const workflowRelations = {
			activeVersion: options.includeActiveVersion,
			parentFolder: options.includeParentFolder,
		};
		const archivedFilter = options.includeArchived ? {} : { isArchived: false };

		const workflows = new Map<string, WorkflowEntity>();

		// The two branches below each expand the id list, so this costs two bind
		// parameters per id — half the ids fit in one statement compared with a
		// single-branch lookup.
		for (const chunk of chunkIds(sourceWorkflowIds)) {
			const sharedWorkflows = await this.sharedWorkflowRepository.find({
				where: [
					{
						projectId,
						role: 'workflow:owner',
						workflow: { sourceWorkflowId: In(chunk), ...archivedFilter },
					},
					{
						projectId,
						role: 'workflow:owner',
						workflow: {
							id: In(chunk),
							sourceWorkflowId: IsNull(),
							...archivedFilter,
						},
					},
				],
				// An update reads the current graph with workflow:update access at save time.
				select: options.metadataOnly
					? {
							workflowId: true,
							workflow: {
								id: true,
								name: true,
								isArchived: true,
								sourceWorkflowId: true,
								activeVersionId: true,
								parentFolder: { id: true },
							},
						}
					: undefined,
				relations: { workflow: workflowRelations },
			});

			for (const { workflow } of sharedWorkflows) workflows.set(workflow.id, workflow);
		}

		return [...workflows.values()];
	}

	async hasProjectScopeForUser(user: User, scopes: Scope[], projectId: string) {
		return await userHasScopes(user, scopes, false, { projectId });
	}

	async findProjectIdForFolder(folderId: string): Promise<string | null> {
		const folder = await this.folderRepository.findOne({
			where: { id: folderId },
			relations: { homeProject: true },
		});

		return folder?.homeProject.id ?? null;
	}

	async findAllWorkflowIdsForUser(
		user: User,
		scopes: Scope[],
		folderId?: string,
		projectId?: string,
	) {
		const where = await this.findAllWhere(user, scopes, folderId, projectId);
		const sharedWorkflows = await this.sharedWorkflowRepository.find({
			select: { workflowId: true, projectId: true },
			where,
		});

		return Array.from(new Set(sharedWorkflows.map(({ workflowId }) => workflowId)));
	}

	/**
	 * Scope-aware workflow list. Supports optional folder/project scoping,
	 * name/active/tag filters, and pagination. Omit `limit` for an unpaginated result.
	 */
	async findWorkflowsForUser(
		user: User,
		scopes: Scope[],
		options: FindWorkflowsForUserOptions = {},
	): Promise<{ workflows: WorkflowEntity[]; count: number }> {
		const {
			filters = {},
			offset = 0,
			limit,
			sortBy = `${DEFAULT_WORKFLOW_LIST_SORT_FIELD}:${DEFAULT_WORKFLOW_LIST_SORT_ORDER}`,
			includePinnedData = false,
			includeTags = false,
			includeProjects = false,
			includeActiveVersion = false,
			includeParentFolder = false,
		} = options;
		const { name, active, isArchived, tagNames, folderId, projectId, customFields } = filters;

		const [projectRoles, workflowRoles] = await Promise.all([
			this.roleService.rolesWithScope('project', scopes),
			this.roleService.rolesWithScope('workflow', scopes),
		]);

		const parentFolderIds = folderId
			? [folderId, ...(await this.folderRepository.getAllFolderIdsInHierarchy(folderId, projectId))]
			: undefined;

		// oxlint-disable-next-line typescript/no-deprecated
		const select: NonNullable<ListQuery.Options['select']> = {
			id: true,
			name: true,
			active: true,
			activeVersionId: true,
			createdAt: true,
			updatedAt: true,
			isArchived: true,
			nodes: true,
			connections: true,
			nodeGroups: true,
			settings: true,
			staticData: true,
			meta: true,
			versionId: true,
			triggerCount: true,
			// Shares and tags are passed as collections below, not selected here.
			...(includeActiveVersion && { activeVersion: true }),
			...(includePinnedData && { pinData: true }),
			...(includeParentFolder && { parentFolder: true }),
		};

		// A page query rejects ORDER BY on a column it does not select.
		select[sortBy.slice(0, sortBy.indexOf(':'))] = true;

		const { workflows, count } = await this.workflowRepository.getManyAndCountWithSharingSubquery(
			user,
			{ scopes, projectRoles, workflowRoles },
			{
				filter: {
					...(name !== undefined && { name }),
					...(active !== undefined && { active }),
					...(isArchived !== undefined && { isArchived }),
					...(tagNames?.length && { tags: tagNames }),
					...(projectId && { projectId }),
					...(parentFolderIds && { parentFolderIds }),
					...(customFields && { customFields }),
				},
				select,
				sortBy,
				...(limit !== undefined && { skip: offset, take: limit }),
			},
			{
				shared: includeProjects ? { project: true } : true,
				tags: includeTags,
				// The project filter joins `shared` on that project, and the list used to read
				// shares through the same join, so a filtered list has always returned only the
				// filtered project's share. Keep that.
				sharedProjectId: projectId || undefined,
			},
		);

		return { workflows: workflows as WorkflowEntity[], count };
	}
}
