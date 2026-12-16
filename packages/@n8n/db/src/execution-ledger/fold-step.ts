import { UnexpectedError } from '@n8n/errors';

import type { ExecutionLedgerRow } from './execution-ledger-row';
import type { OperationContext } from '../services/transaction';

/** Work a fold step runs after the fold transaction commits, at most once. */
export type AfterFoldCommit = () => Promise<void>;

/**
 * Aggregates a batch of claimed ledger rows into the tables of one feature. It writes only
 * through `ctx`, so its writes commit or roll back with the claim.
 */
export interface ExecutionLedgerFoldStep {
	/**
	 * Stable id used in logs, alerts and the parked table. Lowercase letters, digits and `_`,
	 * starting with a letter, 48 characters at most.
	 */
	readonly name: string;
	/**
	 * Throw only when the step cannot count the batch: two throws park every row for the step.
	 * Read the fold step rules in `packages/modules/execution-ledger/backend/README.md`.
	 */
	fold(
		rows: readonly ExecutionLedgerRow[],
		ctx: OperationContext,
	): Promise<AfterFoldCommit | undefined>;
}

/** Step name of the rows that no step could read. The step name pattern rejects it. */
export const UNREADABLE_ROWS_STEP = '_unreadable';

/** Also used unquoted as a savepoint name, so it stays lowercase ASCII and short. */
export const FOLD_STEP_NAME_PATTERN = /^[a-z][a-z0-9_]{0,47}$/;

export function assertValidFoldStepName(name: string): void {
	if (!FOLD_STEP_NAME_PATTERN.test(name)) {
		throw new UnexpectedError(`Invalid fold step name "${name}"`, {
			extra: { pattern: FOLD_STEP_NAME_PATTERN.source },
		});
	}
}
