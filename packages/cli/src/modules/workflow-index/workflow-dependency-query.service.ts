import type {
	AgentCallerWorkflowsResponse,
	DependenciesBatchResponse,
	DependencyCountsBatchResponse,
	DependencyResourceType,
	DependencyVersion,
	ResolvedDependency,
} from '@n8n/api-types';
import {
	chunkIds,
	CredentialsRepository,
	ProjectRelationRepository,
	SharedWorkflowRepository,
	WorkflowDependencyRepository,
	WorkflowRepository,
} from '@n8n/db';
import type { User, WorkflowDependency, WorkflowEntity } from '@n8n/db';
import { Service } from '@n8n/di';
import { hasGlobalScope } from '@n8n/permissions';
import { In, type FindManyOptions } from '@n8n/typeorm';

import { CredentialsFinderService, RoleService } from '@n8n/backend-services';
import { DataTableRepository } from '@n8n/backend-module-data-table';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { AgentUsageProviderProxy } from './agent-usage-provider-proxy.service';

/** Workflows named for a node type when the caller does not say how many it wants. */
const DEFAULT_NODE_USAGE_WORKFLOW_LIMIT = 10;

/** Node types in the histogram when the caller does not say how many it wants. Higher than the
 *  workflow limit because the histogram is the answer rather than a sample of it, and a project
 *  rarely reaches for more types than this — but it stays bounded, because an instance-wide read
 *  otherwise returns every type in use. */
const DEFAULT_NODE_USAGE_TYPE_LIMIT = 100;

const RESOURCE_DEPENDENCY_TYPES: Record<
	DependencyResourceType,
	Array<WorkflowDependency['dependencyType']>
> = {
	workflow: ['workflowCall', 'errorWorkflow'],
	credential: ['credentialId'],
	dataTable: ['dataTableId'],
};

/**
 * Node-type usage over the workflows in scope. Exactly one of `nodeTypes` and `workflows` is set:
 * the histogram when no node type was named, the workflows using it when one was.
 */
export interface NodeTypeUsage {
	/** Indexed, non-archived workflows in scope — the denominator for every count. */
	workflowsInScope: number;
	nodeTypes?: Array<{ nodeType: string; workflowCount: number }>;
	workflows?: Array<{ workflowId: string; name: string; updatedAt: Date }>;
	/**
	 * Whether the limit cut the list short. On the histogram this also decides whether an absent
	 * node type means "not used" or "not shown", so callers must not report absence as evidence
	 * when it is true.
	 */
	truncated?: boolean;
}

type RawDep = Pick<
	WorkflowDependency,
	'workflowId' | 'dependencyType' | 'dependencyKey' | 'publishedVersionId'
>;

interface RawDepMaps {
	agentUsageMap: Map<string, Set<string>>;
	credMap: Map<string, Set<string>>;
	dtMap: Map<string, Set<string>>;
	subMap: Map<string, Set<string>>;
	parentMap: Map<string, Set<string>>;
	errorWfMap: Map<string, Set<string>>;
	errorWfParentMap: Map<string, Set<string>>;
	allCredIds: Set<string>;
	allAgentIds: Set<string>;
	allWfIds: Set<string>;
	allDtIds: Set<string>;
	/** The versions that hold each link, keyed by `linkKey`. */
	versionMap: Map<string, Set<DependencyVersion>>;
}

@Service()
export class WorkflowDependencyQueryService {
	constructor(
		private readonly dependencyRepository: WorkflowDependencyRepository,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly dataTableRepository: DataTableRepository,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly projectRelationRepository: ProjectRelationRepository,
		private readonly roleService: RoleService,
		private readonly agentUsageProvider: AgentUsageProviderProxy,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
	) {}

