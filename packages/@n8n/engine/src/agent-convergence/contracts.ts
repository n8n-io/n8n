import { z } from 'zod';

/**
 * Plain-data cross-track contracts shared across Engine v2, Agents, Hooks SDK,
 * Execution Security, Scale & Backpressure, and Flags & Telemetry.
 *
 * Strictly zero `@n8n/di`, zero TypeORM, zero Express, and zero AI-SDK imports.
 */

export type PrincipalKind =
	| 'user'
	| 'agent'
	| 'workflow'
	| 'service'
	| 'external'
	| 'api-key'
	| 'system'
	| 'anonymous';

export interface PrincipalRef {
	readonly kind: PrincipalKind;
	readonly id: string;
	readonly tenantId?: string;
	readonly issuer?: string;
}

export type AuthMethod =
	| 'session'
	| 'oauth2'
	| 'api-key'
	| 'service-account'
	| 'trusted-source'
	| 'external-broker'
	| 'system'
	| 'jwt'
	| 'mtls'
	| 'webhook-secret'
	| 'internal-sts'
	| 'none';

export interface Track2RedactionPolicyRef {
	readonly version: 2;
	readonly production: boolean;
	readonly manual: boolean;
	readonly source: 'instance' | 'workflow' | 'inherited';
}

export interface PolicyIdRedactionPolicyRef {
	readonly policyId: string;
	readonly version: string;
}

export type RedactionPolicyRef = Track2RedactionPolicyRef | PolicyIdRedactionPolicyRef;

export type TrustSource = 'cp-sts' | 'local' | 'external-broker';

/**
 * Immutable security context created once at admission and propagated across
 * v1, Engine v2, sub-workflows, and Agents. `viewerUserId` is intentionally
 * excluded because multiple viewers can watch a single execution.
 */
export interface ExecutionSecurityContext {
	readonly actor: PrincipalRef;
	readonly onBehalfOf?: PrincipalRef;
	readonly authMethod: AuthMethod;
	readonly projectId: string;
	readonly redactionFloor: RedactionPolicyRef;
	readonly trustSource: TrustSource;
}

/**
 * Canonical Track 2 caller security context alias for cross-track compatibility.
 */
export type CallerExecutionSecurityContext = ExecutionSecurityContext;

/**
 * Canonical pointer to a redacted offloaded payload stored in blob storage
 * (e.g. `BinaryDataBlobManager` / ABS).
 */
export interface BlobRef {
	readonly uri: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly contentType: string;
	readonly expiresAt: string;
	readonly redacted: true;
}

/**
 * Canonical size-capped envelope: inline below the configured byte threshold,
 * or a redacted `BlobRef` pointer above it.
 */
export type BoundedPayload<T = unknown> =
	| {
			readonly kind: 'inline';
			readonly value: T;
			readonly bytes: number;
			readonly redacted: true;
	  }
	| {
			readonly kind: 'blob_ref';
			readonly ref: BlobRef;
	  };

export const principalRefSchema = z.object({
	kind: z.enum([
		'user',
		'agent',
		'workflow',
		'service',
		'external',
		'api-key',
		'system',
		'anonymous',
	]),
	id: z.string().min(1),
	tenantId: z.string().min(1).optional(),
	issuer: z.string().min(1).optional(),
});

export const authMethodSchema = z.enum([
	'session',
	'oauth2',
	'api-key',
	'service-account',
	'trusted-source',
	'external-broker',
	'system',
	'jwt',
	'mtls',
	'webhook-secret',
	'internal-sts',
	'none',
]);

export const track2RedactionPolicyRefSchema = z.object({
	version: z.literal(2),
	production: z.boolean(),
	manual: z.boolean(),
	source: z.enum(['instance', 'workflow', 'inherited']),
});

export const policyIdRedactionPolicyRefSchema = z.object({
	policyId: z.string().min(1),
	version: z.string().min(1),
});

export const redactionPolicyRefSchema = z.union([
	track2RedactionPolicyRefSchema,
	policyIdRedactionPolicyRefSchema,
]);

export const trustSourceSchema = z.enum(['cp-sts', 'local', 'external-broker']);

export const executionSecurityContextSchema = z.object({
	actor: principalRefSchema,
	onBehalfOf: principalRefSchema.optional(),
	authMethod: authMethodSchema,
	projectId: z.string().min(1),
	redactionFloor: redactionPolicyRefSchema,
	trustSource: trustSourceSchema,
});

export function isExecutionSecurityContext(value: unknown): value is ExecutionSecurityContext {
	return executionSecurityContextSchema.safeParse(value).success;
}

export const blobRefSchema = z.object({
	uri: z.string().min(1),
	sha256: z.string().min(1),
	bytes: z.number().int().nonnegative(),
	contentType: z.string().min(1),
	expiresAt: z.string().datetime(),
	redacted: z.literal(true),
});

export function boundedPayloadSchema<T extends z.ZodTypeAny>(valueSchema: T) {
	return z.discriminatedUnion('kind', [
		z.object({
			kind: z.literal('inline'),
			value: valueSchema,
			bytes: z.number().int().nonnegative(),
			redacted: z.literal(true),
		}),
		z.object({
			kind: z.literal('blob_ref'),
			ref: blobRefSchema,
		}),
	]);
}

export interface BlobOffloader {
	offload(payload: string, contentType: string): Promise<BlobRef>;
}

function toJsonSafeValue(value: unknown, ancestors: WeakSet<object>): unknown {
	if (value === undefined) return null;
	if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
	if (typeof value === 'number') {
		return Number.isFinite(value) ? value : String(value);
	}
	if (typeof value === 'symbol') return value.toString();
	if (typeof value === 'bigint') return value.toString();
	if (typeof value === 'function') return '[Function]';
	if (typeof value !== 'object') return String(value);

	if (ancestors.has(value)) {
		return '[Circular]';
	}

	ancestors.add(value);
	try {
		if (Array.isArray(value)) {
			return value.map((item) => toJsonSafeValue(item, ancestors));
		}
		if (value instanceof Date) {
			return Number.isNaN(value.getTime()) ? null : value.toISOString();
		}
		const record: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			if (v !== undefined) {
				record[k] = toJsonSafeValue(v, ancestors);
			}
		}
		return record;
	} finally {
		ancestors.delete(value);
	}
}

/**
 * Wraps an already-redacted value into a `BoundedPayload<T>`, offloading to
 * `BlobRef` whenever serialized byte length exceeds `inlineLimitBytes`.
 * Safely handles `undefined`, symbols, bigints, functions, and circular graphs.
 */
export async function toBoundedPayload<T>(
	redactedValue: T,
	inlineLimitBytes: number,
	offloader: BlobOffloader,
): Promise<BoundedPayload<T>> {
	let serialized: string | undefined;
	let inlineValue: T = redactedValue;
	try {
		serialized = JSON.stringify(redactedValue);
	} catch {
		serialized = undefined;
	}
	if (serialized === undefined) {
		const safeValue = toJsonSafeValue(redactedValue, new WeakSet<object>());
		serialized = JSON.stringify(safeValue) ?? 'null';
		inlineValue = safeValue as T;
	}
	const bytes = Buffer.byteLength(serialized, 'utf8');
	if (bytes <= inlineLimitBytes) {
		return {
			kind: 'inline',
			value: inlineValue,
			bytes,
			redacted: true,
		};
	}
	const ref = await offloader.offload(serialized, 'application/json');
	return {
		kind: 'blob_ref',
		ref,
	};
}
