import type { AgentSnapshot, AttributeValue, BuiltTelemetry } from '@n8n/agents';
import { Telemetry } from '@n8n/agents';
import { AgentsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { trace } from '@opentelemetry/api';

import { withAgentTraceListener } from '@/observability/agent-trace-listener';
import { AGENTS_TRACER_NAME } from '@/observability/tracer-names';

interface AgentRunTracingMetadataBase {
	agentId: string;
	projectId: string;
	threadId: string;
	userId?: string;
	modelId?: string;
	/**
	 * Set to false to keep inputs and outputs out of the spans, whatever the
	 * record settings say. A true value does not override those settings.
	 */
	recordContent?: boolean;
}

interface WorkflowAgentRunTracingMetadata extends AgentRunTracingMetadataBase {
	source: 'workflow';
	executionId?: string;
	workflowId?: string;
	nodeId?: string;
	/**
	 * Whether the caller found (and is running inside) an active node/workflow
	 * OTel span to nest under. Only then should the agent span give up root
	 * anchoring — otherwise `rootAnchored: false` would let it silently inherit
	 * whatever ambient context happens to be active instead.
	 */
	hasParentContext?: boolean;
}

interface NonWorkflowAgentRunTracingMetadata extends AgentRunTracingMetadataBase {
	// Chat integrations are dynamically registered (ChatIntegrationRegistry),
	// so this stays an open string rather than a fixed literal set.
	source: string;
}

export type AgentRunTracingMetadata =
	| WorkflowAgentRunTracingMetadata
	| NonWorkflowAgentRunTracingMetadata;

// A plain `metadata.source === 'workflow'` check wouldn't narrow the union here
// — NonWorkflowAgentRunTracingMetadata's `source: string` isn't excluded by
// TS's control-flow analysis just because the compared value is a wider type.
// A type predicate sidesteps that.
function isWorkflowTracingMetadata(
	metadata: AgentRunTracingMetadata,
): metadata is WorkflowAgentRunTracingMetadata {
	return metadata.source === 'workflow';
}

/**
 * Builds the per-run OTel telemetry handed to an agent run on the global tracer
 * provider — this service never creates, registers, or shuts down a provider
 * itself.
 */
@Service()
export class AgentRunTracingService {
	constructor(private readonly agentsConfig: AgentsConfig) {}

	/** Whether agent tracing is enabled — lets callers skip tracing-only work (e.g. a DB lookup) upfront. */
	get enabled(): boolean {
		return this.agentsConfig.tracingEnabled;
	}

	/**
	 * Returns undefined when agent tracing is disabled — callers omit
	 * `ExecutionOptions.telemetry` entirely in that case, indistinguishable
	 * from "OTel module off" to the SDK (both are no-ops).
	 */
	async build(metadata: AgentRunTracingMetadata): Promise<BuiltTelemetry | undefined> {
		if (!this.agentsConfig.tracingEnabled) return undefined;
		const recordContent = metadata.recordContent !== false;

		const attributes: Record<string, AttributeValue> = {
			agent_id: metadata.agentId,
			project_id: metadata.projectId,
			thread_id: metadata.threadId,
			source: metadata.source,
			...(metadata.userId ? { user_id: metadata.userId } : {}),
			...(metadata.modelId ? { model_id: metadata.modelId } : {}),
		};
		if (isWorkflowTracingMetadata(metadata)) {
			if (metadata.executionId) attributes.execution_id = metadata.executionId;
			if (metadata.workflowId) attributes.workflow_id = metadata.workflowId;
			if (metadata.nodeId) attributes.node_id = metadata.nodeId;
		}

		const built = await new Telemetry()
			.tracer(withAgentTraceListener(trace.getTracer(AGENTS_TRACER_NAME)))
			.metadata(attributes)
			.recordInputs(recordContent && this.agentsConfig.tracingRecordInputs)
			.recordOutputs(recordContent && this.agentsConfig.tracingRecordOutputs)
			.build();

		// Workflow-invoked runs nest under the calling node's OTel span (see
		// `ExecutionLevelTracer.getActiveContext` / `AgentWorkflowExecutionService`)
		// instead of starting a disconnected root trace like chat-integration runs do.
		// Only give up root anchoring when the caller actually found that parent
		// span — otherwise the run is unwrapped and would inherit whatever
		// ambient context happens to be active instead of staying its own root.
		return isWorkflowTracingMetadata(metadata) && metadata.hasParentContext
			? { ...built, rootAnchored: false }
			: built;
	}
}

/** Format an agent snapshot's model as `provider/name`, or undefined if either is missing. */
export function modelIdFromSnapshot(model: AgentSnapshot['model']): string | undefined {
	return model.provider && model.name ? `${model.provider}/${model.name}` : undefined;
}
