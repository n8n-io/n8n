import { JsonStore } from '@n8n/blob-storage';
import { Service } from '@n8n/di';
import { ErrorReporter, FsByteStoreService } from 'n8n-core';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import { EXECUTION_DATA_BUNDLE_FILENAME, EXECUTION_DATA_BUNDLE_VERSION } from './constants';
import { CorruptedExecutionDataError } from './corrupted-execution-data.error';
import { ExecutionDataWriteError } from './execution-data-write.error';
import type { ExecutionDataPayload, ExecutionRef } from './types';

const bundleKey = ({ workflowId, executionId }: ExecutionRef) =>
	[
		'workflows',
		workflowId,
		'executions',
		executionId,
		'execution_data',
		EXECUTION_DATA_BUNDLE_FILENAME,
	].join('/');

/**
 * Stores execution data bundles as JSON blobs. The `fs` backend is always
 * available, but `s3` and `az` are registered at startup only if configured.
 */
@Service()
export class ExecutionDataJsonStore extends JsonStore<ExecutionRef, ExecutionDataPayload> {
	constructor(
		private readonly fsByteStore: FsByteStoreService,
		errorReporter: ErrorReporter,
	) {
		super({
			byteStores: { fs: fsByteStore },
			version: EXECUTION_DATA_BUNDLE_VERSION,
			key: bundleKey,
			getId: (ref) => ref.executionId,
			createWriteError: (ref, cause) => new ExecutionDataWriteError(ref, cause),
			createCorruptedError: (ref, cause) => new CorruptedExecutionDataError(ref, cause),
			reportError: (error) => errorReporter.error(error),
		});
	}

	/**
	 * Tells if the folder of an `fs` bundle is still on disk. When n8n deletes a bundle, it also
	 * removes the folders that become empty. Thus a folder without its bundle shows that a process
	 * outside n8n removed the file, for example a pruner that deletes old files but keeps folders.
	 */
	async hasBundleFolder(ref: ExecutionRef) {
		const folder = path.dirname(this.fsByteStore.getAbsolutePath(bundleKey(ref)));
		try {
			return (await stat(folder)).isDirectory();
		} catch {
			return false;
		}
	}
}