	/**
	 * Node-type usage across the workflows a user can read, read from the dependency index rather
	 * than by fetching workflows.
	 *
	 * Without `nodeType` it returns the histogram; with one, the workflows using it. Either way the
	 * denominator ships with the answer, because a count means nothing without it.
	 */
	async getNodeTypeUsage(
		user: User,
		options: { projectId?: string; nodeType?: string; limit?: number } = {},
	): Promise<NodeTypeUsage> {
		// The same scopes-to-roles step the workflow listing performs, so this reads exactly the
		// workflows a listing would return rather than applying a rule of its own.
		const [projectRoles, workflowRoles] = await Promise.all([
			this.roleService.rolesWithScope('project', ['workflow:read']),
			this.roleService.rolesWithScope('workflow', ['workflow:read']),
		]);
		const scope = {
			projectRoles,
			workflowRoles,
			...(options.projectId ? { projectId: options.projectId } : {}),
		};

		if (!options.nodeType) {
			return await this.dependencyRepository.countNodeTypeUsage(
				user,
				scope,
				options.limit ?? DEFAULT_NODE_USAGE_TYPE_LIMIT,
				{},
			);
		}

		const limit = options.limit ?? DEFAULT_NODE_USAGE_WORKFLOW_LIMIT;
		const [rows, workflowsInScope] = await Promise.all([
			// One over the limit, so a truncated list is reported as truncated rather than guessed at.
			this.dependencyRepository.findWorkflowsUsingNodeType(
				user,
				scope,
				options.nodeType,
				limit + 1,
				{},
			),
			this.dependencyRepository.countWorkflowsInScope(user, scope, {}),
		]);

		return {
			workflowsInScope,
			workflows: rows.slice(0, limit),
			...(rows.length > limit ? { truncated: true } : {}),
		};
	}

	async getDependencyCounts(
		resourceIds: string[],
		resourceType: DependencyResourceType,
		user: User,
	): Promise<DependencyCountsBatchResponse> {
		const loaded = await this.loadDepsForResources(resourceIds, resourceType, user);
		if (!loaded) return {};

		const { accessibleInputIds, maps } = loaded;

		const result: DependencyCountsBatchResponse = {};
		for (const id of accessibleInputIds) {
			result[id] = {
				agentUsage: maps.agentUsageMap.get(id)?.size ?? 0,
				credentialId: maps.credMap.get(id)?.size ?? 0,
				dataTableId: maps.dtMap.get(id)?.size ?? 0,
				errorWorkflow: maps.errorWfMap.get(id)?.size ?? 0,
				errorWorkflowParent: maps.errorWfParentMap.get(id)?.size ?? 0,
				workflowCall: maps.subMap.get(id)?.size ?? 0,
				workflowParent: maps.parentMap.get(id)?.size ?? 0,
			};
		}
		return result;
	}

