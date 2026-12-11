import { Time } from '@n8n/constants';

/** A session that no tool call used for this long is released. */
export const CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS = 15 * Time.minutes.toMilliseconds;

export const CLOUD_BROWSER_START_SESSION_TOOL_NAME = 'browser_start_session';
