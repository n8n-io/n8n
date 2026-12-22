/**
 * The app that the next Assistant tab of a server opens. The app page sets it before it opens
 * the Assistant, and the server view in the Assistant takes it once.
 */
const pending = new Map<string, string>();

export function requestMcpServerAppFocus(serverId: string, appId: string) {
	pending.set(serverId, appId);
}

export function takeMcpServerAppFocus(serverId: string): string | null {
	const appId = pending.get(serverId) ?? null;
	pending.delete(serverId);
	return appId;
}
