import { Service } from '@n8n/di';
import type { InferTelemetryProps, TelemetryEventDef } from '@n8n/telemetry';
import type { ITelemetryTrackProperties } from 'n8n-workflow';
import { AsyncLocalStorage } from 'node:async_hooks';

interface EventHold {
	eventName: string;
	held: ITelemetryTrackProperties[];
	open: boolean;
}

const eventHold = new AsyncLocalStorage<EventHold>();

/**
 * Runs `work` and puts each `eventName` event that it tracks into `held`, instead of sending it.
 * The caller adds what is known only at the end, such as the duration, and then tracks the events.
 * An event that comes after `work` settles goes out directly.
 */
export async function holdTelemetryEvents<T>(
	eventName: string,
	held: ITelemetryTrackProperties[],
	work: () => Promise<T>,
): Promise<T> {
	const hold: EventHold = { eventName, held, open: true };
	try {
		return await eventHold.run(hold, work);
	} finally {
		hold.open = false;
	}
}

/** Sends product telemetry events from this instance. */
export interface TelemetryTracker {
	track<T extends TelemetryEventDef>(event: T, properties: InferTelemetryProps<T>): void;
	track(eventName: string, properties?: ITelemetryTrackProperties): void;

	/** Returns `true` when tracked events reach a telemetry backend. */
	isEnabled(): boolean;

	/** Adds a callback that sends buffered events each time the telemetry buffers flush. */
	addBufferFlusher(flusher: () => void): void;
}

/** Without a registered provider the instance sends no telemetry, so events are dropped. */
@Service()
export class TelemetryProxy implements TelemetryTracker {
	private provider: TelemetryTracker | null = null;

	/** Flushers added before the provider registers. */
	private readonly pendingFlushers: Array<() => void> = [];

	registerProvider(provider: TelemetryTracker): void {
		this.provider = provider;
		for (const flusher of this.pendingFlushers.splice(0)) {
			provider.addBufferFlusher(flusher);
		}
	}

	track<T extends TelemetryEventDef>(event: T, properties: InferTelemetryProps<T>): void;
	track(eventName: string, properties?: ITelemetryTrackProperties): void;
	track(event: string | TelemetryEventDef, properties?: ITelemetryTrackProperties): void {
		const hold = eventHold.getStore();
		if (hold?.open && event === hold.eventName) {
			hold.held.push({ ...properties });
			return;
		}

		if (!this.provider) return;

		// No overload accepts the union, so narrow it before each call.
		if (typeof event === 'string') {
			this.provider.track(event, properties);
		} else {
			this.provider.track(event, properties);
		}
	}

	isEnabled(): boolean {
		return this.provider?.isEnabled() ?? false;
	}

	addBufferFlusher(flusher: () => void): void {
		if (this.provider) {
			this.provider.addBufferFlusher(flusher);
		} else {
			this.pendingFlushers.push(flusher);
		}
	}
}
