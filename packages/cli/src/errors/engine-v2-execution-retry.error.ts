import { NotImplementedError } from '@n8n/errors';

export class EngineV2ExecutionRetryError extends NotImplementedError {
	override readonly level = 'warning';
	override readonly shouldReport = false;

	constructor() {
		super("Retrying executions isn't supported for engine v2 yet.");
	}
}
