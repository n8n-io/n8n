import {
	Agent,
	createObservationLogObserveFn,
	createObservationLogReflectFn,
	extendRuntimeSkillSource,
	Memory,
	providerTools,
} from '@n8n/agents';
import {
	NATIVE_WEB_SEARCH_DEFAULTS_BY_PROVIDER,
	SPLIT_BUILDER_TOOLS,
	supportsInstanceAiNativeSearch,
} from '@n8n/api-types';

import { applyAgentOutputLimit } from './apply-agent-output-limit';
import { applyAgentThinking } from './apply-agent-thinking';
import {
	addSafeMcpTools,
	createClaimedToolNames,
	type McpToolNameValidationError,
} from './mcp-tool-name-validation';
import { resolveModelIdString, resolveModelProvider } from './model-config-identity';
import { applyApprovalReview } from '../approval-review/approval-review';
import { holdProbeTelemetry } from '../approval-review/probe-telemetry';
import { listConnectedMcpServices } from '../mcp/connected-mcp-services';
import { getVersionedSystemPrompt, resolvePromptProfile } from '../prompts/prompt-profiles';
import { createInstanceAiContextCueProvider } from '../skills/context-cues';
import { createToolRegistry, mergeToolRegistries, toolRegistryValues } from '../tool-registry';
import {
	createOrchestratorDomainTools,
	createOrchestrationTools,
	getActiveOrchestratorDomainToolNames,
} from '../tools';
import { createToolsFromLocalMcpServer } from '../tools/create-tools-from-mcp-server';
import {
	ALWAYS_LOADED_TOOL_NAMES,
	DOMAIN_TOOL_IDS,
	getMcpToolGroup,
	getToolGroup,
	getToolGroupDescription,
} from '../tools/tool-ids';
import { isSetupPanelEnabled } from '../tools/workflows/setup-items';
import {
	buildAgentTraceInputs,
	mergeTraceRunInputs,
	modelIdTraceMetadata,
	setTraceApprovalMode,
	setTraceModelId,
	setTracePromptVersion,
} from '../tracing/langsmith-tracing';
import type {
	CreateInstanceAgentOptions,
	InstanceAiContext,
	InstanceAiToolRegistry,
	ModelConfig,
} from '../types';
import { withModalSession } from '../utils/modal-session';

function resolveModalSessionModelId(
	modelId: ModelConfig,
	context: InstanceAiContext,
	orchestrationThreadId: string | undefined,
): ModelConfig {
	const threadId = [context.threadId, orchestrationThreadId]
		.map((value) => value?.trim())
		.find((value): value is string => value !== undefined && value.length > 0);
	if (!threadId) return modelId;

	const stickyModelId = withModalSession(modelId, threadId);
	if (stickyModelId === modelId) return modelId;

	context.modelId = stickyModelId;
	return stickyModelId;
}

// ── Agent factory ───────────────────────────────────────────────────────────

function splitDeferredTools(tools: InstanceAiToolRegistry) {
	const coreTools = createToolRegistry();
	const deferredTools = createToolRegistry();

	for (const [name, tool] of tools) {
		if (ALWAYS_LOADED_TOOL_NAMES.has(name)) {
			coreTools.set(name, tool);
		} else {
			deferredTools.set(name, tool);
		}
	}

	return { coreTools, deferredTools };
}

function nativeSearchTool(model: ModelConfig, context: InstanceAiContext) {
	if (!context.nativeWebSearch || context.permissions?.webSearch !== 'always_allow') return;
	const provider = resolveModelProvider(model);
	const id = resolveModelIdString(model);
	if (!provider || !id || !supportsInstanceAiNativeSearch(provider, id.slice(id.indexOf('/') + 1)))
		return;
	if (provider === 'anthropic')
		return providerTools.anthropicWebSearch(NATIVE_WEB_SEARCH_DEFAULTS_BY_PROVIDER.anthropic.args);
	if (provider === 'openai')
		return providerTools.openaiWebSearch(NATIVE_WEB_SEARCH_DEFAULTS_BY_PROVIDER.openai.args);
	return;
}

