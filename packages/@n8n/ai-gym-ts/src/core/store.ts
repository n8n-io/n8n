export type StoredRecord = Record<string, unknown>;

/** An import gets a value of a different format, version or shape. */
export class SnapshotFormatError extends Error {}

/** A byte budget that the stores of the tenants of one Gym share. */
export interface ByteBudget {
	readonly maxBytes: number;
	usedBytes: number;
}

interface Entry {
	record: StoredRecord;
	bytes: number;
}

/**
 * The records that each new tenant of a service has, built once for a Gym and shared by its
 * tenants. A tenant reads them until it writes its own copy of a record. The records are
 * frozen, so no tenant can change them for another tenant.
 */
export class SeedTemplate {
	readonly kinds = new Map<string, ReadonlyMap<string, Entry>>();

	readonly records: number = 0;

	readonly bytes: number = 0;

	constructor(rows: Iterable<[kind: string, key: string, record: StoredRecord]>) {
		let records = 0;
		let bytes = 0;
		const kinds = new Map<string, Map<string, Entry>>();
		for (const [kind, key, record] of rows) {
			let entries = kinds.get(kind);
			if (!entries) {
				entries = new Map();
				kinds.set(kind, entries);
			}
			const size = Buffer.byteLength(key, 'utf8') + jsonBytes(record);
			if (!entries.has(key)) records++;
			bytes += size - (entries.get(key)?.bytes ?? 0);
			entries.set(key, Object.freeze({ record: deepFreeze(record), bytes: size }));
		}
		for (const [kind, entries] of kinds) this.kinds.set(kind, entries);
		this.records = records;
		this.bytes = bytes;
	}
}

const NO_BASES: readonly SeedTemplate[] = [];

function deepFreeze<T>(value: T): T {
	if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const item of Object.values(value)) deepFreeze(item);
	}
	return value;
}

/**
 * The in-memory store of one tenant: records by kind and key. A kind keeps the order in which
 * its keys were first written.
 *
 * The store bounds the number of its records and their size. The size of a record is the length
 * of its JSON form in UTF-8 bytes, an estimate of what it costs. A write that does not fit the
 * budget of the tenant, or the budget that the tenants of the Gym share, does not change the
 * store. A tenant that is full does not stop a write to another tenant until the Gym is full.
 *
 * A service can keep an index next to its records, for example the messages of a channel in
 * time order, so that a read does not scan each record of the tenant. The service keeps the
 * index in step with its writes. `clear()` drops each index with the records.
 */
export class TenantStore {
	private readonly kinds = new Map<string, Map<string, Entry>>();

	private readonly indexes = new Map<string, unknown>();

	/** The shared seed records of the services that the tenant used. */
	private bases: readonly SeedTemplate[] = NO_BASES;

	/** The keys of shared seed records that the tenant deleted, as `kind\0key`. */
	private deleted: Set<string> | undefined;

	private records = 0;

	private bytes = 0;

	constructor(
		private readonly maxRecords: number,
		private readonly maxBytes: number = Number.POSITIVE_INFINITY,
		private readonly gymBudget: ByteBudget = {
			maxBytes: Number.POSITIVE_INFINITY,
			usedBytes: 0,
		},
	) {}

	get size(): number {
		return this.records;
	}

	/** The bytes of the records of this tenant. */
	get byteSize(): number {
		return this.bytes;
	}

	get(kind: string, key: string): StoredRecord | undefined {
		return (this.kinds.get(kind)?.get(key) ?? this.seedEntry(kind, key))?.record;
	}

	/**
	 * Adds the shared seed records of a service. Their count and bytes count for the tenant, but
	 * the limits do not refuse them: the seed of a service always fits, so a full Gym can still
	 * serve a new tenant. The writes after it are refused until the tenant is under its limits.
	 */
	attach(template: SeedTemplate): void {
		if (this.bases.includes(template)) return;
		// A kind has one seed, so each seed record that the tenant pays for can be read.
		for (const kind of template.kinds.keys()) {
			if (this.seedKind(kind)) throw new Error(`Two seed templates have the kind ${kind}.`);
		}
		this.bases = [...this.bases, template];
		this.records += template.records;
		this.bytes += template.bytes;
		this.gymBudget.usedBytes += template.bytes;
	}

	hasSeed(template: SeedTemplate): boolean {
		return this.bases.includes(template);
	}

