// The repo pins @types/node to v20, which has no types for `node:sqlite`.
// These declarations cover the parts of the module that this package uses.
declare module 'node:sqlite' {
	export type SQLInputValue = null | number | bigint | string | NodeJS.ArrayBufferView;
	export type SQLOutputValue = null | number | bigint | string | Uint8Array;

	export interface StatementResultingChanges {
		changes: number | bigint;
		lastInsertRowid: number | bigint;
	}

	export interface StatementSync {
		all(...params: SQLInputValue[]): Array<Record<string, SQLOutputValue>>;
		get(...params: SQLInputValue[]): Record<string, SQLOutputValue> | undefined;
		run(...params: SQLInputValue[]): StatementResultingChanges;
	}

	export class DatabaseSync {
		constructor(path: string);
		exec(sql: string): void;
		prepare(sql: string): StatementSync;
		close(): void;
	}
}
