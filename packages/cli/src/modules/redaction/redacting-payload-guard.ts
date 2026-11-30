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
	| { readonly kind: 'blob'; readonly ref: BlobRef }
	| { readonly kind: 'blob_ref'; readonly ref: BlobRef };

export class RedactionGuardViolationError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = 'RedactionGuardViolationError';
	}
}

const REDACTED_VALUE = '[REDACTED]';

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
	'header',
	'authorization',
	'auth',
	'token',
	'secret',
	'password',
	'passwd',
	'pwd',
	'cookie',
	'apikey',
	'api_key',
	'key',
	'credential',
	'credentials',
	'ssn',
	'stack',
	'bearer',
	'private',
	'session',
	'jwt',
]);

const SENSITIVE_STRING_PATTERNS = [
	/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
	/[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/gi,
	/\b\d{3}-\d{2}-\d{4}\b/g,
	/\bsk-[A-Za-z0-9_-]{4,}\b/g,
];

function isSensitiveTelemetryKey(key: string): boolean {
	const lowered = key.toLowerCase();
	if (SENSITIVE_TELEMETRY_KEYS.has(lowered)) return true;

	// Split dotted OTel keys, snake_case, kebab-case, and camelCase segments.
	const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1.$2').toLowerCase();
	const segments = normalized.split(/[._-]+/).filter((segment) => segment.length > 0);
	return segments.some((segment) => SENSITIVE_TELEMETRY_KEYS.has(segment));
}

function sanitizeTelemetryString(value: string): string {
	let sanitized = value;
	for (const pattern of SENSITIVE_STRING_PATTERNS) {
		sanitized = sanitized.replace(pattern, REDACTED_VALUE);
	}
	return sanitized;
}

function sanitizeTelemetryValue(value: unknown, seen = new WeakSet<object>()): unknown {
	if (value === null || value === undefined) return value;
	if (typeof value === 'string') return sanitizeTelemetryString(value);
	if (typeof value === 'number' || typeof value === 'boolean') return value;
	if (typeof value !== 'object') return REDACTED_VALUE;

	if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof Error) {
		return REDACTED_VALUE;
	}

	if (seen.has(value)) return REDACTED_VALUE;
	seen.add(value);

	try {
		if (Array.isArray(value)) {
			return value.map((item) => sanitizeTelemetryValue(item, seen));
		}

		const safe: Record<string, unknown> = {};
		for (const [key, nestedValue] of Object.entries(value as Record<string, unknown>)) {
			safe[key] = isSensitiveTelemetryKey(key)
				? REDACTED_VALUE
				: sanitizeTelemetryValue(nestedValue, seen);
		}
		return safe;
	} catch {
		return REDACTED_VALUE;
	}
}

function requiresRedaction(
	securityContext: ExecutionSecurityContext | undefined,
	mode: WorkflowExecuteMode,
): boolean {
	if (!securityContext || typeof securityContext !== 'object') return true;
	const candidate = securityContext as unknown as Record<string, unknown>;
	const rawFloor =
		candidate.redactionFloor !== undefined ? candidate.redactionFloor : candidate.redactionPolicy;
	if (!rawFloor || typeof rawFloor !== 'object') return true;
	const floor = rawFloor as Record<string, unknown>;
	if (typeof floor.production === 'boolean' && typeof floor.manual === 'boolean') {
		return mode === 'manual' ? floor.manual : floor.production || floor.manual;
	}
	if (floor.enforcedByLicense === true || floor.policy === 'all') {
		return true;
	}
	if (floor.policy === 'production') {
		return mode !== 'manual';
	}
	if (floor.policy === 'off' || floor.policy === 'none') {
		return false;
	}
	if (typeof floor.policyId === 'string') {
		const normalized = floor.policyId.trim().toLowerCase();
		return normalized !== 'off' && normalized !== 'none';
	}
	return true;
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

		if (payload.kind === 'blob' || payload.kind === 'blob_ref') {
			if (!payload.ref || !payload.ref.redacted) {
				throw new RedactionGuardViolationError(
					`Unredacted BlobRef (${payload.ref?.uri ?? 'unknown'}) cannot cross a redacted execution boundary`,
				);
			}
			return payload;
		}

		if (!redactInline) {
			throw new RedactionGuardViolationError(
				'Inline BoundedPayload requires a redactor when execution redactionFloor is active',
			);
		}

		let redactedValue: T;
		try {
			redactedValue = redactInline(payload.value);
		} catch (error) {
			if (error instanceof RedactionGuardViolationError) throw error;
			throw new RedactionGuardViolationError(
				'Inline BoundedPayload redactor failed under active redactionFloor',
				{ cause: error },
			);
		}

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
		const mustRedact = requiresRedaction(securityContext, mode);

		let keys: Array<string | symbol>;
		try {
			keys = Reflect.ownKeys(attributes);
		} catch {
			return { redacted: true };
		}

		const safe: Record<string, unknown> = {};
		const seen = new WeakSet<object>();
		for (const key of keys) {
			if (typeof key !== 'string') continue;
			if (mustRedact && isSensitiveTelemetryKey(key)) {
				safe[key] = REDACTED_VALUE;
				continue;
			}
			let value: unknown;
			try {
				value = attributes[key];
			} catch {
				safe[key] = REDACTED_VALUE;
				continue;
			}
			safe[key] = mustRedact ? sanitizeTelemetryValue(value, seen) : value;
		}
		return safe;
	}
}
