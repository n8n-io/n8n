import type { AgentConfigValidationIssue, AgentJsonConfig } from '@n8n/api-types';

/**
 * A workflow blocking the publish: its tool is attached, but the workflow has
 * no published version yet.
 */
export type UnpublishedWorkflowTool = {
	/** The workflow's display name. */
	name: string;
	/** Stable workflow id for opening the editor; absent for by-name references. */
	workflowId?: string;
};

/** A policy denies the node type this capability runs as, so it cannot publish or preview. */
export function isRestrictedIssue(issue: AgentConfigValidationIssue): boolean {
	return issue.code === 'restricted_node_type';
}

/** The entry itself is allowed, and only the inline agent it embeds holds a denied type. */
export function isRestrictedByInlineTool(issue: AgentConfigValidationIssue): boolean {
	return isRestrictedIssue(issue) && issue.reason === 'restricted_by_inline_tool';
}

/**
 * A warning blocks publishing but not the draft preview: the workflow tool is
 * compatible, its workflow just has no published version yet.
 */
export function isWarningIssue(issue: AgentConfigValidationIssue): boolean {
	return issue.code === 'incompatible_reference' && issue.reason === 'not_published';
}

/** Warning-only issues are resolved by the publish flow itself, so only the rest block it. */
export function hasBlockingIssues(issues: AgentConfigValidationIssue[]): boolean {
	return issues.some((issue) => !isWarningIssue(issue));
}

const SKILL_WORKFLOW_ISSUE_PATH = /^skills\..+\.workflows\.([^.]+)$/;

export function skillWorkflowIdOfIssue(issue: AgentConfigValidationIssue): string | undefined {
	return SKILL_WORKFLOW_ISSUE_PATH.exec(issue.path)?.[1];
}

/**
 * The unpublished workflow tools behind a config validation, for the modal the
 * builder shows instead of a failing publish request. The issue's
 * `capability.id` is the workflow's display name; `capability.index` locates
 * the tool config for its stable workflow id. A workflow that a skill mentions
 * has no index, so its id comes from the issue path.
 */
export function unpublishedWorkflowTools(
	issues: AgentConfigValidationIssue[],
	tools: NonNullable<AgentJsonConfig['tools']>,
	interactions: NonNullable<AgentJsonConfig['hitlConfigurations']> = [],
): UnpublishedWorkflowTool[] {
	return issues
		.filter((issue) => isWarningIssue(issue))
		.map((issue) => {
			if (issue.capability.kind === 'humanReview') {
				const interaction =
					issue.capability.index === undefined ? undefined : interactions[issue.capability.index];
				return interaction?.method === 'workflow'
					? { name: interaction.name, workflowId: interaction.workflowId }
					: { name: '' };
			}
			const tool = issue.capability.index === undefined ? undefined : tools[issue.capability.index];
			const workflowTool = tool?.type === 'workflow' ? tool : undefined;
			return {
				name: workflowTool?.workflow ?? issue.capability.id ?? '',
				workflowId: workflowTool?.workflowId ?? skillWorkflowIdOfIssue(issue),
			};
		})
		.filter((workflow) => workflow.name !== '');
}

/**
 * The required fields (instructions, model) an agent config lacks, as the server's
 * validation reports them. For callers that must explain a blocked Publish while the
 * server result is missing (a new agent, or edits not yet saved).
 */
export function missingRequiredFieldIssues(
	config: Pick<AgentJsonConfig, 'instructions' | 'model'>,
): AgentConfigValidationIssue[] {
	return (['instructions', 'model'] as const)
		.filter((path) => !config[path]?.trim())
		.map((path) => ({
			code: 'missing_required' as const,
			path,
			capability: { kind: 'agent' as const },
		}));
}
