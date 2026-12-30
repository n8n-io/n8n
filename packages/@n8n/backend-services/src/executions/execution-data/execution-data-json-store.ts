import { JsonStore } from '@n8n/blob-storage';
import { Service } from '@n8n/di';
import { ErrorReporter, FsByteStoreService } from 'n8n-core';
import { randomBytes } from 'node:crypto';

import { EXECUTION_DATA_BUNDLE_VERSION } from './constants';
import { CorruptedExecutionDataError } from './corrupted-execution-data.error';
import { ExecutionDataWriteError } from './execution-data-write.error';
import type { BundleRef, ExecutionDataPayload } from './types';

/**
 * Stores execution data bundles as JSON blobs. The `fs` backend is always
 * available, but `s3` and `az` are registered at startup only if configured.
 */
@Service()
export class ExecutionDataJsonStore extends JsonStore<BundleRef, ExecutionDataPayload> {
	constructor(fsByteStore: FsByteStoreService, errorReporter: ErrorReporter) {
		super({
			byteStores: { fs: fsByteStore },
			version: EXECUTION_DATA_BUNDLE_VERSION,
			key: ({ workflowId, executionId, bundleFileName }) =>
				['workflows', workflowId, 'executions', executionId, 'execution_data', bundleFileName].join(
					'/',
				),
			getId: (ref) => ref.executionId,
			createWriteError: (ref, cause) => new ExecutionDataWriteError(ref, cause),
			createCorruptedError: (ref, cause) => new CorruptedExecutionDataError(ref, cause),
			reportError: (error) => errorReporter.error(error),
		});
	}
}

export function newBundleFileName(): string {
	return `bundle-${randomBytes(8).toString('hex')}.json`;
}
