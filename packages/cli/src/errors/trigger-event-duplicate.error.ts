import { OperationalError } from '@n8n/errors';
import type { TriggerEventDuplicateOutcome } from 'n8n-workflow';

export class TriggerEventDuplicateError extends OperationalError {
	constructor(readonly outcome: TriggerEventDuplicateOutcome) {
		super(`Trigger event skipped as duplicate (${outcome})`);
	}
}
