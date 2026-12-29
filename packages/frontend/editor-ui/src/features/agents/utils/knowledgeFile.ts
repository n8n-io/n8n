import type { AgentFileDto } from '@n8n/api-types';
import type { BaseTextKey, useI18n } from '@n8n/i18n';

/** The fields that agent files and collection files share, so one viewer serves both. */
export type KnowledgeFileSummary = Pick<
	AgentFileDto,
	'id' | 'fileName' | 'mimeType' | 'fileSizeBytes'
>;

/** The fields that the file list shows, for agent files and collection files. */
export type KnowledgeFileListItem = KnowledgeFileSummary & Pick<AgentFileDto, 'createdAt'>;

export type KnowledgeFileKind = 'csv' | 'markdown' | 'pdf' | 'txt' | 'other';

export function getKnowledgeFileKind(
	file: Pick<KnowledgeFileSummary, 'fileName' | 'mimeType'>,
): KnowledgeFileKind {
	// Stryker disable next-line OptionalChaining: split() always returns at least one part.
	const extension = file.fileName.split('.').pop()?.toLowerCase();
	if (extension === 'csv' || file.mimeType === 'text/csv') return 'csv';
	if (extension === 'pdf' || file.mimeType === 'application/pdf') return 'pdf';
	if (extension === 'md' || extension === 'markdown' || file.mimeType === 'text/markdown') {
		return 'markdown';
	}
	if (extension === 'txt' || file.mimeType === 'text/plain') return 'txt';
	return 'other';
}

const KNOWLEDGE_FILE_TYPE_KEYS: Record<KnowledgeFileKind, BaseTextKey> = {
	csv: 'agents.builder.files.type.csv',
	pdf: 'agents.builder.files.type.pdf',
	markdown: 'agents.builder.files.type.markdown',
	txt: 'agents.builder.files.type.txt',
	other: 'agents.builder.files.type.file',
};

export function getKnowledgeFileTypeLabel(
	file: Pick<KnowledgeFileSummary, 'fileName' | 'mimeType'>,
	i18n: ReturnType<typeof useI18n>,
): string {
	return i18n.baseText(KNOWLEDGE_FILE_TYPE_KEYS[getKnowledgeFileKind(file)]);
}

export function formatKnowledgeFileSize(bytes: number, i18n: ReturnType<typeof useI18n>): string {
	if (bytes < 1024) {
		return i18n.baseText('agents.builder.files.size.bytes', { interpolate: { bytes } });
	}
	const kilobytes = bytes / 1024;
	if (kilobytes < 1024) {
		return i18n.baseText('agents.builder.files.size.kilobytes', {
			interpolate: { kilobytes: kilobytes.toFixed(1) },
		});
	}
	const megabytes = kilobytes / 1024;
	return i18n.baseText('agents.builder.files.size.megabytes', {
		interpolate: { megabytes: megabytes.toFixed(1) },
	});
}
