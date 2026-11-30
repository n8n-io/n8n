import { Service } from '@n8n/di';
import { redactTelemetryProperties, redactTelemetryText } from '@n8n/telemetry';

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
const METADATA_SECRET_PATTERN =
	/(?:bearer[-_\s]+[^\s]+|sk[-_](?:live|test|proj|ant)[-_][A-Za-z0-9_-]+|gh[psoru]_[A-Za-z0-9]+)/gi;

function scrubMetadataText(value: string): string {
	return redactTelemetryText(value).replace(METADATA_SECRET_PATTERN, '[REDACTED]');
}

function scrubBlobRefUri(uri: string): string {
	try {
		const parsed = new URL(uri);
		const safePath = parsed.pathname
			.split('/')
			.map((segment) =>
				segment.length > 0
					? redactTelemetryText(segment, { maxLength: Infinity }).replace(
							METADATA_SECRET_PATTERN,
							'REDACTED',
						)
					: segment,
			)
			.join('/');
		const paramNames = [...parsed.searchParams.keys()];
		const query =
			paramNames.length > 0
				? `?${paramNames
						.map((name) => {
							const safeName = redactTelemetryText(name, { maxLength: Infinity }).replace(
								METADATA_SECRET_PATTERN,
								'REDACTED',
							);
							return `${encodeURIComponent(safeName)}=REDACTED`;
						})
						.join('&')}`
				: '';
		const authority = parsed.host ? `//${parsed.host}` : '';
		return `${parsed.protocol}${authority}${safePath}${query}`;
	} catch {
		return '[REDACTED]';
	}
}

function sanitizeEnvelopeMetadata<T>(
	envelope: ExecutionEventEnvelope<T>,
): ExecutionEventEnvelope<T> {
	const { securityContext } = envelope;
	return {
		...envelope,
		eventId: scrubMetadataText(envelope.eventId),
		cursor: scrubMetadataText(envelope.cursor),
		executionId: scrubMetadataText(envelope.executionId),
		status: scrubMetadataText(envelope.status),
		securityContext: {
			...securityContext,
			actor: {
				...securityContext.actor,
				id: scrubMetadataText(securityContext.actor.id),
			},
			...(securityContext.onBehalfOf
				? {
						onBehalfOf: {
							...securityContext.onBehalfOf,
							id: scrubMetadataText(securityContext.onBehalfOf.id),
						},
					}
				: {}),
			projectId: scrubMetadataText(securityContext.projectId),
		},
	};
}

export interface TelemetryRedactionDropStats {
	readonly totalDropped: number;
	readonly oversized: number;
	readonly circular: number;
	readonly unredacted: number;
	readonly redactionError: number;
}

/**
 * Fail-closed redaction and size gate that runs before any telemetry exporter
 * (OTel, Insights, LangTracer) receives an `ExecutionEventEnvelope`.
 *
 * Global PII/secret redaction and the 32 KB inline payload cap apply to all
 * telemetry events. Dropped events are counted per reason and exposed via
 * {@link getDropStats} so analytics/ops monitoring never loses visibility into
 * dropped telemetry.
 */
@Service()
export class TelemetryRedactionGate {
	private hook?: TelemetryRedactionHook;
	private drops = {
		totalDropped: 0,
		oversized: 0,
		circular: 0,
		unredacted: 0,
		redactionError: 0,
	};

	setRedactionHook(hook: TelemetryRedactionHook): void {
		this.hook = hook;
	}

	getDropStats(): TelemetryRedactionDropStats {
		return { ...this.drops };
	}

	private recordDrop(kind: 'oversized' | 'circular' | 'unredacted' | 'redactionError'): void {
		this.drops.totalDropped += 1;
		this.drops[kind] += 1;
	}

	verifyAndRedact<T extends Record<string, unknown> = Record<string, unknown>>(
		envelope: ExecutionEventEnvelope<T>,
		options: RedactionGateOptions = {},
	): RedactionGateResult<T> {
		const maxInlineBytes = options.maxInlineBytes ?? DEFAULT_MAX_INLINE_BYTES;

		if (envelope.payload.kind === 'blob_ref') {
			if (envelope.payload.ref.redacted !== true) {
				this.recordDrop('unredacted');
				return { accepted: false, reason: 'unredacted-payload' };
			}

			try {
				const sanitizedEnvelope = sanitizeEnvelopeMetadata(envelope);
				const scrubbedUri = scrubBlobRefUri(envelope.payload.ref.uri);

				return {
					accepted: true,
					envelope: {
						...sanitizedEnvelope,
						payload: {
							kind: 'blob_ref',
							ref: {
								...envelope.payload.ref,
								uri: scrubbedUri,
							},
						},
					},
				};
			} catch {
				this.recordDrop('redactionError');
				return { accepted: false, reason: 'redaction-hook-error' };
			}
		}

		if (envelope.payload.redacted !== true) {
			this.recordDrop('unredacted');
			return { accepted: false, reason: 'unredacted-payload' };
		}

		try {
			const rawSerialized = JSON.stringify(envelope.payload.value);
			if (rawSerialized === undefined) {
				this.recordDrop('redactionError');
				return { accepted: false, reason: 'redaction-hook-error' };
			}

			const actualRawBytes = Buffer.byteLength(rawSerialized, 'utf8');
			const declaredBytes =
				typeof envelope.payload.bytes === 'number' &&
				Number.isFinite(envelope.payload.bytes) &&
				envelope.payload.bytes >= 0
					? envelope.payload.bytes
					: 0;

			if (Math.max(declaredBytes, actualRawBytes) > maxInlineBytes) {
				this.recordDrop('oversized');
				return { accepted: false, reason: 'inline-bytes-exceeded' };
			}

			const sanitizedEnvelope = sanitizeEnvelopeMetadata(envelope);
			const redactedValue = (
				this.hook
					? this.hook.redact(envelope.payload.value, envelope.securityContext)
					: redactTelemetryProperties(
							envelope.payload.value as Record<
								string,
								string | number | boolean | object | null | undefined
							>,
						)
			) as T;

			const redactedSerialized = JSON.stringify(redactedValue);
			if (redactedSerialized === undefined) {
				this.recordDrop('redactionError');
				return { accepted: false, reason: 'redaction-hook-error' };
			}
			const redactedBytes = Buffer.byteLength(redactedSerialized, 'utf8');
			if (redactedBytes > maxInlineBytes) {
				this.recordDrop('oversized');
				return { accepted: false, reason: 'inline-bytes-exceeded' };
			}

			return {
				accepted: true,
				envelope: {
					...sanitizedEnvelope,
					payload: {
						kind: 'inline',
						value: redactedValue,
						bytes: redactedBytes,
						redacted: true,
					},
				},
			};
		} catch (error) {
			// Fail closed: never emit unredacted or partially redacted telemetry on hook failure.
			const isCircular =
				error instanceof TypeError && /circular/i.test(error.message);
			this.recordDrop(isCircular ? 'circular' : 'redactionError');
			return { accepted: false, reason: 'redaction-hook-error' };
		}
	}
}