	/** Returns `false` when the store is full. The store then does not change. */
	put(kind: string, key: string, record: StoredRecord): boolean {
		let rows = this.kinds.get(kind);
		const own = rows?.get(key);
		// A write over a shared seed record makes a copy for this tenant.
		const previous = own ?? this.seedEntry(kind, key);
		// Each write is measured, also without a byte limit, so a record that holds itself is refused.
		const bytes = Buffer.byteLength(key, 'utf8') + jsonBytes(record);
		const growth = bytes - (previous?.bytes ?? 0);
		if (!previous && this.records >= this.maxRecords) return false;
		if (
			growth > 0 &&
			(this.bytes + growth > this.maxBytes ||
				this.gymBudget.usedBytes + growth > this.gymBudget.maxBytes)
		) {
			return false;
		}
		if (!rows) {
			rows = new Map();
			this.kinds.set(kind, rows);
		}
		if (own) {
			own.record = record;
			own.bytes = bytes;
		} else {
			rows.set(key, { record, bytes });
			if (!previous) this.records++;
		}
		this.bytes += growth;
		this.gymBudget.usedBytes += growth;
		return true;
	}

	delete(kind: string, key: string): boolean {
		const rows = this.kinds.get(kind);
		const own = rows?.get(key);
		const seed = this.seedEntry(kind, key);
		const entry = own ?? seed;
		if (!entry) return false;
		if (own) rows?.delete(key);
		if (seed) (this.deleted ??= new Set()).add(`${kind}\u0000${key}`);
		this.records--;
		this.bytes -= entry.bytes;
		this.gymBudget.usedBytes -= entry.bytes;
		return true;
	}

	/** The records of a kind: the shared seed records first, then the others, in write order. */
	list(kind: string): StoredRecord[] {
		const own = this.kinds.get(kind);
		const seed = this.seedKind(kind);
		if (!seed) return own ? [...own.values()].map((entry) => entry.record) : [];
		const out: StoredRecord[] = [];
		for (const [key, entry] of seed) {
			const copy = own?.get(key);
			if (copy) out.push(copy.record);
			else if (!this.deleted?.has(`${kind}\u0000${key}`)) out.push(entry.record);
		}
		if (own) for (const [key, entry] of own) if (!seed.has(key)) out.push(entry.record);
		return out;
	}

	count(kind: string): number {
		return this.seedKind(kind) ? this.list(kind).length : (this.kinds.get(kind)?.size ?? 0);
	}

	private seedKind(kind: string): ReadonlyMap<string, Entry> | undefined {
		for (const base of this.bases) {
			const rows = base.kinds.get(kind);
			if (rows) return rows;
		}
		return undefined;
	}

	private seedEntry(kind: string, key: string): Entry | undefined {
		if (this.bases.length === 0) return undefined;
		const entry = this.seedKind(kind)?.get(key);
		if (!entry || this.deleted?.has(`${kind}\u0000${key}`)) return undefined;
		return entry;
	}

	/** The index with this name. The store creates it on the first call. */
	index<T>(name: string, create: () => T): T {
		let index = this.indexes.get(name) as T | undefined;
		if (index === undefined) {
			index = create();
			this.indexes.set(name, index);
		}
		return index;
	}

	clear(): void {
		this.kinds.clear();
		this.indexes.clear();
		this.bases = NO_BASES;
		this.deleted = undefined;
		this.records = 0;
		this.gymBudget.usedBytes -= this.bytes;
		this.bytes = 0;
	}

	/**
	 * What the tenant wrote: its own records in write order, the seed records it deleted and its
	 * indexes. The shared seed records are not in it. The records are the objects of the store,
	 * so serialise the snapshot before the next write.
	 */
	snapshot(): StoreSnapshot {
		return {
			kinds: [...this.kinds].map(([kind, rows]) => [
				kind,
				[...rows].map(([key, entry]) => [key, entry.record]),
			]),
			deleted: [...(this.deleted ?? [])],
			indexes: [...this.indexes].map(([name, value]) => [name, encodeIndex(value)]),
		};
	}