	/** Return resolved dependencies for each input resource, excluding inaccessible ones. */
	async getResourceDependencies(
		resourceIds: string[],
		resourceType: DependencyResourceType,
		user: User,
		options: { listUnavailableCredentials?: boolean; includeVersions?: boolean } = {},
	): Promise<DependenciesBatchResponse> {
		const loaded = await this.loadDepsForResources(
			resourceIds,
			resourceType,
			user,
			options.includeVersions === true,
		);
		if (!loaded) return {};

		const { accessibleInputIds, maps } = loaded;

		// Check user access for each dependency type
		const [accessibleWfIds, accessibleCredIds, accessibleDtIds, accessibleAgentProjectIds] =
			await Promise.all([
				this.filterByAccess([...maps.allWfIds], 'workflow', user),
				this.filterByAccess([...maps.allCredIds], 'credential', user),
				this.filterByAccess([...maps.allDtIds], 'dataTable', user),
				maps.allAgentIds.size > 0 ? this.getAccessibleAgentProjectIds(user) : new Set<string>(),
			]);

		// Only a credential's dependency details need each workflow's owning
		// project (to link a "used in" workflow back to its project), so this never
		// adds work to workflow/data-table dependency lookups.
		const needsWorkflowProject = resourceType === 'credential';
		const workflowFindOptions: FindManyOptions<WorkflowEntity> = needsWorkflowProject
			? {
					where: { id: In([...maps.allWfIds]) },
					select: {
						id: true,
						name: true,
						isArchived: true,
						shared: { role: true, project: { id: true } },
					},
					relations: { shared: { project: true } },
				}
			: {
					where: { id: In([...maps.allWfIds]) },
					select: ['id', 'name', 'isArchived'],
				};

		// Load all referenced resources (not just accessible ones) so that ids whose
		// resource has been deleted — the index may still reference them — can be
		// dropped instead of being reported as inaccessible.
		const [credentials, workflows, dataTables, agents] = await Promise.all([
			maps.allCredIds.size > 0
				? this.credentialsRepository.find({
						where: { id: In([...maps.allCredIds]), usageScope: 'project' },
						select: ['id', 'name'],
					})
				: [],
			maps.allWfIds.size > 0 ? this.workflowRepository.find(workflowFindOptions) : [],
			maps.allDtIds.size > 0
				? this.dataTableRepository.find({
						where: { id: In([...maps.allDtIds]) },
						select: ['id', 'name', 'projectId'],
					})
				: [],
			maps.allAgentIds.size > 0
				? this.agentUsageProvider.findAgentSummaries([...maps.allAgentIds])
				: [],
		]);

		const accessibleWfIdSet = new Set(accessibleWfIds);
		const accessibleCredIdSet = new Set(accessibleCredIds);
		const accessibleDtIdSet = new Set(accessibleDtIds);

		const agentNames = new Map<string, { name: string; projectId: string }>();
		const wfNames = new Map<string, { name: string; projectId?: string; archived: boolean }>();
		const credNames = new Map<string, string>();
		const unavailableCredNames = new Map<string, string>();
		const dtNames = new Map<string, { name: string; projectId: string }>();
		const existingAgentIds = new Set<string>();
		const existingWfIds = new Set<string>();
		const existingCredIds = new Set<string>();
		const existingDtIds = new Set<string>();

		for (const agent of agents) {
			existingAgentIds.add(agent.id);
			// `null` means global `agent:read`; otherwise access is limited to the listed projects.
			if (accessibleAgentProjectIds === null || accessibleAgentProjectIds.has(agent.projectId)) {
				agentNames.set(agent.id, {
					name: agent.name ?? agent.id,
					projectId: agent.projectId,
				});
			}
		}
		// Same usability rule as the node credential field, so a user with only
		// see-rights sees the credential as unavailable in both places.
		const listUnavailable =
			options.listUnavailableCredentials === true && resourceType === 'workflow';
		const unusableCredIds = new Set(
			listUnavailable
				? (
						await this.credentialsFinderService.findUnusableCredentialsForUser(
							user,
							credentials.map((c) => c.id),
						)
					).map((c) => c.id)
				: [],
		);
		for (const c of credentials) {
			existingCredIds.add(c.id);
			if (unusableCredIds.has(c.id)) unavailableCredNames.set(c.id, c.name ?? c.id);
			else if (accessibleCredIdSet.has(c.id)) credNames.set(c.id, c.name ?? c.id);
		}
		for (const w of workflows) {
			existingWfIds.add(w.id);
			if (accessibleWfIdSet.has(w.id)) {
				const ownerShare = w.shared?.find((s) => s.role === 'workflow:owner');
				wfNames.set(w.id, {
					name: w.name ?? w.id,
					projectId: ownerShare?.project?.id,
					archived: w.isArchived,
				});
			}
		}
		for (const dt of dataTables) {
			existingDtIds.add(dt.id);
			if (accessibleDtIdSet.has(dt.id))
				dtNames.set(dt.id, { name: dt.name ?? dt.id, projectId: dt.projectId });
		}

		return this.buildEnrichedResult(
			accessibleInputIds,
			maps,
			{
				agentNames,
				wfNames,
				credNames,
				unavailableCredNames,
				dtNames,
			},
			{ existingAgentIds, existingWfIds, existingCredIds, existingDtIds },
			options.includeVersions === true,
		);
	}

	/**
	 * Whether the user can read the resource. Unlike the batch reads, this also says no for an ID
	 * that does not exist, so a caller can tell "no dependencies" from "no such resource".
	 */
	async canReadResource(
		resourceId: string,
		resourceType: DependencyResourceType,
		user: User,
	): Promise<boolean> {
		// The data table access check passes every ID for a user with global scope.
		if (resourceType === 'dataTable') {
			const exists = await this.dataTableRepository.existsBy({ id: resourceId });
			if (!exists) return false;
		}

		const accessible = await this.filterByAccess([resourceId], resourceType, user);
		return accessible.length > 0;
	}

