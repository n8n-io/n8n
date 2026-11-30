import { createHash } from 'node:crypto';

import type {
	BlobRef,
	BoundPayloadOptions,
	BoundedPayload,
	PayloadBlobStore,
	PayloadRedactor,
} from './bounded-payload.types';

const DEFAULT_CONTENT_TYPE = 'application/json';
const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;

export class PayloadTooLargeError extends Error {
	constructor(
		readonly bytes: number,
		readonly maxBytes: number,
	) {
		super(`Payload size (${bytes} bytes) exceeds hard limit (${maxBytes} bytes)`);
		this.name = 'PayloadTooLargeError';
	}
}

export function isBlobRefPayload<T>(
	payload: BoundedPayload<T>,
): payload is { readonly kind: 'blob_ref'; readonly ref: BlobRef } {
	return payload.kind === 'blob_ref';
}

export function isInlinePayload<T>(
	payload: BoundedPayload<T>,
): payload is {
	readonly kind: 'inline';
	readonly value: T;
	readonly bytes: number;
	readonly redacted: true;
} {
	return payload.kind === 'inline';
}

/**
 * Redacts a payload, measures its serialized UTF-8 byte size, rejects payloads
 * above `hardMaxBytes`, and offloads payloads above `inlineMaxBytes` to
 * `blobStore`. Redaction always runs first so unredacted secrets never reach
 * object storage or live push channels.
 */
export async function boundPayload<T>(
	value: T,
	redactor: PayloadRedactor,
	blobStore: PayloadBlobStore,
	options: BoundPayloadOptions,
): Promise<BoundedPayload<T>> {
	if (options.inlineMaxBytes < 0 || options.hardMaxBytes < options.inlineMaxBytes) {
		throw new RangeError(
			`Invalid payload bounds: inlineMaxBytes=${options.inlineMaxBytes}, hardMaxBytes=${options.hardMaxBytes}`,
		);
	}

	// Security invariant: redact BEFORE serialization, hashing, or blob writes.
	const redactedValue = redactor.redact(value);
	const serialized = JSON.stringify(redactedValue) ?? 'null';
	const body = Buffer.from(serialized, 'utf8');
	const bytes = body.byteLength;

	if (bytes > options.hardMaxBytes) {
		throw new PayloadTooLargeError(bytes, options.hardMaxBytes);
	}

	if (bytes <= options.inlineMaxBytes) {
		return {
			kind: 'inline',
			value: redactedValue,
			bytes,
			redacted: true,
		};
	}

	const sha256 = createHash('sha256').update(body).digest('hex');
	const stored = await blobStore.put({
		body,
		sha256,
		contentType: options.contentType ?? DEFAULT_CONTENT_TYPE,
		ttlSeconds: options.ttlSeconds ?? DEFAULT_TTL_SECONDS,
	});

	return {
		kind: 'blob_ref',
		ref: {
			...stored,
			redacted: true,
		},
	};
}

/**
 * Resolves a `BoundedPayload<T>` back to its redacted value, fetching from
 * `blobStore` only when `kind === 'blob_ref'`.
 */
export async function resolveBoundedPayload<T>(
	payload: BoundedPayload<T>,
	blobStore: PayloadBlobStore,
): Promise<T> {
	if (payload.kind === 'inline') {
		return payload.value;
	}

	const raw = await blobStore.get(payload.ref.uri);
	return JSON.parse(raw.toString('utf8')) as T;
}
