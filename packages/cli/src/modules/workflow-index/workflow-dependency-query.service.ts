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
import { ModuleRegistry } from '@n8n/backend-common';
import { Container, Service } from '@n8n/di';
import { hasGlobalScope, type Scope } from '@n8n/permissions';
import { In, type FindManyOptions } from '@n8n/typeorm';

import {
	CredentialsFinderService,
	McpServerUsageProviderProxy,
	RoleService,
} from '@n8n/backend-services';
import { DataTableRepository } from '@n8n/backend-module-data-table';
import { SkillAccessService, SkillsGate } from '@/modules/skills';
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
	// The index has no rows that point at an agent or a skill. Their dependents come from providers.
	agent: [],
	skill: [],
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

interface RawDepMaps {
	agentUsageMap: Map<string, Set<string>>;
	mcpServerUsageMap: Map<string, Set<string>>;
	/** The server versions that have the tool for each link, keyed by `${resourceId}:${serverId}`. */
	mcpServerVersions: Map<string, DependencyVersion[]>;
	credMap: Map<string, Set<string>>;
	dtMap: Map<string, Set<string>>;
	subMap: Map<string, Set<string>>;
	parentMap: Map<string, Set<string>>;
	errorWfMap: Map<string, Set<string>>;
	errorWfParentMap: Map<string, Set<string>>;
	allCredIds: Set<string>;
	allAgentIds: Set<string>;
	allMcpServerIds: Set<string>;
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
		private readonly mcpServerUsageProvider: McpServerUsageProviderProxy,
		private readonly moduleRegistry: ModuleRegistry,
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
				mcpServerUsage: maps.mcpServerUsageMap.get(id)?.size ?? 0,
				workflowCall: maps.subMap.get(id)?.size ?? 0,
				workflowParent: maps.parentMap.get(id)?.size ?? 0,
			};
		}
		return result;
	}

	/**
	 * Return resolved dependencies for each input resource, excluding inaccessible ones. With
	 * `includeMcpServers: false`, custom MCP servers stay out of the result, also out of the counts.
	 */
	async getResourceDependencies(
		resourceIds: string[],
		resourceType: DependencyResourceType,
		user: User,
		options: {
			listUnavailableCredentials?: boolean;
			includeVersions?: boolean;
			includeMcpServers?: boolean;
		} = {},
	): Promise<DependenciesBatchResponse> {
		const loaded = await this.loadDepsForResources(
			resourceIds,
			resourceType,
			user,
			options.includeVersions === true,
			options.includeMcpServers !== false,
		);
		if (!loaded) return {};

		const { accessibleInputIds, maps } = loaded;

		// Check user access for each dependency type
		const [
			accessibleWfIds,
			accessibleCredIds,
			accessibleDtIds,
			accessibleAgentProjectIds,
			accessibleMcpServerProjectIds,
		] = await Promise.all([
			this.filterByAccess([...maps.allWfIds], 'workflow', user),
			this.filterByAccess([...maps.allCredIds], 'credential', user),
			this.filterByAccess([...maps.allDtIds], 'dataTable', user),
			maps.allAgentIds.size > 0
				? this.getAccessibleProjectIds(user, 'agent:read')
				: new Set<string>(),
			maps.allMcpServerIds.size > 0
				? this.getAccessibleProjectIds(user, 'mcpServer:read')
				: new Set<string>(),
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
		const [credentials, workflows, dataTables, agents, mcpServers, targetProjectIds] =
			await Promise.all([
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
				maps.allMcpServerIds.size > 0
					? this.mcpServerUsageProvider.findMcpServerSummaries([...maps.allMcpServerIds])
					: [],
				maps.allMcpServerIds.size > 0
					? this.findTargetProjectIds(resourceType, accessibleInputIds)
					: new Map<string, string | null>(),
			]);

		const accessibleWfIdSet = new Set(accessibleWfIds);
		const accessibleCredIdSet = new Set(accessibleCredIds);
		const accessibleDtIdSet = new Set(accessibleDtIds);

		const agentAccess = indexProjectResources(agents, accessibleAgentProjectIds);
		const mcpServerAccess = indexProjectResources(mcpServers, accessibleMcpServerProjectIds);
		const wfNames = new Map<string, { name: string; projectId?: string; archived: boolean }>();
		const credNames = new Map<string, string>();
		const unavailableCredNames = new Map<string, string>();
		const dtNames = new Map<string, { name: string; projectId: string }>();
		const existingWfIds = new Set<string>();
		const existingCredIds = new Set<string>();
		const existingDtIds = new Set<string>();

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
				agents: agentAccess,
				mcpServers: mcpServerAccess,
				targetProjectIds,
				wfNames,
				credNames,
				unavailableCredNames,
				dtNames,
			},
			{ existingWfIds, existingCredIds, existingDtIds },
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
					const key = `${dependency.type}:${dependency.id}`;
					dependencies.set(key, withMergedVersions(dependencies.get(key), dependency));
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
		includeMcpServers = true,
	): Promise<{ accessibleInputIds: string[]; maps: RawDepMaps } | null> {
		const accessibleInputIds = await this.filterByAccess(resourceIds, resourceType, user);
		if (accessibleInputIds.length === 0) return null;

		const dependencyTypes = RESOURCE_DEPENDENCY_TYPES[resourceType];
		const [rawDeps, agentDeps, mcpServerDeps, agentCallers] = await Promise.all([
			dependencyTypes.length > 0
				? this.dependencyRepository.findDependenciesForResources(
						accessibleInputIds,
						dependencyTypes,
						resourceType === 'workflow',
						{},
					)
				: [],
			this.agentUsageProvider.findAgentUsages(resourceType, accessibleInputIds),
			includeMcpServers
				? this.mcpServerUsageProvider.findMcpServerUsages(resourceType, accessibleInputIds)
				: [],
			resourceType === 'agent' ? this.loadAgentCallers(accessibleInputIds) : [],
		]);

		if (
			rawDeps.length === 0 &&
			agentDeps.length === 0 &&
			mcpServerDeps.length === 0 &&
			agentCallers.length === 0
		) {
			return null;
		}

		return {
			accessibleInputIds,
			maps: this.buildDepMaps(
				rawDeps,
				{ agentDeps, mcpServerDeps, agentCallers },
				resourceType,
				includeVersions,
			),
		};
	}

	/** The workflows that call the agents. Only a workflow of the agent's project can run it. */
	private async loadAgentCallers(agentIds: string[]): Promise<AgentCaller[]> {
		const [agents, calls] = await Promise.all([
			this.agentUsageProvider.findAgentSummaries(agentIds),
			this.dependencyRepository.findWorkflowsCallingAgents(agentIds, {}),
		]);
		const projectOf = new Map(agents.map((agent) => [agent.id, agent.projectId]));
		return calls.filter((call) => projectOf.get(call.agentId) === call.ownerProjectId);
	}

	private buildDepMaps(
		rawDeps: Array<
			Pick<
				WorkflowDependency,
				'workflowId' | 'dependencyType' | 'dependencyKey' | 'publishedVersionId'
			>
		>,
		{
			agentDeps,
			mcpServerDeps,
			agentCallers,
		}: {
			agentDeps: Array<{ agentId: string; resourceId: string }>;
			mcpServerDeps: Array<{ serverId: string; resourceId: string; versions: DependencyVersion[] }>;
			agentCallers: AgentCaller[];
		},
		resourceType: DependencyResourceType,
		includeVersions: boolean,
	): RawDepMaps {
		const agentUsageMap = new Map<string, Set<string>>();
		const mcpServerUsageMap = new Map<string, Set<string>>();
		const mcpServerVersions = new Map<string, DependencyVersion[]>();
		const credMap = new Map<string, Set<string>>();
		const dtMap = new Map<string, Set<string>>();
		const subMap = new Map<string, Set<string>>();
		const parentMap = new Map<string, Set<string>>();
		const errorWfMap = new Map<string, Set<string>>();
		const errorWfParentMap = new Map<string, Set<string>>();
		const allCredIds = new Set<string>();
		const allAgentIds = new Set<string>();
		const allMcpServerIds = new Set<string>();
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
		for (const call of agentCallers) {
			addToSet(parentMap, call.agentId, call.workflowId);
			allWfIds.add(call.workflowId);
			if (includeVersions) {
				addToSet(
					versionMap,
					linkKey('workflowParent', call.agentId, call.workflowId),
					call.publishedVersionId ? 'published' : 'draft',
				);
			}
		}
		for (const dep of mcpServerDeps) {
			addToSet(mcpServerUsageMap, dep.resourceId, dep.serverId);
			mcpServerVersions.set(`${dep.resourceId}:${dep.serverId}`, dep.versions);
			allMcpServerIds.add(dep.serverId);
		}

		return {
			agentUsageMap,
			mcpServerUsageMap,
			mcpServerVersions,
			credMap,
			dtMap,
			subMap,
			parentMap,
			errorWfMap,
			errorWfParentMap,
			allCredIds,
			allAgentIds,
			allMcpServerIds,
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
			agents: ProjectResourceAccess;
			mcpServers: ProjectResourceAccess;
			/** The project of each requested resource. Read only when a server uses one. */
			targetProjectIds: Map<string, string | null>;
			wfNames: Map<string, { name: string; projectId?: string; archived: boolean }>;
			credNames: Map<string, string>;
			unavailableCredNames: Map<string, string>;
			dtNames: Map<string, { name: string; projectId: string }>;
		},
		existing: {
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
			const inaccessibleCountByType: Partial<Record<ResolvedDependency['type'], number>> = {};
			const countHidden = (type: ResolvedDependency['type'], moved = false) => {
				inaccessibleCount++;
				// No action can break a server that can no longer use the resource, so a warning
				// that reads the count per type leaves it out.
				if (moved) return;
				inaccessibleCountByType[type] = (inaccessibleCountByType[type] ?? 0) + 1;
			};
			const inaccessibleAffectedIds = new Set<string>();

			const versionsOf = (type: ResolvedDependency['type'], id: string) => {
				if (!includeVersions) return {};
				const versions = maps.versionMap.get(linkKey(type, resourceId, id));
				// Fixed order, so the output does not depend on the row order.
				return versions
					? { versions: (['draft', 'published'] as const).filter((v) => versions.has(v)) }
					: {};
			};

			// Agents run the published workflow, so an unpublish affects them. A server is affected only
			// when its published version has the tool, because the preview of a draft runs the saved
			// workflow, and only while the workflow is in the project of the server.
			const resolveProjectResource = (
				ids: Set<string> | undefined,
				access: ProjectResourceAccess,
				type: 'agentUsage' | 'mcpServerUsage',
				affectedKey: 'agent' | 'mcpServer',
				linkOf: (id: string) => { versions?: DependencyVersion[]; moved?: boolean } = () => ({}),
			) => {
				for (const id of ids ?? []) {
					if (!access.existingIds.has(id)) continue;
					const { versions, moved } = linkOf(id);
					const resource = access.names.get(id);
					if (resource) {
						dependencies.push({
							id,
							name: resource.name,
							type,
							projectId: resource.projectId,
							...(versions ? { versions } : {}),
							...(moved ? { moved: true as const } : {}),
						});
					} else {
						countHidden(type, moved);
						if (!moved && (!versions || versions.includes('published'))) {
							inaccessibleAffectedIds.add(`${affectedKey}:${id}`);
						}
					}
				}
			};

			resolveProjectResource(
				maps.agentUsageMap.get(resourceId),
				accessMaps.agents,
				'agentUsage',
				'agent',
			);
			// A server uses only a workflow, an agent or a project skill of its own project.
			const targetProjectId = accessMaps.targetProjectIds.get(resourceId);
			resolveProjectResource(
				maps.mcpServerUsageMap.get(resourceId),
				accessMaps.mcpServers,
				'mcpServerUsage',
				'mcpServer',
				(id) => ({
					versions: maps.mcpServerVersions.get(`${resourceId}:${id}`),
					moved:
						typeof targetProjectId === 'string' &&
						accessMaps.mcpServers.projectOf.get(id) !== targetProjectId,
				}),
			);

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
						countHidden(type);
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
						countHidden(type);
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
					countHidden('dataTableId');
				}
			}

			result[resourceId] = {
				dependencies,
				inaccessibleCount,
				...(inaccessibleAffectedIds.size > 0
					? { inaccessibleAffectedCount: inaccessibleAffectedIds.size }
					: {}),
				...(Object.keys(inaccessibleCountByType).length > 0 ? { inaccessibleCountByType } : {}),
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
			case 'agent': {
				// Without the agents module, no agent exists.
				const [agents, projectIds] = await Promise.all([
					this.agentUsageProvider.findAgentSummaries(ids),
					this.getAccessibleProjectIds(user, 'agent:read'),
				]);
				return agents
					.filter((agent) => projectIds === null || projectIds.has(agent.projectId))
					.map((agent) => agent.id);
			}
			case 'skill': {
				return await this.filterSkillIdsByAccess(ids, user);
			}
		}
	}

	/**
	 * The project of each requested resource, to find the custom MCP servers that can no longer use
	 * it. An instance skill has no project, so it maps to `null`: every server can serve it.
	 */
	private async findTargetProjectIds(
		resourceType: DependencyResourceType,
		ids: string[],
	): Promise<Map<string, string | null>> {
		switch (resourceType) {
			case 'workflow': {
				const owners = await this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(ids);
				return new Map([...owners].map(([workflowId, project]) => [workflowId, project.id]));
			}
			case 'agent': {
				const agents = await this.agentUsageProvider.findAgentSummaries(ids);
				return new Map(agents.map((agent) => [agent.id, agent.projectId]));
			}
			case 'skill':
				return await Container.get(SkillAccessService).findProjectIds(ids);
			default:
				return new Map();
		}
	}

	/**
	 * Without the skills module or while skills are off, no skill is readable. The skill services
	 * come from the container only after that check, because the module may not be loaded.
	 */
	private async filterSkillIdsByAccess(ids: string[], user: User): Promise<string[]> {
		if (!this.moduleRegistry.isActive('skills') || !Container.get(SkillsGate).isEnabled) return [];
		return await Container.get(SkillAccessService).filterReadable(user, ids);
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

	/** The projects where the user has `scope`, or `null` for a global scope. */
	private async getAccessibleProjectIds(user: User, scope: Scope): Promise<Set<string> | null> {
		if (hasGlobalScope(user, scope)) return null;

		const roles = await this.roleService.rolesWithScope('project', [scope]);
		return new Set(
			await this.projectRelationRepository.getAccessibleProjectsByRoles(user.id, roles),
		);
	}
}

