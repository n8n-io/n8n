/**
 * A message that another surface (the n8n Assistant) hands to the preview chat
 * of an agent. It waits in the tab's session storage, not in the URL: a long
 * message stays out of the address bar and the browser history. The builder
 * reads it once when it opens the preview, and sends it there.
 */
const STORAGE_PREFIX = 'N8N_AGENT_PREVIEW_HANDOFF:';

function storageKey(projectId: string, agentId: string): string {
	return `${STORAGE_PREFIX}${projectId}:${agentId}`;
}

export function stashAgentPreviewHandoff(projectId: string, agentId: string, prompt: string): void {
	sessionStorage.setItem(storageKey(projectId, agentId), prompt);
}

/** Returns the waiting message and removes it, so a reload does not send it twice. */
export function consumeAgentPreviewHandoff(projectId: string, agentId: string): string | undefined {
	const key = storageKey(projectId, agentId);
	const prompt = sessionStorage.getItem(key);
	if (prompt === null) return undefined;
	sessionStorage.removeItem(key);
	return prompt.trim() ? prompt : undefined;
}
