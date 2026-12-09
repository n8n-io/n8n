export const SELF_HEALING_CONFIGURATION_VIEW = 'self-healing-configuration';
export const PERSONAL_SELF_HEALING_VIEW = 'personal-self-healing';
export const PERSONAL_SELF_HEALING_CONFIGURATION_VIEW = 'personal-self-healing-configuration';

export type SelfHealingLocation = 'personalTab' | 'projectSettings';

export const SELF_HEALING_CONFIG_QUERY = {
	SCOPE: 'scope',
	WORKFLOW_IDS: 'workflowIds',
	INCLUDE_SUB_WORKFLOWS: 'includeSubWorkflows',
} as const;