	/**
	 * Resolved dependencies for every workflow in a folder, deduplicated. The folder filter is
	 * recursive, so a subfolder's workflows count as the folder's own.
	 */
	async getFolderDependencies(
		projectId: string,
		folderId: string,
		user: User,
	): Promise<ResolvedDependency[]> {
		const workflowIds = await this.workflowFinderService.findAllWorkflowIdsForUser(
			user,
			['workflow:read'],
			folderId,
			projectId,
		);

		const dependencies = new Map<string, ResolvedDependency>();
		// A folder hierarchy has no size limit, so keep each query under the driver's bind ceiling.
		for (const chunk of chunkIds(workflowIds)) {
			const byWorkflow = await this.getResourceDependencies(chunk, 'workflow', user);
			for (const result of Object.values(byWorkflow)) {
				for (const dependency of result.dependencies) {
					dependencies.set(`${dependency.type}:${dependency.id}`, dependency);
				}
			}
		}

		return [...dependencies.values()];
	}

	private async loadDepsForResources(
		resourceIds: string[],
		resourceType: DependencyResourceType,
		user: User,
		includeVersions = false,
	): Promise<{ accessibleInputIds: string[]; maps: RawDepMaps } | null> {
		const accessibleInputIds = await this.filterByAccess(resourceIds, resourceType, user);
		if (accessibleInputIds.length === 0) return null;

		const [indexedDeps, nameDeps, agentDeps] = await Promise.all([
			this.dependencyRepository.findDependenciesForResources(
				accessibleInputIds,
				RESOURCE_DEPENDENCY_TYPES[resourceType],
				resourceType === 'workflow',
				{},
			),
			resourceType === 'dataTable' ? this.findDataTableNameUsages(accessibleInputIds) : [],
			this.loadAgentDeps(resourceType, accessibleInputIds),
		]);

		const rawDeps =
			resourceType === 'workflow'
				? await this.resolveDataTableNames(indexedDeps)
				: [...indexedDeps, ...nameDeps];

		if (rawDeps.length === 0 && agentDeps.length === 0) return null;

		return {
			accessibleInputIds,
			maps: this.buildDepMaps(rawDeps, agentDeps, resourceType, includeVersions),
		};
	}

	/**
	 * Replace each `dataTableName` row with a `dataTableId` row for the table in the workflow's
	 * project whose name is an exact match, ignoring case. Drop names with no table.
	 */
	private async resolveDataTableNames(deps: RawDep[]): Promise<RawDep[]> {
		const nameDeps = deps.filter((dep) => dep.dependencyType === 'dataTableName');
		if (nameDeps.length === 0) return deps;

		const ownerProjects = await this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds([
			...new Set(nameDeps.map((dep) => dep.workflowId)),
		]);
		const projectIds = new Set([...ownerProjects.values()].map((project) => project.id));
		const tableIds = indexTablesByName(
			await this.dataTableRepository.findSummariesByProjectIdsAndNames(
				[...projectIds],
				[...new Set(nameDeps.map((dep) => dep.dependencyKey))],
			),
		);

		return deps.flatMap((dep) => {
			if (dep.dependencyType !== 'dataTableName') return [dep];
			const projectId = ownerProjects.get(dep.workflowId)?.id;
			const tableId = projectId && tableIds.get(tableNameKey(projectId, dep.dependencyKey));
			if (!tableId) return [];
			return [{ ...dep, dependencyType: 'dataTableId' as const, dependencyKey: tableId }];
		});
	}

	/** Workflows that select one of the data tables by name, as `dataTableId` rows. */
	private async findDataTableNameUsages(dataTableIds: string[]): Promise<RawDep[]> {
		const tables = await this.dataTableRepository.findSummariesByIds(dataTableIds);
		const lowerCaseNames = [...new Set(tables.map((table) => table.name.toLowerCase()))];
		const projectIds = [...new Set(tables.map((table) => table.projectId))];
		const nameDeps = await this.dependencyRepository.findDataTableNameDependencies(
			lowerCaseNames,
			projectIds,
			{},
		);
		if (nameDeps.length === 0) return [];

		// Another table can hold the same name in a different case, and the name can point to it.
		const tableIds = indexTablesByName(
			await this.dataTableRepository.findSummariesByProjectIdsAndNames(projectIds, lowerCaseNames),
		);
		const requestedIds = new Set(dataTableIds);

		return nameDeps.flatMap((dep) => {
			const tableId = tableIds.get(tableNameKey(dep.projectId, dep.dependencyKey));
			if (!tableId || !requestedIds.has(tableId)) return [];
			return [
				{
					workflowId: dep.workflowId,
					dependencyType: 'dataTableId' as const,
					dependencyKey: tableId,
					publishedVersionId: dep.publishedVersionId,
				},
			];
		});
	}

