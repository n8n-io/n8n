import type { GlobalConfig } from '@n8n/config';

export function getStorageWarningThreshold(config: GlobalConfig['dataTable']): number {
	return Math.min(config.warningThreshold ?? Math.floor(0.8 * config.maxSize), config.maxSize);
}
