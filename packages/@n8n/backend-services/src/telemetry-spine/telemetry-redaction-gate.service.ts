import { Service } from '@n8n/di';

import type {
	ExecutionEventEnvelope,
	ExecutionSecurityContext,
} from './execution-event-envelope.types';

export interface TelemetryRedactionHook {
	redact(
		payload: Record<string, unknown>,
		securityContext: ExecutionSecurityContext,
	): Record<string, unknown>;
}

export interface RedactionGateOptions {
	readonly maxInlineBytes?: number;
}

export type RedactionGateResult<T = Record<string, unknown>> =
	| { readonly accepted: true; readonly envelope: ExecutionEventEnvelope<T> }
	| {
			readonly accepted: false;
			readonly reason: 'unredacted-payload' | 'inline-bytes-exceeded' | 'redaction-hook-error';
	  };

const DEFAULT_MAX_INLINE_BYTES = 65_536; // 64 KiB

/**
 * Fail-closed redaction and size gate that runs before any telemetry exporter
 * (OTel, Insights, LangTracer) receives an `ExecutionEventEnvelope`.
 */
@Service()
export class TelemetryRedactionGate {
	private hook?: TelemetryRedactionHook;

	setRedactionHook(hook: TelemetryRedactionHook): void {
		this.hook = hook;
	}

	verifyAndRedact<T extends Record<string, unknown> = Record<string, unknown>>(
		envelope: ExecutionEventEnvelope<T>,
		options: RedactionGateOptions = {},
	): RedactionGateResult<T> {
		const maxInlineBytes = options.maxInlineBytes ?? DEFAULT_MAX_INLINE_BYTES;

		if (envelope.payload.kind === 'blob_ref') {
			if (envelope.payload.ref.redacted !== true) {
				return { accepted: false, reason: 'unredacted-payload' };
			}
			return { accepted: true, envelope };
		}

		if (envelope.payload.redacted !== true) {
			return { accepted: false, reason: 'unredacted-payload' };
		}

		if (envelope.payload.bytes > maxInlineBytes) {
			return { accepted: false, reason: 'inline-bytes-exceeded' };
		}

		if (!this.hook) {
			return { accepted: true, envelope };
		}

		try {
			const redactedValue = this.hook.redact(envelope.payload.value, envelope.securityContext) as T;
			const redactedBytes = Buffer.byteLength(JSON.stringify(redactedValue), 'utf8');
			if (redactedBytes > maxInlineBytes) {
				return { accepted: false, reason: 'inline-bytes-exceeded' };
			}

			return {
				accepted: true,
				envelope: {
					...envelope,
					payload: {
						kind: 'inline',
						value: redactedValue,
						bytes: redactedBytes,
						redacted: true,
					},
				},
			};
		} catch {
			// Fail closed: never emit unredacted or partially redacted telemetry on hook failure.
			return { accepted: false, reason: 'redaction-hook-error' };
		}
	}
}
