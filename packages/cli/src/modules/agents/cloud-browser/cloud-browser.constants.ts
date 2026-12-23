import { Time } from '@n8n/constants';

/** A session that no tool call used for this long is released. */
export const CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS = 15 * Time.minutes.toMilliseconds;

/** A session stays open this long while the user has control of it. */
export const CLOUD_BROWSER_USER_CONTROL_TIMEOUT_MS = 30 * Time.minutes.toMilliseconds;

/**
 * The most time that the save offer waits for the user's saved login of the site. The client
 * waits only 2 seconds for the offer, so after this the offer comes without the date.
 */
export const CLOUD_BROWSER_SAVED_LOGIN_LOOKUP_TIMEOUT_MS = 1 * Time.seconds.toMilliseconds;

export const CLOUD_BROWSER_START_SESSION_TOOL_NAME = 'browser_start_session';

export const CLOUD_BROWSER_REQUEST_USER_ACTION_TOOL_NAME = 'browser_request_user_action';

export const CLOUD_BROWSER_CREATE_CREDENTIAL_TOOL_NAME = 'browser_create_credential';

/** Toolkit tools that capture secrets and create credentials. A captured secret stays in the session. */
export const CLOUD_BROWSER_CREDENTIAL_TOOLS: ReadonlySet<string> = new Set([
	'browser_capture_secret',
	CLOUD_BROWSER_CREATE_CREDENTIAL_TOOL_NAME,
]);

/**
 * Toolkit tools the model gets in the cloud browser. A tool that is not in this list stays
 * hidden, so a new toolkit tool reaches the cloud browser only after someone adds it here.
 */
export const CLOUD_BROWSER_TOOLKIT_TOOL_NAMES: ReadonlySet<string> = new Set([
	// Navigation
	'browser_navigate',
	'browser_back',
	'browser_forward',
	'browser_reload',
	// Page interaction
	'browser_click',
	'browser_type',
	'browser_press',
	'browser_hover',
	'browser_drag',
	'browser_select',
	'browser_scroll',
	'browser_dialog',
	'browser_wait',
	// Page inspection
	'browser_snapshot',
	'browser_content',
	'browser_console',
	'browser_network',
	// Windows. A site opens a window itself; the agent can only list and close them.
	'browser_tab_list',
	'browser_tab_close',
	// Credentials. Only a run that may create credentials gets them.
	...CLOUD_BROWSER_CREDENTIAL_TOOLS,
]);

/** Whether the tool is a cloud browser tool. Its session lives in the memory of one process. */
export function isCloudBrowserTool(toolName: string): boolean {
	return (
		toolName === CLOUD_BROWSER_START_SESSION_TOOL_NAME ||
		toolName === CLOUD_BROWSER_REQUEST_USER_ACTION_TOOL_NAME ||
		CLOUD_BROWSER_TOOLKIT_TOOL_NAMES.has(toolName)
	);
}

/**
 * Whether a browser task that waits for the user lost what it needs when n8n restarted:
 * - A user action needs the open browser.
 * - A credential card needs the captured secrets, which only the session holds, in memory.
 * - A hostname card needs neither. After an Allow, the agent can open a new session.
 */
export function needsCloudBrowserSession(toolName: string, kind: 'approval' | 'userAction') {
	if (kind === 'userAction') return isCloudBrowserTool(toolName);
	return toolName === CLOUD_BROWSER_CREATE_CREDENTIAL_TOOL_NAME;
}

/** What the agent gets when n8n restarted while its browser task waited for the user. */
export const CLOUD_BROWSER_RESTARTED_ERROR =
	'The browser closed because n8n restarted while the task waited for the user. Its pages, sign-ins, cookies and captured secrets are gone.';
