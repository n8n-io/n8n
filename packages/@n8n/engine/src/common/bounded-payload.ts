import { createHash, timingSafeEqual } from 'node:crypto';

import type {
	BlobRef,
	BoundPayloadOptions,
	BoundedPayload,
	PayloadBlobStore,
	PayloadRedactor,
} from './bounded-payload.types';

const DEFAULT_CONTENT_TYPE = 'application/json';
const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;
const DEFAULT_MAX_DEPTH = 512;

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

export function isInlinePayload<T>(payload: BoundedPayload<T>): payload is {
	readonly kind: 'inline';
	readonly value: T;
	readonly bytes: number;
	readonly redacted: true;
} {
	return payload.kind === 'inline';
}

type WalkFrame =
	| {
			readonly kind: 'array';
			readonly container: unknown[];
			index: number;
			written: number;
	  }
	| {
			readonly kind: 'object';
			readonly container: Record<string, unknown>;
			readonly keys: string[];
			index: number;
			written: number;
	  };

function countJsonStringBytes(value: string, budget: number): number {
	let bytes = 2; // opening and closing quotes
	let i = 0;
	while (i < value.length && bytes <= budget) {
		const code = value.charCodeAt(i);
		if (code === 0x22 || code === 0x5c) {
			bytes += 2;
			i += 1;
		} else if (code <= 0x1f) {
			bytes +=
				code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6;
			i += 1;
		} else if (code <= 0x7f) {
			bytes += 1;
			i += 1;
		} else if (code <= 0x7ff) {
			bytes += 2;
			i += 1;
		} else if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(i + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				bytes += 4;
				i += 2;
			} else {
				bytes += 6;
				i += 1;
			}
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			bytes += 6;
			i += 1;
		} else {
			bytes += 3;
			i += 1;
		}
	}
	return bytes;
}

function countJsonPrimitiveBytes(value: unknown, budget: number): number {
	switch (typeof value) {
		case 'string':
			return countJsonStringBytes(value, budget);
		case 'number':
			return Number.isFinite(value) ? String(value).length : 4;
		case 'boolean':
			return value ? 4 : 5;
		default:
			return 4; // null
	}
}

function unwrapToJson(value: unknown, key: string): unknown {
	if (typeof value === 'object' && value !== null && !ArrayBuffer.isView(value)) {
		const candidate = value as { toJSON?: unknown };
		if (typeof candidate.toJSON === 'function') {
			return (candidate.toJSON as (k: string) => unknown).call(value, key);
		}
	}
	return value;
}

function estimateArrayBufferViewBytes(view: ArrayBufferView): number {
	if (Buffer.isBuffer(view)) {
		// Conservative lower bound: {"type":"Buffer","data":[...]} has at least 2 bytes per element.
		return 27 + view.length * 2;
	}
	// JSON.stringify serializes TypedArrays as {"0":n,"1":n,...} (>= 2 bytes per byteLength).
	return 2 + view.byteLength * 2;
}

/**
 * Iteratively estimates the UTF-8 JSON byte length of `value` without full
 * serialization, stopping as soon as `maxBytes` is exceeded or when a circular
 * reference or excessive nesting depth is encountered.
 */
export function estimateJsonBytes(
	value: unknown,
	maxBytes: number,
	maxDepth = DEFAULT_MAX_DEPTH,
): number {
	if (!Number.isFinite(maxBytes) || maxBytes < 0) {
		return Number.POSITIVE_INFINITY;
	}

	const stack: WalkFrame[] = [];
	const ancestors = new Set<object>();
	let bytes = 0;

	const pushValue = (raw: unknown, key: string): boolean => {
		const resolved = unwrapToJson(raw, key);
		if (resolved === null || typeof resolved !== 'object') {
			bytes += countJsonPrimitiveBytes(resolved, maxBytes - bytes);
			return bytes <= maxBytes;
		}

		if (ArrayBuffer.isView(resolved)) {
			bytes += estimateArrayBufferViewBytes(resolved);
			return bytes <= maxBytes;
		}

		if (ancestors.has(resolved) || stack.length >= maxDepth) {
			bytes = maxBytes + 1;
			return false;
		}

		bytes += 2; // [] or {}
		if (bytes > maxBytes) return false;

		ancestors.add(resolved);
		if (Array.isArray(resolved)) {
			stack.push({ kind: 'array', container: resolved, index: 0, written: 0 });
		} else {
			const record = resolved as Record<string, unknown>;
			stack.push({
				kind: 'object',
				container: record,
				keys: Object.keys(record),
				index: 0,
				written: 0,
			});
		}
		return true;
	};

	if (!pushValue(value, '')) {
		return bytes;
	}

	while (stack.length > 0 && bytes <= maxBytes) {
		const frame = stack[stack.length - 1];
		if (frame.kind === 'array') {
			if (frame.index >= frame.container.length) {
				ancestors.delete(frame.container);
				stack.pop();
				continue;
			}
			const idx = frame.index;
			frame.index += 1;
			if (frame.written > 0) bytes += 1; // comma
			frame.written += 1;
			if (bytes > maxBytes) break;
			pushValue(frame.container[idx], String(idx));
		} else {
			if (frame.index >= frame.keys.length) {
				ancestors.delete(frame.container);
				stack.pop();
				continue;
			}
			const key = frame.keys[frame.index];
			frame.index += 1;
			const propValue = unwrapToJson(frame.container[key], key);
			const t = typeof propValue;
			if (t === 'undefined' || t === 'function' || t === 'symbol') {
				continue;
			}
			if (frame.written > 0) bytes += 1; // comma
			frame.written += 1;
			bytes += countJsonStringBytes(key, maxBytes - bytes) + 1; // key + ':'
			if (bytes > maxBytes) break;
			if (propValue === null || typeof propValue !== 'object') {
				bytes += countJsonPrimitiveBytes(propValue, maxBytes - bytes);
			} else if (ArrayBuffer.isView(propValue)) {
				bytes += estimateArrayBufferViewBytes(propValue);
			} else if (ancestors.has(propValue) || stack.length >= maxDepth) {
				bytes = maxBytes + 1;
				break;
			} else {
				bytes += 2;
				if (bytes > maxBytes) break;
				ancestors.add(propValue);
				if (Array.isArray(propValue)) {
					stack.push({ kind: 'array', container: propValue, index: 0, written: 0 });
				} else {
					const record = propValue as Record<string, unknown>;
					stack.push({
						kind: 'object',
						container: record,
						keys: Object.keys(record),
						index: 0,
						written: 0,
					});
				}
			}
		}
	}

	return bytes;
}

