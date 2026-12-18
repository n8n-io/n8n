// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)

/** The success toast that carries the "Run it automatically" button. */
export const MANUAL_WORKFLOW_TOAST_CLASS = 'manual-workflow-runs-on-its-own-toast';
export const MANUAL_WORKFLOW_TOAST_CUSTOM_CLASS = `content-toast ${MANUAL_WORKFLOW_TOAST_CLASS}`;

/** The toast has no close button. It goes away by itself after this time (paused on hover). */
export const MANUAL_WORKFLOW_TOAST_DURATION_MS = 10_000;

/** `<userId>:<workflowId>,...` of workflows for which the user chose "Keep it manual" in the Assistant. */
export const MANUAL_WORKFLOW_DISMISSED_ASSISTANT_STORAGE_KEY =
	'N8N_MANUAL_WORKFLOW_DISMISSED_ASSISTANT';
// EOF Experiment cleanup
