import { isObjectLiteral } from '@n8n/backend-common';
import { UnexpectedError } from '@n8n/errors';

/** A nodejs Buffer gone through JSON.stringify */
type ByteArrayBuffer = {
	type: 'Buffer';
	data: number[]; // Array like Uint8Array, each item is uint8 (0-255)
};

/** A nodejs Buffer encoded as base64, compact enough to cross JSON transports when large */
type Base64Buffer = {
	type: 'Buffer';
	base64: string;
};

export type SerializedBuffer = ByteArrayBuffer | Base64Buffer;

/** Converts the given nodejs Buffer to a SerializedBuffer that survives JSON.stringify */
export function serializeBuffer(buffer: Buffer): Base64Buffer {
	return { type: 'Buffer', base64: buffer.toString('base64') };
}

function isBase64Buffer(candidate: object): candidate is Base64Buffer {
	return (
		'type' in candidate &&
		candidate.type === 'Buffer' &&
		'base64' in candidate &&
		typeof candidate.base64 === 'string' &&
		Object.keys(candidate).length === 2 // reduce collisions with JSON results of the same shape
	);
}

function isByteArrayBuffer(candidate: object): candidate is ByteArrayBuffer {
	return (
		'type' in candidate &&
		candidate.type === 'Buffer' &&
		'data' in candidate &&
		Array.isArray(candidate.data)
	);
}

/** Converts the given SerializedBuffer to nodejs Buffer */
export function toBuffer(serializedBuffer: SerializedBuffer): Buffer {
	if (isBase64Buffer(serializedBuffer)) return Buffer.from(serializedBuffer.base64, 'base64');
	if (isByteArrayBuffer(serializedBuffer)) return Buffer.from(serializedBuffer.data);

	throw new UnexpectedError('Invalid serialized buffer');
}

export function isSerializedBuffer(candidate: unknown): candidate is SerializedBuffer {
	return isObjectLiteral(candidate) && (isBase64Buffer(candidate) || isByteArrayBuffer(candidate));
}

/**
 * Maximum nesting depth walked by {@link serializeBuffers} and {@link reviveBuffers}.
 * Objects and arrays nested deeper than this are not traversed, so buffers in them are
 * left as they are. Protects against cyclic structures and pathologically deep payloads.
 */
export const MAX_BUFFER_NESTING_DEPTH = 32;

/**
 * Recursively applies `transform` to `value` and to the items of any plain objects
 * and arrays nested in it. Class instances (including Buffers) are never descended into.
 * Containers without a transformed descendant are returned as-is, so payloads without
 * buffers are not copied.
 */
const IN_PROGRESS = Symbol("inProgress");

function mapNested(
	value: unknown,
	depth: number,
	transform: (candidate: unknown) => unknown,
	seen: WeakMap<object, unknown>,
	cutoff: WeakSet<object>,
): unknown {
	return walkNested(value, depth, transform, seen, cutoff).value;
}

function walkNested(
	value: unknown,
	depth: number,
	transform: (candidate: unknown) => unknown,
	seen: WeakMap<object, unknown>,
	cutoff: WeakSet<object>,
): { value: unknown; truncated: boolean } {
	const transformed = transform(value);
	if (transformed !== value) return { value: transformed, truncated: false };

	// A payload that shares one subobject between many parents is walked once per parent,
	// which is exponential in the number of sharing levels. A container is therefore registered
	// as in progress before its children are walked, so a cycle meets the marker instead of
	// descending again, and a shared subtree is transformed once and keeps its sharing.
	if (seen.has(value as object)) {
		const cached = seen.get(value as object);
		if (cached === IN_PROGRESS) return { value, truncated: true };
		// A subtree cached because it was reached at the cutoff was not walked below there. It is
		// reusable from another path that also stops at the cutoff, and must be walked again from
		// a shallower one, where its children are reachable.
		if (cutoff.has(value as object)) {
			if (depth >= MAX_BUFFER_NESTING_DEPTH) return { value, truncated: true };
			seen.delete(value as object);
			cutoff.delete(value as object);
		} else {
			return { value: cached, truncated: false };
		}
	}

	// A container reached here may reappear shallower, where its children are reachable, so a
	// walk that stopped at the cutoff is not a result that any other path may reuse. A leaf has
	// nothing below it, so stopping there is a complete result and needs no marker.
	if (depth >= MAX_BUFFER_NESTING_DEPTH) {
		const isContainer = Array.isArray(value) || isObjectLiteral(value);
		if (isContainer) {
			seen.set(value as object, value);
			cutoff.add(value as object);
		}
		return { value, truncated: isContainer };
	}

	if (Array.isArray(value)) {
		seen.set(value, IN_PROGRESS);
		let result: unknown[] | undefined;
		let truncated = false;
		value.forEach((item, index) => {
			const mapped = walkNested(item, depth + 1, transform, seen, cutoff);
			truncated = truncated || mapped.truncated;
			if (mapped.value !== item) {
				result ??= [...value];
				result[index] = mapped.value;
			}
		});
		// Only a complete walk is reusable; the truncation stays scoped to this subtree so sibling
		// branches that fit inside the limit are still cached.
		if (truncated) seen.delete(value);
		else seen.set(value, result ?? value);
		return { value: result ?? value, truncated };
	}

	if (isObjectLiteral(value)) {
		seen.set(value, IN_PROGRESS);
		let result: Record<string, unknown> | undefined;
		let truncated = false;
		for (const [key, nested] of Object.entries(value)) {
			const mapped = walkNested(nested, depth + 1, transform, seen, cutoff);
			truncated = truncated || mapped.truncated;
			if (mapped.value !== nested) {
				result ??= { ...value };
				result[key] = mapped.value;
			}
		}
		if (truncated) seen.delete(value);
		else seen.set(value, result ?? value);
		return { value: result ?? value, truncated };
	}

	return { value, truncated: false };
}

/**
 * Replaces every Buffer with a SerializedBuffer that survives JSON.stringify,
 * including Buffers nested in plain objects and arrays (e.g. an `httpRequest` body
 * or the `value` of a multipart form file). Class instances and Buffers nested
 * deeper than {@link MAX_BUFFER_NESTING_DEPTH} are left untouched.
 */
export function serializeBuffers(value: unknown): unknown {
	return mapNested(
		value,
		0,
		(candidate) => (Buffer.isBuffer(candidate) ? serializeBuffer(candidate) : candidate),
		new WeakMap(),
		new WeakSet(),
	);
}

/**
 * Converts every SerializedBuffer back to a Buffer, including SerializedBuffers
 * nested in plain objects and arrays (e.g. the `body` of an `httpRequest` response).
 * Class instances and SerializedBuffers nested deeper than
 * {@link MAX_BUFFER_NESTING_DEPTH} are left untouched.
 *
 * Note: like the top-level conversion, this cannot distinguish a SerializedBuffer
 * from user data that happens to have the same shape.
 */
export function reviveBuffers(value: unknown): unknown {
	return mapNested(
		value,
		0,
		(candidate) => (isSerializedBuffer(candidate) ? toBuffer(candidate) : candidate),
		new WeakMap(),
		new WeakSet(),
	);
}
