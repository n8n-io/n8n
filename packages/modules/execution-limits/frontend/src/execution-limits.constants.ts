import type { Scope } from '@n8n/permissions';

export const EXECUTION_LIMITS_MODULE_ID = 'execution-limits';
export const EXECUTION_LIMITS_SETTINGS_ENV_FLAG = 'N8N_ENV_FEAT_EXECUTION_LIMITS_SETTINGS';
export const EXECUTION_LIMITS_STORE_ID = 'executionLimits';
export const EXECUTION_LIMITS_VIEW = 'ExecutionLimitsView';
export const EXECUTION_LIMITS_READ_SCOPE = 'executionLimit:read' as const satisfies Scope;
