/**
 * Compact parameter extractors for codegen.
 *
 * Recognizes canonical n8n parameter structures for Set (Edit Fields v3.x),
 * IF / Filter (v2.x), and Switch (v3.x) and emits compact `fields()`, `when()`,
 * and `cases()` calls that round-trip cleanly to canonical WorkflowJSON.
 */

import { isRecord } from '@n8n/utils/is-record';

import { escapeString, formatKey } from './string-utils';
import { formatCompactOperator } from '../workflow-builder/compact';

const VALID_ASSIGNMENT_TYPES = new Set([
	'string',
	'number',
	'boolean',
	'array',
	'object',
	'binary',
]);

const UNARY_OPS = new Set(['exists', 'notExists', 'empty', 'notEmpty', 'true', 'false']);

type FormatValFn = (value: unknown) => string;

function isEmptyRecord(value: unknown): boolean {
	return isRecord(value) && Object.keys(value).length === 0;
}

/**
 * Try to emit a Set v3.3+ node's parameters as `fields({ ... }, includeOther?, extra?)`.
 * Returns null if the parameter structure is non-standard (caller falls back to raw object).
 */
export function tryFormatFieldsCall(
	params: Record<string, unknown>,
	nodeVersion: number,
	formatVal: FormatValFn,
): string | null {
	if (nodeVersion < 3.3) return null;
	if (params.mode !== undefined && params.mode !== 'manual') return null;

	const assignmentsWrapper = params.assignments;
	if (
		!isRecord(assignmentsWrapper) ||
		!Array.isArray(assignmentsWrapper.assignments) ||
		Object.keys(assignmentsWrapper).some((k) => k !== 'assignments')
	) {
		return null;
	}
	const list = assignmentsWrapper.assignments;
	if (list.length === 0) return null;

	const seenNames = new Set<string>();
	const entries: string[] = [];

	for (const item of list) {
		if (!isRecord(item)) return null;
		const keys = Object.keys(item);
		if (keys.some((k) => k !== 'id' && k !== 'name' && k !== 'value' && k !== 'type')) {
			return null;
		}
		if (typeof item.id !== 'string' || item.id.length === 0) return null;
		if (typeof item.name !== 'string' || item.name.length === 0) return null;
		if (seenNames.has(item.name)) return null;
		if (typeof item.type !== 'string' || !VALID_ASSIGNMENT_TYPES.has(item.type)) return null;
		if (!('value' in item)) return null;

		seenNames.add(item.name);

		const inferredType =
			typeof item.value === 'number'
				? 'number'
				: typeof item.value === 'boolean'
					? 'boolean'
					: 'string';

		const keyStr = formatKey(item.name);
		if (item.type === inferredType && !Array.isArray(item.value)) {
			entries.push(`${keyStr}: ${formatVal(item.value)}`);
		} else {
			entries.push(`${keyStr}: [${formatVal(item.value)}, '${item.type}']`);
		}
	}

	const extra: Record<string, unknown> = {};
	const includeOther =
		typeof params.includeOtherFields === 'boolean' ? params.includeOtherFields : undefined;
	for (const [k, v] of Object.entries(params)) {
		if (k === 'mode' || k === 'assignments') continue;
		if (k === 'includeOtherFields' && typeof v === 'boolean') continue;
		if (k === 'options' && isEmptyRecord(v)) continue;
		extra[k] = v;
	}

	const hasExtra = Object.keys(extra).length > 0;

	const args: string[] = [`{ ${entries.join(', ')} }`];
	if (includeOther !== undefined || hasExtra) {
		args.push(includeOther !== undefined ? String(includeOther) : 'undefined');
	}
	if (hasExtra) {
		args.push(formatVal(extra));
	}

	return `fields(${args.join(', ')})`;
}

interface ParsedFilterBlock {
	tuples: Array<{ left: unknown; op: string; right: unknown; omitRight: boolean }>;
	combinator: 'and' | 'or';
	caseSensitive: boolean;
	loose: boolean;
	version?: number;
}

