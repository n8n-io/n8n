import { z } from 'zod';

/**
 * Plain-data cross-track contracts shared across Engine v2, Agents, Hooks SDK,
 * Execution Security, Scale & Backpressure, and Flags & Telemetry.
 *
 * Strictly zero `@n8n/di`, zero TypeORM, zero Express, and zero AI-SDK imports.
 */

export type PrincipalKind = 'user' | 'service' | 'api-key' | 'system' | 'anonymous';

export interface PrincipalRef {
	readonly kind: PrincipalKind;
	readonly id: string;
	readonly tenantId?: string;
}

export type AuthMethod =
	| 'session'
	| 'api-key'
	| 'jwt'
	| 'mtls'
	| 'webhook-secret'
	| 'internal-sts'
	| 'none';

export interface RedactionPolicyRef {
	readonly policyId: string;
	readonly version: string;
}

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
	kind: z.enum(['user', 'service', 'api-key', 'system', 'anonymous']),
	id: z.string().min(1),
	tenantId: z.string().min(1).optional(),
});

export const authMethodSchema = z.enum([
	'session',
	'api-key',
	'jwt',
	'mtls',
	'webhook-secret',
	'internal-sts',
	'none',
]);

export const redactionPolicyRefSchema = z.object({
	policyId: z.string().min(1),
	version: z.string().min(1),
});

export const trustSourceSchema = z.enum(['cp-sts', 'local', 'external-broker']);

export const executionSecurityContextSchema = z.object({
	actor: principalRefSchema,
	onBehalfOf: principalRefSchema.optional(),
	authMethod: authMethodSchema,
	projectId: z.string().min(1),
	redactionFloor: redactionPolicyRefSchema,
	trustSource: trustSourceSchema,
});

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

/**
 * Wraps an already-redacted value into a `BoundedPayload<T>`, offloading to
 * `BlobRef` whenever serialized byte length exceeds `inlineLimitBytes`.
 */
export async function toBoundedPayload<T>(
	redactedValue: T,
	inlineLimitBytes: number,
	offloader: BlobOffloader,
): Promise<BoundedPayload<T>> {
	const serialized = JSON.stringify(redactedValue);
	const bytes = Buffer.byteLength(serialized, 'utf8');
	if (bytes <= inlineLimitBytes) {
		return {
			kind: 'inline',
			value: redactedValue,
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
