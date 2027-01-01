import type {
	AgentJsonConfig,
	AgentJsonWorkflowToolConfig,
	AgentModelGuardrailConfig,
	AgentToolGuardrailConfig,
} from '@n8n/api-types';

/**
 * Workflow-tool references in an agent config. Guardrail check workflows are
 * a separate list: {@link extractGuardrailCheckWorkflowIds}.
 */
export function extractAgentWorkflowRefs(
	config: Pick<AgentJsonConfig, 'tools'> | null | undefined,
): AgentJsonWorkflowToolConfig[] {
	return (config?.tools ?? []).filter(
		(tool): tool is AgentJsonWorkflowToolConfig => tool.type === 'workflow',
	);
}

/**
 * Check-workflow ids of workflow guardrails.
 * Tool guardrails and model guardrails both contribute.
 * Validation, draft save, the dependency index, and package import and export use this list.
 */
export function extractGuardrailCheckWorkflowIds(
	config: Pick<AgentJsonConfig, 'config'> | null | undefined,
): string[] {
	const guardrails = config?.config?.guardrails;
	return [...workflowGuardrailIds(guardrails?.tools), ...workflowGuardrailIds(guardrails?.main)];
}

function workflowGuardrailIds(
	guardrails: readonly (AgentToolGuardrailConfig | AgentModelGuardrailConfig)[] | undefined,
): string[] {
	return (guardrails ?? []).flatMap((guardrail) =>
		guardrail.kind === 'workflow' ? [guardrail.workflowId] : [],
	);
}

/**
 * The error-workflow id stored on the agent, when the setting names one.
 * Drafts may enable error handling without a workflow; those configs yield undefined.
 */
export function extractErrorHandlingWorkflowId(
	config: Pick<AgentJsonConfig, 'config'> | null | undefined,
): string | undefined {
	const workflowId = config?.config?.errorHandling?.workflowId?.trim();
	return workflowId ? workflowId : undefined;
}

/** Error handling of the version selected for this turn. */
export type AgentErrorHandlingSnapshot = NonNullable<
	NonNullable<AgentJsonConfig['config']>['errorHandling']
>;

export function snapshotErrorHandling(
	config: Pick<AgentJsonConfig, 'config'> | null | undefined,
): AgentErrorHandlingSnapshot | undefined {
	return config?.config?.errorHandling;
}
