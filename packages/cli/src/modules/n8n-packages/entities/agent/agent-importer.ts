import type { AgentIntegrationConfig, ImportedAgentChannel } from '@n8n/api-types';
import { ProjectScopeService, UrlService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { BadRequestError, ForbiddenError, UnexpectedError, UserError } from '@n8n/errors';
import type { Scope } from '@n8n/permissions';

import { AgentConfigService } from '@/modules/agents/agent-config.service';
import { AgentConfigPreparationService } from '@/modules/agents/agent-config-preparation.service';
import { AgentPolicyService } from '@/modules/agents/agent-policy.service';
import { AgentSkillRefsService } from '@/modules/agents/agent-skill-refs.service';
import { AgentPublishService } from '@/modules/agents/agent-publish.service';
import { AgentsService } from '@/modules/agents/agents.service';
import { AgentsSettingsService } from '@/modules/agents/agents-settings.service';
import type { CompleteAgentDefinition } from '@/modules/agents/utils/agent-definition';
import type { ProjectAgent } from '@/modules/agents/entities/agent.entity';
import { composeJsonConfig } from '@/modules/agents/json-config/agent-config-composition';
import {
	resolveImportedChannels,
	type ImportedChannel,
} from '@/modules/agents/integrations/resolve-imported-channels';
import type { AgentImportIdentity } from '@/modules/agents/repositories/agent.repository';

import { agentBodyIssues } from './agent-body-issues';
import { AgentImportMatchService } from './agent-import-match.service';
import {
	requiredAgentScopes,
	type AgentImportMatchContext,
	type ResolvedAgentSkillRefs,
	type AgentImportPlan,
	type AgentImportIssue,
	type AgentPlanItem,
	type PreparedAgent,
	type PersistedAgentOutcome,
} from './agent-import.types';
import { LayoutConflictPolicy, type ImportEntityProperties } from '../../n8n-packages.types';
import type { PackageSkill, SerializedSkill } from '../../spec/serialized/skill.schema';
import { SKILL_SNAPSHOT_FORMAT_VERSION } from '../../spec/constants';
import { decideImportConflictAction } from '../import-conflict-policy';
import { SkillImporter } from '../skill/skill-importer';
import { decideWorkflowArchiveTransition } from '../workflow/workflow-archive-transition';
import { derivePublishedState } from '../workflow/workflow-published-state';
import { decidePublishingAction } from '../workflow/workflow-publishing-policy';

type AgentImportOptions = ImportEntityProperties & {
	packageFormatVersion?: string;
	checkRootPlacement: boolean;
	layoutConflictPolicy?: LayoutConflictPolicy;
};

@Service()
export class AgentImporter {
	constructor(
		private readonly matcher: AgentImportMatchService,
		private readonly agentsService: AgentsService,
		private readonly configService: AgentConfigService,
		private readonly configPreparation: AgentConfigPreparationService,
		private readonly policyService: AgentPolicyService,
		private readonly publishService: AgentPublishService,
		private readonly projectScopeService: ProjectScopeService,
		private readonly settingsService: AgentsSettingsService,
		private readonly skillImporter: SkillImporter,
		private readonly urlService: UrlService,
		private readonly skillRefs: AgentSkillRefsService,
	) {}

	async plan(
		context: AgentImportMatchContext,
		agents: PreparedAgent[],
		skills: PackageSkill[],
		options: AgentImportOptions,
	): Promise<AgentImportPlan> {
		const plan: AgentImportPlan = {
			items: [],
			issues: [],
			packageFormatVersion: options.packageFormatVersion,
		};
		if (agents.length === 0) return plan;
		const { matches, idConflicts } = await this.matcher.findImportMatches(
			context,
			agents.map((a) => a.sourceAgentId),
		);
		for (const conflict of idConflicts) {
			plan.issues.push({
				type: 'agent-conflict',
				kind: 'id',
				sourceAgentId: conflict.sourceAgentId,
				projectId: context.projectId,
				targetIds: [conflict.sourceAgentId],
			});
		}
		const conflictedIds = new Set(idConflicts.map(({ sourceAgentId }) => sourceAgentId));
		for (const agent of agents) {
			if (conflictedIds.has(agent.sourceAgentId)) continue;
			const result = await this.planDefinition(
				agent,
				matches.get(agent.sourceAgentId),
				context,
				options,
			);
			if ('action' in result) plan.items.push(result);
			else plan.issues.push(result);
		}
		await this.assertScopes(context, requiredAgentScopes(plan));
		const active = plan.items.filter(({ action }) => action !== 'skip');
		if (active.length > 0) await this.settingsService.assertEnabled();
		for (const item of active) plan.issues.push(...agentBodyIssues(item));
		if (options.packageFormatVersion === SKILL_SNAPSHOT_FORMAT_VERSION) return plan;
		const skillPlan = await this.skillImporter.plan(
			context,
			plan.items,
			// Stryker disable next-line MethodExpression,StringLiteral: This filter narrows the validated legacy Skill type.
			skills.filter((skill): skill is SerializedSkill => !('snapshots' in skill)),
			options.conflictPolicy,
		);
		plan.skills = skillPlan.plan;
		plan.issues.push(...skillPlan.issues);
		for (const item of plan.items) useSkillCopies(item, skillPlan.copyIds);
		return plan;
	}

	async validate(plan: AgentImportPlan, projectId: string): Promise<AgentImportPlan> {
		const items = [...plan.items];
		const issues = [...plan.issues];
		for (const [index, item] of items.entries()) {
			if (item.action === 'skip') continue;
			let validated: AgentPlanItem;
			try {
				// Validate the source channels before they become destination channels.
				validated = withImportedChannels(
					await this.validateDefinition(item),
					item.existing?.integrations ?? [],
				);
			} catch (error) {
				if (!(error instanceof UserError) && !(error instanceof BadRequestError)) throw error;
				issues.push({
					type: 'agent-invalid',
					sourceAgentId: item.sourceAgentId,
					path: 'config',
					message: error.message,
				});
				continue;
			}
			items[index] = validated;
			const content = validated.config ?? { name: item.name };
			const { violations } = await this.policyService.evaluateSave(
				projectId,
				item.existing?.id ?? null,
				content,
				item.existing?.schema ?? null,
			);
			if (violations.length > 0) {
				issues.push({
					type: 'agent-policy-violation',
					sourceAgentId: item.sourceAgentId,
					name: item.name,
					violations,
				});
			}
		}
		return { ...plan, items, issues };
	}

	async apply(
		context: AgentImportMatchContext,
		plan: AgentImportPlan,
		agentSkillRefs?: ResolvedAgentSkillRefs,
	): Promise<PersistedAgentOutcome[]> {
		const outcomes: PersistedAgentOutcome[] = [];
		const snapshots = plan.packageFormatVersion === SKILL_SNAPSHOT_FORMAT_VERSION;
		if (
			snapshots &&
			plan.items.some((item) => item.action !== 'skip' && !agentSkillRefs?.has(item.sourceAgentId))
		) {
			throw new UnexpectedError('Resolved Skill references are required before importing Agents.');
		}
		// The project has been created. Pending-project planning grants no apply-time exception.
		await this.assertCanApply(context, plan);
		if (plan.skills) await this.skillImporter.applyShared(context.user, plan.skills);
		for (const item of plan.items) {
			if (item.action === 'skip') {
				outcomes.push({
					status: 'skipped',
					agent: item.existing,
					sourceAgentId: item.sourceAgentId,
				});
				continue;
			}
			const definition = completeDefinition(item);
			if (snapshots && definition.config) {
				definition.config = {
					...definition.config,
					skills: agentSkillRefs?.get(item.sourceAgentId),
				};
			}
			const options = {
				metadata: {
					availableInMCP: item.availableInMCP,
				},
				plannedDestinations: plan.plannedDestinations,
				writeSkills: plan.skills
					? this.skillImporter.writerFor(plan.skills, item.sourceAgentId)
					: undefined,
			};
			let agent: ProjectAgent;
			if (item.action === 'create') {
				agent = await this.agentsService.create(context.projectId, item.name, {
					...options,
					id: item.sourceAgentId,
					definition,
					user: context.user,
					actor: { kind: 'user', user: context.user },
					ctx: context.ctx,
				});
			} else {
				agent = await this.configService.replaceDefinition(
					item.sourceAgentId,
					context.projectId,
					definition,
					context.user,
					{
						...options,
						// Shared skill writes do not change the revision of the Agents that follow them.
						expectedRevision: item.existing.revision,
						allowArchivedUpdate: item.existing.isArchived,
					},
				);
			}
			const parentFolderId = item.action === 'create' ? item.parentFolderId : item.moveToFolderId;

			if (parentFolderId !== undefined) {
				await this.agentsService.move(agent.id, context.projectId, parentFolderId);
				agent.parentFolderId = parentFolderId;
			}

			agent = await this.applyArchiveTransition(context, item, agent);
			const channels = item.channels.map((channel) => this.withSetupUrl(channel, agent));
			outcomes.push({
				status: item.action === 'create' ? 'created' : 'updated',
				agent,
				sourceAgentId: item.sourceAgentId,
				publishingAction: item.publishingAction,
				...(snapshots ? { skillRefs: await this.skillRefs.refsForDraft(agent, {}) } : {}),
				channels,
				...(channels.some(({ status }) => status === 'setup-required')
					? { blockedFromPublish: 'channel-setup-required' as const }
					: {}),
			});
		}
		for (const outcome of outcomes) {
			if (outcome.status === 'skipped') continue;
			await this.agentsService.recordSavedSetupComplete(outcome.agent, context.user);
		}
		return outcomes;
	}

	private async planDefinition(
		agent: PreparedAgent,
		match: AgentImportIdentity | undefined,
		context: AgentImportMatchContext,
		options: AgentImportOptions,
	): Promise<AgentPlanItem | AgentImportIssue> {
		const { action, blocked } = decideImportConflictAction(
			options.conflictPolicy,
			match !== undefined,
		);
		if (blocked) {
			return {
				type: 'agent-conflict',
				kind: 'existing',
				sourceAgentId: agent.sourceAgentId,
				projectId: context.projectId,
				targetIds: [agent.sourceAgentId],
			};
		}
		const existing = match
			? await this.agentsService.findById(agent.sourceAgentId, context.projectId)
			: null;
		const statuses = { create: 'created', update: 'updated', skip: 'skipped' } as const;
		// The archive step unpublishes an archived Agent, so the publication sweep leaves it alone.
		const publishingAction = agent.isArchived
			? 'noop'
			: decidePublishingAction(options.publishingPolicy, {
					status: statuses[action],
					currentlyPublished: Boolean(existing?.activeVersionId),
					sourcePublished: derivePublishedState(agent.metadata),
				});
		const archiveTransition =
			action === 'skip'
				? null
				: decideWorkflowArchiveTransition(agent.isArchived, existing?.isArchived ?? false);
		const channels: ImportedChannel[] = [];
		const item = { ...structuredClone(agent), publishingAction, archiveTransition, channels };
		if (action === 'create') return { ...item, action, existing: null };
		if (!existing) {
			return {
				type: 'agent-invalid',
				sourceAgentId: agent.sourceAgentId,
				path: 'id',
				message: 'The destination Agent no longer exists.',
			};
		}

		if (
			action === 'update' &&
			agent.parentFolderId !== undefined &&
			(agent.parentFolderId !== null || options.checkRootPlacement) &&
			existing.parentFolderId !== agent.parentFolderId
		) {
			if (options.layoutConflictPolicy !== LayoutConflictPolicy.FollowPackage) {
				return {
					type: 'agent-invalid',
					sourceAgentId: agent.sourceAgentId,
					path: 'parentFolderId',
					message: 'The package places this Agent in a different folder from its current location.',
				};
			}

			return { ...item, action, existing, moveToFolderId: agent.parentFolderId };
		}

		return { ...item, action, existing };
	}

	private async applyArchiveTransition(
		context: AgentImportMatchContext,
		item: AgentPlanItem,
		agent: ProjectAgent,
	): Promise<ProjectAgent> {
		if (item.archiveTransition === 'archive') {
			return await this.publishService.archiveAgent(
				agent.id,
				context.projectId,
				context.user,
				undefined,
				undefined,
				context.ctx,
			);
		}
		if (item.archiveTransition === 'unarchive') {
			return await this.publishService.unarchiveAgent(
				agent.id,
				context.projectId,
				context.user,
				undefined,
				context.ctx,
			);
		}
		return agent;
	}

	private withSetupUrl(channel: ImportedChannel, agent: ProjectAgent): ImportedAgentChannel {
		if (channel.status === 'reused') return channel;
		// Concatenate, so the link keeps the base path of an instance under a sub-path.
		const setupUrl = `${this.urlService.getInstanceBaseUrl()}/projects/${agent.projectId}/agents/${agent.id}`;
		return { ...channel, setupUrl };
	}

	private async validateDefinition(item: AgentPlanItem): Promise<AgentPlanItem> {
		for (const [id, tool] of Object.entries(item.tools)) {
			if (id !== tool.descriptor.name)
				throw new UserError(`Custom tool "${id}" must use its descriptor name as its ID.`);
		}
		const previousConfig = item.existing
			? composeJsonConfig(item.existing, await this.skillRefs.refsForDraft(item.existing, {}))
			: null;
		const definition = await this.configPreparation.validateDefinition(
			item.sourceAgentId,
			completeDefinition(item),
			previousConfig,
		);
		return { ...item, config: definition.config };
	}

	async assertCanApply(context: AgentImportMatchContext, plan: AgentImportPlan): Promise<void> {
		await this.assertScopes(
			{ ...context, projectPendingCreation: false },
			requiredAgentScopes(plan),
		);
	}

	private async assertScopes(context: AgentImportMatchContext, scopes: Scope[]): Promise<void> {
		if (context.projectPendingCreation) return;
		const projectIds = await this.projectScopeService.getProjectIds(context.user, scopes);
		if (projectIds !== null && !projectIds.includes(context.projectId)) {
			throw new ForbiddenError(
				'You do not have permission to perform the planned Agent import actions in the destination project.',
			);
		}
	}
}

/** A package credential never connects a channel. */
function withImportedChannels<T extends PreparedAgent & { channels: ImportedChannel[] }>(
	item: T,
	destination: AgentIntegrationConfig[],
): T {
	const source = item.config?.integrations;
	if (!item.config || !source) return item;
	const { integrations, channels } = resolveImportedChannels(destination, source);
	return { ...item, config: { ...item.config, integrations }, channels };
}

/** Points the skill refs of the Agent to the copies that the import uses. */
function useSkillCopies(item: AgentPlanItem, copyIds: Map<string, string>): void {
	if (!item.config?.skills) return;
	item.config.skills = item.config.skills.map((ref) => ({
		...ref,
		id: copyIds.get(ref.id) ?? ref.id,
	}));
}

function completeDefinition(item: PreparedAgent): CompleteAgentDefinition {
	return {
		name: item.name,
		config: item.config,
		tools: item.tools,
		tasks: new Map(Object.entries(item.tasks)),
	};
}
