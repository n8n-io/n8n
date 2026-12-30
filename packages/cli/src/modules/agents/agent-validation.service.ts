import type { CredentialProvider } from '@n8n/agents';
import { getProviderPrefix } from '@n8n/ai-utilities/agent-config';
import { getRequiredNodeCredentialSlots } from '@n8n/ai-utilities/node-catalog';
import {
	AgentModelSchema,
	AGENT_DECISION_TRIGGER_NODE_TYPE,
	AI_GATEWAY_MANAGED_TAG,
	agentTaskSchema,
	findReservedToolCatalogNameCollisions,
	findToolGuardrailRefIssues,
	findVectorStoreToolNameCollisions,
	getAgentModelProviderCredentialTypes,
	getGuardrailCheckWorkflowIncompatibilityReason,
	getVectorStoreToolName,
	getWorkflowToolIncompatibilityReason,
	isDraftAgentConfig,
	integrationNeedsCredential,
	isDraftIntegration,
	nodeTypeAvailabilityScopeSchema,
	TOOL_GUARDRAIL_RESPONSES,
	type AgentConfigValidationIssue,
	type AgentConfigValidationIssueCode,
	type AgentConfigValidationResponse,
	type AgentConfigValidationRestriction,
	type AgentConfigValidationWarning,
	type AgentHitlConfiguration,
	type AgentIntegrationConfig,
	type AgentTaskConfig,
	type AgentJsonConfig,
	type AgentJsonNodeToolConfig,
	type AgentJsonWorkflowToolConfig,
	type AgentSkill,
	type AgentToolGuardrailConfig,
	type AgentModelGuardrailConfig,
} from '@n8n/api-types';
import { WorkflowRepository, type User, type WorkflowEntity } from '@n8n/db';
import type { PolicyViolation } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { AgentsConfig, isHumanReviewEnabled } from '@n8n/config';
import {
	isMcpOAuth2Authentication,
	NodeHelpers,
	type INodeParameters,
	type INodeTypeDescription,
} from 'n8n-workflow';

import { getMissingSkillIds } from '@/modules/agents/utils/agent-missing-skill-ids';
import { deniedNodeTypes } from '@/modules/type-availability-policies/type-violation';
import { NodeTypesProxy } from '@n8n/backend-services';
import {
	toPolicedMcpNodes,
	toPolicedNodes,
	withInlineAgentToolNodes,
} from '@/policy/policed-agent-nodes';
import { checkAiGatewayEligibility } from '@/services/ai-gateway-eligibility';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';

import { AgentDefinitionService } from './agent-definition.service';
import { AgentPolicyService } from './agent-policy.service';
import {
	findReservedToolNameCollisions,
	findReservedVectorStoreToolNameCollisions,
} from './tools/reserved-tool-names';
import { AgentSkillRefsService } from './agent-skill-refs.service';
import {
	getAgentDefinitionContent,
	type AgentDefinition,
	type PendingSkillRefs,
} from './utils/agent-definition';
import type { AgentHistory } from './entities/agent-history.entity';
import type { Agent } from './entities/agent.entity';
import type { AgentSkillRefs } from './json-config/agent-document';
import { CHAT_MODEL_NODE_PROVIDER, findChatModelNodeType } from './json-config/chat-model-node';
import { ChatIntegrationRegistry } from './integrations/agent-chat-integration';
import { isValidCronExpression } from './integrations/cron-validation';
import { AgentRepository } from './repositories/agent.repository';
import {
	findReadableUnarchivedWorkflowIds,
	findWorkflowToolWorkflows,
} from './tools/workflow-tool-workflow-resolver';
import {
	extractAgentWorkflowRefs,
	extractErrorHandlingWorkflowId,
	extractGuardrailCheckWorkflowIds,
} from './utils/extract-agent-workflow-refs';
import { findHttpRequestToolUrlFromAiViolations } from './utils/node-tool-validation';
import {
	directWorkflowIds,
	findSkillWorkflowTools,
	type SkillWorkflowTool,
} from './utils/skill-workflow-tools';
import { findNameClashGroups, WorkflowsInSkillsFlagGate } from '@/modules/skills';

type AgentValidationScope = 'runtime' | 'publish';

type FindCredential = (
	credentialId: string,
) => Promise<Awaited<ReturnType<CredentialProvider['list']>>[number] | undefined>;

type CustomToolEntries = Agent['tools'];
type TaskBody = AgentTaskConfig;

interface ConfigurationValidationContext {
	agentId: string;
	projectId: string;
	config: AgentJsonConfig;
	skills: Record<string, AgentSkill>;
	customTools: CustomToolEntries;
	integrations: AgentIntegrationConfig[];
	tasks: ReadonlyMap<string, TaskBody>;
	credentialProvider: CredentialProvider;
	user?: User;
}

function issue(
	code: AgentConfigValidationIssueCode,
	path: string,
	capability: AgentConfigValidationIssue['capability'],
	reason?: string,
	restriction?: AgentConfigValidationRestriction,
): AgentConfigValidationIssue {
	return {
		code,
		path,
		capability,
		...(reason === undefined ? {} : { reason }),
		...(restriction === undefined ? {} : { restriction }),
	};
}

const RESTRICTED_BY_INLINE_TOOL = 'restricted_by_inline_tool';

/**
 * A locked entry shows one reason, not a lock plus the credential issues of a tool the agent
 * cannot use at all. A tool locked only by its inline agent keeps them: it stays usable once
 * the embedded tool is removed.
 */
function withoutIssuesOfLockedEntries(
	issues: AgentConfigValidationIssue[],
): AgentConfigValidationIssue[] {
	const entryKey = ({ capability }: AgentConfigValidationIssue) =>
		`${capability.kind}:${capability.index}`;
	const locked = new Set(
		issues
			.filter((i) => i.code === 'restricted_node_type' && i.reason !== RESTRICTED_BY_INLINE_TOOL)
			.map(entryKey),
	);
	if (locked.size === 0) return issues;

	return issues.filter((i) => i.code === 'restricted_node_type' || !locked.has(entryKey(i)));
}

/** A scope the API does not know is dropped rather than passed on as an open string. */
function toRestriction(
	nodeType: string,
	violation: PolicyViolation,
): AgentConfigValidationRestriction {
	const scope = nodeTypeAvailabilityScopeSchema.safeParse(violation.scope);
	return scope.success ? { nodeType, scope: scope.data } : { nodeType };
}

function agentIssue(
	code: AgentConfigValidationIssueCode,
	path: string,
): AgentConfigValidationIssue {
	return issue(code, path, { kind: 'agent' });
}

