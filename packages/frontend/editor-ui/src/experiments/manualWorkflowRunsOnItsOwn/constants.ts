// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)

/** The success toast that carries the "Make it run on its own" button. */
export const MANUAL_WORKFLOW_TOAST_CLASS = 'manual-workflow-runs-on-its-own-toast';
export const MANUAL_WORKFLOW_TOAST_CUSTOM_CLASS = `content-toast ${MANUAL_WORKFLOW_TOAST_CLASS}`;

/** `<userId>:<workflowId>,...` of workflows whose toast offer the user closed, in this browser. */
export const MANUAL_WORKFLOW_DISMISSED_TOAST_STORAGE_KEY = 'N8N_MANUAL_WORKFLOW_DISMISSED_TOAST';

/** `<userId>:<workflowId>,...` of workflows for which the user chose "Keep it manual" in the Assistant. */
export const MANUAL_WORKFLOW_DISMISSED_ASSISTANT_STORAGE_KEY =
	'N8N_MANUAL_WORKFLOW_DISMISSED_ASSISTANT';
// EOF Experiment cleanup
