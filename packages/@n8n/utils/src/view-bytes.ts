import { types } from 'node:util';

// The walks call these on each object that they read. A local name saves the
// lookup in `types` on each call.
const {
	isAnyArrayBuffer,
	isBoxedPrimitive,
	isDataView,
	isDate,
	isMap,
	isNativeError,
	isPromise,
	isProxy,
	isRegExp,
	isSet,
	isSharedArrayBuffer,
	isUint8Array,
} = types;

// The walks read the fields of a plain object in a `for...in` loop, and this
// check keeps only the own keys. In such a loop the check costs no measurable
// time. `Object.hasOwn` does.
const { hasOwnProperty } = Object.prototype;

const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf } = Object;
const objectPrototype = Object.prototype;

// Structured clone reads a Map, a Set, a view and a buffer from the value
// itself: a key of the value or of a subclass does not change what it reads.
// The methods and the getters below read in the same way.
const { keys: mapKeys, values: mapValues, forEach: forEachMapEntry } = Map.prototype;
const { values: setValues, forEach: forEachSetMember } = Set.prototype;

/**
 * The getter that a type of the runtime defines for a key of its values.
 *
 * @throws {Error} when the runtime does not define the getter
 */
function typeGetterOf<Result>(prototype: object, key: PropertyKey): (this: object) => Result {
	const getter = Object.getOwnPropertyDescriptor(prototype, key)?.get;
	if (getter === undefined) {
		throw new Error('The runtime does not define a getter of a binary type');
	}
	return getter;
}

/** The getters that a type of view defines for its buffer, its offset and its length. */
interface ViewGetters {
	buffer: (this: object) => ArrayBufferLike;
	byteOffset: (this: object) => number;
	byteLength: (this: object) => number;
}

function viewGettersOf(prototype: object): ViewGetters {
	return {
		buffer: typeGetterOf(prototype, 'buffer'),
		byteOffset: typeGetterOf(prototype, 'byteOffset'),
		byteLength: typeGetterOf(prototype, 'byteLength'),
	};
}

/** All the typed array types get these getters from one prototype. */
const TYPED_ARRAY_PROTOTYPE: object = Object.getPrototypeOf(Uint8Array.prototype);

const TYPED_ARRAY_GETTERS = viewGettersOf(TYPED_ARRAY_PROTOTYPE);

/** Gives the name of the type of a typed array, and `undefined` for any other value. */
const typedArrayTypeName = typeGetterOf<string | undefined>(
	TYPED_ARRAY_PROTOTYPE,
	Symbol.toStringTag,
);

const DATA_VIEW_GETTERS = viewGettersOf(DataView.prototype);

const arrayBufferByteLength = typeGetterOf<number>(ArrayBuffer.prototype, 'byteLength');

/**
 * The byte length of a shared buffer, from the getter of its type.
 *
 * Node.js does not define `SharedArrayBuffer` while it builds a startup
 * snapshot, and a process that starts from the snapshot has it. Thus each call
 * reads the getter, and the load of this module does not.
 */
function byteLengthOfSharedBuffer(buffer: SharedArrayBuffer): number {
	return typeGetterOf<number>(SharedArrayBuffer.prototype, 'byteLength').call(buffer);
}

/** With a typed array of its type, the constructor gives a copy of the items over a new buffer. */
type TypedArrayType = new (items: ArrayBufferView) => ArrayBufferView;

const TYPED_ARRAY_TYPE_NAMES = [
	'Int8Array',
	'Uint8Array',
	'Uint8ClampedArray',
	'Int16Array',
	'Uint16Array',
	'Int32Array',
	'Uint32Array',
	'Float16Array',
	'Float32Array',
	'Float64Array',
	'BigInt64Array',
	'BigUint64Array',
];

function isTypedArrayType(value: unknown): value is TypedArrayType {
	return typeof value === 'function';
}

/** The typed array types of this runtime by name. A type that the runtime does not have gets no entry. */
const TYPED_ARRAY_TYPE_BY_NAME: ReadonlyMap<string, TypedArrayType> = new Map(
	TYPED_ARRAY_TYPE_NAMES.flatMap((name): Array<[string, TypedArrayType]> => {
		const type: unknown = Reflect.get(globalThis, name);
		return isTypedArrayType(type) ? [[name, type]] : [];
	}),
);

