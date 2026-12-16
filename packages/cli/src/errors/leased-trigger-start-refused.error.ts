import { OperationalError } from '@n8n/errors';

/** Thrown when the lease check refuses an execution start. The lease holder catches it to end its hold. */
export class LeasedTriggerStartRefusedError extends OperationalError {
	constructor() {
		super('The trigger no longer holds its lease, so the execution was not started');
	}
}
