import type { AgentConfigValidationIssue } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import { resolveAgentValidationIssueMessageKey } from '../agentValidationIssueMessages';

describe('resolveAgentValidationIssueMessageKey', () => {
	it.each([
		['missing_required', 'missingRequired'],
		['invalid_value', 'invalidValue'],
		['missing_credential', 'missingCredential'],
		['invalid_credential', 'invalidCredential'],
		['incompatible_credential', 'incompatibleCredential'],
		['missing_reference', 'missingReference'],
		['incompatible_reference', 'incompatibleReference'],
		['restricted_node_type', 'restrictedNodeType'],
	] satisfies Array<[AgentConfigValidationIssue['code'], string]>)(
		'uses the generic message for %s',
		(code, key) => {
			expect(
				resolveAgentValidationIssueMessageKey({
					code,
					path: 'futureField',
					capability: { kind: 'agent' },
				}),
			).toBe(`agents.builder.validation.issue.${key}`);
		},
	);

	it.each([
		[{ kind: 'subAgent' }, 'missing_reference', 'subAgent.missingReference'],
		[{ kind: 'subAgent' }, 'incompatible_reference', 'subAgent.incompatibleReference'],
		[{ kind: 'skill' }, 'missing_reference', 'skill.missingReference'],
		[{ kind: 'task' }, 'invalid_value', 'task.invalidValue'],
		[{ kind: 'tool', toolType: 'workflow' }, 'missing_reference', 'tool.workflow.missingReference'],
		[
			{ kind: 'tool', toolType: 'workflow' },
			'incompatible_reference',
			'tool.workflow.incompatibleReference',
		],
		[{ kind: 'tool', toolType: 'custom' }, 'missing_reference', 'tool.custom.missingReference'],
		[{ kind: 'tool', toolType: 'node' }, 'missing_reference', 'tool.node.missingReference'],
		[{ kind: 'mcpServer' }, 'incompatible_credential', 'mcpServer.incompatibleCredential'],
		[{ kind: 'guardrail' }, 'missing_reference', 'guardrail.missingReference'],
	] satisfies Array<
		[AgentConfigValidationIssue['capability'], AgentConfigValidationIssue['code'], string]
	>)('uses the capability-specific message for %j with %s', (capability, code, key) => {
		expect(resolveAgentValidationIssueMessageKey({ capability, code, path: 'config' })).toBe(
			`agents.builder.validation.issue.${key}`,
		);
	});

	it.each([
		['missing_reference', undefined, 'skillWorkflow.missingReference'],
		['incompatible_reference', 'not_in_project', 'tool.workflow.notInProject'],
		['incompatible_reference', 'not_published', 'tool.workflow.notPublished'],
	] satisfies Array<[AgentConfigValidationIssue['code'], string | undefined, string]>)(
		'uses the skill workflow message for %s with reason %s',
		(code, reason, key) => {
			expect(
				resolveAgentValidationIssueMessageKey({
					code,
					path: 'skills.skill-1.workflows.wf-1',
					capability: { kind: 'tool', toolType: 'workflow', id: 'Report' },
					...(reason ? { reason } : {}),
				}),
			).toBe(`agents.builder.validation.issue.${key}`);
		},
	);

	it.each([
		['review_not_published', 'guardrail.review.notPublished'],
		['review_no_decision_trigger', 'guardrail.review.noDecisionTrigger'],
		['review_channel_unsupported', 'guardrail.review.channelUnsupported'],
	])('names the review destination, not a workflow tool, for %s', (reason, key) => {
		expect(
			resolveAgentValidationIssueMessageKey({
				code: 'incompatible_reference',
				path: 'config.guardrails.tools.0.approvalConfigurationId',
				capability: { kind: 'guardrail', id: 'guard_1' },
				reason,
			}),
		).toBe(`agents.builder.validation.issue.${key}`);
	});

	it('says that the node of a community model is not installed, not that the credential type is wrong', () => {
		expect(
			resolveAgentValidationIssueMessageKey({
				code: 'incompatible_credential',
				path: 'credential',
				capability: { kind: 'agent' },
				reason: 'chat_model_node_not_installed',
			}),
		).toBe('agents.builder.validation.issue.chatModelNodeNotInstalled');
	});
});
