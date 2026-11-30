/**
 * Canonical cross-runtime contract for bounded execution payloads and offloaded
 * blob references.
 *
 * Security invariant: redaction MUST run before any `BlobRef` write or live
 * push. The `redacted: true` marker is set only after the redactor runs.
 */

export interface BlobRef {
	readonly uri: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly contentType: string;
	readonly expiresAt: string;
	readonly redacted: true;
}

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

export interface PayloadRedactor {
	redact<T>(value: T): T;
}

export interface PayloadBlobPutInput {
	readonly body: Buffer;
	readonly sha256: string;
	readonly contentType: string;
	readonly ttlSeconds: number;
}

export interface PayloadBlobStore {
	put(input: PayloadBlobPutInput): Promise<Omit<BlobRef, 'redacted'>>;
	get(uri: string): Promise<Buffer>;
}

export interface BoundPayloadOptions {
	/** Payloads up to this UTF-8 byte size stay inline; larger payloads offload to `blobStore`. */
	readonly inlineMaxBytes: number;
	/** Payloads above this UTF-8 byte size are rejected with `PayloadTooLargeError`. */
	readonly hardMaxBytes: number;
	readonly contentType?: string;
	readonly ttlSeconds?: number;
}
