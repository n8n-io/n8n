// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
export const UNPUBLISHED_WORKFLOWS_REMINDER_MODAL_KEY = 'unpublishedWorkflowsReminderModal';

/** `?action=` on the canvas route: the canvas opens the publish modal once it mounts. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION = 'unpublishedWorkflowsReminder';

/** Set in the user's `dismissedCallouts` once the user was exposed to the experiment. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT = '160_unpublished_workflows_reminder';

/** `<userId>` once the user was exposed, so that the other open tabs do not expose again. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_STORAGE_KEY =
	'N8N_UNPUBLISHED_WORKFLOWS_REMINDER_SEEN';

/** The Assistant thread that a reminder button started for each workflow, in this browser. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_THREADS_STORAGE_KEY =
	'N8N_UNPUBLISHED_WORKFLOWS_REMINDER_THREADS';

/** The last check that found no workflow, so the next app loads skip the request. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_EMPTY_CHECK_STORAGE_KEY =
	'N8N_UNPUBLISHED_WORKFLOWS_REMINDER_EMPTY_CHECK';

/** After a check that found no workflow, the reminder checks again after this many hours. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_EMPTY_RECHECK_HOURS = 24;

/** `<userId>:<timestamp>` of the user's last click or key press in this browser. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_LAST_ACTIVE_STORAGE_KEY =
	'N8N_UNPUBLISHED_WORKFLOWS_REMINDER_LAST_ACTIVE';

/** A new session starts after this many idle minutes, like the PostHog and data team sessions. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_IDLE_MINUTES = 30;

/** The last activity is written at most once in this interval. */
export const UNPUBLISHED_WORKFLOWS_REMINDER_ACTIVITY_WRITE_INTERVAL_MS = 60 * 1000;

export const UNPUBLISHED_WORKFLOWS_REMINDER_MAX_ROWS = 3;

export type UnpublishedWorkflowsReminderSurface =
	| 'workflows_list'
	| 'assistant_home'
	| 'assistant_thread'
	| 'canvas'
	| 'other';
// EOF Experiment cleanup