	/**
	 * Adds the records of a snapshot on top of the shared seed records. Returns `false` when the
	 * records do not fit the budgets. The store is then cleared.
	 */
	restore(snapshot: StoreSnapshot, seeds: readonly SeedTemplate[]): boolean {
		for (const template of seeds) this.attach(template);
		for (const deletedKey of snapshot.deleted) {
			const at = deletedKey.indexOf('\u0000');
			if (at < 0) continue;
			// Keep a key that no seed record of this Gym has, so the next export still holds it.
			if (!this.delete(deletedKey.slice(0, at), deletedKey.slice(at + 1))) {
				(this.deleted ??= new Set()).add(deletedKey);
			}
		}
		for (const [kind, rows] of snapshot.kinds) {
			for (const [key, record] of rows) {
				if (!this.put(kind, key, record)) {
					this.clear();
					return false;
				}
			}
		}
		for (const [name, value] of snapshot.indexes) this.indexes.set(name, decodeIndex(value));
		return true;
	}

	/**
	 * Counts the records of a snapshot that the tenant keeps but does not serve, for example of a
	 * provider that this Gym does not have. Returns `false` when they do not fit the budgets. The
	 * store then does not change. `clear()` frees them.
	 */
	carry(snapshot: StoreSnapshot): boolean {
		let records = 0;
		let bytes = 0;
		for (const [, rows] of snapshot.kinds) {
			records += rows.length;
			for (const [key, record] of rows) bytes += Buffer.byteLength(key, 'utf8') + jsonBytes(record);
		}
		if (
			this.records + records > this.maxRecords ||
			this.bytes + bytes > this.maxBytes ||
			this.gymBudget.usedBytes + bytes > this.gymBudget.maxBytes
		) {
			return false;
		}
		this.records += records;
		this.bytes += bytes;
		this.gymBudget.usedBytes += bytes;
		return true;
	}
}

/** The records that a tenant wrote, in a JSON form. See `TenantStore.snapshot()`. */
export interface StoreSnapshot {
	kinds: Array<[kind: string, rows: Array<[key: string, record: StoredRecord]>]>;
	/** Seed records that the tenant deleted, as `kind\0key`. */
	deleted: string[];
	indexes: Array<[name: string, value: unknown]>;
}

/**
 * An index in a JSON form. The indexes hold plain values, arrays, plain objects, maps, sets and
 * `SortedKeys`. A tag names each map, set and `SortedKeys`, so no plain object of an index can
 * have a key that starts with `$`.
 */
function encodeIndex(value: unknown): unknown {
	if (value === null || typeof value !== 'object') return value;
	if (value instanceof SortedKeys) return { $sorted: value.toJSON() };
	if (value instanceof Map) {
		return { $map: [...value].map(([key, item]) => [encodeIndex(key), encodeIndex(item)]) };
	}
	if (value instanceof Set) return { $set: [...value].map(encodeIndex) };
	if (Array.isArray(value)) return value.map(encodeIndex);
	if (Object.getPrototypeOf(value) !== Object.prototype) {
		throw new Error('The store cannot save an index that holds an instance of a class.');
	}
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) {
		if (key.startsWith('$')) throw new Error(`The store cannot save the index key ${key}.`);
		setOwn(out, key, encodeIndex(item));
	}
	return out;
}

/** Sets a key as an own property, so a key such as `__proto__` does not change the prototype. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

function isTagged<K extends string>(value: object, tag: K): value is Record<K, unknown> {
	return Object.hasOwn(value, tag);
}

function decodeIndex(value: unknown): unknown {
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) return value.map(decodeIndex);
	if (isTagged(value, '$sorted')) return SortedKeys.fromJSON(value.$sorted);
	if (isTagged(value, '$map')) {
		const pairs = value.$map;
		if (!Array.isArray(pairs) || !pairs.every((pair) => Array.isArray(pair) && pair.length === 2)) {
			throw new SnapshotFormatError('A map index of the snapshot is not valid.');
		}
		return new Map(pairs.map(([key, item]) => [decodeIndex(key), decodeIndex(item)]));
	}
	if (isTagged(value, '$set')) {
		if (!Array.isArray(value.$set)) {
			throw new SnapshotFormatError('A set index of the snapshot is not valid.');
		}
		return new Set(value.$set.map(decodeIndex));
	}
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) {
		if (key.startsWith('$')) throw new SnapshotFormatError(`The index key ${key} is not valid.`);
		setOwn(out, key, decodeIndex(item));
	}
	return out;
}

/** `true` when JSON escapes a character of the text: a quote, a back slash, a control character or a surrogate. */
function needsEscape(text: string): boolean {
	for (let at = 0; at < text.length; at++) {
		const code = text.charCodeAt(at);
		if (code < 0x20 || code === 0x22 || code === 0x5c || (code >= 0xd800 && code <= 0xdfff)) {
			return true;
		}
	}
	return false;
}

