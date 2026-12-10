import { Time } from '@n8n/constants';

/** A session that no tool call used for this long is released. */
export const CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS = 15 * Time.minutes.toMilliseconds;

/** A session stays open this long while the user has control of it. */
export const CLOUD_BROWSER_USER_CONTROL_TIMEOUT_MS = 30 * Time.minutes.toMilliseconds;

export const CLOUD_BROWSER_START_SESSION_TOOL_NAME = 'browser_start_session';

export const CLOUD_BROWSER_REQUEST_USER_ACTION_TOOL_NAME = 'browser_request_user_action';
