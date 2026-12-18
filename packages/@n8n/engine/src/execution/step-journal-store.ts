import type { JsonValue } from '../common';

/**
 * The step journal holds extra data of a step run that an executor stores, such
 * as the calls of a chat model. The engine only appends. It never reads or
 * changes an entry.
 */
export interface StepJournalStore {
	/**
	 * Appends one entry for each payload in one insert, in list order. The store
	 * labels each entry with the round of the step: the number of round rows that
	 * the step has when the entry is inserted. Returns that round. An empty list
	 * writes nothing and returns `null`.
	 */
	appendEntries(
		executionId: string,
		stepId: string,
		attempt: number,
		payloads: JsonValue[],
	): Promise<number | null>;
}
