import type { Scope } from '@n8n/permissions';

export const EXECUTION_LIMITS_MODULE_ID = 'execution-limits';
export const EXECUTION_LIMITS_PROJECT_POLICIES_ENV_FLAG =
	'N8N_ENV_FEAT_EXECUTION_LIMITS_PROJECT_POLICIES';
export const EXECUTION_LIMITS_VIEW = 'ExecutionLimitsView';
export const EXECUTION_LIMITS_READ_SCOPE = 'executionLimit:read' as const satisfies Scope;
export const EXECUTION_LIMITS_UPDATE_SCOPE = 'executionLimit:update' as const satisfies Scope;
export const EXECUTION_LIMITS_INSTANCE_VIEW = 'ExecutionLimitsInstanceView';
export const EXECUTION_LIMITS_POLICY_VIEW = 'ExecutionLimitsPolicyView';
export const EXECUTION_LIMITS_DOCS_URL =
	'https://docs.n8n.io/administer/policies-and-limits/limit-workflow-executions';
