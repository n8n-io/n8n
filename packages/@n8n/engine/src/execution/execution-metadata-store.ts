/**
 * Who wrote a metadata row. `runtime` is for data that the workflow writes
 * while it runs. `host` is for data that the host writes about the execution,
 * such as the votes and tags of n8n. A writer of one scope never changes the
 * rows of the other scope, so two writers can use the same key.
 */
export const METADATA_SCOPES = ['runtime', 'host'] as const;
export type MetadataScope = (typeof METADATA_SCOPES)[number];

export const MAX_METADATA_KEY_LENGTH = 64;
export const MAX_METADATA_VALUE_LENGTH = 255;

export interface ExecutionMetadataEntry {
	executionId: string;
	key: string;
	value: string;
}

/** One condition of a list filter. The execution has a row with this scope, key and value. */
export interface MetadataCondition {
	scope: MetadataScope;
	key: string;
	value: string;
}

export interface MetadataValueCount {
	value: string;
	count: number;
}

/**
 * Key-value metadata of executions. Host writes also set the
 * `exclude_from_pruning` flag of the execution, in the same transaction: an
 * execution with host metadata is kept until a person removes the metadata.
 */
export interface ExecutionMetadataStore {
	/**
	 * Replaces all host values of each key in `values`. A key with an empty
	 * list loses all its values. Keys that `values` does not name keep their
	 * values. Then sets `exclude_from_pruning` to whether the execution still
	 * has host metadata.
	 *
	 * @returns all host metadata of the execution after the write, by key and value.
	 * @throws {ExecutionNotFoundError} if absent.
	 */
	replaceHostMetadata(
		executionId: string,
		values: Readonly<Record<string, readonly string[]>>,
	): Promise<ExecutionMetadataEntry[]>;

	/** The metadata of `scope` of the given executions, by execution, key and value. */
	findMetadata(
		executionIds: readonly string[],
		scope: MetadataScope,
	): Promise<ExecutionMetadataEntry[]>;

	/**
	 * Removes one host value from every execution that has it, for example a
	 * tag that the host deleted. Clears `exclude_from_pruning` of each execution
	 * that has no host metadata left.
	 *
	 * @returns the number of executions that had the value.
	 */
	deleteHostValue(key: string, value: string): Promise<number>;

	/** For each value of a host key, the number of executions that have it. */
	countHostValues(key: string): Promise<MetadataValueCount[]>;
}
