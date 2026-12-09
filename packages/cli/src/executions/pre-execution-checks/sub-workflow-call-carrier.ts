import { inspect } from 'node:util';

const REDACTED = '[redacted]';

/**
 * Holds one value for the duration of a single sub-workflow call. A hook that
 * runs in the caller sets it, and the called workflow's preExecute hook reads
 * it. The value stays in process memory: nothing serialises it, so n8n never
 * writes it to the database, to logs, or into an error.
 */
export class SubWorkflowCallCarrier {
	#value: unknown;

	set(value: unknown) {
		this.#value = value;
	}

	get() {
		return this.#value;
	}

	toJSON() {
		return REDACTED;
	}

	toString() {
		return REDACTED;
	}

	[inspect.custom]() {
		return `SubWorkflowCallCarrier { ${REDACTED} }`;
	}
}