function parseFilterBlock(block: unknown): ParsedFilterBlock | null {
	if (!isRecord(block)) return null;
	const blockKeys = Object.keys(block);
	if (blockKeys.some((k) => k !== 'options' && k !== 'conditions' && k !== 'combinator')) {
		return null;
	}

	const combinator = block.combinator;
	if (combinator !== 'and' && combinator !== 'or') return null;

	const opts = block.options;
	if (!isRecord(opts)) return null;
	const optKeys = Object.keys(opts);
	if (
		optKeys.some(
			(k) =>
				k !== 'caseSensitive' && k !== 'leftValue' && k !== 'typeValidation' && k !== 'version',
		)
	) {
		return null;
	}
	if (typeof opts.caseSensitive !== 'boolean') return null;
	if (opts.leftValue !== undefined && opts.leftValue !== '') return null;
	if (opts.typeValidation !== 'strict' && opts.typeValidation !== 'loose') {
		return null;
	}

	const rawConds = block.conditions;
	if (!Array.isArray(rawConds) || rawConds.length === 0) return null;

	const tuples: ParsedFilterBlock['tuples'] = [];
	for (const c of rawConds) {
		if (!isRecord(c)) return null;
		const cKeys = Object.keys(c);
		if (
			cKeys.some((k) => k !== 'id' && k !== 'leftValue' && k !== 'operator' && k !== 'rightValue')
		) {
			return null;
		}
		const op = c.operator;
		if (!isRecord(op) || typeof op.type !== 'string' || typeof op.operation !== 'string') {
			return null;
		}
		const opKeys = Object.keys(op);
		if (
			opKeys.some((k) => k !== 'type' && k !== 'operation' && k !== 'singleValue' && k !== 'name')
		) {
			return null;
		}

		const isEmptyRight = c.rightValue === undefined || c.rightValue === '';
		const isUnary = (op.singleValue === true || UNARY_OPS.has(op.operation)) && isEmptyRight;
		const rightForFormat = isUnary ? undefined : c.rightValue;
		const compactOp = formatCompactOperator(op.type, op.operation, rightForFormat);
		tuples.push({
			left: c.leftValue,
			op: compactOp,
			right: c.rightValue,
			omitRight: isUnary,
		});
	}

	return {
		tuples,
		combinator,
		caseSensitive: opts.caseSensitive !== false,
		loose: opts.typeValidation === 'loose',
		version: typeof opts.version === 'number' ? opts.version : undefined,
	};
}

function formatTuple(t: ParsedFilterBlock['tuples'][number], formatVal: FormatValFn): string {
	const leftStr = formatVal(t.left);
	const opStr = `'${escapeString(t.op)}'`;
	if (t.omitRight) {
		return `[${leftStr}, ${opStr}]`;
	}
	return `[${leftStr}, ${opStr}, ${formatVal(t.right)}]`;
}

function buildWhenOptsEntries(
	parsed: ParsedFilterBlock,
	topOptions: Record<string, unknown> | undefined,
	formatVal: FormatValFn,
): string[] {
	const entries: string[] = [];
	if (!parsed.caseSensitive) entries.push('caseSensitive: false');
	if (parsed.loose) entries.push('loose: true');
	if (parsed.version !== undefined) entries.push(`version: ${parsed.version}`);
	if (topOptions && Object.keys(topOptions).length > 0) {
		entries.push(`options: ${formatVal(topOptions)}`);
	}
	return entries;
}

/**
 * Try to emit an IF / Filter v2.x node's parameters as `when(...)`.
 */
export function tryFormatWhenCall(
	params: Record<string, unknown>,
	nodeVersion: number,
	formatVal: FormatValFn,
): string | null {
	if (nodeVersion < 2) return null;
	const topKeys = Object.keys(params);
	if (topKeys.some((k) => k !== 'conditions' && k !== 'options')) return null;

	const parsed = parseFilterBlock(params.conditions);
	if (!parsed) return null;

	const topOptions =
		isRecord(params.options) && Object.keys(params.options).length > 0 ? params.options : undefined;
	const optsEntries = buildWhenOptsEntries(parsed, topOptions, formatVal);
	const optsStr = optsEntries.length > 0 ? `{ ${optsEntries.join(', ')} }` : null;

	if (parsed.tuples.length === 1 && parsed.combinator === 'and') {
		const t = parsed.tuples[0];
		const args = [formatVal(t.left), `'${escapeString(t.op)}'`];
		if (!t.omitRight) {
			args.push(formatVal(t.right));
		}
		if (optsStr) {
			args.push(optsStr);
		}
		return `when(${args.join(', ')})`;
	}

	const tuplesStr = `[${parsed.tuples.map((t) => formatTuple(t, formatVal)).join(', ')}]`;
	const args = [tuplesStr];
	if (parsed.combinator !== 'and' || optsStr) {
		args.push(`'${parsed.combinator}'`);
	}
	if (optsStr) {
		args.push(optsStr);
	}
	return `when(${args.join(', ')})`;
}