/** Define an own data key. Unlike assignment, a `__proto__` key stays an own key. */
function defineOwnValue(target: object, key: string, value: unknown, enumerable = true): void {
	defineProperty(target, key, { value, writable: true, enumerable, configurable: true });
}

/** Say whether an object has the prototype `Object.prototype` or no prototype. */
function isPlainObject(value: object): value is Record<string, unknown> {
	const prototype: unknown = getPrototypeOf(value);
	return prototype === objectPrototype || prototype === null;
}

function isObject(value: unknown): value is object {
	return typeof value === 'object' && value !== null;
}

function gettersOf(view: ArrayBufferView): ViewGetters {
	return isDataView(view) ? DATA_VIEW_GETTERS : TYPED_ARRAY_GETTERS;
}

function bufferOf(view: ArrayBufferView): ArrayBufferLike {
	return gettersOf(view).buffer.call(view);
}

function byteOffsetOf(view: ArrayBufferView): number {
	return gettersOf(view).byteOffset.call(view);
}

function byteLengthOf(view: ArrayBufferView): number {
	return gettersOf(view).byteLength.call(view);
}

function byteLengthOfBuffer(buffer: ArrayBufferLike): number {
	return isSharedArrayBuffer(buffer)
		? byteLengthOfSharedBuffer(buffer)
		: arrayBufferByteLength.call(buffer);
}

/** Say whether a binary view shows only a part of its buffer. */
function isPartialView(value: object): value is ArrayBufferView {
	return ArrayBuffer.isView(value) && byteLengthOf(value) !== byteLengthOfBuffer(bufferOf(value));
}

/**
 * The typed array type of a view, from the getter of its type. A Node.js Buffer
 * is a `Uint8Array`. A view that is not a typed array has no such type.
 */
function typedArrayTypeOf(view: ArrayBufferView): TypedArrayType | undefined {
	const name = typedArrayTypeName.call(view);
	return name === undefined ? undefined : TYPED_ARRAY_TYPE_BY_NAME.get(name);
}

/** A new buffer that holds only the bytes that a view shows. */
function ownBytesOf(view: ArrayBufferView): ArrayBufferLike {
	const shownBytes = new Uint8Array(bufferOf(view), byteOffsetOf(view), byteLengthOf(view));
	return new Uint8Array(shownBytes).buffer;
}

/**
 * A view of the same type over a new buffer that holds only the bytes that the
 * view shows. A view of an unknown type gives a Uint8Array of these bytes.
 */
function ownBytesCopyOf(view: ArrayBufferView): ArrayBufferView {
	// The most frequent type. It does not pay for the lookup of the type by name.
	if (isUint8Array(view)) {
		return new Uint8Array(view);
	}
	if (isDataView(view)) {
		return new DataView(ownBytesOf(view));
	}
	const TypedArray = typedArrayTypeOf(view);
	return TypedArray ? new TypedArray(view) : new Uint8Array(ownBytesOf(view));
}

/**
 * Say whether structured clone reads no field of the object. It copies such an
 * object as one piece or refuses it.
 */
function isCopiedAsOnePiece(value: object): boolean {
	return (
		ArrayBuffer.isView(value) ||
		isDate(value) ||
		isRegExp(value) ||
		isBoxedPrimitive(value) ||
		isAnyArrayBuffer(value) ||
		isPromise(value) ||
		isProxy(value)
	);
}

/**
 * The cause that structured clone copies with a native Error. It is the value
 * of the own `cause` key. A cause behind a getter is not copied.
 */
function clonedCauseOf(error: Error): unknown {
	return Object.getOwnPropertyDescriptor(error, 'cause')?.value;
}

/**
 * A new Error with the name, the message and the stack of an Error. Apart from
 * the cause, structured clone reads only these from a native Error.
 */
function withoutCause(error: Error): Error {
	const copy = new Error(error.message);
	defineOwnValue(copy, 'name', error.name, false);
	defineOwnValue(copy, 'stack', error.stack, false);
	return copy;
}

/** Says whether a value that a walk reads holds what the walk looks for. */
type PartTest<Walk> = (part: unknown, walk: Walk) => boolean;

