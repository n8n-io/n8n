import type { ITelemetryTrackProperties } from 'n8n-workflow';

// A separate module from `./index`, because many tests replace `./index` with a
// partial mock. Features that listen here keep working in those tests.

export type TelemetryTrackListener = (
	eventName: string,
	properties: ITelemetryTrackProperties,
) => void;

const trackListeners = new Set<TelemetryTrackListener>();

/**
 * Calls `listener` for each tracked event, so features can react to product
 * events. Returns a function that removes the listener.
 */
export function onTelemetryTrack(listener: TelemetryTrackListener): () => void {
	trackListeners.add(listener);
	return () => trackListeners.delete(listener);
}

export function notifyTrackListeners(eventName: string, properties: ITelemetryTrackProperties) {
	for (const listener of trackListeners) {
		// A failing listener must never break tracking.
		try {
			listener(eventName, properties);
		} catch {}
	}
}
