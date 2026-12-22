/**
 * DESIGN PREVIEW ONLY. The same dev-only flag as the Inbox preview
 * (packages/modules/inbox/frontend/src/findings/inboxFindings.ts).
 */
function readPreviewToggle(): boolean {
	if (!import.meta.env.DEV) return false;
	try {
		return globalThis.localStorage?.getItem('N8N_DEV_INBOX_FINDINGS_PREVIEW') === 'true';
	} catch {
		return false;
	}
}

export const SHOW_SELF_HEALING_BEHAVIOR_PREVIEW = readPreviewToggle();