function someItemOf<Walk>(items: unknown[], test: PartTest<Walk>, walk: Walk): boolean {
	for (let index = 0; index < items.length; index++) {
		if (test(items[index], walk)) {
			return true;
		}
	}
	return false;
}

function someValueFrom<Walk>(values: Iterable<unknown>, test: PartTest<Walk>, walk: Walk): boolean {
	for (const value of values) {
		if (test(value, walk)) {
			return true;
		}
	}
	return false;
}

function someFieldOf<Walk>(
	record: Record<string, unknown>,
	test: PartTest<Walk>,
	walk: Walk,
): boolean {
	for (const key in record) {
		if (hasOwnProperty.call(record, key) && test(record[key], walk)) {
			return true;
		}
	}
	return false;
}

/**
 * Say whether `test` is true for a value that structured clone reads from an
 * object when it copies the object. The values of an array include the values
 * of its named keys.
 *
 * A walk runs on each host read, so this reads the fields of a plain object
 * in place.
 */
function somePartOf<Walk>(value: object, test: PartTest<Walk>, walk: Walk): boolean {
	if (Array.isArray(value)) {
		return someItemOf(Object.values(value), test, walk);
	}
	if (isPlainObject(value)) {
		return someFieldOf(value, test, walk);
	}
	if (isMap(value)) {
		return (
			someValueFrom(mapKeys.call(value), test, walk) ||
			someValueFrom(mapValues.call(value), test, walk)
		);
	}
	if (isSet(value)) {
		return someValueFrom(setValues.call(value), test, walk);
	}
	if (isNativeError(value)) {
		return test(clonedCauseOf(value), walk);
	}
	return !isCopiedAsOnePiece(value) && someItemOf(Object.values(value), test, walk);
}

/**
 * The state of one walk. It keeps the objects that the walk is inside, and a
 * record of the objects that the walk does not read again.
 */
interface ViewWalk {
	/** The objects that the walk is inside, from the value down, in its first `depth` items. */
	path: object[];
	/** The number of objects that the walk is inside. */
	depth: number;
	/** The work that the walk did: 1 for each value, and OBJECT_WORK more for each object. */
	work: number;
	/**
	 * The objects that the walk does not read again: each object that held no
	 * partial view in a long walk, and each object that the walk read below
	 * MAX_WALK_LEVELS levels. Undefined until the first one.
	 */
	seen: Set<object> | undefined;
}

/** The check of the path costs one comparison for each level, so the path has a limit. */
const MAX_WALK_LEVELS = 64;

/** The walk of an object takes about as long as the reads of this many other values. */
const OBJECT_WORK = 8;

/** The work that makes the walk of an object long. A record costs much less than this work. */
const LONG_WALK_WORK = 128;

function newViewWalk(): ViewWalk {
	return { path: [], depth: 0, work: 0, seen: undefined };
}

/** Say whether the walk is inside the object. */
function isOnPath(value: object, walk: ViewWalk): boolean {
	const { path, depth } = walk;
	for (let level = 0; level < depth; level++) {
		if (path[level] === value) {
			return true;
		}
	}
	return false;
}

/** Say whether the record of the walk holds the object. */
function isSeen(value: object, walk: ViewWalk): boolean {
	return walk.seen !== undefined && walk.seen.has(value);
}

/**
 * Record an object that holds no partial view, when its walk was long.
 * `workBefore` is the work of the walk before it read the object.
 */
function recordLongCleanWalk(value: object, walk: ViewWalk, workBefore: number): void {
	if (walk.work - workBefore >= LONG_WALK_WORK) {
		(walk.seen ??= new Set()).add(value);
	}
}

/**
 * Say whether structured clone copies a partial view when it copies the value.
 * The walk does not read an object in `seen`, and adds each object that it reads.
 */
function holdsUnseenPartialView(part: unknown, seen: Set<object>): boolean {
	if (!isObject(part) || seen.has(part)) {
		return false;
	}
	seen.add(part);
	return !isProxy(part) && (isPartialView(part) || somePartOf(part, holdsUnseenPartialView, seen));
}

/**
 * Say whether structured clone copies a partial view when it copies the value.
 *
 * The walk reads a small object one time for each path to the object. It reads
 * an object that takes a long walk one time only. Below MAX_WALK_LEVELS levels,
 * it reads each object one time only.
 */
