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
	// `base64` is tolerated because a payload can carry both encodings, but any other key
	// means user data that happens to start with the same two fields, such as
	// `{ type: 'Buffer', data: [65], label: 'sample' }`.
	const keys = Object.keys(candidate);
	return (
		keys.every((key) => key === 'type' || key === 'data' || key === 'base64') &&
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
const IN_PROGRESS = Symbol('inProgress');

type WalkResult = { value: unknown; truncated: boolean };
type BudgetCache = Map<number, WalkResult | typeof IN_PROGRESS>;

function mapNested(
	value: unknown,
	depth: number,
	transform: (candidate: unknown) => unknown,
	seen: WeakMap<object, BudgetCache>,
): unknown {
	return walkNested(value, depth, transform, seen, new WeakSet()).value;
}

function cachedForBudget(cache: BudgetCache | undefined, budget: number): WalkResult | undefined {
	// Only an exact budget match is reusable: a walk with more budget transformed items below this
	// path's cutoff, and a walk with less left items below it untransformed. Both are wrong here.
	const entry = cache?.get(budget);
	return entry === IN_PROGRESS || entry === undefined ? undefined : entry;
}

function walkNested(
	value: unknown,
	depth: number,
	transform: (candidate: unknown) => unknown,
	seen: WeakMap<object, BudgetCache>,
	path: WeakSet<object>,
	applyToJSON = true,
): WalkResult {
	const transformed = transform(value);
	if (transformed !== value) return { value: transformed, truncated: false };

	// How much of the tree is still visible from here. A result computed with a smaller budget
	// stopped at least as early, so it is valid for any path with at least this much left; a path
	// with more left must look deeper.
	const budget = MAX_BUFFER_NESTING_DEPTH - depth;
	// A walk that skips this value's own `toJSON` must not reuse, or be reused by, a walk
	// that applies it: they are different results for the same (container, budget).
	const cacheKey = applyToJSON ? budget : -budget - 1;
	const cached = cachedForBudget(seen.get(value as object), cacheKey);
	if (cached) return cached;

	// JSON.stringify replaces an object or array with the result of its `toJSON` before
	// reading any property. Walking the original would evaluate getters `toJSON`
	// deliberately excludes.
	if (
		applyToJSON &&
		(Array.isArray(value) || isObjectLiteral(value)) &&
		typeof (value as { toJSON?: unknown }).toJSON === 'function'
	) {
		const jsonValue = (value as { toJSON: () => unknown }).toJSON();
		if (jsonValue !== value) {
			// `toJSON` is applied once per value: the result it returns is serialized as-is,
			// so its own `toJSON` must not run again (which could bounce forever between two
			// objects that return each other).
			const mapped = walkNested(jsonValue, depth, transform, seen, path, false);
			// A walk that found no buffer leaves the payload untouched, so keep the original
			// object rather than replacing it with a copy of its `toJSON` result.
			return {
				value: mapped.value === jsonValue ? value : mapped.value,
				truncated: mapped.truncated,
			};
		}
	}

	const isContainer = Array.isArray(value) || isObjectLiteral(value);
	if (budget <= 0) {
		const result = { value, truncated: isContainer };
		if (isContainer) {
			const cache = seen.get(value as object) ?? new Map();
			cache.set(cacheKey, result);
			seen.set(value as object, cache);
		}
		return result;
	}

	if (!isContainer) return { value, truncated: false };

	// A cycle is the same container on the current path: stop at the reference instead of
	// descending until the budget runs out.
	if (path.has(value as object)) return { value, truncated: true };
	path.add(value as object);

	// Register this (container, budget) pair before descending so a shared subtree is walked
	// once per budget.
	const cache = seen.get(value as object) ?? new Map();
	if (cache.get(cacheKey) === IN_PROGRESS) return { value, truncated: true };
	cache.set(cacheKey, IN_PROGRESS);
	seen.set(value as object, cache);

	let result: unknown[] | Record<string, unknown> | undefined;
	let truncated = false;
	const write = (key: string | number, mapped: WalkResult) => {
		truncated = truncated || mapped.truncated;
		if (mapped.value !== (value as never)[key]) {
			if (result === undefined) result = Array.isArray(value) ? [...value] : { ...value };
			(result as Record<string | number, unknown>)[key] = mapped.value;
		}
	};

	if (Array.isArray(value)) {
		value.forEach((item, index) => {
			write(index, walkNested(item, depth + 1, transform, seen, path));
		});
	} else {
		for (const [key, nested] of Object.entries(value)) {
			write(key, walkNested(nested, depth + 1, transform, seen, path));
		}
	}

	path.delete(value as object);
	const walkResult: WalkResult = { value: result ?? value, truncated };
	cache.set(cacheKey, walkResult);
	return walkResult;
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
	);
}
