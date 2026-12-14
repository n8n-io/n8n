/**
 * Dialect-specific SQL for reading and writing the database clock. Coordination
 * across instances must use the DB clock, never an instance clock, so these are
 * the only time expressions the scheduler repositories embed in queries.
 *
 * `Tx` helpers give the transaction start time on Postgres, the same value for
 * every statement in a transaction. `StatementStart` helpers give the start time
 * of the statement. `Clock` helpers read the current time, even after a row-lock
 * wait. SQLite gives statement time for all three.
 *
 * Millisecond precision on both dialects (`CURRENT_TIMESTAMP(3)` / `%f`), so a
 * value read back compares consistently with one written.
 */

/**
 * @returns DB transaction start time on Postgres, statement time on SQLite.
 */
export function dbTxNowLiteral(isPostgres: boolean): string {
	return isPostgres ? 'CURRENT_TIMESTAMP(3)' : "STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')";
}

/**
 * @returns DB time when the expression is evaluated. It is volatile on Postgres,
 * so the planner cannot use it as an index scan key.
 */
export function dbClockNowLiteral(isPostgres: boolean): string {
	return isPostgres ? 'clock_timestamp()::timestamptz(3)' : dbTxNowLiteral(false);
}

/**
 * @returns The DB-clock time when the statement started, so every row time one statement writes is the same and is not early by a transaction's lock wait.
 */
export function dbStatementStartLiteral(isPostgres: boolean): string {
	return isPostgres ? 'statement_timestamp()::timestamptz(3)' : dbTxNowLiteral(false);
}

/**
 * @returns {@link dbStatementStartLiteral} plus a millisecond offset; `ms` is caller-computed (safe to inline).
 */
export function dbStatementStartPlusMsLiteral(isPostgres: boolean, ms: number): string {
	if (!isPostgres) return dbTxNowPlusMsLiteral(false, ms);
	return `${dbStatementStartLiteral(true)} + (${Math.round(ms)} || ' milliseconds')::interval`;
}

/**
 * DB transaction start time plus a millisecond offset, per dialect.
 * A negative `ms` gives an instant in the past (e.g. a retention cutoff).
 * `ms` is caller-computed (safe to inline).
 */
export function dbTxNowPlusMsLiteral(isPostgres: boolean, ms: number): string {
	const rounded = Math.round(ms);
	if (isPostgres) {
		return `CURRENT_TIMESTAMP(3) + (${rounded} || ' milliseconds')::interval`;
	}
	const seconds = rounded / 1000;
	return `STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW', '${seconds < 0 ? '' : '+'}${seconds} seconds')`;
}

/**
 * DB transaction start time plus a number of seconds held in a column, per dialect.
 * `columnExpr` must already be a safe SQL fragment (a quoted column name), never
 * caller input.
 */
export function dbTxNowPlusColumnSecondsLiteral(isPostgres: boolean, columnExpr: string): string {
	if (isPostgres) {
		return `${dbTxNowLiteral(true)} + (${columnExpr} * interval '1 second')`;
	}
	return `STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW', '+' || ${columnExpr} || ' seconds')`;
}

/**
 * DB current time plus a millisecond offset, per dialect.
 * A negative `ms` gives an instant in the past.
 */
export function dbClockNowPlusMsLiteral(isPostgres: boolean, ms: number): string {
	if (isPostgres) {
		return `clock_timestamp()::timestamptz(3) + (${Math.round(ms)} || ' milliseconds')::interval`;
	}
	return dbTxNowPlusMsLiteral(false, ms);
}

/**
 * A column's value plus a millisecond offset, per dialect. Unlike
 * {@link dbTxNowPlusMsLiteral}, the base is a stored column, not DB time, so a value
 * derived from another column isn't re-anchored to the current instant.
 * `ms` is caller-computed (safe to inline); `columnExpr` must already be a safe
 * SQL fragment (a quoted column name), never caller input.
 */
export function columnPlusMsLiteral(isPostgres: boolean, columnExpr: string, ms: number): string {
	const rounded = Math.round(ms);
	if (isPostgres) {
		return `${columnExpr} + (${rounded} || ' milliseconds')::interval`;
	}
	const seconds = rounded / 1000;
	return `STRFTIME('%Y-%m-%d %H:%M:%f', ${columnExpr}, '${seconds < 0 ? '' : '+'}${seconds} seconds')`;
}

/**
 * Whichever is later of a column's value or DB transaction start time, plus a
 * millisecond offset, per dialect. Unlike {@link columnPlusMsLiteral}, a column value already
 * in the past doesn't drag the result into the past with it.
 * `ms` is caller-computed (safe to inline); `columnExpr` must already be a safe
 * SQL fragment (a quoted column name), never caller input.
 */
export function columnOrTxNowPlusMsLiteral(
	isPostgres: boolean,
	columnExpr: string,
	ms: number,
): string {
	const rounded = Math.round(ms);
	if (isPostgres) {
		return `GREATEST(${columnExpr}, CURRENT_TIMESTAMP(3)) + (${rounded} || ' milliseconds')::interval`;
	}
	const seconds = rounded / 1000;
	// SQLite's `%Y-%m-%d %H:%M:%f` is fixed-width and zero-padded, so a lexical MAX
	// on the formatted strings agrees with a chronological one.
	return `STRFTIME('%Y-%m-%d %H:%M:%f', MAX(${columnExpr}, ${dbTxNowLiteral(false)}), '${seconds < 0 ? '' : '+'}${seconds} seconds')`;
}

/**
 * Whichever is later of a column's value or DB transaction start time plus a
 * millisecond offset, per dialect. Ratchets a deadline forward: a stored value further out
 * than the offset stands, and a `NULL` column takes the offset.
 * `ms` is caller-computed (safe to inline); `columnExpr` must already be a safe
 * SQL fragment (a quoted column name), never caller input.
 */
export function laterOfColumnAndTxNowPlusMsLiteral(
	isPostgres: boolean,
	columnExpr: string,
	ms: number,
): string {
	const now = dbTxNowLiteral(isPostgres);
	const offset = dbTxNowPlusMsLiteral(isPostgres, ms);
	if (isPostgres) {
		return `GREATEST(COALESCE(${columnExpr}, ${now}), ${offset})`;
	}
	return `MAX(COALESCE(${columnExpr}, ${now}), ${offset})`;
}

/**
 * Parse a DB-clock value read back from a query.
 * Postgres returns a `Date`.
 * SQLite returns UTC wall-clock text with no zone.
 */
export function parseDbTime(value: Date | string): Date {
	return typeof value === 'string' ? new Date(`${value.replace(' ', 'T')}Z`) : value;
}

/**
 * The inverse of {@link parseDbTime} for SQLite: UTC text with milliseconds, as TypeORM
 * stores a datetime. Bind it in raw SQL, so text comparisons see one format.
 */
export function toSqliteDbTime(date: Date): string {
	return date.toISOString().replace('T', ' ').replace('Z', '');
}