export async function createInstanceAgent(
	options: CreateInstanceAgentOptions,
): Promise<{ agent: Agent; mcpConnectionFailures: Array<{ server: string; error: string }> }> {
	const {
		modelId: rawModelId,
		context,
		orchestrationContext,
		mcpServers = [],
		mcpManager,
		memoryConfig,
	} = options;

	const modelId = resolveModalSessionModelId(rawModelId, context, orchestrationContext?.threadId);
	if (orchestrationContext && orchestrationContext.modelId !== modelId) {
		orchestrationContext.modelId = modelId;
	}

	// Thread the trace handle in so domain tools (e.g. workflow_builder_build_workflow) can emit
	// explicit child runs that land on the active trace — orchestration tools
	// (e.g. verify) already get it via OrchestrationContext.
	const domainContext: InstanceAiContext = {
		...context,
		tracing: orchestrationContext?.tracing,
		// Auto mode holds the telemetry of its review probe until the card shows.
		...(context.approvalReviewer && context.trackTelemetry
			? { trackTelemetry: holdProbeTelemetry(context.trackTelemetry) }
			: {}),
	};
	if (orchestrationContext) {
		orchestrationContext.domainContext = domainContext;
	}
	// Load MCP tools (cached by config hash inside the manager — only spawns
	// processes / opens connections on first call or config change). The manager
	// returns per-server connection failures alongside the tools so they travel
	// with this call (not shared mutable state) — concurrent runs with different
	// configs can't read each other's failures.
	const { tools: mcpTools, connectionFailures: managerMcpFailures } =
		await mcpManager.getRegularTools(mcpServers, context.logger, context.permissions, {
			enforceAdminPermissions: context.enforceAdminMcpPermissions === true,
		});
	// Map manager-reported connection failures to the generic SDK event type so
	// the runtime can inject a model-facing note into the orchestrator's system
	// message. The adapter owns the n8n-specific server config → plain SDK event
	// translation; the SDK runtime does the rest.
	const mcpConnectionFailures = managerMcpFailures.map((f) => ({
		server: f.server.name,
		error: f.error,
	}));
	const browserCredentialSetup = context.browserCredentialSetup;
	const rawLocalMcpTools = context.localMcpServer
		? createToolsFromLocalMcpServer({
				server: context.localMcpServer,
				logger: context.logger,
				onCredentialCreateResult: browserCredentialSetup
					? (credentialType, outcome) => {
							if (outcome.ok) browserCredentialSetup.markCreated(credentialType);
							else browserCredentialSetup.markCreateFailed(credentialType, outcome.errorCode);
						}
					: undefined,
			})
		: createToolRegistry();

	const warnSkippedMcpTool = (error: McpToolNameValidationError) => {
		context.logger.warn('Skipped MCP tool with unsafe name', {
			toolName: error.toolName,
			source: error.source,
			reason: error.message,
		});
	};

	// Build orchestration tools — orchestrator-only.
	const orchestrationTools = orchestrationContext
		? createOrchestrationTools(orchestrationContext)
		: createToolRegistry();

	// Keep MCP tools from shadowing domain or orchestration tools. Former split tool
	// names stay reserved so persisted calls still resolve through their legacy actions.
	const search = orchestrationContext?.disabledToolNames?.has(DOMAIN_TOOL_IDS.RESEARCH)
		? undefined
		: nativeSearchTool(modelId, domainContext);
	const reservedToolNames = new Set<string>([
		...(search ? [search.name, 'web_search'] : []),
		...getActiveOrchestratorDomainToolNames(domainContext),
		...orchestrationTools.keys(),
		...Object.keys(SPLIT_BUILDER_TOOLS),
	]);

	const claimedOrchestratorToolNames = createClaimedToolNames(reservedToolNames);
	const safeLocalMcpTools = createToolRegistry();
	addSafeMcpTools(safeLocalMcpTools, rawLocalMcpTools, {
		source: 'Browser Use MCP',
		claimedToolNames: claimedOrchestratorToolNames,
		warn: warnSkippedMcpTool,
	});
	const safeMcpTools = createToolRegistry();
	addSafeMcpTools(safeMcpTools, mcpTools, {
		source: 'external MCP',
		claimedToolNames: claimedOrchestratorToolNames,
		warn: warnSkippedMcpTool,
	});
	if (orchestrationContext) {
		const builderMcpTools = mergeToolRegistries(safeLocalMcpTools, safeMcpTools);
		if (builderMcpTools.size > 0) orchestrationContext.mcpTools = builderMcpTools;
	}

	domainContext.connectedMcpServices = listConnectedMcpServices(mcpServers, safeMcpTools);
	const orchestratorDomainTools = createOrchestratorDomainTools(domainContext);

	const allOrchestratorTools = mergeToolRegistries(
		orchestratorDomainTools,
		orchestrationTools,
		safeLocalMcpTools,
		safeMcpTools,
	);
	for (const name of orchestrationContext?.disabledToolNames ?? [])
		allOrchestratorTools.delete(name);
	const reviewedOrchestratorTools = applyApprovalReview(allOrchestratorTools, domainContext);
	const tracedOrchestratorTools =
		orchestrationContext?.tracing?.wrapTools(reviewedOrchestratorTools, {
			agentRole: 'orchestrator',
			tags: ['orchestrator'],
		}) ?? reviewedOrchestratorTools;
	const { coreTools, deferredTools } = splitDeferredTools(tracedOrchestratorTools);
	const hasDeferrableTools = !options.disableDeferredTools && deferredTools.size > 0;
	const hasDeferredExternalMcpTools =
		hasDeferrableTools && Array.from(safeMcpTools.keys()).some((name) => deferredTools.has(name));
	const runtimeTools = hasDeferrableTools ? coreTools : tracedOrchestratorTools;
	const systemPrompt = getVersionedSystemPrompt(
		orchestrationContext?.promptConfiguration?.systemPromptVersion ??
			resolvePromptProfile({}).profile.systemPromptVersion,
		{
			browserUseState: context.browserUseState,
			toolSearchEnabled: hasDeferrableTools,
			mcpToolSearchEnabled: hasDeferredExternalMcpTools,
			licenseHints: context.licenseHints,
			branchReadOnly: context.branchReadOnly,
			parameterValuesHidden: context.allowSendingParameterValues === false,
			projectId: context.projectId,
			// Presence of the service IS the experiment gate — the host only wires it
			// for flagged-in users on project-bound runs.
			conversationHistoryEnabled: Boolean(context.conversationHistoryService),
			preferenceSavingEnabled: Boolean(context.aiPreferenceService),
			skillManagementEnabled: Boolean(context.skillService),
			customMcpServersEnabled: Boolean(context.customMcpServerService),
			mcpRegistryEnabled:
				orchestratorDomainTools.has(DOMAIN_TOOL_IDS.MCP_SERVERS) &&
				allOrchestratorTools.has(DOMAIN_TOOL_IDS.MCP_SERVERS),
			agentArchiveEnabled:
				orchestratorDomainTools.has(DOMAIN_TOOL_IDS.ARCHIVE_AGENT) &&
				allOrchestratorTools.has(DOMAIN_TOOL_IDS.ARCHIVE_AGENT),
			// The host only sets `startCloudBrowserTask` when the cloud browser is enabled for the instance.
			cloudBrowserEnabled: Boolean(orchestrationContext?.startCloudBrowserTask),
			setupPanelEnabled: isSetupPanelEnabled(context),
			// After the skill filter, so a disabled tool is not named in the prompt.
			fileImportEnabled: allOrchestratorTools.has(DOMAIN_TOOL_IDS.IMPORT_FILES),
			fileListingEnabled: allOrchestratorTools.has(DOMAIN_TOOL_IDS.LIST_FILES),
			fileSharingEnabled: allOrchestratorTools.has(DOMAIN_TOOL_IDS.SHARE_FILES),
			fileViewingEnabled: allOrchestratorTools.has(DOMAIN_TOOL_IDS.VIEW_FILE),
			feedbackToolEnabled: allOrchestratorTools.has(DOMAIN_TOOL_IDS.SEND_FEEDBACK),
			engineSetup: context.engineSetup,
			workspaceRoot:
				orchestrationContext?.workspace && orchestrationContext.workspaceRoot
					? orchestrationContext.workspaceRoot
					: undefined,
			sandboxNetworkAccessDisabled: orchestrationContext?.sandboxNetworkAccessDisabled,
		},
	);

	setTracePromptVersion(
		orchestrationContext?.tracing,
		orchestrationContext?.promptConfiguration?.version,
	);
	setTraceModelId(orchestrationContext?.tracing, modelId);
	setTraceApprovalMode(orchestrationContext?.tracing, context.approvalMode);
	const functionId = 'instance-ai.orchestrator';
	const telemetry = orchestrationContext?.tracing?.getTelemetry?.({
		agentRole: 'orchestrator',
		functionId,
		executionMode: 'foreground',
		metadata: modelIdTraceMetadata(modelId),
	});
	const agent = new Agent('n8n-instance-agent')
		.model(modelId)
		.instructions(systemPrompt, {
			providerOptions: {
				anthropic: { cacheControl: { type: 'ephemeral' } },
			},
		})
		.tool(toolRegistryValues(runtimeTools))
		.checkpoint(options.checkpointStore ?? 'memory');
	if (search) agent.providerTool(search);
	if (mcpConnectionFailures.length > 0) {
		agent.mcpConnectionFailures(mcpConnectionFailures);
	}
	if (options.modelFetch) agent.modelFetch(options.modelFetch);
	if (options.requestLabels) agent.functionId(functionId);
	if (options.thinkingEnabled !== false) {
		applyAgentThinking(agent, modelId);
	}
	applyAgentOutputLimit(agent, modelId, options.maxOutputTokens);
	if (hasDeferrableTools) {
		// Tool catalog mode keeps the toolset fixed for the whole run, so the prompt cache
		// survives, and a deferred tool costs one call_tool call instead of a load step.
		agent.toolDeferral({ mode: 'tool-catalog' });
		// MCP tools are listed under their server and n8n tools under their resource
		// (workflows, data_tables, agents, ...), so the model can browse one area
		// with find_tools({ group }) instead of searching the whole set.
		const toolsByGroup = new Map<string | undefined, InstanceAiToolRegistry>();
		const groupDescriptions = new Map<string, string>();
		for (const [name, tool] of deferredTools) {
			let group: string | undefined;
			if (tool.mcpServerName) {
				group = getMcpToolGroup(tool.mcpServerName);
				groupDescriptions.set(group, `tools from the ${tool.mcpServerName} MCP server`);
			} else {
				group = getToolGroup(name);
				const description = group ? getToolGroupDescription(group) : undefined;
				if (group && description) groupDescriptions.set(group, description);
			}
			const groupTools = toolsByGroup.get(group) ?? createToolRegistry();
			groupTools.set(name, tool);
			toolsByGroup.set(group, groupTools);
		}
		for (const [group, groupTools] of toolsByGroup) {
			const groupDescription = group ? groupDescriptions.get(group) : undefined;
			agent.deferredTool(
				toolRegistryValues(groupTools),
				group ? { group, groupDescription } : undefined,
			);
		}
	}
	// The agents module owns the builder skills that are generated from its config schema.
	const builderSkills = context.builderDelegate?.getRuntimeSkills() ?? [];
	const baseSkills = orchestrationContext?.skills;
	const skills =
		baseSkills && builderSkills.length > 0
			? extendRuntimeSkillSource(baseSkills, builderSkills)
			: baseSkills;
	if (telemetry) {
		agent.telemetry(telemetry);
	}
	if (orchestrationContext?.workspace) agent.workspace(orchestrationContext.workspace);
	if (skills) {
		agent.skills(skills);
		agent.contextCueProvider(createInstanceAiContextCueProvider(context.engineSetup));
	}

	if (options.memory) {
		const mem = new Memory().storage(options.memory);

		if (memoryConfig.observationalMemory) {
			const {
				observerThresholdTokens,
				reflectorThresholdTokens,
				midRunObservation,
				policy,
				onTaskUsage,
				model: memoryModel,
			} = memoryConfig.observationalMemory;
			const taskModel = memoryModel ?? modelId;
			mem.observationalMemory({
				observerThresholdTokens,
				reflectorThresholdTokens,
				...(midRunObservation !== undefined ? { midRunObservation } : {}),
				...policy,
				...(onTaskUsage || memoryModel
					? {
							observe: createObservationLogObserveFn(taskModel, { onUsage: onTaskUsage }),
							reflect: createObservationLogReflectFn(taskModel, { onUsage: onTaskUsage }),
						}
					: {}),
			});
		}

		if (memoryConfig.titleGeneration) {
			mem.titleGeneration({ ...memoryConfig.titleGeneration });
		}

		agent.memory(mem);
	}
	if (options.onMemoryTaskEvent) {
		agent.memoryTaskObserver(options.onMemoryTaskEvent);
	}
	mergeTraceRunInputs(
		orchestrationContext?.tracing?.actorRun,
		buildAgentTraceInputs({
			systemPrompt,
			promptConfiguration: orchestrationContext?.promptConfiguration,
			tools: runtimeTools,
			deferredTools: hasDeferrableTools ? deferredTools : undefined,
			modelId,
			memory: options.memory
				? {
						...(memoryConfig.observationalMemory
							? {
									observationalMemory: {
										enabled: true,
										observerThresholdTokens:
											memoryConfig.observationalMemory.observerThresholdTokens,
										reflectorThresholdTokens:
											memoryConfig.observationalMemory.reflectorThresholdTokens,
									},
								}
							: {}),
					}
				: undefined,
			toolSearchEnabled: hasDeferrableTools,
			inputProcessors: hasDeferrableTools ? ['ToolCatalog'] : undefined,
			skills: skills?.registry,
		}),
	);

	return { agent, mcpConnectionFailures };
}
