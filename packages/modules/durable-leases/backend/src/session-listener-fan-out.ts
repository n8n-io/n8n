import type { LeaseSessionListener } from './lease-session-manager';

function callEach(
	listeners: readonly LeaseSessionListener[],
	notify: (listener: LeaseSessionListener) => void,
): void {
	const errors: unknown[] = [];
	for (const listener of listeners) {
		try {
			notify(listener);
		} catch (error) {
			// Later listeners still get the event; the claimer is first and its failure must not skip the rest.
			errors.push(error);
		}
	}
	if (errors.length > 0) throw errors[0];
}

/** Forwards each session event to the listeners in order, then rethrows the first error. */
export function fanOutListener(listeners: readonly LeaseSessionListener[]): LeaseSessionListener {
	return {
		onSessionStarted(sessionId) {
			callEach(listeners, (listener) => listener.onSessionStarted(sessionId));
		},
		onSessionRenewed(sessionId) {
			callEach(listeners, (listener) => listener.onSessionRenewed(sessionId));
		},
		onSessionLost(sessionId) {
			callEach(listeners, (listener) => listener.onSessionLost(sessionId));
		},
	};
}
