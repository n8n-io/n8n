import '@n8n/backend-services';

import type {
	ExecutionLimitAssignmentsUpdatedEvent,
	ExecutionLimitPolicySavedEvent,
	RecordedExecutionLimitChange,
} from './execution-limits.types';

export interface ExecutionLimitsEventMap {
	'execution-limit-updated': RecordedExecutionLimitChange;
	'execution-limit-policy-saved': ExecutionLimitPolicySavedEvent;
	'execution-limit-policy-assignments-updated': ExecutionLimitAssignmentsUpdatedEvent;
}

declare module '@n8n/backend-services' {
	interface EventMap extends ExecutionLimitsEventMap {}
}
