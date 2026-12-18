import { computed } from 'vue';
import { useToast } from '@n8n/composables/useToast';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { formatMbOrGb, formatStorageSize, toMb } from '@n8n/utils/number/bytes';

import {
	checkKnowledgeUpload,
	DEFAULT_KNOWLEDGE_UPLOAD_LIMITS,
	type KnowledgeUploadCheck,
	type KnowledgeUploadLimits,
} from './knowledgeUploadChecks';

/**
 * The toast for a selection over the total limit. Its message takes the limit as `{size}`, the
 * size of the selection as `{needed}` and the space left as `{left}`.
 */
export interface KnowledgeTotalLimitText {
	title: BaseTextKey;
	message: BaseTextKey;
}

/**
 * Checks a file selection against the upload limits of the backend and shows
 * one toast for each rejected file and for a rejected selection.
 */
export function useKnowledgeUploadChecks() {
	const i18n = useI18n();
	const settingsStore = useSettingsStore();
	const { showError } = useToast();

	const limits = computed<KnowledgeUploadLimits>(
		() => settingsStore.moduleSettings.knowledge?.limits ?? DEFAULT_KNOWLEDGE_UPLOAD_LIMITS,
	);

	function showRejection(title: BaseTextKey, message: string) {
		showError(new Error(message), i18n.baseText(title));
	}

	function checkUpload(
		files: File[],
		existingSizeBytes: number,
		totalLimitText: KnowledgeTotalLimitText,
	): KnowledgeUploadCheck {
		const { maxFileSizeBytes, maxFilesPerUpload, maxTotalSizeBytes } = limits.value;
		const result = checkKnowledgeUpload(files, limits.value, existingSizeBytes);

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
		} else if (result.rejection === 'total_limit') {
			const neededBytes = result.accepted.reduce((total, file) => total + file.size, 0);
			showRejection(
				totalLimitText.title,
				i18n.baseText(totalLimitText.message, {
					interpolate: {
						size: formatMbOrGb(maxTotalSizeBytes),
						needed: formatStorageSize(neededBytes),
						left: formatStorageSize(Math.max(0, maxTotalSizeBytes - existingSizeBytes)),
					},
				}),
			);
		}

		return result;
	}

	return { limits, checkUpload };
}
