import { useStorage } from '@n8n/composables/useStorage';

/** The local storage key that turns the sample mode on. */
export const SAMPLE_MODE_STORAGE_KEY = 'N8N_FORCE_FIRST_WORKFLOW_SAMPLE';

/** The account that the sample mode connects, in place of a real sign-in. */
export const SAMPLE_CREDENTIAL = { id: 'sample-credential', name: 'Sample account' };

/**
 * Local development only. The sample mode lets the flow go through without a mailbox or a Slack
 * account. Set the key in the console: `localStorage.setItem('N8N_FORCE_FIRST_WORKFLOW_SAMPLE', 'true')`.
 * A production build never turns it on.
 */
export function isSampleMode(): boolean {
	if (!import.meta.env.DEV) return false;

	return useStorage(SAMPLE_MODE_STORAGE_KEY).value === 'true';
}
