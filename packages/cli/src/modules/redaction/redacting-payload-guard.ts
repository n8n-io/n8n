import { Service } from '@n8n/di';
import type { ExecutionSecurityContext, WorkflowExecuteMode } from 'n8n-workflow';

/** Canonical BlobRef contract aligned with Scale & Backpressure Track. */
export interface BlobRef {
	readonly uri: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly contentType: string;
	readonly redacted: boolean;
	readonly expiresAt?: string;
}

export type BoundedPayload<T> =
	| { readonly kind: 'inline'; readonly bytes: number; readonly value: T }
	| { readonly kind: 'blob'; readonly ref: BlobRef };

export class RedactionGuardViolationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'RedactionGuardViolationError';
	}
}

const SENSITIVE_TELEMETRY_KEYS = new Set([
	'data',
	'input',
	'output',
	'payload',
	'body',
	'prompt',
	'completion',
	'content',
	'headers',
	'authorization',
	'token',
	'secret',
	'password',
	'cookie',
	'apikey',
	'api_key',
]);

function requiresRedaction(
	securityContext: ExecutionSecurityContext | undefined,
	mode: WorkflowExecuteMode,
): boolean {
	if (!securityContext) return true;
	return mode === 'manual'
		? securityContext.redactionFloor.manual
		: securityContext.redactionFloor.production;
}

/**
 * Fail-closed redaction guard for Engine v2 `BoundedPayload<T>` / `BlobRef`
 * spill-to-blob objects and telemetry/OTel attribute maps.
 */
@Service()
export class RedactingPayloadGuard {
	guardBoundedPayload<T>(
		securityContext: ExecutionSecurityContext | undefined,
		mode: WorkflowExecuteMode,
		payload: BoundedPayload<T>,
		redactInline?: (value: T) => T,
	): BoundedPayload<T> {
		if (!requiresRedaction(securityContext, mode)) {
			return payload;
		}

		if (payload.kind === 'blob') {
			if (!payload.ref.redacted) {
				throw new RedactionGuardViolationError(
					`Unredacted BlobRef (${payload.ref.uri}) cannot cross a redacted execution boundary`,
				);
			}
			return payload;
		}

		if (!redactInline) {
			throw new RedactionGuardViolationError(
				'Inline BoundedPayload requires a redactor when execution redactionFloor is active',
			);
		}

		const redactedValue = redactInline(payload.value);
		return {
			kind: 'inline',
			bytes: payload.bytes,
			value: redactedValue,
		};
	}

	guardTelemetryAttributes(
		securityContext: ExecutionSecurityContext | undefined,
		mode: WorkflowExecuteMode,
		attributes: Readonly<Record<string, unknown>>,
	): Record<string, unknown> {
		if (!requiresRedaction(securityContext, mode)) {
			return { ...attributes };
		}

		const safe: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(attributes)) {
			if (SENSITIVE_TELEMETRY_KEYS.has(key.toLowerCase())) {
				safe[key] = '[REDACTED]';
			} else {
				safe[key] = value;
			}
		}
		return safe;
	}
}
