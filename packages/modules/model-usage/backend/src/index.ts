// Export the public API here. Do not export ModelUsageModule from this file.
export { ModelUsageConfig } from './model-usage.config';
export type { ModelUsageMetricsEventMap } from './model-usage-metrics.events';
export type { ModelUsageService } from './model-usage.service';

// Readers of the config must not load the database code when the module is off.
export const loadModelUsageService = async () => await import('./model-usage.service.js');