/**
 * Redacts a payload, measures its serialized UTF-8 byte size, rejects payloads
 * above `hardMaxBytes`, and offloads payloads above `inlineMaxBytes` to
 * `blobStore`. A streaming pre-check rejects oversized, circular, or deeply
 * nested inputs before redaction or serialization to prevent OOM and stack
 * exhaustion. Redaction always runs before any blob write or inline return.
 */
export async function boundPayload<T>(
	value: T,
	redactor: PayloadRedactor,
	blobStore: PayloadBlobStore,
	options: BoundPayloadOptions,
): Promise<BoundedPayload<T>> {
	if (
		!Number.isFinite(options.inlineMaxBytes) ||
		!Number.isFinite(options.hardMaxBytes) ||
		options.inlineMaxBytes < 0 ||
		options.hardMaxBytes < options.inlineMaxBytes
	) {
		throw new RangeError(
			`Invalid payload bounds: inlineMaxBytes=${options.inlineMaxBytes}, hardMaxBytes=${options.hardMaxBytes}`,
		);
	}

	if (
		options.ttlSeconds !== undefined &&
		(!Number.isFinite(options.ttlSeconds) || options.ttlSeconds <= 0)
	) {
		throw new RangeError(`Invalid payload ttlSeconds: ${options.ttlSeconds}`);
	}

	// Pre-check byte budget, nesting depth, and cycles before cloning/redacting.
	const estimatedBytes = estimateJsonBytes(value, options.hardMaxBytes);
	if (estimatedBytes > options.hardMaxBytes) {
		throw new PayloadTooLargeError(estimatedBytes, options.hardMaxBytes);
	}

	// Security invariant: redact BEFORE serialization, hashing, or blob writes.
	const redactedValue = redactor.redact(value);
	let serialized: string;
	try {
		serialized = JSON.stringify(redactedValue) ?? 'null';
	} catch {
		throw new PayloadTooLargeError(options.hardMaxBytes + 1, options.hardMaxBytes);
	}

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
 * `blobStore` only when `kind === 'blob_ref'`. Verifies expiry, byte size,
 * and SHA-256 integrity before parsing.
 */
export async function resolveBoundedPayload<T>(
	payload: BoundedPayload<T>,
	blobStore: PayloadBlobStore,
): Promise<T> {
	if (payload.kind === 'inline') {
		return payload.value;
	}

	const expiresAtMs = Date.parse(payload.ref.expiresAt);
	if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
		throw new Error(`BlobRef expired at ${payload.ref.expiresAt}`);
	}

	if (!Number.isFinite(payload.ref.bytes) || payload.ref.bytes < 0) {
		throw new Error(`Invalid BlobRef byte size: ${payload.ref.bytes}`);
	}

	const raw = await blobStore.get(payload.ref.uri);
	if (raw.byteLength !== payload.ref.bytes) {
		throw new Error(
			`BlobRef size mismatch for ${payload.ref.uri}: expected ${payload.ref.bytes} bytes, got ${raw.byteLength}`,
		);
	}

	const actualSha256 = createHash('sha256').update(raw).digest('hex');
	const expectedBuf = Buffer.from(payload.ref.sha256, 'utf8');
	const actualBuf = Buffer.from(actualSha256, 'utf8');
	if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
		throw new Error(
			`BlobRef sha256 checksum mismatch for ${payload.ref.uri}: integrity verification failed`,
		);
	}

	return JSON.parse(raw.toString('utf8')) as T;
}
