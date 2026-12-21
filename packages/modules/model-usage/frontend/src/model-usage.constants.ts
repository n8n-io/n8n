/** The id of this module. It must match the backend module id. */
export const MODEL_USAGE_MODULE_ID = 'model-usage';

export const MODEL_USAGE_VIEW = 'ModelUsageView';

/** The scope that the read endpoints need. Only the owner and admins have it. */
export const MODEL_USAGE_READ_SCOPE = 'modelUsage:read';

/** The ranges that the page offers, in days. Ranges longer than the retention period are off. */
export const RANGE_DAYS = [7, 30, 90, 365] as const;

export const DEFAULT_RANGE_DAYS = 30;

export const CALLS_PAGE_SIZES = [25, 50, 100] as const;
