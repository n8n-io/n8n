/**
 * The longest report summary that the browser agent's prompt asks for. The agent cannot count
 * characters exactly, so a summary can be longer.
 */
export const CLOUD_BROWSER_SUMMARY_RECOMMENDED_MAX_LENGTH = 5_000;

/**
 * The host cuts a report summary to this length before the orchestrator receives it. It is above
 * the recommended length, so a summary that is a little too long stays complete.
 */
export const CLOUD_BROWSER_SUMMARY_CUTOFF_LENGTH = 8_000;
