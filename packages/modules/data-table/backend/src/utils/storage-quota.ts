import type { GlobalConfig } from '@n8n/config';

const DEFAULT_WARNING_RATIO = 0.8;

/** The warning never starts above the limit. */
export function getStorageWarningThreshold(config: GlobalConfig['dataTable']): number {
	const defaultThreshold = Math.floor(DEFAULT_WARNING_RATIO * config.maxSize);
	const threshold = config.warningThreshold ?? defaultThreshold;

	return Math.min(threshold, config.maxSize);
}
