import { OperationalError, UserError } from '@n8n/errors';

/** Thrown when an operator asks to replay a step that is not registered in this process. */
export class ParkedStepNotRegisteredError extends UserError {
	constructor(
		readonly step: string,
		readonly registeredSteps: readonly string[],
		readonly parkedCounts: Readonly<Record<string, number>>,
	) {
		const registeredList =
			registeredSteps.length > 0 ? registeredSteps.join(', ') : '(none registered)';
		const parkedEntries = Object.entries(parkedCounts)
			.filter(([, count]) => count > 0)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([name, count]) => `${name} (${count})`);
		const parkedSuffix =
			parkedEntries.length > 0 ? ` Parked steps: ${parkedEntries.join(', ')}.` : '';

		super(
			`Fold step "${step}" is not registered. Registered steps: ${registeredList}.${parkedSuffix}`,
			{ extra: { step, registeredSteps, parkedCounts } },
		);
	}
}

/** Thrown when parked rows disappear between reading and deleting in one replay batch. */
export class ParkedRowsChangedError extends OperationalError {
	constructor(
		readonly step: string,
		readonly expected: number,
		readonly deleted: number,
	) {
		super(
			`Parked rows for step "${step}" changed during replay: expected to delete ${expected} rows, deleted ${deleted}`,
			{ extra: { step, expected, deleted } },
		);
	}
}
