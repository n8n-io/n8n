import { Time } from '@n8n/constants';
import { escapeXmlAttribute, escapeXmlText } from '@n8n/utils/string/escape-xml';

/** A session that no tool call used for this long is released. */
export const CLOUD_BROWSER_SESSION_IDLE_TIMEOUT_MS = 15 * Time.minutes.toMilliseconds;

/** A session stays open this long while the user has control of it. */
export const CLOUD_BROWSER_USER_CONTROL_TIMEOUT_MS = 30 * Time.minutes.toMilliseconds;

export const CLOUD_BROWSER_START_SESSION_TOOL_NAME = 'browser_start_session';

export const CLOUD_BROWSER_REQUEST_USER_ACTION_TOOL_NAME = 'browser_request_user_action';

/** Marks a note that the user wrote when they gave the browser back, so an agent knows it is theirs. */
export const USER_BROWSER_NOTE_TAG = 'user_browser_note';

/** Wraps the user's note in its tag. The note cannot close the tag early. */
export function userBrowserNote(
	note: string,
	{ intro, taskId }: { intro?: string; taskId?: string } = {},
) {
	const openTag = `<${USER_BROWSER_NOTE_TAG}${taskId === undefined ? '' : ` taskId="${escapeXmlAttribute(taskId)}"`}>`;
	const closeTag = `</${USER_BROWSER_NOTE_TAG}>`;
	if (intro === undefined) return `${openTag}${escapeXmlText(note)}${closeTag}`;
	return [openTag, intro, escapeXmlText(note), closeTag].join('\n');
}

/**
 * Toolkit tools the model gets in the cloud browser. A tool that is not in this list stays
 * hidden, so a new toolkit tool reaches the cloud browser only after someone adds it here.
 */
export const CLOUD_BROWSER_TOOLKIT_TOOLS: ReadonlySet<string> = new Set([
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
]);

/** Whether the tool is a cloud browser tool. Its session lives in the memory of one process. */
export function isCloudBrowserTool(toolName: string): boolean {
	return (
		toolName === CLOUD_BROWSER_START_SESSION_TOOL_NAME ||
		toolName === CLOUD_BROWSER_REQUEST_USER_ACTION_TOOL_NAME ||
		CLOUD_BROWSER_TOOLKIT_TOOLS.has(toolName)
	);
}

/** What the agent gets when n8n restarted while its browser task waited for the user. */
export const CLOUD_BROWSER_RESTARTED_ERROR =
	'The browser closed because n8n restarted while the task waited for the user. Its pages, sign-ins and cookies are gone.';