/** A workflow that calls an agent, with the project that owns the workflow. */
type AgentCaller = {
	agentId: string;
	workflowId: string;
	ownerProjectId: string;
	publishedVersionId: string | null;
};

/** The readable names of project resources (agents, servers), and the project of all that exist. */
interface ProjectResourceAccess {
	names: Map<string, { name: string; projectId: string }>;
	existingIds: Set<string>;
	projectOf: Map<string, string>;
}

/** `accessibleProjectIds` is `null` for a global scope, which can read every project. */
function indexProjectResources(
	resources: Array<{ id: string; name: string | null; projectId: string }>,
	accessibleProjectIds: Set<string> | null,
): ProjectResourceAccess {
	const names = new Map<string, { name: string; projectId: string }>();
	const existingIds = new Set<string>();
	const projectOf = new Map<string, string>();
	for (const resource of resources) {
		existingIds.add(resource.id);
		projectOf.set(resource.id, resource.projectId);
		if (accessibleProjectIds === null || accessibleProjectIds.has(resource.projectId)) {
			names.set(resource.id, {
				name: resource.name ?? resource.id,
				projectId: resource.projectId,
			});
		}
	}
	return { names, existingIds, projectOf };
}

/**
 * One folder entry for a dependency that several workflows of the folder share. A server can use
 * one workflow in its draft and another in its published version, so the versions add up.
 */
function withMergedVersions(
	seen: ResolvedDependency | undefined,
	next: ResolvedDependency,
): ResolvedDependency {
	if (!seen?.versions && !next.versions) return next;
	const versions = new Set([...(seen?.versions ?? []), ...(next.versions ?? [])]);
	return { ...next, versions: (['draft', 'published'] as const).filter((v) => versions.has(v)) };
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