function holdsPartialView(part: unknown, walk: ViewWalk): boolean {
	walk.work += 1;
	return isObject(part) && objectHoldsPartialView(part, walk);
}

function someItemHoldsPartialView(items: unknown[], walk: ViewWalk): boolean {
	for (let index = 0; index < items.length; index++) {
		if (holdsPartialView(items[index], walk)) {
			return true;
		}
	}
	return false;
}

function someFieldHoldsPartialView(record: Record<string, unknown>, walk: ViewWalk): boolean {
	for (const key in record) {
		if (hasOwnProperty.call(record, key) && holdsPartialView(record[key], walk)) {
			return true;
		}
	}
	return false;
}

/**
 * As somePartOf with holdsPartialView. This walk runs on each host read, so
 * it has its own loops for arrays and plain objects. The engine optimizes a
 * loop less when more than one walk uses it.
 */
function somePartHoldsPartialView(value: object, walk: ViewWalk): boolean {
	if (Array.isArray(value)) {
		return someItemHoldsPartialView(Object.values(value), walk);
	}
	if (isPlainObject(value)) {
		return someFieldHoldsPartialView(value, walk);
	}
	return somePartOf(value, holdsPartialView, walk);
}

/** As somePartHoldsPartialView. The object is on the path while the walk reads its parts. */
function somePartInsideHoldsPartialView(value: object, walk: ViewWalk): boolean {
	const { depth } = walk;
	walk.path[depth] = value;
	walk.depth = depth + 1;
	const holds = somePartHoldsPartialView(value, walk);
	walk.depth = depth;
	return holds;
}

function objectHoldsPartialView(value: object, walk: ViewWalk): boolean {
	if (isProxy(value)) {
		return false;
	}
	if (ArrayBuffer.isView(value)) {
		return isPartialView(value);
	}
	if (walk.depth === MAX_WALK_LEVELS) {
		return holdsUnseenPartialView(value, (walk.seen ??= new Set()));
	}
	// The walk of an object that the walk is inside reads the other parts of that object.
	if (isOnPath(value, walk) || isSeen(value, walk)) {
		return false;
	}
	const workBefore = walk.work;
	walk.work += OBJECT_WORK;
	const holds = somePartInsideHoldsPartialView(value, walk);
	if (!holds) {
		recordLongCleanWalk(value, walk, workBefore);
	}
	return holds;
}

/** The result of an object that reaches a partial view, until its copy exists. */
const NEEDS_COPY = Symbol('needs copy');

/**
 * For each object that a copier read: the object itself when it reaches no
 * partial view, else its copy, or NEEDS_COPY until the copy exists.
 */
type CopyResults = Map<object, unknown>;

/**
 * Say whether a value reaches a partial view, and record the answer for each
 * object that the walk reads. A reference back to an object that the walk is
 * inside counts as an object that reaches a partial view.
 */
function reachesPartialView(part: unknown, results: CopyResults): boolean {
	return isObject(part) && objectReachesPartialView(part, results);
}

function objectReachesPartialView(value: object, results: CopyResults): boolean {
	const result = results.get(value);
	if (result !== undefined) {
		return result !== value;
	}
	results.set(value, NEEDS_COPY);
	const reaches =
		!isProxy(value) && (isPartialView(value) || somePartOf(value, reachesPartialView, results));
	if (!reaches) {
		results.set(value, value);
	}
	return reaches;
}

/**
 * Set a field of a copy. A key that the prototype of the copy also has is
 * defined, because an assignment to it can run code of the prototype.
 */
function setCopyField(copy: object, key: string, value: unknown): void {
	if (key in copy) {
		defineOwnValue(copy, key, value);
	} else {
		Reflect.set(copy, key, value);
	}
}

/**
 * A new plain object with the own string keys of an object, which are the keys
 * that structured clone reads. A spread is faster than the entries, but it also
 * reads the symbol keys.
 */
function stringKeyFieldsOf(value: object): Record<string, unknown> {
	return Object.getOwnPropertySymbols(value).length === 0
		? { ...value }
		: Object.fromEntries(Object.entries(value));
}

/** Say whether an own enumerable string key of an object is an accessor. */
function hasAccessorField(value: object): boolean {
	for (const key in value) {
		const field = hasOwnProperty.call(value, key)
			? getOwnPropertyDescriptor(value, key)
			: undefined;
		if (field !== undefined && !('value' in field)) {
			return true;
		}
	}
	return false;
}

