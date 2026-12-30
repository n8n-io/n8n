import type { AgentConfigValidationIssue } from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';

import { skillWorkflowIdOfIssue } from './validationIssues';
import { workflowToolTriggerLabel } from './workflowToolTriggers';

const GENERIC_ISSUE_KEYS: Record<AgentConfigValidationIssue['code'], BaseTextKey> = {
	missing_required: 'agents.builder.validation.issue.missingRequired' as BaseTextKey,
	invalid_value: 'agents.builder.validation.issue.invalidValue' as BaseTextKey,
	missing_credential: 'agents.builder.validation.issue.missingCredential' as BaseTextKey,
	invalid_credential: 'agents.builder.validation.issue.invalidCredential' as BaseTextKey,
	incompatible_credential: 'agents.builder.validation.issue.incompatibleCredential' as BaseTextKey,
	missing_reference: 'agents.builder.validation.issue.missingReference' as BaseTextKey,
	incompatible_reference: 'agents.builder.validation.issue.incompatibleReference' as BaseTextKey,
	restricted_node_type: 'agents.builder.validation.issue.restrictedNodeType' as BaseTextKey,
};

const SPECIFIC_ISSUE_KEYS: Record<string, BaseTextKey> = {
	'humanReview.incompatible_reference': 'agents.hitl.validation.incompatibleWorkflow',
	'subAgent.missing_reference':
		'agents.builder.validation.issue.subAgent.missingReference' as BaseTextKey,
	'subAgent.incompatible_reference':
		'agents.builder.validation.issue.subAgent.incompatibleReference' as BaseTextKey,
	'skillWorkflow.missing_reference':
		'agents.builder.validation.issue.skillWorkflow.missingReference' as BaseTextKey,
	'skill.missing_reference':
		'agents.builder.validation.issue.skill.missingReference' as BaseTextKey,
	'guardrail.missing_reference':
		'agents.builder.validation.issue.guardrail.missingReference' as BaseTextKey,
	'task.invalid_value': 'agents.builder.validation.issue.task.invalidValue' as BaseTextKey,
	'tool.workflow.missing_reference':
		'agents.builder.validation.issue.tool.workflow.missingReference' as BaseTextKey,
	'tool.workflow.incompatible_reference':
		'agents.builder.validation.issue.tool.workflow.incompatibleReference' as BaseTextKey,
	'tool.custom.missing_reference':
		'agents.builder.validation.issue.tool.custom.missingReference' as BaseTextKey,
	'tool.node.missing_reference':
		'agents.builder.validation.issue.tool.node.missingReference' as BaseTextKey,
	'mcpServer.incompatible_credential':
		'agents.builder.validation.issue.mcpServer.incompatibleCredential' as BaseTextKey,
};

const REASON_SPECIFIC_KEYS: Record<string, BaseTextKey> = {
	no_decision_trigger: 'agents.hitl.validation.noDecisionTrigger',
	review_not_published:
		'agents.builder.validation.issue.guardrail.review.notPublished' as BaseTextKey,
	review_no_decision_trigger:
		'agents.builder.validation.issue.guardrail.review.noDecisionTrigger' as BaseTextKey,
	review_channel_unsupported:
		'agents.builder.validation.issue.guardrail.review.channelUnsupported' as BaseTextKey,
	incompatible_nodes:
		'agents.builder.validation.issue.tool.workflow.incompatibleNodes' as BaseTextKey,
	no_supported_trigger:
		'agents.builder.validation.issue.tool.workflow.noSupportedTrigger' as BaseTextKey,
	not_published: 'agents.builder.validation.issue.tool.workflow.notPublished' as BaseTextKey,
	not_in_project: 'agents.builder.validation.issue.tool.workflow.notInProject' as BaseTextKey,
	restricted_by_inline_tool:
		'agents.builder.validation.issue.restrictedByInlineTool' as BaseTextKey,
	chat_model_node_not_installed: 'agents.builder.validation.issue.chatModelNodeNotInstalled',
};

export function isHttpRequestUrlValidationIssue(issue: AgentConfigValidationIssue): boolean {
	return (
		issue.code === 'invalid_value' &&
		(issue.path.endsWith('.node.nodeParameters.url') ||
			issue.path.endsWith('.node.nodeParameters.baseUrl'))
	);
}

export function resolveAgentValidationIssueMessageKey(
	issue: AgentConfigValidationIssue,
): BaseTextKey {
	const { kind, toolType } = issue.capability;
	if (kind === 'humanReview' && issue.reason === 'not_published')
		return 'agents.hitl.validation.unpublishedWorkflow';
	return (
		(skillWorkflowIdOfIssue(issue)
			? SPECIFIC_ISSUE_KEYS[`skillWorkflow.${issue.code}`]
			: undefined) ??
		(isHttpRequestUrlValidationIssue(issue)
			? ('agents.builder.validation.issue.httpRequestUrlFromAi' as BaseTextKey)
			: undefined) ??
		(issue.reason ? REASON_SPECIFIC_KEYS[issue.reason] : undefined) ??
		(kind === 'tool' && toolType
			? SPECIFIC_ISSUE_KEYS[`tool.${toolType}.${issue.code}`]
			: undefined) ??
		SPECIFIC_ISSUE_KEYS[`${kind}.${issue.code}`] ??
		GENERIC_ISSUE_KEYS[issue.code]
	);
}

export function getAgentValidationIssueInterpolation(issue: AgentConfigValidationIssue) {
	return {
		id: issue.capability.id ?? '',
		trigger: workflowToolTriggerLabel(),
	};
}
