import { computed } from 'vue';
import { useToast } from '@n8n/composables/useToast';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { toMb } from '@n8n/utils/number/bytes';

import {
	checkKnowledgeUpload,
	DEFAULT_KNOWLEDGE_UPLOAD_LIMITS,
	type KnowledgeUploadCheck,
	type KnowledgeUploadLimits,
	type KnowledgeUploadTarget,
} from './knowledgeUploadChecks';
import { useKnowledgeStorageLimitError } from './useKnowledgeStorageLimitError';

/** The owner of the total limit: the files of an agent, or a collection. */
export type KnowledgeUploadScope = 'agent' | 'collection';

/**
 * Checks a file selection against the upload limits of the backend and shows
 * one toast for each rejected file and for a rejected selection.
 */
export function useKnowledgeUploadChecks() {
	const i18n = useI18n();
	const settingsStore = useSettingsStore();
	const { showError } = useToast();
	const { showStorageLimit } = useKnowledgeStorageLimitError();

	const limits = computed<KnowledgeUploadLimits>(
		() => settingsStore.moduleSettings.knowledge?.limits ?? DEFAULT_KNOWLEDGE_UPLOAD_LIMITS,
	);

	function showRejection(title: BaseTextKey, message: string) {
		showError(new Error(message), i18n.baseText(title));
	}

	/** A selection over the total limit shows the same message as a refusal of the server. */
	function checkUpload(
		files: File[],
		scope: KnowledgeUploadScope,
		target: KnowledgeUploadTarget,
	): KnowledgeUploadCheck {
		const { maxFileSizeBytes, maxFilesPerUpload, maxTotalSizeBytes } = limits.value;
		const result = checkKnowledgeUpload(files, limits.value, target);

		for (const file of result.wrongType) {
			showRejection(
				'agents.builder.files.uploadFileType.title',
				i18n.baseText('agents.builder.files.uploadFileType.message', {
					interpolate: { name: file.name },
				}),
			);
		}
		for (const file of result.tooLarge) {
			showRejection(
				'agents.builder.files.uploadFileTooLarge.title',
				i18n.baseText('agents.builder.files.uploadFileTooLarge.message', {
					interpolate: { name: file.name, size: String(toMb(maxFileSizeBytes)) },
				}),
			);
		}
		if (result.rejection === 'too_many_files') {
			showRejection(
				'agents.builder.files.uploadTooManyFiles.title',
				i18n.baseText('agents.builder.files.uploadTooManyFiles.message', {
					interpolate: { max: String(maxFilesPerUpload) },
				}),
			);
		} else if (result.rejection === 'total_limit' && scope === 'collection') {
			showStorageLimit({ limit: 'storage', scope: 'collection', limitBytes: maxTotalSizeBytes });
		} else if (result.rejection === 'total_limit') {
			const replacedSizeBytes = target.replacedSizeBytes ?? 0;
			showStorageLimit({
				limit: 'storage',
				scope: 'agent',
				limitBytes: maxTotalSizeBytes,
				requiredBytes: result.acceptedBytes - replacedSizeBytes,
				availableBytes: Math.max(0, maxTotalSizeBytes - target.existingSizeBytes),
			});
		}

		return result;
	}

	return { limits, checkUpload };
}