	/** Agents using the resources, as `{ agentId, resourceId }` regardless of resource type. */
	private async loadAgentDeps(
		resourceType: DependencyResourceType,
		resourceIds: string[],
	): Promise<Array<{ agentId: string; resourceId: string }>> {
		return await this.agentUsageProvider.findAgentUsages(resourceType, resourceIds);
	}

	private buildDepMaps(
		rawDeps: RawDep[],
		agentDeps: Array<{ agentId: string; resourceId: string }>,
		resourceType: DependencyResourceType,
		includeVersions: boolean,
	): RawDepMaps {
		const agentUsageMap = new Map<string, Set<string>>();
		const credMap = new Map<string, Set<string>>();
		const dtMap = new Map<string, Set<string>>();
		const subMap = new Map<string, Set<string>>();
		const parentMap = new Map<string, Set<string>>();
		const errorWfMap = new Map<string, Set<string>>();
		const errorWfParentMap = new Map<string, Set<string>>();
		const allCredIds = new Set<string>();
		const allAgentIds = new Set<string>();
		const allWfIds = new Set<string>();
		const allDtIds = new Set<string>();
		const versionMap = new Map<string, Set<DependencyVersion>>();
		const addVersion = (
			dep: (typeof rawDeps)[number],
			type: ResolvedDependency['type'],
			resourceId: string,
			id: string,
		) => {
			if (!includeVersions) return;
			const version: DependencyVersion = dep.publishedVersionId ? 'published' : 'draft';
			addToSet(versionMap, linkKey(type, resourceId, id), version);
		};

		for (const dep of rawDeps) {
			allWfIds.add(dep.workflowId);

			// Batch queries also load outgoing dependencies. Only matching target types can add parents.
			if (RESOURCE_DEPENDENCY_TYPES[resourceType].includes(dep.dependencyType)) {
				const isErrorParent = dep.dependencyType === 'errorWorkflow';
				addToSet(isErrorParent ? errorWfParentMap : parentMap, dep.dependencyKey, dep.workflowId);
				addVersion(
					dep,
					isErrorParent ? 'errorWorkflowParent' : 'workflowParent',
					dep.dependencyKey,
					dep.workflowId,
				);
			}
			if (resourceType !== 'workflow') continue;

			switch (dep.dependencyType) {
				case 'credentialId':
					addToSet(credMap, dep.workflowId, dep.dependencyKey);
					allCredIds.add(dep.dependencyKey);
					break;
				case 'dataTableId':
					addToSet(dtMap, dep.workflowId, dep.dependencyKey);
					allDtIds.add(dep.dependencyKey);
					break;
				case 'workflowCall':
					addToSet(subMap, dep.workflowId, dep.dependencyKey);
					allWfIds.add(dep.dependencyKey);
					break;
				case 'errorWorkflow':
					addToSet(errorWfMap, dep.workflowId, dep.dependencyKey);
					allWfIds.add(dep.dependencyKey);
					break;
				default:
					continue;
			}
			addVersion(dep, dep.dependencyType, dep.workflowId, dep.dependencyKey);
		}

		for (const dep of agentDeps) {
			addToSet(agentUsageMap, dep.resourceId, dep.agentId);
			allAgentIds.add(dep.agentId);
		}

		return {
			agentUsageMap,
			credMap,
			dtMap,
			subMap,
			parentMap,
			errorWfMap,
			errorWfParentMap,
			allCredIds,
			allAgentIds,
			allWfIds,
			allDtIds,
			versionMap,
		};
	}

