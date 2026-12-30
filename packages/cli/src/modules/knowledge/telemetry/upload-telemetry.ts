import { ForbiddenError, NotFoundError } from '@n8n/errors';

import { KnowledgeStorageLimitError } from '../files/knowledge-storage-limit.error';
import {
	KnowledgeUploadError,
	type KnowledgeUploadFailureReason,
} from '../files/knowledge-upload.error';

interface UploadedFileResult {
	file: { mimeType: string; fileSizeBytes: number };
	contentHash?: string;
}

/** Builds the file part of an upload telemetry event, shared by agents and collections. */
export function toUploadedFilesTelemetry(results: UploadedFileResult[]) {
	const files = results.map(({ file, contentHash }) => ({
		...(contentHash === undefined ? {} : { content_hash: contentHash }),
		mime_type: file.mimeType,
		size_bytes: file.fileSizeBytes,
	}));

	return {
		file_count: files.length,
		total_bytes: files.reduce((sum, file) => sum + file.size_bytes, 0),
		files,
	};
}

/** Undefined means the error is not a rejected upload, so send no event. */
export function uploadFailureReason(
	error: unknown,
): KnowledgeUploadFailureReason | 'unknown' | undefined {
	if (error instanceof NotFoundError || error instanceof ForbiddenError) return undefined;
	if (error instanceof KnowledgeUploadError || error instanceof KnowledgeStorageLimitError) {
		return error.reason;
	}
	return 'unknown';
}
