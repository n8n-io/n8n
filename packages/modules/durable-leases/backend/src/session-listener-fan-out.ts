import type { LeaseSessionListener } from './lease-session-manager';

/** Forwards each session event to the listeners in order. */
export function fanOutListener(listeners: readonly LeaseSessionListener[]): LeaseSessionListener {
	return {
		onSessionStarted(sessionId) {
			for (const listener of listeners) listener.onSessionStarted(sessionId);
		},
		onSessionRenewed(sessionId) {
			for (const listener of listeners) listener.onSessionRenewed(sessionId);
		},
		onSessionLost(sessionId) {
			for (const listener of listeners) listener.onSessionLost(sessionId);
		},
	};
}
