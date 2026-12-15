import { OperationalError } from '@n8n/errors';

export class LeasedTriggerStartRefusedError extends OperationalError {
	constructor() {
		super('The trigger no longer holds its lease, so the execution was not started');
	}
}
