import { reconcileNativeWebSearch } from '@n8n/ai-utilities/agent-config';
import {
	AgentJsonConfigSchema,
	findReservedToolCatalogNameCollisions,
	findVectorStoreToolNameCollisions,
	formatAgentConfigZodError,
	sanitizeAgentJsonConfig,
	type AgentJsonConfig,
} from '@n8n/api-types';
import { WorkflowRepository, type User } from '@n8n/db';
import { CredentialsFinderService, ProjectScopeService } from '@n8n/backend-services';
import { Container, Service } from '@n8n/di';
import { AgentsConfig, isHumanReviewEnabled } from '@n8n/config';
import { ForbiddenError, UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import isEqual from 'lodash/isEqual';
import { getStaticSubworkflowId } from 'n8n-workflow';

import { CredentialsService } from '@/credentials/credentials.service';
import { findUsableMcpCredential } from '@/modules/mcp-registry/mcp-credential-access';
import type { PolicyActor } from '@/policy/policy-enforcement-backend';

import {
	diffAgentConfigParts,
	diffAgentConfigSettings,
	type AgentConfigPart,
	type AgentConfigSetting,
} from './agent-modification-telemetry.service';
import { AgentPolicyService } from './agent-policy.service';
import {
	findReservedToolNameCollisions,
	findReservedVectorStoreToolNameCollisions,
} from './tools/reserved-tool-names';
import { AgentSkillRefsService } from './agent-skill-refs.service';
import type { Agent, ProjectAgent } from './entities/agent.entity';
import { ChatIntegrationRegistry } from './integrations/agent-chat-integration';
import { assertSingleConnections } from './integrations/single-connection';
import { composeJsonConfig, decomposeJsonConfig } from './json-config/agent-config-composition';
import { toAgentDocument, type AgentSkillRefs } from './json-config/agent-document';
import { pruneMissingConfigReferences } from './json-config/prune-missing-config-references';
import { AgentRepository } from './repositories/agent.repository';
import { AgentTaskRepository } from './repositories/agent-task.repository';
import { resolveUniqueSubAgents, type ResolvedSubAgentRef } from './utils/sub-agent-resolver';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { NodeToolAiGatewayService } from './json-config/node-tool-ai-gateway.service';
import { sanitizeUnknownAgentCredentials } from './json-config/sanitize-unknown-agent-credentials';
import {
	findWorkflowToolWorkflows,
	normalizeWorkflowToolRefs,
} from './tools/workflow-tool-workflow-resolver';
import { createAgentCredentialProvider } from './utils/agent-credential-provider';
import {
	findMissingAgentDefinitionBodies,
	type CompleteAgentDefinition,
	type PlannedAgentDestinations,
} from './utils/agent-definition';
import {
	extractAgentWorkflowRefs,
	extractErrorHandlingWorkflowId,
	extractGuardrailCheckWorkflowIds,
} from './utils/extract-agent-workflow-refs';
import { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';
import {
	findChangedCredentialReferences,
	isUnchangedCredentialReference,
	visitAgentCredentialReferences,
} from './utils/visit-agent-credential-references';
import {
	findHttpRequestToolUrlFromAiViolations,
	validateNodeToolConfigs,
	validateNodeToolExpressions,
} from './utils/node-tool-validation';

export interface ConfigReplacement {
	nextSchema: AgentJsonConfig;
	nextIntegrations: NonNullable<Agent['integrations']>;
	previousIntegrations: NonNullable<Agent['integrations']>;
	changedParts: AgentConfigPart[];
	changedSettings: AgentConfigSetting[];
}

/** Returns an error when a vector store tool name collides with a configured tool. */
function findVectorStoreToolNameError(config: AgentJsonConfig): string | undefined {
	const collisions = findVectorStoreToolNameCollisions(config);
	if (collisions.length === 0) return undefined;
	return `Vector store tool name collides with an existing tool: ${collisions.join(', ')}`;
}

/** The built-in tool names that the tools and vector stores of `config` use. */
function getReservedToolNamesInUse(config: AgentJsonConfig): Set<string> {
	return new Set([
		...findReservedToolNameCollisions(config).map(({ name }) => name),
		...findReservedVectorStoreToolNameCollisions(config).map(({ toolName }) => toolName),
	]);
}

/**
 * Returns an error when `config` adds a built-in tool name that `storedConfig` does not use.
 * A name that `storedConfig` already uses is allowed, so the user can still save the agent.
 */
function findNewReservedToolNameError(
	config: AgentJsonConfig,
	storedConfig: AgentJsonConfig | null,
): string | undefined {
	const namesInStoredConfig = storedConfig ? getReservedToolNamesInUse(storedConfig) : new Set();
	const isNew = (name: string) => !namesInStoredConfig.has(name);

	const newToolNames = findReservedToolNameCollisions(config)
		.map(({ name }) => name)
		.filter(isNew);
	if (newToolNames.length > 0) {
		return `Tool name is reserved for a built-in tool: ${newToolNames.join(', ')}`;
	}

	const newVectorStoreToolNames = findReservedVectorStoreToolNameCollisions(config)
		.map(({ toolName }) => toolName)
		.filter(isNew);
	if (newVectorStoreToolNames.length > 0) {
		return `Vector store tool name is reserved for a built-in tool: ${newVectorStoreToolNames.join(', ')}`;
	}

	return undefined;
}

@Service()
export class AgentConfigPreparationService {
	constructor(
		private readonly credentialsService: CredentialsService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly nodeToolAiGatewayService: NodeToolAiGatewayService,
		private readonly agentRepository: AgentRepository,
		private readonly agentTaskRepository: AgentTaskRepository,
		private readonly agentSkillRefs: AgentSkillRefsService,
		private readonly agentPolicyService: AgentPolicyService,
		private readonly credentialsFinderService: CredentialsFinderService,
	) {}

	async prepareForSave(
		entity: ProjectAgent,
		rawConfig: unknown,
		user: User,
		{
			previousSkillRefs,
			clearOmitted = false,
			isNew = false,
			actor = { kind: 'user', user },
		}: {
			previousSkillRefs: AgentSkillRefs;
			clearOmitted?: boolean;
			isNew?: boolean;
			actor?: PolicyActor;
		},
	) {
		const previousConfig = isNew ? null : composeJsonConfig(entity, previousSkillRefs);
		const baseline = await this.normalizeConfigBaseline(previousConfig);
		const { validatedConfig, credentialProvider } = await this.prepareConfig(
			rawConfig,
			entity.projectId,
			user,
			baseline,
		);
		const reservedToolNameError = findNewReservedToolNameError(validatedConfig, previousConfig);
		if (reservedToolNameError) {
			throw new UserError(`Invalid agent config: ${reservedToolNameError}`);
		}
		await this.assertUsableCredentialChanges(validatedConfig, baseline, user);
		const previousSchema = entity.schema ? toAgentDocument(entity.schema, previousSkillRefs) : null;
		const existingTaskIds = await this.reconcileConfigReferences(
			entity,
			previousSchema,
			validatedConfig,
			clearOmitted,
		);
		const replacement = await this.buildConfigReplacement(
			entity,
			previousSchema,
			validatedConfig,
			rawConfig,
			clearOmitted,
		);
		const previousReviewConfig = isNew ? null : previousSchema;
		await assertHumanReviewSettingsAllowed(replacement.nextSchema, previousReviewConfig);
		await assertToolGuardrailsAllowed(replacement.nextSchema, previousReviewConfig);
		await this.assertReadableHitlWorkflows(
			replacement.nextSchema,
			previousReviewConfig,
			entity.projectId,
			user,
		);
		await this.validateErrorHandlingWorkflow(
			replacement.nextSchema,
			previousConfig,
			entity.projectId,
			user,
		);
		await this.agentPolicyService.enforceSave(
			entity.projectId,
			isNew ? null : entity.id,
			replacement.nextSchema,
			isNew ? null : previousSchema,
			actor,
		);
		return { validatedConfig, credentialProvider, replacement, existingTaskIds };
	}

	async assertCanSaveDefinition(projectId: string, user: User, action: 'create' | 'update') {
		const projects = await Container.get(ProjectScopeService).getProjectIds(user, [
			'agent:read',
			`agent:${action}`,
		]);
		if (projects !== null && !projects.includes(projectId)) {
			throw new ForbiddenError('You do not have permission to save Agents in this project.');
		}
	}

	/** Use the same body and configuration checks for planning and complete saves. */
	async validateDefinition(
		agentId: string,
		definition: CompleteAgentDefinition,
		previousConfig: AgentJsonConfig | null = null,
	): Promise<CompleteAgentDefinition> {
		const [{ AgentCustomToolsService }, { AgentTaskService }] = await Promise.all([
			import('./agent-custom-tools.service.js'),
			import('./agent-task.service.js'),
		]);
		for (const tool of Object.values(definition.tools)) {
			Container.get(AgentCustomToolsService).validateDescriptor(tool.descriptor);
		}
		const tasks = Container.get(AgentTaskService);
		tasks.validateTasks([...definition.tasks.values()]);
		if (definition.tasks.size > 0) tasks.assertAgentHasConfig(definition.config !== null);
		const prepared = structuredClone(definition);
		if (prepared.config === null) return prepared;
		const result = await this.validateConfig(prepared.config);
		if (!result.valid) throw new UserError(result.error);
		assertSingleConnections(
			Container.get(ChatIntegrationRegistry),
			result.config.integrations ?? [],
		);
		prepared.config = reconcileNativeWebSearch(result.config);
		const reservedToolNameError = findNewReservedToolNameError(prepared.config, previousConfig);
		if (reservedToolNameError) throw new UserError(reservedToolNameError);
		await assertHumanReviewSettingsAllowed(prepared.config, previousConfig);
		await assertToolGuardrailsAllowed(prepared.config, previousConfig);
		this.validateSubAgentRefs(prepared.config.subAgents?.agents ?? [], agentId);
		const [missingBody] = findMissingAgentDefinitionBodies(prepared);
		if (missingBody) {
			throw new UserError(
				`Agent references ${missingBody.kind} asset "${missingBody.id}" without a body.`,
			);
		}
		return prepared;
	}

	/** Complete saves reject missing references. Editor repair must not erase bound content. */
	async prepareDefinition(
		agentId: string,
		definition: CompleteAgentDefinition,
		projectId: string,
		user: User,
		planned: PlannedAgentDestinations = {},
		previousConfig: AgentJsonConfig | null = null,
	) {
		const prepared = await this.validateDefinition(agentId, definition, previousConfig);
		const credentialProvider = createAgentCredentialProvider(
			this.credentialsService,
			projectId,
			user,
		);
		if (prepared.config !== null) {
			const accessibleCredentials = await credentialProvider.list();
			const accessibleIds = new Set(accessibleCredentials.map(({ id }) => id));
			const baseline = await this.normalizeConfigBaseline(previousConfig);
			visitAgentCredentialReferences(prepared.config, ({ id, path, managedToken }) => {
				if (
					id &&
					id !== managedToken &&
					!accessibleIds.has(id) &&
					!isUnchangedCredentialReference(prepared.config, baseline, path, id)
				) {
					throw new UserError(
						`Credential "${id}" at ${path.join('.')} is missing or inaccessible.`,
					);
				}
			});
			await this.assertUsableCredentialChanges(prepared.config, baseline, user);
			if (prepared.config.tools !== undefined) {
				await this.nodeToolAiGatewayService.assignManagedCredentials(
					prepared.config.tools.filter((tool) => tool.enabled !== false),
					new Set(accessibleCredentials.map((credential) => credential.type)),
				);
			}
			await this.validateAgentDestinations(prepared.config, projectId, user, planned);
			await normalizeWorkflowToolRefs(this.workflowRepository, prepared.config, projectId);
			// Check tool names after normalization resolves legacy workflow references.
			const toolNameError =
				findNewReservedToolNameError(prepared.config, previousConfig) ??
				findVectorStoreToolNameError(prepared.config);
			if (toolNameError) throw new UserError(toolNameError);
			await this.validateWorkflowDestinations(prepared.config, projectId, user, planned);
			await this.validateErrorHandlingWorkflow(
				prepared.config,
				previousConfig,
				projectId,
				user,
				planned,
			);
		}
		return { definition: prepared, credentialProvider };
	}

	private async validateAgentDestinations(
		config: AgentJsonConfig,
		projectId: string,
		user: User,
		planned: PlannedAgentDestinations,
	): Promise<void> {
		const ids = (config.subAgents?.agents ?? []).map(({ agentId }) => agentId);
		if (ids.length === 0) return;
		const existing = new Map(
			(await Container.get(AgentRepository).findImportIdOwners(ids)).map((agent) => [
				agent.id,
				agent.projectId,
			]),
		);
		for (const id of ids) {
			if (existing.has(id)) {
				if (existing.get(id) === projectId) continue;
			} else if (planned.agents?.get(id) === projectId) {
				await this.assertCanSaveDefinition(projectId, user, 'create');
				continue;
			}
			throw new UserError(`Subagent "${id}" is missing or inaccessible in this project.`);
		}
	}

	private async validateWorkflowDestinations(
		config: AgentJsonConfig,
		projectId: string,
		user: User,
		planned: PlannedAgentDestinations,
	): Promise<void> {
		const refs = extractAgentWorkflowRefs(config);
		const workflows = await findWorkflowToolWorkflows(
			this.workflowRepository,
			refs,
			projectId,
			true,
		);
		const localIds = refs.map(
			(ref) => workflows.get(ref.workflowId ?? ref.workflow)?.id ?? ref.workflowId,
		);
		if (localIds.some((id) => !id))
			throw new UserError('A workflow tool references a missing workflow.');
		const toolRefIds = new Set(localIds.filter((id): id is string => id !== undefined));
		const ids = new Set(toolRefIds);
		// Tool guardrails ride the approvals module: while it is off, a stale
		// check workflow in stored guardrails must not block the save.
		if (await isHumanReviewEnabled(Container.get(AgentsConfig))) {
			for (const id of extractGuardrailCheckWorkflowIds(config)) ids.add(id);
		}
		for (const interaction of config.hitlConfigurations ?? []) {
			if (interaction.method === 'workflow') ids.add(interaction.workflowId);
		}
		for (const tool of config.tools ?? []) {
			if (tool.type !== 'node') continue;
			const id = getStaticSubworkflowId({
				type: tool.node.nodeType,
				parameters: tool.node.nodeParameters,
			});
			if (id) ids.add(id);
		}
		const errorHandlingWorkflowId = extractErrorHandlingWorkflowId(config);
		if (errorHandlingWorkflowId) ids.add(errorHandlingWorkflowId);
		if (ids.size === 0) return;
		const projectLocal = new Set(ids);
		const finder = Container.get(WorkflowFinderService);
		const readable = await finder.findWorkflowIdsWithScopeForUser([...ids], user, [
			'workflow:read',
		]);
		const local = await finder.findWorkflowIdsWithScopeForUser(
			[...projectLocal],
			user,
			['workflow:read'],
			projectId,
		);

		const existing = await finder.findExistingWorkflowIds([...ids]);
		// Workflow tool references may target a workflow in another project when
		// that workflow has the caller policy "any". These do not need read access.
		const foreignCallableCandidateIds = [
			...toolRefIds,
			...(errorHandlingWorkflowId ? [errorHandlingWorkflowId] : []),
		];
		const foreignCallableIds = new Set(
			(foreignCallableCandidateIds.length > 0
				? await this.workflowRepository.findIdsWithAnyCallerPolicy(foreignCallableCandidateIds)
				: []
			)
				.filter((row) => row.ownerProjectId !== projectId)
				.map((row) => row.id),
		);
		for (const id of ids) {
			if (readable.has(id) && (!projectLocal.has(id) || local.has(id))) continue;
			// Allow workflow tool references to workflows that are callable from any project, even without explicit read access.
			if (toolRefIds.has(id) && foreignCallableIds.has(id)) continue;
			if (id === errorHandlingWorkflowId && foreignCallableIds.has(id) && readable.has(id))
				continue;
			const destination = planned.workflows?.get(id);
			if (
				!existing.has(id) &&
				destination &&
				(!projectLocal.has(id) || destination === projectId)
			) {
				const projects = await Container.get(ProjectScopeService).getProjectIds(user, [
					'workflow:read',
					'workflow:create',
				]);
				if (projects === null || projects.includes(destination)) continue;
			}
			throw new UserError(`Workflow "${id}" is missing or inaccessible.`);
		}
	}

	/**
	 * A newly selected error workflow must be published and contain an enabled
	 * Error Trigger. An unchanged id stays saveable even if the target later
	 * becomes stale. A workflow that the import plan still creates is not
	 * published yet; destination checks still apply, and publish validates the
	 * published target.
	 */
	private async validateErrorHandlingWorkflow(
		config: AgentJsonConfig,
		previousConfig: AgentJsonConfig | null,
		projectId: string,
		user: User,
		planned: PlannedAgentDestinations = {},
	): Promise<void> {
		const workflowId = extractErrorHandlingWorkflowId(config);
		if (!workflowId) return;
		if (workflowId === extractErrorHandlingWorkflowId(previousConfig)) return;
		if (planned.workflows?.has(workflowId)) return;

		const problem = await Container.get(ErrorWorkflowValidationService).findProblemForAgent({
			errorWorkflowId: workflowId,
			parentProjectId: projectId,
			user,
		});
		if (!problem) return;
		if (problem.reason === 'not-found') {
			throw new UserError(`Workflow "${workflowId}" is missing or inaccessible.`);
		}
		if (problem.reason === 'not-published') {
			throw new UserError(`Workflow "${problem.name}" is not published.`);
		}
		if (problem.reason === 'no-error-trigger') {
			throw new UserError(`Workflow "${problem.name}" has no enabled Error Trigger.`);
		}
		if (problem.reason === 'caller-policy') {
			throw new UserError(`Workflow "${problem.name}" cannot be called by this agent.`);
		}
	}

	/**
	 * A user needs read access in this project to each workflow that a human review
	 * configuration adds. Workflows that the stored config already uses stay allowed.
	 */
	private async assertReadableHitlWorkflows(
		next: AgentJsonConfig,
		previous: AgentJsonConfig | null,
		projectId: string,
		user: User,
	): Promise<void> {
		const previousIds = new Set(hitlWorkflowIds(previous));
		const ids = [...new Set(hitlWorkflowIds(next))].filter((id) => !previousIds.has(id));
		if (ids.length === 0) return;
		const readable = await Container.get(WorkflowFinderService).findWorkflowIdsWithScopeForUser(
			ids,
			user,
			['workflow:read'],
			projectId,
		);
		const missing = ids.find((id) => !readable.has(id));
		if (missing) throw new UserError(`Workflow "${missing}" is missing or inaccessible.`);
	}

	/** Apply schema defaults to a stored config so defaults do not count as changes. */
	private async normalizeConfigBaseline(previous: unknown): Promise<unknown> {
		if (!previous) return previous;
		const normalized = await this.validateConfig(previous);
		return normalized.valid ? normalized.config : previous;
	}

	/**
	 * Reading a credential does not grant its use. A user may keep a credential
	 * that the config already holds, but needs usage rights to add one or to
	 * change the entry that holds it.
	 */
	private async assertUsableCredentialChanges(next: unknown, baseline: unknown, user: User) {
		for (const id of findChangedCredentialReferences(next, baseline)) {
			if (!(await findUsableMcpCredential(this.credentialsFinderService, id, user))) {
				throw new UserError(`Credential "${id}" is missing or inaccessible.`);
			}
		}
	}

	/** Returns the IDs of `credentialIds` that the user may use, not only read. */
	async filterUsableCredentialIds(credentialIds: Iterable<string>, user: User) {
		const usable = new Set<string>();
		for (const id of credentialIds) {
			if (await findUsableMcpCredential(this.credentialsFinderService, id, user)) usable.add(id);
		}
		return usable;
	}

	async prepareConfig(config: unknown, projectId: string, user: User, previousBaseline?: unknown) {
		const credentialProvider = createAgentCredentialProvider(
			this.credentialsService,
			projectId,
			user,
		);
		const accessibleCredentials = await credentialProvider.list();
		const accessibleCredentialIds = new Set(
			accessibleCredentials.map((credential) => credential.id),
		);
		const sanitizedBaseConfig = sanitizeAgentJsonConfig(config);
		const parsedNext = previousBaseline
			? AgentJsonConfigSchema.safeParse(sanitizedBaseConfig)
			: undefined;
		const sanitizedConfig = sanitizeUnknownAgentCredentials(
			sanitizedBaseConfig,
			accessibleCredentialIds,
			previousBaseline,
			parsedNext?.success ? parsedNext.data : sanitizedBaseConfig,
		);

		const result = await this.validateConfig(sanitizedConfig);
		if (!result.valid) {
			throw new UserError(`Invalid agent config: ${result.error}`);
		}

		// Keep persisted provider tools consistent with the web-search settings.
		const validatedConfig = reconcileNativeWebSearch(result.config);

		if (validatedConfig.tools !== undefined) {
			await this.nodeToolAiGatewayService.assignManagedCredentials(
				validatedConfig.tools.filter((tool) => tool.enabled !== false),
				new Set(accessibleCredentials.map((credential) => credential.type)),
			);
		}
		await normalizeWorkflowToolRefs(this.workflowRepository, validatedConfig, projectId);
		// Check tool names after normalization resolves legacy workflow references.
		const toolNameError = findVectorStoreToolNameError(validatedConfig);
		if (toolNameError) throw new UserError(`Invalid agent config: ${toolNameError}`);

		return { validatedConfig, credentialProvider };
	}

	/** Validate the config shape and the node tool schemas. */
	async validateConfig(
		raw: unknown,
	): Promise<{ valid: true; config: AgentJsonConfig } | { valid: false; error: string }> {
		if (hasNodeToolInputSchema(raw)) {
			return { valid: false, error: 'Node tool configs must not include inputSchema.' };
		}

		const parsed = AgentJsonConfigSchema.safeParse(sanitizeAgentJsonConfig(raw));
		if (!parsed.success) {
			return { valid: false, error: formatAgentConfigZodError(parsed.error) };
		}

		const config = parsed.data;

		const reservedToolCollisions = findReservedToolCatalogNameCollisions(config);
		if (reservedToolCollisions.length > 0) {
			return {
				valid: false,
				error: `Tool name is reserved for the tool catalog: ${reservedToolCollisions.map(({ name }) => name).join(', ')}`,
			};
		}

		const toolNameCollisions = findVectorStoreToolNameCollisions(config);
		if (toolNameCollisions.length > 0) {
			return {
				valid: false,
				error: `Vector store tool name collides with an existing tool: ${toolNameCollisions.join(', ')}`,
			};
		}

		try {
			validateNodeToolExpressions(config.tools);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				valid: false,
				error: `Invalid $fromAI expression in node tool config: ${message}`,
			};
		}

		const urlViolations = findHttpRequestToolUrlFromAiViolations(config.tools).filter(
			({ toolIndex }) => config.tools?.[toolIndex].enabled !== false,
		);
		if (urlViolations.length > 0) {
			return {
				valid: false,
				error: urlViolations
					.map(
						({ toolName, path }) =>
							`HTTP Request tool "${toolName}" cannot use $fromAI in ${path}. Enter a fixed URL.`,
					)
					.join('\n'),
			};
		}

		const nodeError = await validateNodeToolConfigs(config.tools);
		if (nodeError) {
			return { valid: false, error: nodeError };
		}

		return { valid: true, config };
	}

	private async buildConfigReplacement(
		entity: ProjectAgent,
		previousSchema: AgentJsonConfig | null,
		validatedConfig: AgentJsonConfig,
		rawConfig: unknown,
		clearOmitted: boolean,
	): Promise<ConfigReplacement> {
		const previousIntegrations = entity.integrations ?? [];
		const { schemaConfig, integrations } = decomposeJsonConfig(validatedConfig);
		const nextIntegrations = writesField(validatedConfig, 'integrations', clearOmitted)
			? integrations
			: previousIntegrations;
		const nextSchema = this.mergeConfigSchema(
			schemaConfig,
			previousSchema,
			rawConfig,
			clearOmitted,
		);
		if (nextSchema.skills !== undefined) {
			nextSchema.skills = await this.agentSkillRefs.effectiveDraftRefs(
				entity,
				nextSchema.skills,
				{},
			);
		}
		const changedParts = diffAgentConfigParts(
			previousSchema,
			nextSchema,
			previousIntegrations,
			nextIntegrations,
		);
		const changedSettings = diffAgentConfigSettings(previousSchema, nextSchema);
		return {
			nextSchema,
			nextIntegrations,
			previousIntegrations,
			changedParts,
			changedSettings,
		};
	}

	private mergeConfigSchema(
		decomposedSchema: AgentJsonConfig,
		previousSchema: AgentJsonConfig | null,
		config: unknown,
		clearOmitted: boolean,
	): AgentJsonConfig {
		const nextSchema: AgentJsonConfig = {
			...previousSchema,
			name: decomposedSchema.name,
			model: decomposedSchema.model,
			instructions: decomposedSchema.instructions,
		};
		for (const field of OPTIONAL_SCHEMA_FIELDS) {
			applyOptionalField(nextSchema, decomposedSchema, field, clearOmitted);
		}

		// Under clearOmittedOptionalFields an omitted gradient is a deliberate
		// removal, so the schema default wins instead of the previous gradient.
		if (decomposedSchema.personalisation !== undefined && !clearOmitted) {
			nextSchema.personalisation = mergePersonalisationWithPreviousGradient(
				decomposedSchema.personalisation,
				previousSchema,
				config,
			);
		}

		// Trimmed by the schema; an empty string clears the stored value.
		if (decomposedSchema.description === '') delete nextSchema.description;
		// Agents no longer use a separate deployment name. Older configs still
		// carry it, so drop it here rather than keep it from `previousSchema`.
		Reflect.deleteProperty(nextSchema, 'modelDeploymentName');
		return nextSchema;
	}

	private async reconcileConfigReferences(
		entity: ProjectAgent,
		previousSchema: AgentJsonConfig | null,
		config: AgentJsonConfig,
		clearOmitted: boolean,
	) {
		const existingTaskIds = writesField(config, 'tasks', clearOmitted)
			? (await this.agentTaskRepository.findByAgentId(entity.id)).map((task) => task.id)
			: [];
		pruneMissingConfigReferences(config, previousSchema, {
			tools: entity.tools ?? {},
			taskIds: new Set(existingTaskIds),
		});
		const resolvedSubAgents = await this.reconcileSubAgentReferences(config, entity);
		this.validateSubAgentRefs(resolvedSubAgents, entity.id);
		return existingTaskIds;
	}

	private async reconcileSubAgentReferences(
		config: AgentJsonConfig,
		entity: ProjectAgent,
	): Promise<ResolvedSubAgentRef[]> {
		if (config.subAgents?.agents !== undefined) {
			const existingAgentIds = new Set(
				(entity.schema?.subAgents?.agents ?? []).map((ref) => ref.agentId),
			);
			const resolvedSubAgents = await resolveUniqueSubAgents({
				refs: config.subAgents.agents,
				projectId: entity.projectId,
				agentRepository: this.agentRepository,
			});
			config.subAgents.agents = resolvedSubAgents
				.filter(({ agentId, agent }) => existingAgentIds.has(agentId) || agent !== null)
				.map(({ agent: _agent, ...ref }) => ref);
			return resolvedSubAgents;
		}

		return [];
	}

	validateSubAgentRefs(resolvedSubAgents: Array<{ agentId: string }>, ownerAgentId: string) {
		for (const { agentId } of resolvedSubAgents) {
			if (agentId === ownerAgentId) {
				throw new UserError('Invalid agent config: An agent cannot use itself as a subagent');
			}
		}
	}
}

function hasNodeToolInputSchema(raw: unknown): boolean {
	if (!isRecord(raw) || !Array.isArray(raw.tools)) return false;

	return raw.tools.some((tool) => isRecord(tool) && tool.type === 'node' && 'inputSchema' in tool);
}

function mergePersonalisationWithPreviousGradient(
	personalisation: AgentJsonConfig['personalisation'],
	previousSchema: AgentJsonConfig | null,
	rawConfig: unknown,
): AgentJsonConfig['personalisation'] {
	if (!personalisation || !isRecord(rawConfig) || !isRecord(rawConfig.personalisation)) {
		return personalisation;
	}

	if (rawConfig.personalisation.gradient !== undefined) return personalisation;

	const previousGradient = previousSchema?.personalisation?.gradient;
	if (!previousGradient) return personalisation;

	return {
		...personalisation,
		gradient: previousGradient,
	};
}

function hitlWorkflowIds(config: AgentJsonConfig | null): string[] {
	return (config?.hitlConfigurations ?? []).flatMap((configuration) =>
		configuration.method === 'workflow' ? [configuration.workflowId] : [],
	);
}

type AgentJsonTool = NonNullable<AgentJsonConfig['tools']>[number];

function toolReviewKey(tool: AgentJsonTool): string {
	if (tool.type === 'custom') return `custom:${tool.id}`;
	if (tool.type === 'workflow') return `workflow:${tool.workflowId ?? tool.workflow}`;
	return `node:${tool.name}`;
}

/** The parts of a config that need the human review feature. */
function humanReviewSettings(config: AgentJsonConfig | null) {
	const configurationRoutes = <T extends { approvalRoute?: AgentJsonTool['approvalRoute'] }>(
		items: T[] | undefined,
		key: (item: T) => string,
	) =>
		Object.fromEntries(
			(items ?? []).flatMap((item) =>
				item.approvalRoute?.type === 'configuration'
					? [[key(item), item.approvalRoute] as const]
					: [],
			),
		);
	return {
		hitlConfigurations: Object.fromEntries(
			(config?.hitlConfigurations ?? []).map((configuration) => [configuration.id, configuration]),
		),
		tools: configurationRoutes(config?.tools, toolReviewKey),
		mcpServers: configurationRoutes(config?.mcpServers, (server) => server.name),
	};
}

/**
 * With human review off, a save must not add or change review settings.
 * Review settings that the stored config already holds do not block other edits,
 * and a save can remove them.
 */
export async function assertHumanReviewSettingsAllowed(
	next: AgentJsonConfig,
	previous: AgentJsonConfig | null,
): Promise<void> {
	if (await isHumanReviewEnabled(Container.get(AgentsConfig))) return;
	const before = humanReviewSettings(previous);
	const after = humanReviewSettings(next);
	const unchanged = (['hitlConfigurations', 'tools', 'mcpServers'] as const).every((group) =>
		Object.entries(after[group]).every(([key, value]) => isEqual(value, before[group][key])),
	);
	if (!unchanged) throw new UserError('Human review is not enabled on this instance');
}

/**
 * With the approvals module off, a save must not add or change tool
 * guardrails. Guardrails the stored config already holds do not block other
 * edits, and a save can remove them.
 */
export async function assertToolGuardrailsAllowed(
	next: AgentJsonConfig,
	previous: AgentJsonConfig | null,
): Promise<void> {
	if (await isHumanReviewEnabled(Container.get(AgentsConfig))) return;
	const before = new Map(
		(previous?.config?.guardrails?.tools ?? []).map((guardrail) => [guardrail.id, guardrail]),
	);
	const unchanged = (next.config?.guardrails?.tools ?? []).every((guardrail) => {
		const existing = before.get(guardrail.id);
		return existing !== undefined && isEqual(guardrail, existing);
	});
	if (!unchanged) throw new UserError('Tool guardrails are not enabled on this instance');
}

const OPTIONAL_SCHEMA_FIELDS = [
	'credential',
	'description',
	'personalisation',
	'memory',
	'subAgents',
	'tools',
	'skills',
	'tasks',
	'providerTools',
	'config',
	'mcpServers',
	'vectorStores',
	'hitlConfigurations',
] as const;

/**
 * Whether a write decides `field`. A sent value always does. An omitted field
 * does only when the write clears omitted fields; otherwise it keeps the stored value.
 */
export function writesField(
	config: AgentJsonConfig,
	field: keyof AgentJsonConfig,
	clearOmitted: boolean,
): boolean {
	return config[field] !== undefined || clearOmitted;
}

function applyOptionalField<K extends keyof AgentJsonConfig>(
	target: AgentJsonConfig,
	submitted: AgentJsonConfig,
	field: K,
	clearOmitted: boolean,
): void {
	if (!writesField(submitted, field, clearOmitted)) return;
	if (submitted[field] === undefined) delete target[field];
	else target[field] = submitted[field];
}
