import { Service } from '@n8n/di';
import type { InferTelemetryProps, TelemetryEventDef, TelemetryFlushReason } from '@n8n/telemetry';
import type { ITelemetryTrackProperties } from 'n8n-workflow';

/** Sends the events that a module buffered. `reason` tells why the buffers flush now. */
export type TelemetryBufferFlusher = (reason: TelemetryFlushReason) => void;

/** Sends product telemetry events from this instance. */
export interface TelemetryTracker {
	track<T extends TelemetryEventDef>(event: T, properties: InferTelemetryProps<T>): void;
	track(eventName: string, properties?: ITelemetryTrackProperties): void;

	/** Returns `true` when tracked events reach a telemetry backend. */
	isEnabled(): boolean;

	/** Adds a callback that sends buffered events each time the telemetry buffers flush. The callback gets the flush reason. */
	addBufferFlusher(flusher: TelemetryBufferFlusher): void;
}

/** Without a registered provider the instance sends no telemetry, so events are dropped. */
@Service()
export class TelemetryProxy implements TelemetryTracker {
	private provider: TelemetryTracker | null = null;

	/** Flushers added before the provider registers. */
	private readonly pendingFlushers: TelemetryBufferFlusher[] = [];

	registerProvider(provider: TelemetryTracker): void {
		this.provider = provider;
		for (const flusher of this.pendingFlushers.splice(0)) {
			provider.addBufferFlusher(flusher);
		}
	}

	track<T extends TelemetryEventDef>(event: T, properties: InferTelemetryProps<T>): void;
	track(eventName: string, properties?: ITelemetryTrackProperties): void;
	track(event: string | TelemetryEventDef, properties?: ITelemetryTrackProperties): void {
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

	addBufferFlusher(flusher: TelemetryBufferFlusher): void {
		if (this.provider) {
			this.provider.addBufferFlusher(flusher);
		} else {
			this.pendingFlushers.push(flusher);
		}
	}
}
