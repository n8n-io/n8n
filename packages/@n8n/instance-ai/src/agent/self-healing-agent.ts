import {
	Agent,
	Memory,
	Tool,
	type CheckpointStore,
	type FetchFn,
	type ObservationLogObserverMemory,
} from '@n8n/agents';
import { isRecord } from '@n8n/utils/is-record';

import { applyAgentOutputLimit } from './apply-agent-output-limit';
import { applyAgentThinking } from './apply-agent-thinking';
import { getSandboxWorkspaceSection, UNTRUSTED_CONTENT_DOCTRINE } from './shared-prompts';
import { getSelfHealingWorkflowEngineSection } from './workflow-engine-prompt';
import {
	SELF_HEALING_PROFILE_VERSION,
	selfHealingCandidateInputSchema,
	selfHealingOutputSchema,
	type SelfHealingCandidateVerifier,
	type SelfHealingOutput,
} from '../self-healing';
import { SELF_HEALING_PROMPT } from '../self-healing/self-healing.prompt';
import { createToolRegistryFromTools, toolRegistryValues } from '../tool-registry';
import { createDataTableTools } from '../tools/data-tables.tool';
import { createExecutionTools } from '../tools/executions.tool';
import { createN8nDocsTool } from '../tools/n8n-docs.tool';
import { createGetNodeTypesTool, createSearchNodesTool } from '../tools/nodes.tool';
import { createResearchTool } from '../tools/research.tool';
import { createWorkflowTools } from '../tools/workflows.tool';
import {
	buildAgentTraceInputs,
	mergeTraceRunInputs,
	modelIdTraceMetadata,
	setTraceModelId,
	setTracePromptVersion,
} from '../tracing/langsmith-tracing';
import type { InstanceAiContext, ModelConfig } from '../types';
import { withModalSession } from '../utils/modal-session';
import { createLazyRuntimeWorkspace } from '../workspace/lazy-runtime-workspace';

export interface CreateSelfHealingAgentOptions {
	modelId: ModelConfig;
	context: InstanceAiContext;
	verifyCandidate: SelfHealingCandidateVerifier;
	submitInvestigation: (
		output: SelfHealingOutput,
	) => { accepted: true } | { accepted: false; error: string };
	persistence?: {
		memory: ObservationLogObserverMemory;
		checkpointStore: CheckpointStore;
	};
	abortSignal?: AbortSignal;
	thinkingEnabled?: boolean;
	/** Output token limit of each model call (`N8N_INSTANCE_AI_MAX_OUTPUT_TOKENS`). Zero is automatic. */
	maxOutputTokens?: number;
	modelFetch?: FetchFn;
	/** Send the `x-n8n-function-id` header on model calls (`N8N_INSTANCE_AI_MODEL_REQUEST_LABELS`). */
	requestLabels?: boolean;
}

const SOURCE_GUIDANCE =
	'Open a workflow as source before you edit it. ' +
	'Reads of a workflow that you can change return its captured baseline. ' +
	'Use workspace_read_file and workspace_str_replace_file, then verify_candidate. ' +
	'Use other workflows for context only. Do not edit them.';

function createSelfHealingTools(
	context: InstanceAiContext,
	{ verifyCandidate, submitInvestigation, abortSignal }: CreateSelfHealingAgentOptions,
) {
	return createToolRegistryFromTools([
		...createWorkflowTools(context, {
			allowedActions: ['get', 'get-as-code'],
			sourceGuidance: SOURCE_GUIDANCE,
		}),
		...createExecutionTools(context, {
			allowedActions: ['list', 'get', 'debug', 'get-node-output', 'get-resolved-node-parameters'],
		}),
		...createDataTableTools(context, {
			allowedActions: ['list', 'schema', 'query'],
			skillGuidance: false,
		}),
		createSearchNodesTool(context, { askUser: false }),
		createGetNodeTypesTool(context, { skillHints: false, askUser: false }),
		createN8nDocsTool(context),
		createResearchTool(context),
		new Tool('submit_investigation')
			.description('Submit the report for review. Call this tool alone as your last action.')
			.input(selfHealingOutputSchema)
			.handler(async (output, ctx) => {
				(abortSignal ?? ctx.abortSignal)?.throwIfAborted();
				return submitInvestigation(output);
			})
			.endsTurnWhen((result) => isRecord(result) && result.accepted === true)
			.build(),
		new Tool('verify_candidate')
			.description('Verify the candidate against the captured workflow baseline.')
			.input(selfHealingCandidateInputSchema)
			.handler(async (input, ctx) => {
				const signal = abortSignal ?? ctx.abortSignal;
				signal?.throwIfAborted();

				return await verifyCandidate(input, signal);
			})
			.build(),
	]);
}

export async function createSelfHealingAgent(
	options: CreateSelfHealingAgentOptions,
): Promise<Agent> {
	const { context, verifyCandidate, abortSignal } = options;

	if (typeof verifyCandidate !== 'function') {
		throw new Error('Self-healing requires a candidate verifier');
	}

	abortSignal?.throwIfAborted();

	const workspace = context.workspace
		? createLazyRuntimeWorkspace({
				ensureWorkspace: async () => context.workspace,
				sandboxInstructions: getSandboxWorkspaceSection(context.workspace.filesystem?.basePath),
				filesystemInstructions: '',
			})
		: undefined;
	const modelId = context.threadId
		? withModalSession(options.modelId, context.threadId)
		: options.modelId;
	const domainContext = { ...context, modelId, workspace };
	const tools = createSelfHealingTools(domainContext, options);

	const tracing = context.tracing;
	const tracedTools =
		tracing?.wrapTools(tools, {
			agentRole: 'self-healing',
			tags: [SELF_HEALING_PROFILE_VERSION],
		}) ?? tools;

	const systemPrompt = [
		'Investigate the supplied failed execution. Prepare candidate workflows for review.',
		'Work without user interaction. Report blockers through submit_investigation.',
		UNTRUSTED_CONTENT_DOCTRINE,
		SELF_HEALING_PROMPT,
		// Empty without the `engine-v2` module, so the prompt stays the same there.
		getSelfHealingWorkflowEngineSection(context.engineSetup),
	]
		.filter((section) => section !== '')
		.join('\n\n');

	setTracePromptVersion(tracing, SELF_HEALING_PROFILE_VERSION);
	setTraceModelId(tracing, modelId);

	const agent = new Agent('n8n-self-healing-agent')
		.model(modelId)
		.instructions(systemPrompt, {
			providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
		})
		.tool(toolRegistryValues(tracedTools))
		.checkpoint(options.persistence?.checkpointStore ?? 'memory')
		.memory(new Memory().storage(options.persistence?.memory ?? 'memory'));

	if (workspace) agent.workspace(workspace);
	if (options.modelFetch) agent.modelFetch(options.modelFetch);
	if (options.thinkingEnabled !== false) applyAgentThinking(agent, modelId);
	applyAgentOutputLimit(agent, modelId, options.maxOutputTokens);

	const functionId = 'instance-ai.self-healing';
	if (options.requestLabels) agent.functionId(functionId);
	const telemetry = tracing?.getTelemetry?.({
		agentRole: 'self-healing',
		functionId,
		executionMode: 'background',
		metadata: modelIdTraceMetadata(modelId),
	});
	if (telemetry) agent.telemetry(telemetry);

	mergeTraceRunInputs(
		tracing?.actorRun,
		buildAgentTraceInputs({
			systemPrompt,
			tools: tracedTools,
			modelId,
			toolSearchEnabled: false,
		}),
	);

	abortSignal?.throwIfAborted();

	return agent;
}
