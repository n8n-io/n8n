import { MAX_REDACTION_RULE_VALUE_LENGTH, MAX_REDACTION_RULES } from '@n8n/api-types';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import escapeRegExp from 'lodash/escapeRegExp';
import { safeRegex } from 'n8n-workflow';

export const REDACTED = '[redacted]';
/** Shorter values of a marked field are hidden in place, but not searched for elsewhere. */
const MIN_SWEEP_LENGTH = 4;
const MAX_SWEEP_LENGTH = 500;
const MAX_SWEEP_VALUES = 500;

// ponytail: proof-of-concept matching with known ceilings.
// - One alternation of the marked values, compiled once, runs over each string, so the cost is
//   O(strings x values), and a regex source of several MB crashes V8. So at most
//   `MAX_SWEEP_VALUES` values of at most `MAX_SWEEP_LENGTH` characters are searched for
//   elsewhere. The rest is hidden in place only. Upgrade path: Aho-Corasick.
// - `safeRegex` stops a slow pattern after 250 ms, but it enters a `vm` context once
//   per string, and a timeout fails the rules, so the execution is redacted in full.
//   Upgrade path: `re2`.
// - Patterns are joined with `|`, so numbered backreferences in any pattern but the
//   first point at the wrong group. Upgrade path: run the patterns one by one.

/**
 * Validates the rules of a workflow snapshot. Throws on an invalid rule, so a caller
 * never shows data that a broken rule was meant to hide. The error names the rule
 * index only, never a value.
 */
export function compileRules(rules: unknown): { fieldNames: Set<string>; pattern?: string } {
	if (!Array.isArray(rules) || rules.length > MAX_REDACTION_RULES) {
		throw new UnexpectedError('Invalid workflow redaction rules');
	}
	const fieldNames = new Set<string>();
	const patterns: string[] = [];
	rules.forEach((rule: unknown, index) => {
		const kind: unknown = Reflect.get(Object(rule), 'kind');
		const rawValue: unknown = Reflect.get(Object(rule), 'value');
		const value = typeof rawValue === 'string' ? rawValue.trim() : '';
		let valid = value.length >= 1 && value.length <= MAX_REDACTION_RULE_VALUE_LENGTH;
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

		if (kind === 'pattern') patterns.push(value);
		else fieldNames.add(value.toLowerCase());
	});
	if (patterns.length === 0) return { fieldNames };

	// Patterns that are valid alone can be invalid together, e.g. with the same group name.
	const pattern = patterns.map((source) => `(?:${source})`).join('|');
	try {
		safeRegex.test(pattern, '');
	} catch {
		throw new UnexpectedError('Invalid workflow redaction rules');
	}
	return { fieldNames, pattern };
}

const isWalkable = (value: unknown): value is Record<string, unknown> => {
	if (typeof value !== 'object' || value === null) return false;
	if (Array.isArray(value) || value instanceof Error) return true;
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
};

const isMarked = (parent: object, key: string, fieldNames: ReadonlySet<string>) =>
	!Array.isArray(parent) && fieldNames.has(key.trim().toLowerCase());

/**
 * Adds to `values` the strings that a marked field holds, at any depth below it.
 * Skips a string outside the sweep limits, and every string once `values` is full.
 */
export function collectValues(
	value: unknown,
	fieldNames: ReadonlySet<string>,
	values: Set<string>,
	marked = false,
	seen = new WeakSet<object>(),
): void {
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (
			marked &&
			trimmed.length >= MIN_SWEEP_LENGTH &&
			trimmed.length <= MAX_SWEEP_LENGTH &&
			values.size < MAX_SWEEP_VALUES
		) {
			values.add(trimmed);
		}
		return;
	}
	if (!isWalkable(value) || seen.has(value)) return;
	seen.add(value);
	for (const key of Object.keys(value)) {
		collectValues(value[key], fieldNames, values, marked || isMarked(value, key, fieldNames), seen);
	}
}

// No `cause` and no regex source in this error: the source holds every marked value.
const matchingFailed = () => new UnexpectedError('Failed to apply workflow redaction rules');

/**
 * What to replace in each string, in order: first the marked values, longest first,
 * then the patterns. So a pattern never hides part of a marked value and leaves the
 * rest of it. The values are one native regex, compiled once: they are escaped
 * literals, so they cannot backtrack and need no timeout.
 */
export function buildMatchers(
	values: ReadonlySet<string>,
	pattern?: string,
): Array<RegExp | string> {
	const matchers: Array<RegExp | string> = [];
	if (values.size > 0) {
		const sweep = [...values]
			.sort((a, b) => b.length - a.length)
			.map(escapeRegExp)
			.join('|');
		try {
			// eslint-disable-next-line n8n-local-rules/no-dynamic-regexp -- escaped literals only
			matchers.push(new RegExp(sweep, 'g'));
		} catch {
			throw matchingFailed();
		}
	}
	if (pattern) matchers.push(pattern);
	return matchers;
}

function replaceMatches(input: string, matcher: RegExp | string): string {
	// `replace` resets `lastIndex` of a global regex, so one regex serves every string.
	if (typeof matcher !== 'string') return input.replace(matcher, REDACTED);
	try {
		return safeRegex.replace(matcher, input, 'g', REDACTED);
	} catch (error) {
		// The timeout error has a fixed text.
		if (error instanceof OperationalError) throw error;
		throw matchingFailed();
	}
}

// Not enumerable on a live `Error`. The retry response redacts the live run in place.
const ERROR_KEYS = ['message', 'description', 'stack', 'cause'];

/**
 * Replaces the value of each marked field, and each match in every other string, with
 * `[redacted]`. Changes objects and arrays in place and returns the value to store.
 */
export function redactJson(
	value: unknown,
	fieldNames: ReadonlySet<string>,
	matchers: Array<RegExp | string>,
	seen = new WeakSet<object>(),
): unknown {
	if (typeof value === 'string') return matchers.reduce(replaceMatches, value);
	if (!isWalkable(value) || seen.has(value)) return value;
	seen.add(value);
	const keys = Object.keys(value);
	if (value instanceof Error) {
		keys.push(...ERROR_KEYS.filter((key) => Object.hasOwn(value, key) && !keys.includes(key)));
	}
	for (const key of keys) {
		const current = value[key];
		const marked =
			isMarked(value, key, fieldNames) &&
			current !== null &&
			current !== undefined &&
			current !== '';
		const next = marked ? REDACTED : redactJson(current, fieldNames, matchers, seen);
		// `defineProperty`, so that an own `__proto__` key is written as data.
		if (next !== current) Object.defineProperty(value, key, { value: next });
	}
	return value;
}

const NO_FIELD_NAMES: ReadonlySet<string> = new Set();

/** {@link redactJson} without field rules, for errors and other free text. */
export const redactStrings = (value: unknown, matchers: Array<RegExp | string>) =>
	redactJson(value, NO_FIELD_NAMES, matchers);