	/**
	 * Build enriched result — only includes accessible deps, counts existing but
	 * inaccessible ones, and drops ids whose resource no longer exists.
	 */
	private buildEnrichedResult(
		resourceIds: string[],
		maps: RawDepMaps,
		accessMaps: {
			agentNames: Map<string, { name: string; projectId: string }>;
			wfNames: Map<string, { name: string; projectId?: string; archived: boolean }>;
			credNames: Map<string, string>;
			unavailableCredNames: Map<string, string>;
			dtNames: Map<string, { name: string; projectId: string }>;
		},
		existing: {
			existingAgentIds: Set<string>;
			existingWfIds: Set<string>;
			existingCredIds: Set<string>;
			existingDtIds: Set<string>;
		},
		includeVersions: boolean,
	): DependenciesBatchResponse {
		const result: DependenciesBatchResponse = {};

		for (const resourceId of resourceIds) {
			const dependencies: ResolvedDependency[] = [];
			let inaccessibleCount = 0;
			const inaccessibleAffectedIds = new Set<string>();

			const versionsOf = (type: ResolvedDependency['type'], id: string) => {
				if (!includeVersions) return {};
				const versions = maps.versionMap.get(linkKey(type, resourceId, id));
				// Fixed order, so the output does not depend on the row order.
				return versions
					? { versions: (['draft', 'published'] as const).filter((v) => versions.has(v)) }
					: {};
			};

			for (const id of maps.agentUsageMap.get(resourceId) ?? []) {
				if (!existing.existingAgentIds.has(id)) continue;
				const agent = accessMaps.agentNames.get(id);
				if (agent) {
					dependencies.push({
						id,
						name: agent.name,
						type: 'agentUsage',
						projectId: agent.projectId,
					});
				} else {
					inaccessibleCount++;
					inaccessibleAffectedIds.add(`agent:${id}`);
				}
			}

			const resolve = (
				ids: Set<string> | undefined,
				nameMap: Map<string, string>,
				existingIds: Set<string>,
				type: ResolvedDependency['type'],
			) => {
				for (const id of ids ?? []) {
					if (!existingIds.has(id)) continue;
					const name = nameMap.get(id);
					const unavailableName = accessMaps.unavailableCredNames.get(id);
					if (name !== undefined) {
						dependencies.push({ id, name, type, ...versionsOf(type, id) });
					} else if (type === 'credentialId' && unavailableName !== undefined) {
						dependencies.push({
							id,
							name: unavailableName,
							type,
							unavailable: true,
							...versionsOf(type, id),
						});
					} else {
						inaccessibleCount++;
					}
				}
			};

			const resolveWorkflowDep = (
				ids: Set<string> | undefined,
				type: ResolvedDependency['type'],
			) => {
				for (const id of ids ?? []) {
					if (!existing.existingWfIds.has(id)) continue;
					const workflow = accessMaps.wfNames.get(id);
					if (workflow) {
						dependencies.push({
							id,
							name: workflow.name,
							type,
							projectId: workflow.projectId,
							...(workflow.archived ? { archived: true as const } : {}),
							...versionsOf(type, id),
						});
					} else {
						inaccessibleCount++;
						if (type === 'workflowParent' || type === 'errorWorkflowParent') {
							inaccessibleAffectedIds.add(`workflow:${id}`);
						}
					}
				}
			};

			resolveWorkflowDep(maps.subMap.get(resourceId), 'workflowCall');
			resolveWorkflowDep(maps.parentMap.get(resourceId), 'workflowParent');
			resolveWorkflowDep(maps.errorWfMap.get(resourceId), 'errorWorkflow');
			resolveWorkflowDep(maps.errorWfParentMap.get(resourceId), 'errorWorkflowParent');
			resolve(
				maps.credMap.get(resourceId),
				accessMaps.credNames,
				existing.existingCredIds,
				'credentialId',
			);

			for (const id of maps.dtMap.get(resourceId) ?? []) {
				if (!existing.existingDtIds.has(id)) continue;
				const dt = accessMaps.dtNames.get(id);
				if (dt) {
					dependencies.push({
						id,
						name: dt.name,
						type: 'dataTableId',
						projectId: dt.projectId,
						...versionsOf('dataTableId', id),
					});
				} else {
					inaccessibleCount++;
				}
			}

			result[resourceId] = {
				dependencies,
				inaccessibleCount,
				...(inaccessibleAffectedIds.size > 0
					? { inaccessibleAffectedCount: inaccessibleAffectedIds.size }
					: {}),
			};
		}

		return result;
	}

