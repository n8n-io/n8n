import { parseAgentSkillWorkflowMentions } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';

import { WORKFLOWS_IN_SKILLS_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

import type { AgentSkill } from '@/features/agents/types';

/**
 * A project skill that mentions workflows stays in its project: the workflows do not move
 * with it. The skill editor and the skills list share this rule.
 */
export function useSkillWorkflowScopeRule() {
	const i18n = useI18n();
	const posthog = usePostHog();

	function isScopeLockedByWorkflows(skill: AgentSkill, savedScope: string | undefined): boolean {
		return (
			savedScope !== undefined &&
			savedScope !== 'instance' &&
			posthog.isVariantEnabled(
				WORKFLOWS_IN_SKILLS_EXPERIMENT.name,
				WORKFLOWS_IN_SKILLS_EXPERIMENT.variant,
			) &&
			parseAgentSkillWorkflowMentions(skill).length > 0
		);
	}

	/** Why each scope other than the saved one is blocked, by scope value. */
	function workflowScopeBlockedReasons(
		skill: AgentSkill,
		savedScope: string | undefined,
		scopes: string[],
	): Map<string, string> {
		const reasons = new Map<string, string>();
		if (!isScopeLockedByWorkflows(skill, savedScope)) return reasons;
		for (const value of scopes) {
			if (value === savedScope) continue;
			reasons.set(
				value,
				i18n.baseText(
					value === 'instance'
						? 'agents.builder.skills.workflowMentions.scope.instanceBlocked'
						: 'agents.builder.skills.workflowMentions.scope.projectBlocked',
				),
			);
		}
		return reasons;
	}

	return { isScopeLockedByWorkflows, workflowScopeBlockedReasons };
}
