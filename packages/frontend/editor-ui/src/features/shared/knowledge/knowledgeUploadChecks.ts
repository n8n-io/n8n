import {
	ALLOWED_AGENT_FILE_EXTENSIONS,
	MAX_AGENT_FILE_SIZE_BYTES,
	MAX_AGENT_FILES_PER_UPLOAD,
	MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
	getKnowledgeContentFileName,
	type FrontendModuleSettings,
} from '@n8n/api-types';

export type KnowledgeUploadLimits = NonNullable<FrontendModuleSettings['knowledge']>['limits'];

/** The limits of the backend at default configuration, for module settings without a knowledge entry. */
export const DEFAULT_KNOWLEDGE_UPLOAD_LIMITS: KnowledgeUploadLimits = {
	maxFileSizeBytes: MAX_AGENT_FILE_SIZE_BYTES,
	maxFilesPerUpload: MAX_AGENT_FILES_PER_UPLOAD,
	maxTotalSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
};

export interface KnowledgeUploadCheck {
	/** The files that pass the checks of each file. */
	accepted: File[];
	/** The size of the accepted files together. */
	acceptedBytes: number;
	wrongType: File[];
	tooLarge: File[];
	/** Set when the accepted files together break a limit, so none of them can upload. */
	rejection?: 'too_many_files' | 'total_limit';
}

const allowedExtensions = new Set<string>(ALLOWED_AGENT_FILE_EXTENSIONS);

// Same rule as path.extname on the server: a leading dot does not start an extension.
function hasAllowedExtension(fileName: string) {
	const dot = fileName.lastIndexOf('.');
	return dot > 0 && allowedExtensions.has(fileName.slice(dot).toLowerCase());
}

/** What the files go into: the size it has, and the size of a file that the upload replaces. */
export interface KnowledgeUploadTarget {
	existingSizeBytes: number;
	replacedSizeBytes?: number;
}

/**
 * Applies the upload checks of the server before the request, because the server
 * applies them only after it receives the whole file.
 */
export function checkKnowledgeUpload(
	files: File[],
	limits: KnowledgeUploadLimits,
	{ existingSizeBytes, replacedSizeBytes = 0 }: KnowledgeUploadTarget,
): KnowledgeUploadCheck {
	const result: KnowledgeUploadCheck = {
		accepted: [],
		acceptedBytes: 0,
		wrongType: [],
		tooLarge: [],
	};
	for (const file of files) {
		if (!hasAllowedExtension(file.name)) {
			result.wrongType.push(file);
		} else if (file.size > limits.maxFileSizeBytes) {
			result.tooLarge.push(file);
		} else {
			result.accepted.push(file);
			result.acceptedBytes += file.size;
		}
	}

	// Like the server, a replace that does not grow makes no new use of the limit.
	const growthBytes = result.acceptedBytes - replacedSizeBytes;
	if (result.accepted.length > limits.maxFilesPerUpload) {
		result.rejection = 'too_many_files';
	} else if (
		result.accepted.length > 0 &&
		growthBytes > 0 &&
		existingSizeBytes + growthBytes > limits.maxTotalSizeBytes
	) {
		result.rejection = 'total_limit';
	}

	return result;
}

export interface KnowledgeDuplicateFile<T> {
	file: File;
	/** The file of the collection that has the same stored name. */
	existingFile: T;
}

/**
 * Splits a selection into new files and files whose stored name is already in the
 * collection. A PDF is stored as text, so `a.pdf` is a duplicate of `a.txt`.
 */
export function findDuplicateKnowledgeFiles<T extends { fileName: string }>(
	files: File[],
	existingFiles: T[],
): { newFiles: File[]; duplicates: Array<KnowledgeDuplicateFile<T>> } {
	const existingByContentName = new Map<string, T>();
	for (const existingFile of existingFiles) {
		const contentName = getKnowledgeContentFileName(existingFile.fileName);
		if (contentName !== undefined) {
			existingByContentName.set(contentName, existingFile);
		}
	}

	const newFiles: File[] = [];
	const duplicates: Array<KnowledgeDuplicateFile<T>> = [];
	for (const file of files) {
		const contentName = getKnowledgeContentFileName(file.name);
		const existingFile =
			contentName === undefined ? undefined : existingByContentName.get(contentName);
		if (existingFile) {
			duplicates.push({ file, existingFile });
		} else {
			newFiles.push(file);
		}
	}
	return { newFiles, duplicates };
}

export interface KnowledgeUploadRejectionReport {
	reason: NonNullable<KnowledgeUploadCheck['rejection']> | 'file_type' | 'file_size';
	fileCount: number;
}

/** The client rejections to report for one selection. A rejected selection reports only its own reason. */
export function uploadRejectionReports(
	check: KnowledgeUploadCheck,
): KnowledgeUploadRejectionReport[] {
	if (check.rejection) {
		return [{ reason: check.rejection, fileCount: check.accepted.length }];
	}
	const reports: KnowledgeUploadRejectionReport[] = [];
	if (check.wrongType.length > 0) {
		reports.push({ reason: 'file_type', fileCount: check.wrongType.length });
	}
	if (check.tooLarge.length > 0) {
		reports.push({ reason: 'file_size', fileCount: check.tooLarge.length });
	}
	return reports;
}