/**
 * Try to emit a Switch v3.x node's parameters as `cases([...], opts?)`.
 */
export function tryFormatCasesCall(
	params: Record<string, unknown>,
	nodeVersion: number,
	formatVal: FormatValFn,
): string | null {
	if (nodeVersion < 3) return null;
	const topKeys = Object.keys(params);
	if (topKeys.some((k) => k !== 'rules' && k !== 'options')) return null;

	const rules = params.rules;
	if (!isRecord(rules) || !Array.isArray(rules.values) || rules.values.length === 0) {
		return null;
	}
	if (Object.keys(rules).some((k) => k !== 'values')) return null;

	const parsedRules: Array<{ outputKey: string | null; block: ParsedFilterBlock }> = [];
	for (const rawRule of rules.values) {
		if (!isRecord(rawRule)) return null;
		const rKeys = Object.keys(rawRule);
		if (rKeys.some((k) => k !== 'outputKey' && k !== 'conditions')) {
			return null;
		}
		const block = parseFilterBlock(rawRule.conditions);
		if (!block) return null;
		const outputKey =
			typeof rawRule.outputKey === 'string' && rawRule.outputKey.length > 0
				? rawRule.outputKey
				: null;
		parsedRules.push({ outputKey, block });
	}

	// Share common filter options across rules when uniform
	const first = parsedRules[0].block;
	const uniformCase = parsedRules.every((r) => r.block.caseSensitive === first.caseSensitive);
	const uniformLoose = parsedRules.every((r) => r.block.loose === first.loose);
	const uniformVer = parsedRules.every((r) => r.block.version === first.version);

	const sharedCase = uniformCase ? first.caseSensitive : true;
	const sharedLoose = uniformLoose ? first.loose : false;
	const sharedVer = uniformVer ? first.version : undefined;

	const formattedRules = parsedRules.map(({ outputKey, block }) => {
		const keyStr = outputKey !== null ? `'${escapeString(outputKey)}'` : 'null';
		const ruleOptEntries: string[] = [];
		if (block.caseSensitive !== sharedCase)
			ruleOptEntries.push(`caseSensitive: ${block.caseSensitive}`);
		if (block.loose !== sharedLoose) ruleOptEntries.push(`loose: ${block.loose}`);
		if (block.version !== sharedVer && block.version !== undefined) {
			ruleOptEntries.push(`version: ${block.version}`);
		}

		if (block.tuples.length === 1 && block.combinator === 'and' && ruleOptEntries.length === 0) {
			const t = block.tuples[0];
			const parts = [keyStr, formatVal(t.left), `'${escapeString(t.op)}'`];
			if (!t.omitRight) parts.push(formatVal(t.right));
			return `[${parts.join(', ')}]`;
		}

		const condsStr = `[${block.tuples.map((t) => formatTuple(t, formatVal)).join(', ')}]`;
		const parts = [keyStr, condsStr];
		if (block.combinator !== 'and' || ruleOptEntries.length > 0) {
			parts.push(`'${block.combinator}'`);
		}
		if (ruleOptEntries.length > 0) {
			parts.push(`{ ${ruleOptEntries.join(', ')} }`);
		}
		return `[${parts.join(', ')}]`;
	});

	const optsEntries: string[] = [];
	if (!sharedCase) optsEntries.push('caseSensitive: false');
	if (sharedLoose) optsEntries.push('loose: true');
	if (sharedVer !== undefined) optsEntries.push(`version: ${sharedVer}`);

	if (isRecord(params.options) && Object.keys(params.options).length > 0) {
		const remOptions: Record<string, unknown> = { ...params.options };
		if (remOptions.fallbackOutput === 'extra') {
			delete remOptions.fallbackOutput;
			const rename = remOptions.renameFallbackOutput;
			if (rename === undefined) {
				optsEntries.push('fallback: true');
			} else if (typeof rename === 'string') {
				delete remOptions.renameFallbackOutput;
				optsEntries.push(`fallback: '${escapeString(rename)}'`);
			} else {
				remOptions.fallbackOutput = 'extra';
			}
		}
		if (Object.keys(remOptions).length > 0) {
			optsEntries.push(`options: ${formatVal(remOptions)}`);
		}
	}

	const optsStr = optsEntries.length > 0 ? `, { ${optsEntries.join(', ')} }` : '';
	return `cases([${formattedRules.join(', ')}]${optsStr})`;
}