@Service()
export class AgentValidationService {
	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly definitionService: AgentDefinitionService,
		private readonly nodeTypes: NodeTypesProxy,
		private readonly workflowRepository: WorkflowRepository,
		private readonly chatIntegrationRegistry: ChatIntegrationRegistry,
		private readonly aiGatewayService: AiGatewayService,
		private readonly agentSkillRefs: AgentSkillRefsService,
		private readonly agentPolicyService: AgentPolicyService,
		private readonly workflowsInSkillsFlagGate: WorkflowsInSkillsFlagGate,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly errorWorkflowValidationService: ErrorWorkflowValidationService,
	) {}

	/**
	 * Whether n8n Connect (AI Gateway) can serve the model's provider, using only
	 * the cached gateway config — this static validator must not perform a network
	 * fetch. Returns `undefined` when support can't be determined (no cached
	 * config), so the caller can tell "gateway says no" from "could not ask".
	 */
	private isAiGatewayModelSupported(model: string): boolean | undefined {
		const provider = getProviderPrefix(model);
		if (!provider) return false;
		const credentialType = this.aiGatewayService.getCredentialTypeForProviderCached(provider);
		if (credentialType === undefined) return undefined;
		return credentialType !== null;
	}

	/**
	 * Backward-compatible wrapper over {@link validateAgentConfiguration}.
	 * Returns the flat list of issue paths — used by the chat SSE
	 * `agent_misconfigured` error and other call sites that predate
	 * structured issues.
	 */
	async validateAgentIsRunnable(
		agentId: string,
		projectId: string,
		credentialProvider: CredentialProvider,
	): Promise<{ missing: string[] }> {
		const { issues } = await this.validateAgentConfiguration(
			agentId,
			projectId,
			credentialProvider,
			'runtime',
		);
		return { missing: issues.map((i) => i.path) };
	}

	/**
	 * Canonical, static validation of an agent's current draft configuration.
	 * Every configured/enabled capability must be internally usable (valid
	 * shape, accessible credentials, resolvable references) for the agent to
	 * be considered valid — absent or disabled optional capabilities are
	 * ignored. Never performs network/live checks (no MCP handshake, no
	 * workflow execution, no credential test calls).
	 */
	async validateAgentConfiguration(
		agentId: string,
		projectId: string,
		credentialProvider: CredentialProvider,
		scope: AgentValidationScope = 'publish',
	): Promise<AgentConfigValidationResponse> {
		const agentEntity = await this.agentRepository.findByIdAndProjectId(agentId, projectId);
		if (!agentEntity) {
			return { status: 'invalid', issues: [agentIssue('missing_required', 'agent')] };
		}

		return await this.validateLoadedAgentConfiguration(
			agentEntity,
			projectId,
			credentialProvider,
			scope,
		);
	}

	/** `pending`: skill refs that the caller is about to save, in place of the stored refs. */
	async validateLoadedAgentConfiguration(
		agent: Agent,
		projectId: string,
		credentialProvider: CredentialProvider,
		scope: AgentValidationScope = 'publish',
		pending?: PendingSkillRefs,
		user?: User,
	): Promise<AgentConfigValidationResponse> {
		if (scope === 'runtime') {
			return await this.validateAgentEntityConfiguration(
				agent,
				pending ? pending.skillRefs : await this.agentSkillRefs.refsForDraft(agent, {}),
				projectId,
				new Map(),
				credentialProvider,
				scope,
			);
		}
		const definition = await this.definitionService.readDraft(agent, {}, pending);
		return await this.validateDefinition(
			agent.id,
			projectId,
			definition,
			agent.integrations ?? [],
			credentialProvider,
			scope,
			user,
		);
	}

	/**
	 * Same as {@link validateAgentConfiguration}, but validates the given
	 * already-loaded `Agent` entity and task map directly, without refetching
	 * either from the database. Callers that already hold the exact entity
	 * they are about to persist (e.g. a publish flow) must use this instead,
	 * so the data that gets validated is guaranteed to be the data that gets
	 * saved — a DB refetch here would otherwise open a window for a
	 * concurrent write to invalidate that guarantee.
	 */
	async validateAgentEntityConfiguration(
		agent: Agent,
		skillRefs: AgentSkillRefs,
		projectId: string,
		tasks: ReadonlyMap<string, TaskBody>,
		credentialProvider: CredentialProvider,
		scope: AgentValidationScope = 'publish',
	): Promise<AgentConfigValidationResponse> {
		const skills = await this.agentSkillRefs.skillsForRefs(skillRefs, {});
		return await this.validateDefinition(
			agent.id,
			projectId,
			{ ...getAgentDefinitionContent(agent, skillRefs, skills), tasks },
			agent.integrations ?? [],
			credentialProvider,
			scope,
		);
	}

	/**
	 * Same as {@link validateAgentConfiguration}, but against a specific
	 * published history snapshot instead of the live draft. Used before
	 * re-publishing a previously published version. Credential-backed
	 * integrations use the current draft; n8n Chat needs no credential check.
	 */
	async validateAgentHistoryConfiguration(
		agentId: string,
		projectId: string,
		history: AgentHistory,
		currentIntegrations: AgentIntegrationConfig[],
		credentialProvider: CredentialProvider,
		user?: User,
	): Promise<AgentConfigValidationResponse> {
		const definition = await this.definitionService.readVersion(history);
		return await this.validateDefinition(
			agentId,
			projectId,
			definition,
			currentIntegrations,
			credentialProvider,
			'publish',
			user,
		);
	}

	private async validateDefinition(
		agentId: string,
		projectId: string,
		definition: AgentDefinition,
		integrations: AgentIntegrationConfig[],
		credentialProvider: CredentialProvider,
		scope: AgentValidationScope,
		user?: User,
	): Promise<AgentConfigValidationResponse> {
		return await this.runValidation(
			{
				agentId,
				projectId,
				config: definition.schema,
				skills: definition.skills,
				customTools: definition.tools,
				tasks: definition.tasks,
				integrations,
				credentialProvider,
				user,
			},
			scope,
		);
	}

	private async runValidation(
		ctx: Omit<ConfigurationValidationContext, 'config'> & { config: AgentJsonConfig | null },
		scope: AgentValidationScope = 'publish',
	): Promise<AgentConfigValidationResponse> {
		if (!ctx.config) {
			return { status: 'invalid', issues: this.missingConfigIssues() };
		}

		const issues = await this.collectIssues({ ...ctx, config: ctx.config }, scope);
		const warnings = this.collectSkillNameWarnings(ctx.config, ctx.skills);
		return {
			status: issues.length === 0 ? 'valid' : 'invalid',
			issues,
			...(warnings.length > 0 ? { warnings } : {}),
		};
	}

	/** Skill names that are hard to tell apart confuse the model, but do not block a run. */
	private collectSkillNameWarnings(
		config: AgentJsonConfig,
		skills: Record<string, AgentSkill>,
	): AgentConfigValidationWarning[] {
		const names = (config.skills ?? []).flatMap((ref) =>
			Object.hasOwn(skills, ref.id) ? [skills[ref.id].name] : [],
		);
		return findNameClashGroups(names).map((group) => ({
			code: 'similar_skill_names',
			capability: { kind: 'skill' },
			names: group,
		}));
	}

	private missingConfigIssues(): AgentConfigValidationIssue[] {
		return [
			agentIssue('missing_required', 'instructions'),
			agentIssue('missing_required', 'model'),
			agentIssue('missing_credential', 'credential'),
		];
	}

	private async collectIssues(
		ctx: ConfigurationValidationContext,
		scope: AgentValidationScope,
	): Promise<AgentConfigValidationIssue[]> {
		const { config } = ctx;
		const issues: AgentConfigValidationIssue[] = [];

		let credentialList: Awaited<ReturnType<CredentialProvider['list']>> | undefined;
		const findCredential: FindCredential = async (credentialId) => {
			credentialList ??= await ctx.credentialProvider.list();
			return credentialList.find((credential) => credential.id === credentialId);
		};

		const skillWorkflowTools = await this.findSkillWorkflowTools(ctx, scope);
		const { agentsById, workflowsByReference, guardrailWorkflowsById } =
			await this.prefetchReferenceLookups(ctx, skillWorkflowTools);

		this.collectCoreIssues(config, issues);
		this.collectReservedToolNameIssues(config, issues, scope);
		this.collectVectorStoreIssues(config, issues);
		// Tool guardrails ride the approvals module: with it off, stale guardrails
		// stay inert at run time and must not block publish or run with issues.
		const toolGuardrailsEnabled = await isHumanReviewEnabled(Container.get(AgentsConfig));
		// Runs in both scopes: a dangling guardrail ref blocks publish and run,
		// but never the draft save (which does not reach this service).
		if (toolGuardrailsEnabled) this.collectToolGuardrailRefIssues(config, issues);
		await this.collectMainCredentialIssues(
			config,
			findCredential,
			ctx.credentialProvider,
			scope,
			issues,
		);
		await this.collectVertexModelIssues(config, findCredential, issues);
		this.collectSubAgentRefIssues(ctx, agentsById, issues);
		this.collectSkillIssues(config, ctx.skills, issues);
		// Runs in both scopes: the runtime scope is what blocks the draft preview.
		await this.collectRestrictedTypeIssues(ctx, issues);
		if (scope === 'publish') {
			for (const violation of findHttpRequestToolUrlFromAiViolations(config.tools)) {
				if (config.tools?.[violation.toolIndex].enabled === false) continue;
				issues.push(
					issue('invalid_value', violation.path, {
						kind: 'tool',
						id: violation.toolName,
						index: violation.toolIndex,
						toolType: 'node',
					}),
				);
			}
			this.collectTaskIssues(config, ctx.tasks, issues);
			await this.collectChannelIssues(ctx.integrations, findCredential, issues);
		}
		await this.collectToolIssues(ctx, findCredential, workflowsByReference, issues, scope);
		await this.collectSkillWorkflowIssues(ctx, skillWorkflowTools, workflowsByReference, issues);
		if (toolGuardrailsEnabled) {
			this.collectGuardrailWorkflowIssues(config, guardrailWorkflowsById, issues, scope);
			await this.collectGuardrailReviewIssues(ctx, issues, scope);
			await this.collectBudgetAlertReviewIssues(ctx, issues, scope);
		}
		await this.collectMcpServerIssues(config, findCredential, issues);
		await this.collectHumanReviewIssues(ctx, findCredential, issues, scope);
		await this.collectErrorHandlingIssues(ctx, issues);

		return this.dedupe(withoutIssuesOfLockedEntries(issues));
	}

	/**
	 * Publish and runtime both require a usable error workflow when the toggle
	 * is on. Draft save does not reach this service.
	 */
	private async collectErrorHandlingIssues(
		ctx: ConfigurationValidationContext,
		issues: AgentConfigValidationIssue[],
	): Promise<void> {
		const handling = ctx.config.config?.errorHandling;
		if (handling?.enabled !== true) return;

		const path = 'config.errorHandling.workflowId';
		const capability: AgentConfigValidationIssue['capability'] = { kind: 'agent' };
		const workflowId = extractErrorHandlingWorkflowId(ctx.config);
		if (!workflowId) {
			issues.push(issue('missing_required', path, capability));
			return;
		}

		if (!ctx.user) {
			const workflow = await this.workflowRepository.findOne({
				where: { id: workflowId },
				relations: { activeVersion: true },
			});
			if (!workflow || workflow.isArchived) {
				issues.push(issue('missing_reference', path, capability));
				return;
			}
			if (!workflow.activeVersionId) {
				issues.push(issue('incompatible_reference', path, capability, 'not_published'));
			}
			return;
		}

		const problem = await this.errorWorkflowValidationService.findProblemForAgent({
			errorWorkflowId: workflowId,
			parentProjectId: ctx.projectId,
			user: ctx.user,
		});
		if (!problem) return;
		if (problem.reason === 'not-found') {
			issues.push(issue('missing_reference', path, capability));
			return;
		}
		if (problem.reason === 'not-published') {
			issues.push(issue('incompatible_reference', path, capability, 'not_published'));
			return;
		}
		if (problem.reason === 'no-error-trigger') {
			issues.push(issue('incompatible_reference', path, capability, 'no_error_trigger'));
			return;
		}
		if (problem.reason === 'caller-policy') {
			issues.push(issue('incompatible_reference', path, capability, 'caller_policy'));
		}
	}

	private async findSkillWorkflowTools(
		ctx: ConfigurationValidationContext,
		scope: AgentValidationScope,
	): Promise<SkillWorkflowTool[]> {
		if (
			scope !== 'publish' ||
			!ctx.config.skills?.length ||
			!(await this.workflowsInSkillsFlagGate.isEnabled())
		) {
			return [];
		}
		return findSkillWorkflowTools(ctx.config, ctx.skills);
	}

	private async collectSkillWorkflowIssues(
		{ config, user }: ConfigurationValidationContext,
		skillWorkflowTools: SkillWorkflowTool[],
		workflowsByReference: Map<string, WorkflowEntity>,
		issues: AgentConfigValidationIssue[],
	) {
		const attached = directWorkflowIds(config, workflowsByReference);
		const unattached = skillWorkflowTools.filter(({ tool }) => !attached.has(tool.workflowId));
		const outsideProjectIds = await this.findReadableWorkflowsOutsideProject(
			unattached
				.map(({ tool }) => tool.workflowId)
				.filter((workflowId) => !workflowsByReference.has(workflowId)),
			user,
		);
		for (const { skillIds, tool } of unattached) {
			const path = `skills.${skillIds[0]}.workflows.${tool.workflowId}`;
			const workflow = workflowsByReference.get(tool.workflowId);
			const isAvailable = workflow !== undefined && !workflow.isArchived;
			const capability: AgentConfigValidationIssue['capability'] = {
				kind: 'tool',
				id: isAvailable ? workflow.name : tool.workflow,
				toolType: 'workflow',
			};
			if (isAvailable) {
				const incompatibility = getWorkflowToolIncompatibilityReason(workflow);
				if (incompatibility) {
					issues.push(issue('incompatible_reference', path, capability, incompatibility.reason));
				} else if (!workflow.activeVersionId) {
					issues.push(issue('incompatible_reference', path, capability, 'not_published'));
				}
			} else if (outsideProjectIds.has(tool.workflowId)) {
				issues.push(issue('incompatible_reference', path, capability, 'not_in_project'));
			} else {
				issues.push(issue('missing_reference', path, capability));
			}
		}
	}

	private async findReadableWorkflowsOutsideProject(
		workflowIds: string[],
		user: User | undefined,
	): Promise<Set<string>> {
		if (!user) return new Set();
		return await findReadableUnarchivedWorkflowIds(
			this.workflowFinderService,
			this.workflowRepository,
			workflowIds,
			user,
		);
	}

	private async prefetchReferenceLookups(
		ctx: ConfigurationValidationContext,
		skillWorkflowTools: SkillWorkflowTool[],
	): Promise<{
		agentsById: Map<string, Pick<Agent, 'id' | 'activeVersionId'>>;
		workflowsByReference: Map<string, WorkflowEntity>;
		/** Check workflows keyed by id. Separate from tool names, which share that map. */
		guardrailWorkflowsById: Map<string, WorkflowEntity>;
	}> {
		const subAgentIds = new Set<string>();
		// Direct workflow tools may target a workflow in another project when that
		// workflow has the caller policy "any". Skill workflow tools stay
		// project-scoped, so they resolve without the cross-project union.
		const directWorkflowRefs = extractAgentWorkflowRefs(ctx.config).filter(
			(ref) => (ref.enabled !== false || skillWorkflowTools.length > 0) && ref.workflow,
		);
		const skillWorkflowRefs = skillWorkflowTools.map(({ tool }) => tool);
		const guardrailCheckWorkflowIds = extractGuardrailCheckWorkflowIds(ctx.config);

		for (const ref of ctx.config.subAgents?.agents ?? []) {
			if (ref.enabled === false) continue;
			if (ref.agentId && ref.agentId !== ctx.agentId) {
				subAgentIds.add(ref.agentId);
			}
		}

		const [agents, directWorkflows, skillWorkflows, guardrailCheckWorkflows] = await Promise.all([
			this.agentRepository.findByIdsAndProjectId([...subAgentIds], ctx.projectId),
			findWorkflowToolWorkflows(this.workflowRepository, directWorkflowRefs, ctx.projectId, true),
			findWorkflowToolWorkflows(this.workflowRepository, skillWorkflowRefs, ctx.projectId),
			guardrailCheckWorkflowIds.length > 0
				? this.workflowRepository.findManyByAgentToolReferences(
						ctx.projectId,
						guardrailCheckWorkflowIds,
						[],
					)
				: [],
		]);
		return {
			agentsById: new Map(agents.map((agent) => [agent.id, agent])),
			workflowsByReference: new Map([...directWorkflows, ...skillWorkflows]),
			guardrailWorkflowsById: new Map(
				guardrailCheckWorkflows.map((workflow) => [workflow.id, workflow]),
			),
		};
	}

	private dedupe(issues: AgentConfigValidationIssue[]): AgentConfigValidationIssue[] {
		const seen = new Set<string>();
		const result: AgentConfigValidationIssue[] = [];
		for (const item of issues) {
			const key = `${item.code}:${item.path}`;
			if (seen.has(key)) continue;
			seen.add(key);
			result.push(item);
		}
		return result;
	}

	private collectCoreIssues(config: AgentJsonConfig, issues: AgentConfigValidationIssue[]) {
		if (!config.instructions?.trim()) {
			issues.push(agentIssue('missing_required', 'instructions'));
		}

		if (isDraftAgentConfig(config)) {
			issues.push(agentIssue('missing_required', 'model'));
		} else if (!AgentModelSchema.safeParse(config.model).success) {
			issues.push(agentIssue('invalid_value', 'model'));
		}
	}

	private async collectMainCredentialIssues(
		config: AgentJsonConfig,
		findCredential: FindCredential,
		credentialProvider: CredentialProvider,
		scope: AgentValidationScope,
		issues: AgentConfigValidationIssue[],
	) {
		if (!config.credential?.trim()) {
			issues.push(agentIssue('missing_credential', 'credential'));
			return;
		}

		const credentialId = config.credential.trim();

		// n8n Connect managed credential: no stored credential to resolve — it is
		// valid as long as the gateway can serve the selected model's provider.
		if (credentialId === AI_GATEWAY_MANAGED_TAG) {
			const model = config.model?.trim();
			// Only flag a definitive "gateway does not serve this provider". When
			// support can't be determined (no cached gateway config), don't fail
			// closed — a transient/cold config must not make a working managed agent
			// look broken and block Publish / chat runs. A missing model is already
			// reported against `model` by `collectCoreIssues`, so it is not the
			// credential's problem.
			if (model && this.isAiGatewayModelSupported(model) === false) {
				issues.push(agentIssue('incompatible_credential', 'credential'));
			}
			return;
		}

		const credential = await this.findCredentialSafe(findCredential, credentialId);
		if (!credential) {
			issues.push(agentIssue('invalid_credential', 'credential'));
			return;
		}

		const model = config.model?.trim();
		if (
			model &&
			AgentModelSchema.safeParse(model).success &&
			!this.credentialSupportsModel(credential.type, model)
		) {
			issues.push(
				getProviderPrefix(model) === CHAT_MODEL_NODE_PROVIDER
					? issue(
							'incompatible_credential',
							'credential',
							{ kind: 'agent' },
							'chat_model_node_not_installed',
						)
					: agentIssue('incompatible_credential', 'credential'),
			);
		}

		if (scope === 'publish') {
			await this.collectAzureEndpointIssues(config, credentialId, credentialProvider, issues);
		}
	}

	private async collectVertexModelIssues(
		config: AgentJsonConfig,
		findCredential: FindCredential,
		issues: AgentConfigValidationIssue[],
	): Promise<void> {
		type ModelSlot = Pick<AgentJsonConfig, 'model' | 'credential'>;
		const slots: Array<[string, ModelSlot | undefined]> = [
			...Object.entries(config.subAgents?.modelsByDifficulty ?? {}).map(
				([difficulty, model]): [string, ModelSlot] => [
					`subAgents.modelsByDifficulty.${difficulty}.`,
					model,
				],
			),
		];
		if (config.memory?.enabled) {
			const observational = config.memory.observationalMemory;
			if (observational?.enabled !== false) {
				slots.push(
					['memory.observationalMemory.observerModel.', observational?.observerModel],
					['memory.observationalMemory.reflectorModel.', observational?.reflectorModel],
				);
			}
			const episodic = config.memory.episodicMemory;
			if (episodic?.enabled) {
				slots.push(['memory.episodicMemory.reflectorModel.', episodic.reflectorModel]);
			}
		}
		for (const [path, model] of slots) {
			if (!model || getProviderPrefix(model.model) !== 'google-vertex') continue;
			if (!model.credential?.trim()) {
				issues.push(agentIssue('missing_credential', `${path}credential`));
				continue;
			}
			const credential = await this.findCredentialSafe(findCredential, model.credential.trim());
			if (!credential) {
				issues.push(agentIssue('invalid_credential', `${path}credential`));
			} else if (!this.credentialSupportsModel(credential.type, model.model)) {
				issues.push(agentIssue('incompatible_credential', `${path}credential`));
			}
		}
	}

	private collectSubAgentRefIssues(
		ctx: ConfigurationValidationContext,
		agentsById: Map<string, Pick<Agent, 'id'>>,
		issues: AgentConfigValidationIssue[],
	) {
		const refs = ctx.config.subAgents?.agents ?? [];
		for (let index = 0; index < refs.length; index++) {
			const ref = refs[index];
			if (ref.enabled === false) continue;
			const path = `subAgents.agents.${index}.agentId`;
			const capability: AgentConfigValidationIssue['capability'] = {
				kind: 'subAgent',
				id: ref.agentId,
				index,
			};

			if (ref.agentId === ctx.agentId) {
				issues.push(issue('incompatible_reference', path, capability));
				continue;
			}

			const target = agentsById.get(ref.agentId);
			if (!target) {
				issues.push(issue('missing_reference', path, capability));
			}
		}
	}

	private collectSkillIssues(
		config: AgentJsonConfig,
		skills: Record<string, AgentSkill>,
		issues: AgentConfigValidationIssue[],
	) {
		for (const skillId of getMissingSkillIds(config.skills, skills)) {
			issues.push(issue('missing_reference', `skill:${skillId}`, { kind: 'skill', id: skillId }));
		}
	}

	private collectTaskIssues(
		config: AgentJsonConfig,
		tasks: ReadonlyMap<string, TaskBody>,
		issues: AgentConfigValidationIssue[],
	) {
		const refs = config.tasks ?? [];
		for (let index = 0; index < refs.length; index++) {
			const ref = refs[index];
			const task = tasks.get(ref.id);
			if (!task) {
				issues.push(
					issue('missing_reference', `tasks.${index}.id`, { kind: 'task', id: ref.id, index }),
				);
				continue;
			}
			if (!ref.enabled) continue;
			if (!agentTaskSchema.safeParse(task).success || !isValidCronExpression(task.cronExpression)) {
				issues.push(issue('invalid_value', `tasks.${index}`, { kind: 'task', id: ref.id, index }));
			}
		}
	}

	/**
	 * Publish rejects every built-in tool name. Runtime keeps only the catalog names,
	 * so agents saved before the wider check still run.
	 */
	private collectReservedToolNameIssues(
		config: AgentJsonConfig,
		issues: AgentConfigValidationIssue[],
		scope: AgentValidationScope,
	) {
		const collisions =
			scope === 'publish'
				? findReservedToolNameCollisions(config)
				: findReservedToolCatalogNameCollisions(config);
		for (const collision of collisions) {
			const path =
				collision.toolType === 'custom'
					? `tools.${collision.index}.id`
					: `tools.${collision.index}.name`;
			issues.push(
				issue('invalid_value', path, {
					kind: 'tool',
					id: collision.name,
					index: collision.index,
					toolType: collision.toolType,
				}),
			);
		}
		if (scope !== 'publish') return;
		for (const { index, storeName } of findReservedVectorStoreToolNameCollisions(config)) {
			issues.push(
				issue('invalid_value', `vectorStores.${index}.name`, {
					kind: 'vectorStore',
					id: storeName,
					index,
				}),
			);
		}
	}

	/**
	 * A vector store registers a `search_<sanitized-name>` tool at runtime; a
	 * collision with a configured tool name only fails once the agent is built.
	 * The write gate (AgentConfigService.validateConfig) checks this too — this
	 * re-check covers configs that reached the entity through other paths
	 * (e.g. history restore).
	 */
	private collectVectorStoreIssues(config: AgentJsonConfig, issues: AgentConfigValidationIssue[]) {
		const collisions = new Set(findVectorStoreToolNameCollisions(config));
		const stores = config.vectorStores ?? [];
		for (let index = 0; index < stores.length; index++) {
			const store = stores[index];
			if (!collisions.has(getVectorStoreToolName(store.name))) continue;
			issues.push(
				issue('invalid_value', `vectorStores.${index}.name`, {
					kind: 'vectorStore',
					id: store.name,
					index,
				}),
			);
		}
	}

	/** A dangling guardrail tool ref blocks publish and run, never the draft save. */
	private collectToolGuardrailRefIssues(
		config: AgentJsonConfig,
		issues: AgentConfigValidationIssue[],
	) {
		const guardrails = config.config?.guardrails?.tools ?? [];
		for (const { guardrailIndex, toolIndex } of findToolGuardrailRefIssues(config)) {
			issues.push(
				issue('invalid_value', `config.guardrails.tools.${guardrailIndex}.tools.${toolIndex}`, {
					kind: 'guardrail',
					id: guardrails[guardrailIndex].id,
				}),
			);
		}
	}

	/**
	 * A `workflow`-kind guardrail must point at a usable check workflow: the
	 * reference is unusable at every scope (a missing or incompatible check
	 * fails closed at run time), and unpublished additionally blocks publishing
	 * the agent, mirroring the workflow-tool rules.
	 */
	private collectGuardrailWorkflowIssues(
		config: AgentJsonConfig,
		guardrailWorkflowsById: Map<string, WorkflowEntity>,
		issues: AgentConfigValidationIssue[],
		scope: AgentValidationScope,
	) {
		const checkArray = (
			guardrails: AgentToolGuardrailConfig[] | AgentModelGuardrailConfig[] | undefined,
			pathPrefix: 'config.guardrails.tools' | 'config.guardrails.main',
		) => {
			if (!guardrails) return;
			for (let index = 0; index < guardrails.length; index++) {
				const guardrail = guardrails[index];
				if (guardrail.kind !== 'workflow') continue;

				const path = `${pathPrefix}.${index}.workflowId`;
				const capability: AgentConfigValidationIssue['capability'] = {
					kind: 'guardrail',
					id: guardrail.id,
				};

				const workflow = guardrailWorkflowsById.get(guardrail.workflowId);
				if (!workflow) {
					issues.push(issue('missing_reference', path, capability));
					continue;
				}

				// A check may also start with the decision trigger, unlike a tool.
				const incompatibility = getGuardrailCheckWorkflowIncompatibilityReason(workflow);
				if (incompatibility) {
					issues.push(issue('incompatible_reference', path, capability, incompatibility.reason));
					continue;
				}

				// Production runs load the published check workflow version, like
				// workflow tools, so an unpublished check blocks publishing the agent.
				if (scope === 'publish' && !workflow.activeVersionId) {
					issues.push(issue('incompatible_reference', path, capability, 'not_published'));
				}
			}
		};
		checkArray(config.config?.guardrails?.tools, 'config.guardrails.tools');
		checkArray(config.config?.guardrails?.main, 'config.guardrails.main');
	}

	private async collectChannelIssues(
		integrations: AgentIntegrationConfig[],
		findCredential: FindCredential,
		issues: AgentConfigValidationIssue[],
	) {
		for (let index = 0; index < integrations.length; index++) {
			const integration = integrations[index];
			if (!integrationNeedsCredential(integration)) continue;
			const path = `integrations.${index}.credentialId`;
			const capability: AgentConfigValidationIssue['capability'] = {
				kind: 'channel',
				id: integration.type,
				index,
			};
			if (isDraftIntegration(integration)) {
				issues.push(issue('missing_credential', path, capability));
				continue;
			}
			const credentialId = integration.credentialId.trim();

			const credential = await this.findCredentialSafe(findCredential, credentialId);
			if (!credential) {
				issues.push(issue('invalid_credential', path, capability));
				continue;
			}

			const integrationImpl = this.chatIntegrationRegistry.get(integration.type);
			if (
				integrationImpl &&
				!integrationImpl.acceptedCredentialTypes(integration).includes(credential.type)
			) {
				issues.push(issue('incompatible_credential', path, capability));
			}
		}
	}

	/**
	 * Reports every tool and MCP server whose node type a policy denies.
	 *
	 * Reads the types through the same mapping the publish gate polices, so the reported set
	 * and the refused publish never disagree, inline agents and MCP servers included. Disabled
	 * tools are reported too, because the gate does not read `enabled`.
	 */
	private async collectRestrictedTypeIssues(
		ctx: ConfigurationValidationContext,
		issues: AgentConfigValidationIssue[],
	): Promise<void> {
		const { config } = ctx;

		const decision = await this.agentPolicyService.evaluatePublish(ctx.projectId, ctx.agentId, {
			name: config.name,
			tools: config.tools,
			mcpServers: config.mcpServers,
		});
		const denied = deniedNodeTypes(decision);
		if (denied.size === 0) return;

		const firstDenied = (nodes: readonly { type: string }[]) => {
			for (const node of nodes) {
				const violation = denied.get(node.type);
				if (violation) return toRestriction(node.type, violation);
			}
			return undefined;
		};

		const tools = config.tools ?? [];
		for (let index = 0; index < tools.length; index++) {
			const tool = tools[index];
			// Only a node tool names a node type, and only a node tool can embed an inline agent.
			if (tool.type !== 'node') continue;

			const own = toPolicedNodes([tool]);
			const ownRestriction = firstDenied(own);
			// An inline agent's own tools run under the tool that embeds them, so the parent carries
			// the issue: a violation names a type, never the entry that holds it. It reads as its own
			// reason, because the tool itself stays usable and editable — the fix is to open it and
			// drop the embedded tool.
			const restriction = ownRestriction ?? firstDenied(withInlineAgentToolNodes(own));
			if (!restriction) continue;

			issues.push(
				issue(
					'restricted_node_type',
					`tools.${index}.node.nodeType`,
					{ kind: 'tool', id: tool.name, index, toolType: 'node' },
					ownRestriction ? undefined : RESTRICTED_BY_INLINE_TOOL,
					restriction,
				),
			);
		}

		const servers = config.mcpServers ?? [];
		for (let index = 0; index < servers.length; index++) {
			const restriction = firstDenied(toPolicedMcpNodes([servers[index]]));
			if (!restriction) continue;

			issues.push(
				issue(
					'restricted_node_type',
					`mcpServers.${index}`,
					{ kind: 'mcpServer', id: servers[index].name, index },
					undefined,
					restriction,
				),
			);
		}
	}

	private async collectHumanReviewIssues(
		ctx: ConfigurationValidationContext,
		findCredential: FindCredential,
		issues: AgentConfigValidationIssue[],
		scope: AgentValidationScope,
	): Promise<void> {
		const configurations = ctx.config.hitlConfigurations ?? [];
		const ids = new Set(configurations.map(({ id }) => id));
		for (const [entries, kind] of [
			[ctx.config.tools ?? [], 'tool'],
			[ctx.config.mcpServers ?? [], 'mcpServer'],
		] as const) {
			for (const [index, entry] of entries.entries()) {
				if (
					('enabled' in entry && entry.enabled === false) ||
					entry.approvalRoute?.type !== 'configuration' ||
					(Array.isArray(entry.approvalRoute.configurationIds) &&
						entry.approvalRoute.configurationIds.length > 0 &&
						entry.approvalRoute.configurationIds.every((id) => ids.has(id)))
				)
					continue;
				issues.push(
					issue(
						'missing_reference',
						`${kind === 'tool' ? 'tools' : 'mcpServers'}.${index}.approvalRoute`,
						{ kind, index },
					),
				);
			}
		}
		for (const [index, configuration] of configurations.entries()) {
			const path = `hitlConfigurations.${index}`;
			const capability = { kind: 'humanReview' as const, id: configuration.id, index };
			if (configuration.method === 'workflow') {
				const problem = await this.findReviewWorkflowProblem(ctx.projectId, configuration, scope);
				if (problem) {
					issues.push(issue(problem.code, `${path}.workflowId`, capability, problem.reason));
				}
				continue;
			}
			const platform = this.chatIntegrationRegistry.get(configuration.channel);
			if (
				!platform?.hitl.supported ||
				!ctx.integrations.some(
					(integration) =>
						integration.type === configuration.channel &&
						'credentialId' in integration &&
						integration.credentialId === configuration.credentialId,
				)
			) {
				issues.push(issue('missing_reference', `${path}.credentialId`, capability));
				continue;
			}
			const credential = await this.findCredentialSafe(findCredential, configuration.credentialId);
			if (!credential) issues.push(issue('invalid_credential', `${path}.credentialId`, capability));
			else if (credential.type !== platform.hitl.credentialType)
				issues.push(issue('incompatible_credential', `${path}.credentialId`, capability));
		}
	}

	/**
	 * Why a workflow review destination cannot receive a request, or undefined
	 * when it can. The runtime loads the published version for published runs,
	 * so publish scope checks that version.
	 */
	private async findReviewWorkflowProblem(
		projectId: string,
		configuration: Extract<AgentHitlConfiguration, { method: 'workflow' }>,
		scope: AgentValidationScope,
	): Promise<
		| { code: 'missing_reference'; reason?: undefined }
		| { code: 'incompatible_reference'; reason: 'not_published' | 'no_decision_trigger' }
		| undefined
	> {
		const workflow = await this.workflowRepository.findOneByAgentToolReference(
			projectId,
			{ workflowId: configuration.workflowId, workflowName: configuration.name },
			{ withActiveVersion: scope === 'publish' },
		);
		if (!workflow || workflow.isArchived) return { code: 'missing_reference' };
		if (scope === 'publish' && !workflow.activeVersionId) {
			return { code: 'incompatible_reference', reason: 'not_published' };
		}
		const nodes = scope === 'publish' ? workflow.activeVersion?.nodes : workflow.nodes;
		if (!nodes?.some((node) => node.type === AGENT_DECISION_TRIGGER_NODE_TYPE && !node.disabled)) {
			return { code: 'incompatible_reference', reason: 'no_decision_trigger' };
		}
		return undefined;
	}

	/**
	 * A `Send to review` guardrail must point at a review destination that can
	 * receive its request. The run keeps going when the request cannot route, so
	 * this is the only place that the builder shows the gap before it happens.
	 */
	private async collectGuardrailReviewIssues(
		ctx: ConfigurationValidationContext,
		issues: AgentConfigValidationIssue[],
		scope: AgentValidationScope,
	): Promise<void> {
		const configurations = new Map(
			(ctx.config.hitlConfigurations ?? []).map((configuration) => [
				configuration.id,
				configuration,
			]),
		);
		const lists = [
			['tools', ctx.config.config?.guardrails?.tools ?? []],
			['main', ctx.config.config?.guardrails?.main ?? []],
		] as const;
		for (const [list, guardrails] of lists) {
			for (let index = 0; index < guardrails.length; index++) {
				const guardrail = guardrails[index];
				const response = guardrail.response ?? TOOL_GUARDRAIL_RESPONSES[guardrail.kind].default;
				if (response !== 'approval') continue;

				const path = `config.guardrails.${list}.${index}.approvalConfigurationId`;
				const capability: AgentConfigValidationIssue['capability'] = {
					kind: 'guardrail',
					id: guardrail.id,
				};
				const configuration =
					guardrail.approvalConfigurationId === undefined
						? undefined
						: configurations.get(guardrail.approvalConfigurationId);
				if (!configuration) {
					issues.push(issue('missing_reference', path, capability));
					continue;
				}
				if (configuration.method === 'channel') {
					issues.push(
						issue('incompatible_reference', path, capability, 'review_channel_unsupported'),
					);
					continue;
				}
				const problem = await this.findReviewWorkflowProblem(ctx.projectId, configuration, scope);
				if (problem) {
					// Qualified reasons: the frontend resolves the reason before the code, and
					// the plain ones carry copy that names a workflow, not a guardrail.
					issues.push(
						issue(
							problem.code,
							path,
							capability,
							problem.reason === undefined ? undefined : `review_${problem.reason}`,
						),
					);
				}
			}
		}
	}

	/**
	 * The monthly budget alert's review destination must be able to receive the
	 * alert, mirroring `collectGuardrailReviewIssues`. A missing or channel
	 * configuration is reported; a workflow configuration must be usable. The
	 * alert informs only, so a dangling reference does not block saving the
	 * draft, but it blocks publish and preview like the guardrail review does.
	 */
	private async collectBudgetAlertReviewIssues(
		ctx: ConfigurationValidationContext,
		issues: AgentConfigValidationIssue[],
		scope: AgentValidationScope,
	): Promise<void> {
		const budget = ctx.config.config?.guardrails?.budget;
		const configurationId = budget?.alertConfigurationId;
		// A disabled budget does not fire the alert, so a leftover review
		// reference must not block publish.
		if (
			budget?.enabled !== true ||
			budget.alertThresholdPercent === undefined ||
			configurationId === undefined
		) {
			return;
		}

		const path = 'config.guardrails.budget.alertConfigurationId';
		const capability: AgentConfigValidationIssue['capability'] = {
			kind: 'guardrail',
			id: 'budget',
		};
		const configuration = (ctx.config.hitlConfigurations ?? []).find(
			(entry) => entry.id === configurationId,
		);
		if (!configuration) {
			issues.push(issue('missing_reference', path, capability));
			return;
		}
		if (configuration.method === 'channel') {
			issues.push(issue('incompatible_reference', path, capability, 'review_channel_unsupported'));
			return;
		}
		const problem = await this.findReviewWorkflowProblem(ctx.projectId, configuration, scope);
		if (problem) {
			issues.push(
				issue(
					problem.code,
					path,
					capability,
					problem.reason === undefined ? undefined : `review_${problem.reason}`,
				),
			);
		}
	}

	private async collectToolIssues(
		ctx: ConfigurationValidationContext,
		findCredential: FindCredential,
		workflowsByReference: Map<string, WorkflowEntity>,
		issues: AgentConfigValidationIssue[],
		scope: AgentValidationScope,
	) {
		const tools = ctx.config.tools ?? [];
		for (let index = 0; index < tools.length; index++) {
			const tool = tools[index];
			if (tool.enabled === false) continue;

			if (tool.type === 'custom') {
				this.collectCustomToolIssues(tool.id, index, ctx.customTools, issues);
				continue;
			}

			if (tool.type === 'workflow') {
				this.collectWorkflowToolIssues(tool, index, workflowsByReference, issues, scope);
				continue;
			}

			if (tool.type === 'node') {
				await this.collectNodeToolIssues(tool, index, findCredential, issues);
			}
		}
	}

	private collectWorkflowToolIssues(
		tool: AgentJsonWorkflowToolConfig,
		index: number,
		workflowsByReference: Map<string, WorkflowEntity>,
		issues: AgentConfigValidationIssue[],
		scope: AgentValidationScope,
	) {
		const path = `tools.${index}.${tool.workflowId === undefined ? 'workflow' : 'workflowId'}`;
		const capability: AgentConfigValidationIssue['capability'] = {
			kind: 'tool',
			id: tool.workflow,
			index,
			toolType: 'workflow',
		};

		const workflow = workflowsByReference.get(tool.workflowId ?? tool.workflow);

		if (!workflow) {
			issues.push(issue('missing_reference', path, capability));
			return;
		}

		const incompatibility = getWorkflowToolIncompatibilityReason(workflow);
		if (incompatibility) {
			issues.push(issue('incompatible_reference', path, capability, incompatibility.reason));
			return;
		}

		// Production runs load the published workflow version, so an unpublished
		// workflow blocks publishing the agent. Preview runs the draft and is not
		// affected, hence publish scope only.
		if (scope === 'publish' && !workflow.activeVersionId) {
			issues.push(issue('incompatible_reference', path, capability, 'not_published'));
		}
	}

	private async collectNodeToolIssues(
		tool: AgentJsonNodeToolConfig,
		index: number,
		findCredential: FindCredential,
		issues: AgentConfigValidationIssue[],
	) {
		const capabilityBase: AgentConfigValidationIssue['capability'] = {
			kind: 'tool',
			id: tool.name,
			index,
			toolType: 'node',
		};

		let nodeType;
		try {
			nodeType = this.nodeTypes.getByNameAndVersion(tool.node.nodeType, tool.node.nodeTypeVersion);
		} catch {
			issues.push(issue('missing_reference', `tools.${index}.node.nodeType`, capabilityBase));
			return;
		}

		// Materialize parameter defaults the same way the Workflow constructor
		// does, so validity mirrors how the tool will actually execute (e.g. an
		// absent `authentication` selector resolves to the node's default).
		const nodeParameters =
			NodeHelpers.getNodeParameters(
				nodeType.description.properties,
				(tool.node.nodeParameters ?? {}) as INodeParameters,
				true,
				false,
				{ typeVersion: tool.node.nodeTypeVersion },
				nodeType.description,
			) ?? {};
		const visibleSlots = this.getVisibleCredentialSlots(tool, nodeType.description, nodeParameters);
		for (const slot of visibleSlots) {
			await this.collectNodeCredentialIssues(
				tool,
				index,
				slot.credentialType,
				nodeParameters,
				findCredential,
				issues,
			);
		}
	}

	/**
	 * Whether the gateway covers this node-tool slot:
	 *  - `false` is a definitive no (feature disabled, or the config does not
	 *    cover the node/credential/action),
	 *  - `undefined` means it can't be determined (gateway enabled but its config
	 *    is unavailable, e.g. a transient fetch failure), so callers must not
	 *    fail closed on it: a briefly unreachable gateway must not make a
	 *    working managed slot look broken.
	 */
	private async gatewayCoversNodeToolSlot(
		node: AgentJsonNodeToolConfig['node'],
		credentialType: string,
		resolvedParameters: INodeParameters,
	): Promise<boolean | undefined> {
		const availability = await this.aiGatewayService.isAvailable();
		if (!availability.available) {
			return this.aiGatewayService.isEnabled() ? undefined : false;
		}
		return checkAiGatewayEligibility(
			{
				type: node.nodeType,
				typeVersion: node.nodeTypeVersion,
				parameters: (node.nodeParameters ?? {}) as INodeParameters,
			},
			credentialType,
			availability.config,
			resolvedParameters,
		).eligible;
	}

	private async collectMcpServerIssues(
		config: AgentJsonConfig,
		findCredential: FindCredential,
		issues: AgentConfigValidationIssue[],
	) {
		const servers = config.mcpServers ?? [];
		for (let index = 0; index < servers.length; index++) {
			const server = servers[index];
			const capability: AgentConfigValidationIssue['capability'] = {
				kind: 'mcpServer',
				id: server.name,
				index,
			};

			if (!server.url?.trim()) {
				issues.push(issue('missing_required', `mcpServers.${index}.url`, capability));
				continue;
			}

			if (server.authentication === 'none') continue;

			const credentialId = server.credential?.trim();
			if (!credentialId) {
				issues.push(issue('missing_credential', `mcpServers.${index}.credential`, capability));
				continue;
			}

			const credential = await this.findCredentialSafe(findCredential, credentialId);
			if (!credential) {
				issues.push(issue('invalid_credential', `mcpServers.${index}.credential`, capability));
			} else if (!this.mcpCredentialTypeMatches(server.authentication, credential.type)) {
				issues.push(issue('incompatible_credential', `mcpServers.${index}.credential`, capability));
			}
		}
	}

	private mcpCredentialTypeMatches(authentication: string, credentialType: string): boolean {
		switch (authentication) {
			case 'bearerAuth':
				return credentialType === 'httpBearerAuth';
			case 'headerAuth':
				return credentialType === 'httpHeaderAuth';
			case 'multipleHeadersAuth':
				return credentialType === 'httpMultipleHeadersAuth';
			case 'mcpOAuth2Api':
				return credentialType === 'mcpOAuth2Api';
			default:
				return isMcpOAuth2Authentication(authentication) ? credentialType === authentication : true;
		}
	}

	private credentialSupportsModel(credentialType: string, model: string) {
		const provider = getProviderPrefix(model);
		if (!provider) return false;
		if (provider === CHAT_MODEL_NODE_PROVIDER) {
			return findChatModelNodeType(credentialType) !== undefined;
		}
		return getAgentModelProviderCredentialTypes(provider).includes(credentialType);
	}

	/**
	 * Resolves a single credential without letting a `CredentialProvider.list()`
	 * failure abort validation of sibling credential paths. Callers treat the
	 * `undefined` result the same as "not found", surfacing an
	 * `invalid_credential` issue for that specific path.
	 */
	private async findCredentialSafe(
		findCredential: FindCredential,
		credentialId: string,
	): Promise<Awaited<ReturnType<CredentialProvider['list']>>[number] | undefined> {
		try {
			return await findCredential(credentialId);
		} catch {
			return undefined;
		}
	}

	/**
	 * Agents accept only Microsoft Foundry credentials for Azure OpenAI. This
	 * runs on publish only, so agents that already run on a Classic credential
	 * keep running.
	 */
	private async collectAzureEndpointIssues(
		config: AgentJsonConfig,
		credentialId: string,
		credentialProvider: CredentialProvider,
		issues: AgentConfigValidationIssue[],
	): Promise<void> {
		const model = config.model?.trim();
		if (!model || getProviderPrefix(model) !== 'azure-openai') return;
		let endpointType: unknown;
		try {
			const data = await credentialProvider.resolve(credentialId);
			endpointType = data?.endpointType;
		} catch {
			// A credential that can't be resolved here will already be reported
			// elsewhere; don't let a transient resolve failure block publish.
			return;
		}
		if (endpointType !== 'foundry') {
			issues.push(
				issue('incompatible_credential', 'credential', { kind: 'agent' }, 'azure_classic_endpoint'),
			);
		}
	}

	private collectCustomToolIssues(
		id: string,
		index: number,
		customTools: CustomToolEntries,
		issues: AgentConfigValidationIssue[],
	): void {
		if (customTools[id]) return;
		issues.push(
			issue('missing_reference', `tools.${index}.id`, {
				kind: 'tool',
				id,
				index,
				toolType: 'custom',
			}),
		);
	}

	private async collectNodeCredentialIssues(
		tool: AgentJsonNodeToolConfig,
		index: number,
		credentialType: string,
		nodeParameters: INodeParameters,
		findCredential: FindCredential,
		issues: AgentConfigValidationIssue[],
	): Promise<void> {
		const capabilityBase: AgentConfigValidationIssue['capability'] = {
			kind: 'tool',
			id: tool.name,
			index,
			toolType: 'node',
		};
		const path = `tools.${index}.node.credentials.${credentialType}`;
		const credentialRef = tool.node.credentials?.[credentialType];

		if (credentialRef && '__aiGatewayManaged' in credentialRef) {
			// Only flag a definitive "gateway does not cover this slot". An
			// indeterminate gateway state must not fail closed, mirroring the
			// managed main-credential policy in collectMainCredentialIssues.
			if (
				(await this.gatewayCoversNodeToolSlot(tool.node, credentialType, nodeParameters)) === false
			) {
				issues.push(issue('invalid_credential', path, capabilityBase));
			}
			return;
		}

		const credentialId = credentialRef?.id?.trim();

		if (!credentialId) {
			issues.push(issue('missing_credential', path, capabilityBase));
			return;
		}

		const credential = await this.findCredentialSafe(findCredential, credentialId);
		if (!credential || credential.type !== credentialType) {
			issues.push(issue('invalid_credential', path, capabilityBase));
		}
	}

	private getVisibleCredentialSlots(
		tool: AgentJsonNodeToolConfig,
		description: INodeTypeDescription,
		nodeParameters: INodeParameters,
	) {
		return getRequiredNodeCredentialSlots(description).filter((slot) => {
			const definition = description.credentials?.find(
				(credential) => credential.name === slot.credentialType,
			);
			return (
				!definition ||
				NodeHelpers.displayParameter(
					nodeParameters,
					definition,
					{ typeVersion: tool.node.nodeTypeVersion },
					description,
				)
			);
		});
	}
}