	/**
	 * Workflows of the agent's project that call the agent through a Message an Agent
	 * node, limited to the workflows the user can read.
	 */
	async getWorkflowsCallingAgent(
		user: User,
		agentId: string,
		projectId: string,
	): Promise<AgentCallerWorkflowsResponse> {
		const callers = await this.dependencyRepository.findWorkflowsCallingAgent(
			agentId,
			projectId,
			{},
		);
		const accessible = new Set(
			await this.filterByAccess(
				callers.map((caller) => caller.workflowId),
				'workflow',
				user,
			),
		);
		const workflows = callers.filter((caller) => accessible.has(caller.workflowId));
		return { workflows, inaccessibleCount: callers.length - workflows.length };
	}

	/**
	 * Filter a list of resource IDs to only those the user has access to.
	 */
	private async filterByAccess(
		ids: string[],
		resourceType: DependencyResourceType,
		user: User,
	): Promise<string[]> {
		if (ids.length === 0) return [];

		switch (resourceType) {
			case 'workflow': {
				const accessible = await this.workflowFinderService.findWorkflowIdsWithScopeForUser(
					ids,
					user,
					['workflow:read'],
				);
				return ids.filter((id) => accessible.has(id));
			}
			case 'credential': {
				// The dependency graph only ever exposes a credential's id, name and type.
				const accessible = await this.credentialsFinderService.findCredentialIdsWithScopeForUser(
					ids,
					user,
					['credential:read'],
					{ visibilityOnly: true },
				);
				return ids.filter((id) => accessible.has(id));
			}
			case 'dataTable': {
				return await this.filterDataTableIdsByAccess(ids, user);
			}
		}
	}

	private async filterDataTableIdsByAccess(ids: string[], user: User): Promise<string[]> {
		if (hasGlobalScope(user, 'dataTable:listProject')) return ids;

		const dataTables = await this.dataTableRepository.find({
			where: { id: In(ids) },
			select: ['id', 'projectId'],
		});

		const roles = await this.roleService.rolesWithScope('project', ['dataTable:listProject']);
		const accessibleProjectIds = new Set(
			await this.projectRelationRepository.getAccessibleProjectsByRoles(user.id, roles),
		);

		return dataTables.filter((dt) => accessibleProjectIds.has(dt.projectId)).map((dt) => dt.id);
	}

	private async getAccessibleAgentProjectIds(user: User): Promise<Set<string> | null> {
		if (hasGlobalScope(user, 'agent:read')) return null;

		const roles = await this.roleService.rolesWithScope('project', ['agent:read']);
		return new Set(
			await this.projectRelationRepository.getAccessibleProjectsByRoles(user.id, roles),
		);
	}
}

/**
 * The index links a name to the table in the project whose name is an exact match, ignoring
 * case. The node at run time also accepts a partial match, which the index does not follow.
 */
function tableNameKey(projectId: string, lowerCaseName: string) {
	return JSON.stringify([projectId, lowerCaseName]);
}

/**
 * Names are unique in a project only when case matters. When names differ only in case, keep
 * the most recently updated table, as the node does at run time.
 */
function indexTablesByName(
	tables: { id: string; name: string; projectId: string; updatedAt: Date }[],
) {
	const newest = new Map<string, { id: string; updatedAt: Date }>();
	for (const table of tables) {
		const key = tableNameKey(table.projectId, table.name.toLowerCase());
		const current = newest.get(key);
		if (!current || table.updatedAt > current.updatedAt) newest.set(key, table);
	}
	return new Map([...newest].map(([key, table]) => [key, table.id]));
}

function linkKey(type: ResolvedDependency['type'], resourceId: string, id: string) {
	return `${type}:${resourceId}:${id}`;
}

function addToSet<T>(map: Map<string, Set<T>>, key: string, val: T) {
	let set = map.get(key);
	if (!set) {
		set = new Set();
		map.set(key, set);
	}
	set.add(val);
}
