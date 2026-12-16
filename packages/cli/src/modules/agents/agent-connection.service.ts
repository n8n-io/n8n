import {
	ANY_RESOURCE_ID,
	type AgentJsonSkillConfig,
	type AgentSkill,
	type ServiceAccountAccessEntry,
	type ServiceAccountAccessResponse,
	type ServiceAccountOwnedResource,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { CredentialsFinderService } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import {
	CredentialsRepository,
	ProjectRepository,
	ServiceAccountRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	WorkflowRepository,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { ForbiddenError, NotFoundError, UnexpectedError, UserError } from '@n8n/errors';

import { CredentialsService } from '@/credentials/credentials.service';
import { findUsableMcpCredential } from '@/modules/mcp-registry/mcp-credential-access';
import { userHasScopes } from '@/permissions.ee/check-access';
import { ProjectService } from '@/services/project.service.ee';
import { ServiceAccountService } from '@/services/service-account.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowService } from '@/workflows/workflow.service';

import type { AgentAccessClearance, AgentAccessRequest } from './access/agent-access-clearance';
import { mintAgentAccessClearance } from './access/agent-access-mint';
import { AgentSkillRefsService } from './agent-skill-refs.service';
import type { AgentConnectionResourceType } from './entities/agent-connection.entity';
import type { Agent } from './entities/agent.entity';
import { AgentHistoryRepository } from './repositories/agent-history.repository';
import {
	AgentConnectionRepository,
	type AgentConnectionRecord,
	type AgentResourceUsage,
} from './repositories/agent-connection.repository';
import { AgentRepository } from './repositories/agent.repository';
import {
	DATA_TABLE_NAME_PREFIX,
	extractAgentResourceUsages,
} from './utils/extract-agent-resource-usages';

/** The agent fields that decide its connections. `identityId` names its account. */
type ConnectionSource = Pick<
	Agent,
	'id' | 'projectId' | 'identityId' | 'schema' | 'integrations' | 'activeVersionId'
>;

type UsedBy = ServiceAccountAccessEntry['usages'][number]['usedBy'];

type UsageMap = Map<string, { usage: AgentResourceUsage; usedBy: UsedBy }>;

type SkillsSnapshot = { skillRefs: AgentJsonSkillConfig[]; skills: Record<string, AgentSkill> };

export interface AgentConnectionView extends AgentConnectionRecord {
	/** `draft`: only the draft uses it. `published`: only the published version uses it. */
	usedBy: UsedBy;
}

const BACKFILL_BATCH_SIZE = 100;

const NO_SKILLS: SkillsSnapshot = { skillRefs: [], skills: {} };

/**
 * Keeps the connections of an agent's account equal to what the agent's draft
 * and its published version use, and answers run-time checks for the account.
 *
 * A connection belongs to the account, not to the agent definition: the
 * personal project of the account owns it. A run-time check therefore starts
 * from the account that the run acts as, never from an agent id.
 *
 * Connections follow the draft and the published version together: removing
 * a tool from the draft keeps its connection until a publish without the
 * tool, because the published version still runs it.
 */
@Service()
export class AgentConnectionService {
	private readonly logger: Logger;

	/** The personal project of an account never changes, so one lookup per account is enough. */
	private readonly projectIdByAccount = new Map<string, string>();

	constructor(
		private readonly connectionRepository: AgentConnectionRepository,
		private readonly historyRepository: AgentHistoryRepository,
		private readonly agentRepository: AgentRepository,
		private readonly skillRefs: AgentSkillRefsService,
		private readonly agentsConfig: AgentsConfig,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly serviceAccountRepository: ServiceAccountRepository,
		private readonly sharedCredentialsRepository: SharedCredentialsRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		logger: Logger,
	) {
		this.logger = logger.scoped('agents');
	}

	/** Run-time checks apply only when the flag is on. Connections are written either way. */
	get enforced(): boolean {
		return this.agentsConfig.connectionsEnforced;
	}

	/**
	 * Make the connections of the agent's account equal to the usages of the
	 * draft and the published version. A user who adds a connection must be
	 * able to use the resource. `publishedSchema` overrides the stored
	 * published version, for a publish that has not been read back yet.
	 * `null` means no published version.
	 *
	 * Without a user (the startup backfill) nothing is checked: the connections
	 * only record what the agent already uses.
	 */
	async reconcile(
		agent: ConnectionSource,
		actor: User | string | undefined,
		ctx: OperationContext,
		publishedSchema?: unknown,
	): Promise<void> {
		const wanted = await this.computeUsages(agent, ctx, publishedSchema);
		const user = typeof actor === 'object' ? actor : undefined;

		const { added, removed } = await this.connectionRepository.replaceForProject(
			await this.accountProjectId(agent.identityId, ctx),
			[...wanted.values()].map(({ usage }) => usage),
			user?.id ?? null,
			ctx,
		);

		if (user) await this.assertActorCanUse(added, user, requireProjectId(agent));

		if (added.length > 0 || removed.length > 0) {
			this.logger.debug('Agent connections changed', {
				agentId: agent.id,
				added: added.length,
				removed: removed.length,
			});
		}
	}

	async removeAll(agent: Pick<Agent, 'identityId'>, ctx: OperationContext): Promise<void> {
		await this.connectionRepository.removeForProject(
			await this.accountProjectId(agent.identityId, ctx),
			ctx,
		);
	}

	/**
	 * Give connections to every agent whose account has none, for agents saved
	 * before connections existed. An agent that uses no resources is checked
	 * again at each start, which costs one count query.
	 */
	async backfillMissingConnections(): Promise<number> {
		let afterId: string | null = null;
		let filled = 0;
		for (;;) {
			const batch = await this.agentRepository.findDependencyIndexAgentIdsBatch(
				afterId,
				BACKFILL_BATCH_SIZE,
			);
			if (batch.length === 0) break;
			afterId = batch[batch.length - 1].id;
			for (const { id } of batch) {
				const agent = await this.agentRepository.findById(id);
				if (!agent) continue;
				try {
					const projectId = await this.accountProjectId(agent.identityId, {});
					if ((await this.connectionRepository.countForProject(projectId, {})) > 0) continue;
					await this.reconcile(agent, undefined, {});
					if ((await this.connectionRepository.countForProject(projectId, {})) > 0) filled++;
				} catch (error) {
					this.logger.error('Failed to backfill agent connections', { agentId: id, error });
				}
			}
		}
		return filled;
	}

	/** Every connection of the agent's account, with which version uses it. */
	async listForAgent(
		agent: ConnectionSource,
		ctx: OperationContext = {},
	): Promise<AgentConnectionView[]> {
		const connections = await this.connectionRepository.findForProject(
			await this.accountProjectId(agent.identityId, ctx),
			ctx,
		);
		const usages = await this.computeUsages(agent, ctx);
		return connections.map((connection) => ({
			...connection,
			usedBy: usages.get(usageKeyOf(connection))?.usedBy ?? 'both',
		}));
	}

	/**
	 * What a service account can use and what it owns. For an agent account
	 * this adds the connections and the knowledge links of the agent.
	 */
	async describeAccount(
		accountId: string,
		agent?: ConnectionSource,
	): Promise<ServiceAccountAccessResponse> {
		const canUse: ServiceAccountAccessEntry[] = [];
		const owns: ServiceAccountOwnedResource[] = [];

		if (agent) {
			canUse.push(...(await this.describeConnections(agent)));
			canUse.push(...(await this.describeKnowledgeLinks(agent)));
		}

		const personalProject = await this.projectRepository.getPersonalProjectForUser(accountId);
		if (personalProject) {
			const projectIds = [personalProject.id];
			for (const credential of await this.sharedCredentialsRepository.findOwnedCredentialsByProjects(
				projectIds,
			)) {
				owns.push({ resourceType: 'credential', resourceId: credential.id, name: credential.name });
			}
			for (const { id, name } of await this.findWorkflowNames(
				await this.sharedWorkflowRepository.findOwnedWorkflowIdsByProjects(projectIds),
			)) {
				owns.push({ resourceType: 'workflow', resourceId: id, name });
			}
			for (const credential of await this.sharedCredentialsRepository.findSharedCredentialsByProject(
				personalProject.id,
			)) {
				canUse.push(shareEntry('credential', credential.id, credential.name));
			}
			for (const { id, name } of await this.findWorkflowNames(
				await this.sharedWorkflowRepository.findSharedWorkflowIdsByProject(personalProject.id),
			)) {
				canUse.push(shareEntry('workflow', id, name));
			}
		}

		return {
			accountId,
			agentId: agent?.id ?? null,
			enforced: this.enforced,
			personalProjectFullAccess: await Container.get(
				ServiceAccountService,
			).hasPersonalProjectFullAccess(accountId, {}),
			canUse,
			owns,
		};
	}

	async describeAccess(agent: ConnectionSource): Promise<ServiceAccountAccessResponse> {
		return await this.describeAccount(agent.identityId, agent);
	}

	/**
	 * Admins of the agent's project (and the owner of a personal agent's
	 * project) manage what the agent's account owns.
	 */
	async assertCanManageAccount(user: User, agent: Pick<Agent, 'projectId'>): Promise<void> {
		const projectId = requireProjectId(agent);
		const project = await Container.get(ProjectService).getProjectWithScope(user, projectId, [
			'project:update',
		]);
		if (project) return;
		const personal = await this.projectRepository.getPersonalProjectForUser(user.id);
		if (personal?.id === agent.projectId) return;
		throw new ForbiddenError('Only admins of the agent project can manage what the agent owns.');
	}

	/**
	 * Move a credential or workflow that the agent's account owns to the
	 * agent's project. The admin can then edit or delete it there with the
	 * normal permissions.
	 */
	async moveOwnedToProject(
		user: User,
		agent: Pick<Agent, 'projectId' | 'identityId'>,
		resourceType: 'credential' | 'workflow',
		resourceId: string,
	): Promise<void> {
		await this.assertCanManageAccount(user, agent);
		const personalProject = await this.projectRepository.getPersonalProjectForUser(
			agent.identityId,
		);
		if (!personalProject) throw new NotFoundError('The agent account has no personal project.');

		if (resourceType === 'credential') {
			const owner = await this.sharedCredentialsRepository.findCredentialOwningProject(resourceId);
			if (owner?.id !== personalProject.id) {
				throw new NotFoundError('The agent does not own this credential.');
			}
			await this.sharedCredentialsRepository.moveOwner(
				resourceId,
				personalProject.id,
				requireProjectId(agent),
			);
		} else {
			const ownerId = await this.sharedWorkflowRepository.getWorkflowOwningProjectId(resourceId);
			if (ownerId !== personalProject.id) {
				throw new NotFoundError('The agent does not own this workflow.');
			}
			await this.sharedWorkflowRepository.syncImportedWorkflowOwner(
				resourceId,
				requireProjectId(agent),
			);
		}
		this.logger.info('Moved an agent-owned resource to the agent project', {
			resourceType,
			resourceId,
			agentAccountId: agent.identityId,
			projectId: agent.projectId,
			userId: user.id,
		});
	}

	/** Move the resource to the agent's project, then delete it with the admin's permissions. */
	async deleteOwned(
		user: User,
		agent: Pick<Agent, 'projectId' | 'identityId'>,
		resourceType: 'credential' | 'workflow',
		resourceId: string,
	): Promise<void> {
		await this.moveOwnedToProject(user, agent, resourceType, resourceId);
		if (resourceType === 'credential') {
			await Container.get(CredentialsService).delete(user, resourceId);
			return;
		}
		const workflows = Container.get(WorkflowService);
		await workflows.archive(user, resourceId, { skipArchived: true });
		await workflows.delete(user, resourceId);
	}

	/** Give the account full ownership of its personal project, or take it away. */
	async setPersonalProjectFullAccess(
		user: User,
		agent: ConnectionSource,
		fullAccess: boolean,
	): Promise<ServiceAccountAccessResponse> {
		await this.assertCanManageAccount(user, agent);
		await Container.get(ServiceAccountService).setPersonalProjectFullAccess(
			agent.identityId,
			fullAccess,
			{},
		);
		this.logger.info('Changed the personal project access of an agent account', {
			agentAccountId: agent.identityId,
			fullAccess,
			userId: user.id,
		});
		return await this.describeAccess(agent);
	}

	// ---------------------------------------------------------------------
	// Run-time checks. Every one starts from the account that the run acts as.
	// ---------------------------------------------------------------------

	/**
	 * The project through which the account reaches resources: the project of
	 * its agent, because the agent is in it. The check starts from the account,
	 * so a caller cannot name another project. Undefined for an instance agent,
	 * which has no project, and while the checks are off.
	 *
	 * Reach alone runs nothing: `clear` must also find a connection.
	 */
	async reachProjectId(accountId: string): Promise<string | undefined> {
		if (!this.enforced) return undefined;
		// Not cached: a cache needs to be cleared when the agent is deleted.
		const agent = (await this.agentRepository.findByIdentityIds([accountId])).get(accountId);
		return agent?.project?.id;
	}

	/**
	 * Step 1 for a list: the credential ids that the account was given. With
	 * `usageKey`, only the ones given for that config entry. This is what the
	 * agent has. The caller must still check that each one is valid.
	 */
	async grantedCredentialIds(
		accountId: string,
		usageKey?: string,
		ctx: OperationContext = {},
	): Promise<Set<string>> {
		const rows = await this.connectionRepository.findForProject(
			await this.accountProjectId(accountId, ctx),
			ctx,
		);
		return new Set(
			rows
				.filter(
					(row) =>
						row.resourceType === 'credential' &&
						(usageKey === undefined || row.usageKey === usageKey),
				)
				.map((row) => row.resourceId),
		);
	}

	/**
	 * The one run-time check. It clears a request of the account, or throws.
	 * The operation that uses the resource requires the clearance it returns,
	 * so a forgotten check cannot run anything: see `assertAgentAccessClearedFor`.
	 *
	 * A connection for another config entry does not count: a tool cannot
	 * borrow the credential of another tool. A resource that an expression
	 * picks needs the wildcard connection of its tool. With the flag off, the
	 * check clears every request, so the gate exists before it is enforced.
	 */
	async clear(
		accountId: string,
		request: AgentAccessRequest,
		ctx: OperationContext = {},
	): Promise<AgentAccessClearance> {
		const { resourceType, usageKey } = request;
		const resourceIds = request.resourceIds === 'any' ? [ANY_RESOURCE_ID] : request.resourceIds;
		const cleared = { accountId, resourceType, resourceIds, usageKey };
		if (!this.enforced || resourceIds.length === 0) return mintAgentAccessClearance(cleared);

		const projectId = await this.accountProjectId(accountId, ctx);
		const connected =
			usageKey === undefined
				? await this.connectionRepository.findConnectedResourceIds(
						projectId,
						resourceType,
						[...resourceIds],
						ctx,
					)
				: await this.connectionRepository.findConnectedIdsForUsage(
						projectId,
						resourceType,
						[...resourceIds],
						usageKey,
						ctx,
					);
		const missing = resourceIds.filter((id) => !connected.has(id));
		if (missing.length === 0) return mintAgentAccessClearance(cleared);

		if (request.resourceIds === 'any') {
			this.logger.warn('Agent connection check denied a dynamic resource', {
				accountId,
				resourceType,
				usageKey,
			});
			throw new UserError(
				`This agent cannot pick a ${resourceType} at run time in "${usageKey}". Select a fixed ${resourceType} in the tool, or allow any ${resourceType} of the project in the tool settings.`,
			);
		}
		this.logger.warn('Agent connection check denied a run', {
			accountId,
			resourceType,
			usageKey,
			resourceIds: missing,
		});
		throw new UserError(
			usageKey === undefined
				? `This agent has no access to ${resourceType} "${missing[0]}". A builder must add it to the agent.`
				: `This agent has no access to ${resourceType} "${missing[0]}" for "${usageKey}". A builder must add it to this tool.`,
		);
	}

	/**
	 * Check every credential of a published config against the connection for
	 * its own config entry: the model, MCP servers, vector stores, integrations
	 * and human review channels. Tools are checked again at each call.
	 */
	async assertRunSourceConnected(
		accountId: string,
		source: {
			agent: Pick<Agent, 'schema' | 'integrations'>;
			skillRefs: unknown;
			skills: Record<string, AgentSkill>;
		},
	): Promise<void> {
		if (!this.enforced) return;
		const config = {
			...source.agent.schema,
			integrations: source.agent.integrations,
			skills: source.skillRefs,
		};
		const byUsage = new Map<string, string[]>();
		for (const usage of extractAgentResourceUsages(config, source.skills)) {
			if (usage.resourceType !== 'credential') continue;
			byUsage.set(usage.usageKey, [...(byUsage.get(usage.usageKey) ?? []), usage.resourceId]);
		}
		for (const [usageKey, resourceIds] of byUsage) {
			await this.clear(accountId, { resourceType: 'credential', resourceIds, usageKey });
		}
	}

	/** The id that a data table connection stores: the id, or the id of the table with this name. */
	async resolveDataTableRef(projectId: string, ref: string): Promise<string | undefined> {
		if (!ref.startsWith(DATA_TABLE_NAME_PREFIX)) return ref;
		const name = ref.slice(DATA_TABLE_NAME_PREFIX.length);
		return (await this.resolveDataTableNames(projectId, [name])).get(name);
	}

	/**
	 * The personal project of the account, which owns its connections. Every
	 * account has one, so a missing project is a bug and the check fails closed.
	 */
	private async accountProjectId(accountId: string, ctx: OperationContext): Promise<string> {
		const cached = this.projectIdByAccount.get(accountId);
		if (cached) return cached;
		const projectId = await this.serviceAccountRepository.findPersonalProjectId(accountId, ctx);
		if (!projectId) {
			throw new UnexpectedError('Agent account has no personal project', {
				extra: { accountId },
			});
		}
		this.projectIdByAccount.set(accountId, projectId);
		return projectId;
	}

	private async computeUsages(
		agent: ConnectionSource,
		ctx: OperationContext,
		publishedSchema?: unknown,
	): Promise<UsageMap> {
		const versionId = publishedSchema === null ? null : agent.activeVersionId;
		const published =
			versionId === null
				? undefined
				: (publishedSchema ??
					(await this.historyRepository.findByVersionAndAgentId(versionId, agent.id, ctx))?.schema);
		const [draftSkills, publishedSkills] = await Promise.all([
			this.readSkills(async () => await this.skillRefs.readDraft(agent, ctx)),
			versionId === null
				? Promise.resolve(NO_SKILLS)
				: this.readSkills(async () => await this.skillRefs.readVersion({ versionId }, ctx)),
		]);

		// The schemas do not hold skill refs: the dependency rows and version pins do.
		const draft = {
			...agent.schema,
			integrations: agent.integrations,
			skills: draftSkills.skillRefs,
		};
		const usages: UsageMap = new Map();
		for (const usage of extractAgentResourceUsages(draft, draftSkills.skills)) {
			usages.set(usageKeyOf(usage), { usage, usedBy: 'draft' });
		}
		if (published && typeof published === 'object') {
			// Channels have no version: a published run reads them from the agent row.
			const publishedConfig = {
				...published,
				integrations: agent.integrations,
				skills: publishedSkills.skillRefs,
			};
			for (const usage of extractAgentResourceUsages(publishedConfig, publishedSkills.skills)) {
				const key = usageKeyOf(usage);
				const existing = usages.get(key);
				usages.set(key, { usage, usedBy: existing ? 'both' : 'published' });
			}
		}
		// An instance agent has no project, so a data table name cannot resolve.
		if (agent.projectId === null) return usages;
		return await this.resolveDataTableUsages(agent.projectId, usages);
	}

	private async readSkills(read: () => Promise<SkillsSnapshot>): Promise<SkillsSnapshot> {
		try {
			return await read();
		} catch (error) {
			// Skill workflows then get no connections, and the run refuses them.
			this.logger.warn('Could not read agent skills for connections', { error });
			return NO_SKILLS;
		}
	}

	/** A data table named by its name gets the id of the table in the agent's project. */
	private async resolveDataTableUsages(projectId: string, usages: UsageMap): Promise<UsageMap> {
		const isByName = (usage: AgentResourceUsage) =>
			usage.resourceType === 'dataTable' && usage.resourceId.startsWith(DATA_TABLE_NAME_PREFIX);
		const names = [...usages.values()]
			.filter(({ usage }) => isByName(usage))
			.map(({ usage }) => usage.resourceId.slice(DATA_TABLE_NAME_PREFIX.length));
		if (names.length === 0) return usages;

		const ids = await this.resolveDataTableNames(projectId, names);
		const resolved: UsageMap = new Map();
		for (const entry of usages.values()) {
			if (!isByName(entry.usage)) {
				resolved.set(usageKeyOf(entry.usage), entry);
				continue;
			}
			const id = ids.get(entry.usage.resourceId.slice(DATA_TABLE_NAME_PREFIX.length));
			// A table that does not exist gets no connection. The tool fails at run time.
			if (!id) continue;
			const usage = { ...entry.usage, resourceId: id };
			resolved.set(usageKeyOf(usage), { ...entry, usage });
		}
		return resolved;
	}

	private async resolveDataTableNames(
		projectId: string,
		names: string[],
	): Promise<Map<string, string>> {
		try {
			const { DataTableRepository } = await import('@n8n/backend-module-data-table');
			const rows = await Container.get(DataTableRepository).findNamesInProject(projectId, names);
			return new Map(rows.map(({ id, name }) => [name, id]));
		} catch (error) {
			this.logger.warn('Could not resolve data table names for connections', { error });
			return new Map();
		}
	}

	private async describeConnections(agent: ConnectionSource): Promise<ServiceAccountAccessEntry[]> {
		const connections = await this.listForAgent(agent);
		const idsOf = (type: AgentConnectionResourceType) => [
			...new Set(connections.filter((c) => c.resourceType === type).map((c) => c.resourceId)),
		];
		const names = new Map<string, string>();
		for (const { id, name } of await this.credentialsRepository.findNamesByIds(
			idsOf('credential'),
		)) {
			names.set(`credential:${id}`, name);
		}
		for (const { id, name } of await this.findWorkflowNames(idsOf('workflow'))) {
			names.set(`workflow:${id}`, name);
		}
		for (const { id, name } of await this.findDataTableNames(idsOf('dataTable'))) {
			names.set(`dataTable:${id}`, name);
		}
		for (const { id, name } of await this.findAgentNames(idsOf('agent'))) {
			names.set(`agent:${id}`, name);
		}
		// A capability has no row to read a name from: its id is `<type>:<capability>`.
		for (const id of idsOf('integration')) {
			names.set(`integration:${id}`, id.slice(id.indexOf(':') + 1));
		}

		const byResource = new Map<string, ServiceAccountAccessEntry>();
		for (const connection of connections) {
			const key = `${connection.resourceType}:${connection.resourceId}`;
			const entry: ServiceAccountAccessEntry = byResource.get(key) ?? {
				resourceType: connection.resourceType,
				resourceId: connection.resourceId,
				name: names.get(key) ?? null,
				access: connection.access,
				source: 'connection',
				usages: [],
			};
			entry.usages.push({
				usageKey: connection.usageKey,
				usedBy: connection.usedBy,
				createdById: connection.createdById,
				createdAt: connection.createdAt.toISOString(),
			});
			byResource.set(key, entry);
		}
		return [...byResource.values()];
	}

	/**
	 * Knowledge collections keep their own rule: a link row, and the agent's
	 * project owns the collection. The overview shows them next to the connections.
	 */
	private async describeKnowledgeLinks(
		agent: ConnectionSource,
	): Promise<ServiceAccountAccessEntry[]> {
		try {
			if (agent.projectId === null) return [];
			const { KnowledgeCollectionRepository } = await import(
				'../knowledge/repositories/knowledge-collection.repository.js'
			);
			const collections = await Container.get(KnowledgeCollectionRepository).findSearchableByAgent(
				agent.id,
				agent.projectId,
				{},
			);
			return collections.map((collection) => ({
				resourceType: 'knowledgeCollection',
				resourceId: collection.id,
				name: collection.name,
				access: 'use',
				source: 'link',
				usages: [
					{
						usageKey: 'knowledge',
						usedBy: 'both',
						createdById: null,
						createdAt: collection.createdAt.toISOString(),
					},
				],
			}));
		} catch (error) {
			this.logger.debug('Could not read agent knowledge links', { error });
			return [];
		}
	}

	private async findWorkflowNames(ids: string[]): Promise<Array<{ id: string; name: string }>> {
		if (ids.length === 0) return [];
		return await this.workflowRepository.findByIds(ids, { fields: ['id', 'name'] });
	}

	private async findDataTableNames(ids: string[]): Promise<Array<{ id: string; name: string }>> {
		if (ids.length === 0) return [];
		try {
			const { DataTableRepository } = await import('@n8n/backend-module-data-table');
			const tables = await Container.get(DataTableRepository).findWithColumnsByIds(ids);
			return tables.map(({ id, name }) => ({ id, name }));
		} catch {
			return [];
		}
	}

	private async findAgentNames(ids: string[]): Promise<Array<{ id: string; name: string }>> {
		const names: Array<{ id: string; name: string }> = [];
		for (const id of ids) {
			const agent = await this.agentRepository.findById(id);
			if (agent) names.push({ id, name: agent.name });
		}
		return names;
	}

	private async assertActorCanUse(
		added: AgentResourceUsage[],
		user: User,
		projectId: string,
	): Promise<void> {
		const idsOf = (type: AgentConnectionResourceType) => [
			...new Set(
				added
					.filter((u) => u.resourceType === type && u.resourceId !== ANY_RESOURCE_ID)
					.map((u) => u.resourceId),
			),
		];
		const anyOf = (type: AgentConnectionResourceType) =>
			added.some((u) => u.resourceType === type && u.resourceId === ANY_RESOURCE_ID);

		// A wildcard reaches every resource of the type in the project, so the
		// builder needs the scope on the project, not on one resource.
		if (
			anyOf('workflow') &&
			!(await userHasScopes(user, ['workflow:execute'], false, { projectId }))
		) {
			throw new UserError(
				'You cannot let this agent run any workflow: you cannot run every workflow of the project.',
			);
		}
		if (
			anyOf('dataTable') &&
			!(await userHasScopes(user, ['dataTable:read'], false, { projectId }))
		) {
			throw new UserError(
				'You cannot let this agent use any data table: you cannot read every data table of the project.',
			);
		}

		const credentialsFinder = Container.get(CredentialsFinderService);
		for (const id of idsOf('credential')) {
			if (!(await findUsableMcpCredential(credentialsFinder, id, user))) {
				throw new UserError(`You cannot give this agent credential "${id}": you cannot use it.`);
			}
		}

		const workflowIds = idsOf('workflow');
		if (workflowIds.length > 0) {
			const runnable = await Container.get(WorkflowFinderService).findWorkflowIdsWithScopeForUser(
				workflowIds,
				user,
				['workflow:execute'],
			);
			const missing = workflowIds.find((id) => !runnable.has(id));
			if (missing) {
				throw new UserError(`You cannot give this agent workflow "${missing}": you cannot run it.`);
			}
		}

		for (const id of idsOf('dataTable')) {
			if (!(await userHasScopes(user, ['dataTable:read'], false, { dataTableId: id }))) {
				throw new UserError(`You cannot give this agent data table "${id}": you cannot read it.`);
			}
		}

		for (const id of idsOf('agent')) {
			if (!(await userHasScopes(user, ['agent:execute'], false, { agentId: id }))) {
				throw new UserError(`You cannot give this agent the sub-agent "${id}": you cannot run it.`);
			}
		}
	}
}

function requireProjectId(agent: Pick<Agent, 'projectId'>): string {
	if (agent.projectId === null) throw new UserError('An instance agent has no project.');
	return agent.projectId;
}

function shareEntry(
	resourceType: 'credential' | 'workflow',
	resourceId: string,
	name: string,
): ServiceAccountAccessEntry {
	return { resourceType, resourceId, name, access: 'use', source: 'share', usages: [] };
}

function usageKeyOf(usage: Pick<AgentResourceUsage, 'resourceType' | 'resourceId' | 'usageKey'>) {
	return `${usage.resourceType}\u0000${usage.resourceId}\u0000${usage.usageKey}`;
}
