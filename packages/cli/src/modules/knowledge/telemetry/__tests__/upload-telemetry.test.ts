import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';

import {
	agentsStorageLimitError,
	agentStorageLimitError,
	collectionStorageLimitError,
} from '../../files/knowledge-storage-limit.error';
import { KnowledgeUploadError } from '../../files/knowledge-upload.error';
import { toUploadedFilesTelemetry, uploadFailureReason } from '../upload-telemetry';

describe('toUploadedFilesTelemetry', () => {
	it('counts the files and sums their bytes', () => {
		const result = toUploadedFilesTelemetry([
			{ file: { mimeType: 'text/plain', fileSizeBytes: 10 }, contentHash: 'a' },
			{ file: { mimeType: 'application/pdf', fileSizeBytes: 32 }, contentHash: 'b' },
		]);

		expect(result.file_count).toBe(2);
		expect(result.total_bytes).toBe(42);
		expect(result.files).toEqual([
			{ content_hash: 'a', mime_type: 'text/plain', size_bytes: 10 },
			{ content_hash: 'b', mime_type: 'application/pdf', size_bytes: 32 },
		]);
	});

	it('includes content_hash only when it is defined', () => {
		const { files } = toUploadedFilesTelemetry([
			{ file: { mimeType: 'text/plain', fileSizeBytes: 1 } },
		]);

		expect(files[0]).toEqual({ mime_type: 'text/plain', size_bytes: 1 });
		expect(files[0]).not.toHaveProperty('content_hash');
	});

	it('returns zero counts for an empty list', () => {
		expect(toUploadedFilesTelemetry([])).toEqual({ file_count: 0, total_bytes: 0, files: [] });
	});
});

describe('uploadFailureReason', () => {
	it.each([
		['collection', collectionStorageLimitError(10), 'total_limit'],
		[
			'agent',
			agentStorageLimitError({ limitBytes: 10, usedBytes: 9, requiredBytes: 2, addition: 'files' }),
			'total_limit',
		],
		['agents', agentsStorageLimitError(10, []), 'agent_total_limit'],
	])('returns the reason of a storage limit error of scope %s', (_scope, error, reason) => {
		expect(uploadFailureReason(error)).toBe(reason);
	});

	it('returns the reason of a KnowledgeUploadError', () => {
		const error = new KnowledgeUploadError('exists', 'duplicate_name');

		expect(uploadFailureReason(error)).toBe('duplicate_name');
	});

	it.each([
		['NotFoundError', new NotFoundError('missing')],
		['ForbiddenError', new ForbiddenError('forbidden')],
	])('returns undefined for a %s', (_name, error) => {
		expect(uploadFailureReason(error)).toBeUndefined();
	});

	it.each([
		['a plain Error', new Error('boom')],
		['a BadRequestError', new BadRequestError('bad')],
	])('returns unknown for %s', (_name, error) => {
		expect(uploadFailureReason(error)).toBe('unknown');
	});
});
