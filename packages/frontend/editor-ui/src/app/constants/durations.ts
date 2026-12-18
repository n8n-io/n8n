/**
 * Performance Optimizations
 */

export const LOGS_EXECUTION_DATA_THROTTLE_DURATION = 1000;
export const CANVAS_EXECUTION_DATA_THROTTLE_DURATION = 500;

/**
 * Repeat group-header clicks within this window are treated as one
 * double-click and toggle collapse only once. Kept well below the OS
 * double-click interval (~500ms) so deliberate fast re-clicks still register.
 */
export const CANVAS_GROUP_HEADER_TOGGLE_SUPPRESS_DURATION = 250;

/** Duration of the canvas pan that brings selected nodes into view */
export const CANVAS_PAN_INTO_VIEW_DURATION = 200;

export const EXPRESSION_EDITOR_PARSER_TIMEOUT = 15_000; // ms

export const CLOUD_TRIAL_CHECK_INTERVAL = 5000;

/**
 * Units of time in milliseconds
 */

export const TIME = {
	SECOND: 1000,
	MINUTE: 60 * 1000,
	HOUR: 60 * 60 * 1000,
	DAY: 24 * 60 * 60 * 1000,
};

export const THREE_DAYS_IN_MILLIS = 3 * TIME.DAY;
export const SEVEN_DAYS_IN_MILLIS = 7 * TIME.DAY;
export const SIX_MONTHS_IN_MILLIS = 6 * 30 * TIME.DAY;

/**
 * Progress polling for an agent eval run. A run executes the agent once per case,
 * so seconds is the right granularity — polling tighter only adds requests without
 * the user seeing anything sooner.
 */
export const AGENT_EVAL_RUN_POLL_INTERVAL = 2 * TIME.SECOND;
/** Give up on a run that never settles, so a forgotten tab can't poll indefinitely. */
export const AGENT_EVAL_RUN_POLL_TIMEOUT = 10 * TIME.MINUTE;
/** One failed poll is a blip worth retrying; a sustained run of them means we've lost the run. */
export const AGENT_EVAL_RUN_POLL_MAX_ERRORS = 3;

/** How often to ask again for a cloud browser's live view until its browser is live. */
export const CLOUD_BROWSER_LIVE_VIEW_RETRY_INTERVAL = 3 * TIME.SECOND;

/** How long "I'm done" waits to learn which login the user can save, before it stops waiting. */
export const CLOUD_BROWSER_LOGIN_TO_SAVE_TIMEOUT = 2 * TIME.SECOND;

/** How long the editor waits for `nodeExecuteAfterData` before it fetches the node's output. */
export const TRIMMED_RUN_DATA_FILL_DELAY = 3 * TIME.SECOND;

/** How long an active engine v2 run can send no push message before the editor fetches it. */
export const EXECUTION_PUSH_SILENCE_REPAIR_DELAY = 10 * TIME.SECOND;

/** The longest wait between two fetches of a silent run. The wait doubles after each fetch that changes nothing. */
export const EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY = 60 * TIME.SECOND;

export const LOADING_ANIMATION_MIN_DURATION = 1000;

export const AGENT_EXTERNAL_UPDATE_NOTICE_DURATION = 5 * TIME.MINUTE;

/** Shows the summary fallback if background results never reach the agent. */
export const AGENT_SUMMARY_WAIT_TIMEOUT = 2 * TIME.MINUTE;

/** Keeps short agent tool and skill calls perceptible without adding continuous motion. */
export const AGENT_CAPABILITY_ACTIVE_MIN_DURATION = 300;

/** Keeps a completed setup item visible briefly before returning to the checklist. */
export const SETUP_PANEL_SUCCESS_DELAY = 650;

/** Hover-intent delays for reveal-on-hover affordances (e.g. a collapsed group's description). */
export const HOVER_DELAY = {
	/** Delay before a hovered affordance reveals its content. */
	SHOW: 300,
	/** Grace period before hiding, so the cursor can bridge onto the revealed content. */
	LEAVE: 150,
} as const;

// `DEBOUNCE_TIME` moved to `@n8n/frontend-constants/durations` so a module outside the
// shell can debounce with the same values. Re-exported here for existing importers.
export { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';

/** Timing for the Agent builder's template prompt preview. */
export const AGENT_PROMPT_INSPIRATION_TIMING = {
	TYPE: 35,
	ERASE: 15,
	HOLD: 5 * TIME.SECOND,
} as const;

/**
 * Modal prefetch (`usePrefetchModals`). The idle timeout starts a load on a page that is
 * never idle. The fallback delay replaces the idle wait where `requestIdleCallback` is missing.
 */
export const MODAL_PREFETCH_IDLE_TIMEOUT = 5 * TIME.SECOND;
export const MODAL_PREFETCH_FALLBACK_DELAY = 2 * TIME.SECOND;

/** How long the model picker waits for the models of a new credential before it shows the dialog again. */
export const AGENT_CREDENTIAL_MODELS_WAIT_TIMEOUT = 10 * TIME.SECOND;
