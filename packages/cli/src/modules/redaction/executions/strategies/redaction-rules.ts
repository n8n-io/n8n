import { UnexpectedError } from '@n8n/errors';
import escapeRegExp from 'lodash/escapeRegExp';
import { safeRegex } from 'n8n-workflow';

export const REDACTED = '[redacted]';
/** Shorter values of a marked field are hidden in place, but not searched for elsewhere. */
export const MIN_SWEEP_LENGTH = 4;
const MAX_RULES = 50;
const MAX_VALUE_LENGTH = 200;

export type CompiledRules = { fieldNames: Set<string>; patterns: string[] };

// ponytail: proof-of-concept matching with known ceilings.
// - One combined regex of every pattern and every marked value runs over each string,
//   so the cost is O(strings x values). Upgrade path: Aho-Corasick for the values.
// - `safeRegex` stops a slow pattern after 250 ms, but it enters a `vm` context once
//   per string, and a timeout fails the whole read. Upgrade path: `re2`.
// - Patterns are joined with `|`, so numbered backreferences in any pattern but the
//   first point at the wrong group. Upgrade path: run the patterns one by one.

/**
 * Validates the rules of a workflow snapshot. Throws on an invalid rule, so a caller
 * never shows data that a broken rule was meant to hide. The error names the rule
 * index only, never a value.
 */
export function compileRules(rules: unknown): CompiledRules {
	if (!Array.isArray(rules) || rules.length > MAX_RULES) {
		throw new UnexpectedError('Invalid workflow redaction rules');
	}
	const compiled: CompiledRules = { fieldNames: new Set(), patterns: [] };
	rules.forEach((rule: unknown, index) => {
		const { kind, value: rawValue } = (rule ?? {}) as { kind?: unknown; value?: unknown };
		const value = typeof rawValue === 'string' ? rawValue.trim() : '';
		let valid = value.length >= 1 && value.length <= MAX_VALUE_LENGTH;
		if (kind === 'pattern') {
			try {
				valid &&= !safeRegex.test(value, '');
			} catch {
				valid = false;
			}
		} else if (kind !== 'fieldName') {
			valid = false;
		}
		if (!valid) throw new UnexpectedError(`Invalid workflow redaction rule at index ${index}`);

		if (kind === 'pattern') compiled.patterns.push(value);
		else compiled.fieldNames.add(value.toLowerCase());
	});
	return compiled;
}

const isWalkable = (value: unknown): value is Record<string, unknown> => {
	if (typeof value !== 'object' || value === null) return false;
	if (Array.isArray(value) || value instanceof Error) return true;
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
};

const isMarked = (parent: object, key: string, fieldNames: ReadonlySet<string>) =>
	!Array.isArray(parent) && fieldNames.has(key.trim().toLowerCase());

/** Adds to `values` every string that a marked field holds, at any depth below it. */
export function collectValues(
	value: unknown,
	fieldNames: ReadonlySet<string>,
	values: Set<string>,
	marked = false,
	path = new WeakSet<object>(),
): void {
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (marked && trimmed.length >= MIN_SWEEP_LENGTH) values.add(trimmed);
		return;
	}
	if (!isWalkable(value) || path.has(value)) return;
	path.add(value);
	for (const key of Object.keys(value)) {
		collectValues(value[key], fieldNames, values, marked || isMarked(value, key, fieldNames), path);
	}
	path.delete(value);
}

/** One regex source for every pattern and every marked value, longest value first. */
export function buildMatcher(patterns: string[], values: ReadonlySet<string>): string | undefined {
	const alternatives = [
		...patterns.map((pattern) => `(?:${pattern})`),
		...[...values].sort((a, b) => b.length - a.length).map(escapeRegExp),
	];
	return alternatives.length > 0 ? alternatives.join('|') : undefined;
}

// `message`, `description` and `stack` are not enumerable on a live `Error`.
const ERROR_KEYS = ['message', 'description', 'stack'];

/**
 * Replaces the value of each marked field, and each match in every other string, with
 * `[redacted]`. Changes objects and arrays in place and returns the value to store.
 */
export function redactJson(
	value: unknown,
	fieldNames: ReadonlySet<string>,
	matcher: string | undefined,
	seen = new WeakSet<object>(),
): unknown {
	if (typeof value === 'string') {
		return matcher ? safeRegex.replace(matcher, value, 'g', REDACTED) : value;
	}
	if (!isWalkable(value) || seen.has(value)) return value;
	seen.add(value);
	for (const key of new Set([...Object.keys(value), ...ERROR_KEYS])) {
		if (!Object.hasOwn(value, key)) continue;
		const current = value[key];
		const marked =
			isMarked(value, key, fieldNames) &&
			current !== null &&
			current !== undefined &&
			current !== '';
		const next = marked ? REDACTED : redactJson(current, fieldNames, matcher, seen);
		// `defineProperty`, so that an own `__proto__` key is written as data.
		if (next !== current) Object.defineProperty(value, key, { value: next });
	}
	return value;
}

const NO_FIELD_NAMES: ReadonlySet<string> = new Set();

/** {@link redactJson} without field rules, for errors and other free text. */
export const redactStrings = (value: unknown, matcher: string | undefined) =>
	redactJson(value, NO_FIELD_NAMES, matcher);
