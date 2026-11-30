/**
 * Security utilities for Control Plane v2 hooks: deep-cloning and freezing
 * hook contexts so one extension cannot mutate shared session or security state,
 * and runtime shape guards for fail-closed decision validation.
 */

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns a deeply cloned and frozen copy of `value`.
 *
 * Isolates both the caller's original objects (e.g. `session.securityContext`) and
 * downstream hooks from mutation by untrusted or buggy hook handlers.
 */
export function deepCloneAndFreeze<T>(value: T): T {
	const seen = new WeakMap<object, unknown>();

	const visit = (input: unknown): unknown => {
		if (input === null || typeof input !== 'object') {
			return input;
		}
		if (seen.has(input)) {
			return seen.get(input);
		}
		if (input instanceof Date) {
			return Object.freeze(new Date(input.getTime()));
		}
		if (Array.isArray(input)) {
			const clone: unknown[] = [];
			seen.set(input, clone);
			for (const item of input) {
				clone.push(visit(item));
			}
			return Object.freeze(clone);
		}
		const clone: Record<string, unknown> = {};
		seen.set(input, clone);
		for (const key of Object.keys(input)) {
			Object.defineProperty(clone, key, {
				value: visit((input as Record<string, unknown>)[key]),
				writable: true,
				enumerable: true,
				configurable: true,
			});
		}
		return Object.freeze(clone);
	};

	return visit(value) as T;
}