/**
 * Copies a value so that each binary view owns exactly the bytes that it shows.
 * An object that reaches no partial view and no object that holds itself stays
 * the same object. An object that occurs more than once stays one object in
 * the copy.
 */
class OwnBytesCopier {
	private readonly results: CopyResults = new Map<object, unknown>();

	copyOf(value: unknown): unknown {
		if (!isObject(value) || !objectReachesPartialView(value, this.results)) {
			return value;
		}
		const result = this.results.get(value);
		return result === NEEDS_COPY ? this.copyObject(value) : result;
	}

	private copyObject(value: object): unknown {
		if (ArrayBuffer.isView(value)) {
			return this.keep(value, ownBytesCopyOf(value));
		}
		if (Array.isArray(value)) {
			return this.copyArray(value);
		}
		if (isMap(value)) {
			return this.copyMap(value);
		}
		if (isSet(value)) {
			return this.copySet(value);
		}
		if (isNativeError(value)) {
			return this.copyWithCause(value);
		}
		return this.copyFields(value);
	}

	private copyWithCause(value: Error): Error {
		const copy = this.keep(value, withoutCause(value));
		defineOwnValue(copy, 'cause', this.copyOf(clonedCauseOf(value)), false);
		return copy;
	}

	private copyMap(value: Map<unknown, unknown>): Map<unknown, unknown> {
		const copy = this.keep(value, new Map<unknown, unknown>());
		forEachMapEntry.call(value, (item: unknown, key: unknown) =>
			copy.set(this.copyOf(key), this.copyOf(item)),
		);
		return copy;
	}

	private copySet(value: Set<unknown>): Set<unknown> {
		const copy = this.keep(value, new Set<unknown>());
		forEachSetMember.call(value, (item: unknown) => copy.add(this.copyOf(item)));
		return copy;
	}

	/** The copy has the holes and the named keys of the array. */
	private copyArray(value: unknown[]): unknown[] {
		return this.copyFieldsInto(this.keep(value, new Array<unknown>(value.length)), value);
	}

	/**
	 * Structured clone gives a class instance as a plain object, so the copy is one.
	 * A spread is the fastest copy of the fields, but it runs each getter.
	 */
	private copyFields(value: object): object {
		if (hasAccessorField(value)) {
			return this.copyFieldsInto(this.keep(value, {}), value);
		}
		const copy: Record<string, unknown> = this.keep(value, stringKeyFieldsOf(value));
		for (const key in copy) {
			if (hasOwnProperty.call(copy, key)) {
				const field = copy[key];
				const fieldCopy = this.copyOf(field);
				// Most fields stay the same, and a write costs more than this comparison.
				if (fieldCopy !== field) {
					copy[key] = fieldCopy;
				}
			}
		}
		return copy;
	}

	/**
	 * Define on the copy each own enumerable string key of the value, which are
	 * the keys that structured clone reads. An accessor stays an accessor and its
	 * getter does not run, so structured clone refuses the copy as it refuses
	 * the value.
	 */
	private copyFieldsInto<Copy extends object>(copy: Copy, value: object): Copy {
		for (const key in value) {
			const field = hasOwnProperty.call(value, key)
				? getOwnPropertyDescriptor(value, key)
				: undefined;
			if (field === undefined) {
				continue;
			}
			if ('value' in field) {
				setCopyField(copy, key, this.copyOf(field.value));
			} else {
				defineProperty(copy, key, { ...field, configurable: true });
			}
		}
		return copy;
	}

	/** Record the copy before the walk of its fields, so a value that holds itself ends. */
	private keep<Copy>(value: object, copy: Copy): Copy {
		this.results.set(value, copy);
		return copy;
	}
}

/**
 * A copy of a value where each binary view owns exactly the bytes that it shows.
 * The value itself when no view in it shows a part of a larger buffer.
 *
 * Structured clone copies the whole buffer of a view. A view of a part of a
 * buffer would give the reader the other bytes of that buffer.
 */
export function withOwnViewBytes(value: unknown): unknown {
	return isObject(value) && objectHoldsPartialView(value, newViewWalk())
		? new OwnBytesCopier().copyOf(value)
		: value;
}
