import type { TriggerEventDuplicateOutcome } from 'n8n-workflow';

export type TriggerEventKeyMetricsEventMap = {
	'trigger-event-key-duplicate': {
		outcome: TriggerEventDuplicateOutcome;
	};
	'trigger-event-key-claim-expired': Record<string, never>;
};
