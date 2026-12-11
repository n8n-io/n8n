import {
	ALLOWED_AGENT_FILE_EXTENSIONS,
	MAX_AGENT_FILE_SIZE_BYTES,
	MAX_AGENT_FILES_PER_UPLOAD,
	MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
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

/**
 * Applies the upload checks of the server before the request, because the server
 * applies them only after it receives the whole file.
 */
export function checkKnowledgeUpload(
	files: File[],
	limits: KnowledgeUploadLimits,
	existingSizeBytes: number,
): KnowledgeUploadCheck {
	const result: KnowledgeUploadCheck = { accepted: [], wrongType: [], tooLarge: [] };
	for (const file of files) {
		if (!hasAllowedExtension(file.name)) {
			result.wrongType.push(file);
		} else if (file.size > limits.maxFileSizeBytes) {
			result.tooLarge.push(file);
		} else {
			result.accepted.push(file);
		}
	}

	if (result.accepted.length > limits.maxFilesPerUpload) {
		result.rejection = 'too_many_files';
	} else {
		const selectionSizeBytes = result.accepted.reduce((total, file) => total + file.size, 0);
		if (
			result.accepted.length > 0 &&
			existingSizeBytes + selectionSizeBytes > limits.maxTotalSizeBytes
		) {
			result.rejection = 'total_limit';
		}
	}

	return result;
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