/**
 * The UTF-8 length of the JSON form of a value. Only a string with a character that JSON
 * escapes builds its JSON. A value that JSON leaves out (a function, `undefined`) counts as
 * nothing. A value that holds itself throws a `TypeError`, as `JSON.stringify` does.
 */
export function jsonBytes(value: unknown): number {
	return measure(value, []);
}

/** `jsonBytes` with the objects and arrays that hold the value, to find a value that holds itself. */
function measure(value: unknown, parents: unknown[]): number {
	switch (typeof value) {
		case 'string':
			return needsEscape(value)
				? Buffer.byteLength(JSON.stringify(value), 'utf8')
				: Buffer.byteLength(value, 'utf8') + 2;
		case 'number':
			return Number.isFinite(value) ? String(value).length : 4;
		case 'boolean':
			return value ? 4 : 5;
		case 'object': {
			if (value === null) return 4;
			if (parents.includes(value)) throw new TypeError('The record holds itself.');
			parents.push(value);
			let bytes: number;
			if (Array.isArray(value)) {
				bytes = 1 + value.length;
				for (const item of value) bytes += isOmitted(item) ? 4 : measure(item, parents);
				bytes = bytes > 2 ? bytes : 2;
			} else {
				bytes = 1;
				for (const [key, item] of Object.entries(value)) {
					// The key in quotes, a colon and a comma (or the closing brace).
					if (!isOmitted(item)) bytes += measure(key, parents) + 2 + measure(item, parents);
				}
				bytes = bytes > 1 ? bytes : 2;
			}
			parents.pop();
			return bytes;
		}
		default:
			return 0;
	}
}

function isOmitted(value: unknown): boolean {
	return value === undefined || typeof value === 'function' || typeof value === 'symbol';
}

/**
 * Keys in ascending order of a number, for example the messages of one channel by timestamp.
 * A read finds a range with a binary search, so its cost does not grow with the number of keys.
 */
export class SortedKeys {
	private readonly keys: string[] = [];

	private readonly order: number[] = [];

	/** The keys of `toJSON()`. Throws `SnapshotFormatError` for a value of another shape. */
	static fromJSON(value: unknown): SortedKeys {
		const object = typeof value === 'object' && value !== null ? value : {};
		const keys: unknown = Reflect.get(object, 'keys');
		const order: unknown = Reflect.get(object, 'order');
		if (
			!Array.isArray(keys) ||
			!Array.isArray(order) ||
			keys.length !== order.length ||
			!keys.every((key): key is string => typeof key === 'string') ||
			!order.every(
				(item, at): item is number =>
					typeof item === 'number' && Number.isFinite(item) && (at === 0 || item >= order[at - 1]),
			)
		) {
			throw new SnapshotFormatError('A sorted index of the snapshot is not valid.');
		}
		const sorted = new SortedKeys();
		sorted.keys.push(...keys);
		sorted.order.push(...order);
		return sorted;
	}

	get length(): number {
		return this.keys.length;
	}

	toJSON(): { keys: string[]; order: number[] } {
		return { keys: [...this.keys], order: [...this.order] };
	}

	keyAt(index: number): string {
		return this.keys[index];
	}

	/** Adds a key. An append is O(1) when the order is not lower than the last order. */
	add(key: string, order: number): void {
		// A comparison with NaN is always false, so NaN has no place in the order.
		if (Number.isNaN(order)) throw new Error(`The key ${key} has no order.`);
		const last = this.order.length - 1;
		if (last < 0 || order >= this.order[last]) {
			this.keys.push(key);
			this.order.push(order);
			return;
		}
		const at = this.upperBound(order);
		this.keys.splice(at, 0, key);
		this.order.splice(at, 0, order);
	}

	remove(key: string, order: number): boolean {
		for (
			let at = this.lowerBound(order);
			at < this.order.length && this.order[at] === order;
			at++
		) {
			if (this.keys[at] === key) {
				this.keys.splice(at, 1);
				this.order.splice(at, 1);
				return true;
			}
		}
		return false;
	}

	/** The first position whose order is not lower than `order`. */
	lowerBound(order: number): number {
		let low = 0;
		let high = this.order.length;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (this.order[mid] < order) low = mid + 1;
			else high = mid;
		}
		return low;
	}

	/** The first position whose order is higher than `order`. */
	upperBound(order: number): number {
		let low = 0;
		let high = this.order.length;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (this.order[mid] <= order) low = mid + 1;
			else high = mid;
		}
		return low;
	}
}
