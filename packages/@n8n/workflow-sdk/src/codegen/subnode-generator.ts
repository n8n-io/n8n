/**
 * Subnode Generator
 *
 * Unified functions for generating subnode calls and config objects.
 * Supports both inline generation and variable reference modes.
 */

import { isRecord } from '@n8n/utils/is-record';

import {
	AI_CONNECTION_TO_CONFIG_KEY,
	AI_CONNECTION_TO_BUILDER,
	AI_ALWAYS_ARRAY_TYPES,
	AI_OPTIONAL_ARRAY_TYPES,
} from './constants';
import { generateDefaultNodeName } from './node-type-utils';
import {
	escapeString,
	formatStringLiteral,
	indentContinuationLines,
	isMultilineStringValue,
	formatKey,
	isPlaceholderValue,
	extractPlaceholderHint,
} from './string-utils';
import type { SemanticGraph, SemanticNode, AiConnectionType } from './types';

/**
 * Format a credentials object using newCredential() calls.
 * Emits `newCredential('name', 'id')` for credentials with an id,
 * or `newCredential('name')` for placeholder credentials.
 */
/**
 * Format credentials in compact `creds` tuple/string syntax when all entries are
 * standard `{ name, id? }` credentials, returning `{ key: 'creds' | 'credentials', value }`.
 */
export function formatCompactCredentials(credentials: unknown): {
	key: 'creds' | 'credentials';
	value: string;
} {
	if (!isRecord(credentials)) {
		return { key: 'credentials', value: formatCredentials(credentials, true) };
	}
	const entries: string[] = [];
	for (const [key, value] of Object.entries(credentials)) {
		if (!isRecord(value) || typeof value.name !== 'string') {
			return { key: 'credentials', value: formatCredentials(credentials, true) };
		}
		const name = value.name;
		const id = value.id;
		if (id === undefined || (id === null && value.__aiGatewayManaged === true)) {
			entries.push(`${formatKey(key)}: '${escapeString(name)}'`);
		} else if (typeof id === 'string') {
			entries.push(`${formatKey(key)}: ['${escapeString(name)}', '${escapeString(id)}']`);
		} else {
			return { key: 'credentials', value: formatCredentials(credentials, true) };
		}
	}
	return { key: 'creds', value: `{ ${entries.join(', ')} }` };
}

/**
 * Reverse-recognize a canonical auto-generated `$fromAI(...)` expression back to `fromAi(...)`.
 */
const FROM_AI_EXPR_RE =
	/^=\{\{\s*\/\*n8n-auto-generated-fromAI-override\*\/\s*\$fromAI\(([^`]+)\)\s*\}\}$/;

/**
 * Reverse-recognize a simple `$('Node Name').item.json.a.b` expression back to `ref('Node Name', 'a.b')`.
 */
const NODE_JSON_REF_RE =
	/^=\{\{ \$\('((?:\\.|[^'\\])+)'\)\.item\.json\.([A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*) \}\}$/;

export function formatCredentials(credentials: unknown, compact = false): string {
	const credFn = compact ? 'cred' : 'newCredential';
	// Guard: some workflows have credentials as a string (e.g. "[REDACTED]")
	// instead of the expected Record<string, {id?, name?}>.
	if (typeof credentials === 'string') {
		return `'${escapeString(credentials)}'`;
	}
	if (!isRecord(credentials)) {
		return formatValue(credentials, compact ? { compact: true } : undefined);
	}
	const entries = Object.entries(credentials).map(([key, value]) => {
		if (!isRecord(value)) {
			return `${formatKey(key)}: ${formatValue(value, compact ? { compact: true } : undefined)}`;
		}

		const name = value.name;
		const id = value.id;

		if (typeof name === 'string') {
			// Managed credentials have no persisted ID, so emit the placeholder form.
			if (id === null && value.__aiGatewayManaged === true) {
				return `${formatKey(key)}: ${credFn}('${escapeString(name)}')`;
			}
			if (id === undefined) {
				return `${formatKey(key)}: ${credFn}('${escapeString(name)}')`;
			}
			if (typeof id === 'string') {
				return `${formatKey(key)}: ${credFn}('${escapeString(name)}', '${escapeString(id)}')`;
			}
		}

		// id-only credential (no name property) — emit raw object to preserve shape
		if (name === undefined && typeof id === 'string') {
			return `${formatKey(key)}: { id: '${escapeString(id)}' }`;
		}
		// Empty or malformed credential object — preserve as-is
		return `${formatKey(key)}: ${formatValue(value, compact ? { compact: true } : undefined)}`;
	});
	return `{ ${entries.join(', ')} }`;
}

/**
 * Options for subnode generation
 */
export interface SubnodeGeneratorOptions {
	/** Use variable references instead of inline calls */
	useVarRefs: boolean;
}

/**
 * Context required for subnode generation
 */
interface SubnodeGenerationContext {
	graph: SemanticGraph;
	nodeNameToVarName: Map<string, string>;
	expressionAnnotations?: Map<string, string>;
	/** Leave `position` out of subnode configs; set by the code generator. */
	omitPositions?: boolean;
}

/**
 * Get variable name for a node
 */
function getVarName(nodeName: string, ctx: SubnodeGenerationContext): string {
	return (
		ctx.nodeNameToVarName.get(nodeName) ?? nodeName.toLowerCase().replace(/[^a-zA-Z0-9]/g, '_')
	);
}

/**
 * Context for formatValue - requires only expressionAnnotations
 */
export interface FormatValueContext {
	expressionAnnotations?: Map<string, string>;
	/** Current indentation level for multi-line formatting */
	indent?: number;
	/** Emit compact LLM-native syntax: plain '={{ ... }}', ph(), rl(). */
	compact?: boolean;
}

/**
 * Check if a value or any nested value contains an expression annotation
 */
function containsExpressionAnnotation(value: unknown, ctx?: FormatValueContext): boolean {
	if (!ctx?.expressionAnnotations || ctx.expressionAnnotations.size === 0) return false;

	if (typeof value === 'string') {
		return ctx.expressionAnnotations.has(value);
	}
	if (Array.isArray(value)) {
		return value.some((v) => containsExpressionAnnotation(v, ctx));
	}
	if (typeof value === 'object' && value !== null) {
		return Object.values(value).some((v) => containsExpressionAnnotation(v, ctx));
	}
	return false;
}

/**
 * Check if a value or any nested value is a string that formats as a multi-line
 * template literal. Such objects use multi-line formatting so the template
 * literal starts on its own property line.
 */
function containsMultilineString(value: unknown): boolean {
	if (typeof value === 'string') {
		return !isPlaceholderValue(value) && isMultilineStringValue(value);
	}
	if (Array.isArray(value)) {
		return value.some((v) => containsMultilineString(v));
	}
	if (typeof value === 'object' && value !== null) {
		return Object.values(value).some((v) => containsMultilineString(v));
	}
	return false;
}

/**
 * True when a formatted value should be laid out across lines: it carries an
 * expression annotation or a multi-line template literal.
 */
function needsMultilineLayout(value: unknown, ctx?: FormatValueContext): boolean {
	return containsExpressionAnnotation(value, ctx) || containsMultilineString(value);
}

/**
 * Format a value for code output.
 * When expression annotations are present in an object, uses multi-line formatting.
 * Expression annotations use block comments on the line before the value.
 */
export function formatValue(value: unknown, ctx?: FormatValueContext): string {
	if (value === null) return 'null';
	if (value === undefined) return 'undefined';
	if (typeof value === 'string') {
		// Check for placeholder values first
		if (isPlaceholderValue(value)) {
			const hint = extractPlaceholderHint(value);
			const phFn = ctx?.compact ? 'ph' : 'placeholder';
			return `${phFn}('${escapeString(hint)}')`;
		}
		if (value.startsWith('=')) {
			let formatted: string;
			if (ctx?.compact) {
				const fromAiMatch = FROM_AI_EXPR_RE.exec(value);
				const refMatch = fromAiMatch ? null : NODE_JSON_REF_RE.exec(value);
				if (fromAiMatch && !/,\s*'string'\s*$/.test(fromAiMatch[1].trim())) {
					formatted = `fromAi(${fromAiMatch[1].trim()})`;
				} else if (refMatch) {
					formatted = `ref('${refMatch[1]}', '${refMatch[2]}')`;
				} else {
					formatted = formatStringLiteral(value);
				}
			} else {
				formatted = `expr(${formatStringLiteral(value.slice(1))})`;
			}
			if (ctx?.expressionAnnotations?.has(value)) {
				const annotation = ctx.expressionAnnotations.get(value)!;
				return `/** @example ${annotation} */\n${formatted}`;
			}
			return formatted;
		}
		const formatted = formatStringLiteral(value);
		if (ctx?.expressionAnnotations?.has(value)) {
			const annotation = ctx.expressionAnnotations.get(value)!;
			return `/** @example ${annotation} */\n${formatted}`;
		}
		return formatted;
	}
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	if (Array.isArray(value)) {
		const innerCtx = ctx ? { ...ctx, indent: (ctx.indent ?? 0) + 1 } : ctx;
		const formattedElements = value.map((v) => formatValue(v, innerCtx));
		// Check if any element contains annotation - if so, use multi-line
		if (needsMultilineLayout(value, ctx)) {
			const baseIndent = '  '.repeat(ctx?.indent ?? 0);
			const elementIndent = '  '.repeat((ctx?.indent ?? 0) + 1);
			return `[\n${formattedElements.map((e) => `${elementIndent}${indentContinuationLines(e, elementIndent)}`).join(',\n')}\n${baseIndent}]`;
		}
		return `[${formattedElements.join(', ')}]`;
	}
	if (typeof value === 'object') {
		const record = value as Record<string, unknown>;
		const entries = Object.entries(record);
		if (entries.length === 0) return '{}';

		// Compact Resource Locator formatting: { __rl: true, mode, value } -> rl(mode, value)
		if (
			ctx?.compact &&
			record.__rl === true &&
			typeof record.mode === 'string' &&
			'value' in record &&
			!containsExpressionAnnotation(record, ctx)
		) {
			const keepCachedName =
				(record.mode === 'list' &&
					(record.value === '' || record.value === undefined) &&
					typeof record.cachedResultName === 'string') ||
				(typeof record.cachedResultName === 'string' && record.cachedResultName.includes('{{'));
			const keepCachedUrl =
				typeof record.cachedResultUrl === 'string' && record.cachedResultUrl.includes('{{');
			const otherKeys = entries.filter(
				([k]) =>
					k !== '__rl' &&
					k !== 'mode' &&
					k !== 'value' &&
					(keepCachedUrl || k !== 'cachedResultUrl') &&
					(keepCachedName || k !== 'cachedResultName'),
			);
			if (
				otherKeys.length === 0 &&
				(typeof record.value === 'string' || typeof record.value === 'number')
			) {
				return `rl('${escapeString(record.mode)}', ${formatValue(record.value, ctx)})`;
			}
			// Drop redundant __rl: true (re-added by normalizeResourceLocators) and cachedResultUrl
			const stripped = entries.filter(
				([k]) =>
					k !== '__rl' &&
					(keepCachedUrl || k !== 'cachedResultUrl') &&
					(keepCachedName || k !== 'cachedResultName'),
			);
			const innerCtx = { ...ctx, indent: (ctx.indent ?? 0) + 1 };
			const formattedStripped = stripped.map(
				([k, v]) => `${formatKey(k)}: ${formatValue(v, innerCtx)}`,
			);
			return `{ ${formattedStripped.join(', ')} }`;
		}

		const innerCtx = ctx ? { ...ctx, indent: (ctx.indent ?? 0) + 1 } : ctx;
		const formattedEntries = entries.map(([k, v]) => ({
			key: formatKey(k),
			value: formatValue(v, innerCtx),
		}));

		// Check if object contains any expression annotations - if so, use multi-line format
		if (needsMultilineLayout(value, ctx)) {
			const baseIndent = '  '.repeat(ctx?.indent ?? 0);
			const propIndent = '  '.repeat((ctx?.indent ?? 0) + 1);
			const lines = formattedEntries.map((e, i) => {
				const isLast = i === formattedEntries.length - 1;
				const valueLines = e.value.split('\n');

				// A block comment before a value (an @example annotation): the comment lines
				// get property indent, then `key: value` follows — the value itself may span
				// lines when it is a template literal.
				const commentEnd = valueLines[0].trim().startsWith('/**')
					? valueLines.findIndex((l) => l.trim().endsWith('*/'))
					: -1;
				const isBlockCommentPrefixed =
					commentEnd >= 0 &&
					commentEnd < valueLines.length - 1 &&
					!valueLines[valueLines.length - 1].trim().match(/^[}\]]$/);

				if (isBlockCommentPrefixed) {
					const commentLines = valueLines.slice(0, commentEnd + 1).map((l) => `${propIndent}${l}`);
					const rawValue = valueLines.slice(commentEnd + 1).join('\n');
					const valueLine = `${propIndent}${e.key}: ${indentContinuationLines(rawValue, propIndent)}`;
					return [...commentLines, isLast ? valueLine : `${valueLine},`].join('\n');
				}

				// For nested objects/arrays or single-line values, add proper indentation
				if (valueLines.length > 1) {
					// Multi-line nested object/array - indent each line properly
					const indentedValue = indentContinuationLines(e.value, propIndent);
					const propLine = `${propIndent}${e.key}: ${indentedValue}`;
					return isLast ? propLine : `${propLine},`;
				}

				const propLine = `${propIndent}${e.key}: ${e.value}`;
				return isLast ? propLine : `${propLine},`;
			});
			return `{\n${lines.join('\n')}\n${baseIndent}}`;
		}

		return `{ ${formattedEntries.map((e) => `${e.key}: ${e.value}`).join(', ')} }`;
	}
	// eslint-disable-next-line @typescript-eslint/no-base-to-string -- Primitive values handled by String()
	return String(value);
}

/**
 * Generate the config parts common to both inline and varRef modes
 */
function generateSubnodeConfigParts(
	node: SemanticNode,
	ctx: SubnodeGenerationContext,
	options: SubnodeGeneratorOptions,
): string[] {
	const configParts: string[] = [];

	const defaultName = generateDefaultNodeName(node.type);
	if (node.json.name && node.json.name !== defaultName) {
		configParts.push(`name: '${escapeString(node.json.name)}'`);
	}

	if (node.json.parameters && Object.keys(node.json.parameters).length > 0) {
		configParts.push(`parameters: ${formatValue(node.json.parameters, ctx)}`);
	}

	if (node.json.credentials && Object.keys(node.json.credentials).length > 0) {
		configParts.push(`credentials: ${formatCredentials(node.json.credentials)}`);
	}

	const pos = node.json.position;
	if (!ctx.omitPositions && pos && (pos[0] !== 0 || pos[1] !== 0)) {
		configParts.push(`position: [${pos[0]}, ${pos[1]}]`);
	}

	// Recursively include nested subnodes
	const nestedConfig = generateSubnodesConfig(node, ctx, options);
	if (nestedConfig) {
		configParts.push(`subnodes: ${nestedConfig}`);
	}

	return configParts;
}

/**
 * Generate a subnode builder call (languageModel, tool, memory, etc.)
 *
 * @param node - The subnode to generate a call for
 * @param builderName - The builder function name (e.g., 'languageModel', 'tool')
 * @param ctx - Generation context
 * @param options - Options controlling generation behavior
 * @returns The generated builder call string
 */
export function generateSubnodeCall(
	node: SemanticNode,
	builderName: string,
	ctx: SubnodeGenerationContext,
	options: SubnodeGeneratorOptions,
): string {
	const parts: string[] = [];

	parts.push(`type: '${node.type}'`);
	parts.push(`version: ${node.json.typeVersion}`);

	const configParts = generateSubnodeConfigParts(node, ctx, options);

	if (configParts.length > 0) {
		parts.push(`config: { ${configParts.join(', ')} }`);
	} else {
		parts.push('config: {}');
	}

	return `${builderName}({ ${parts.join(', ')} })`;
}

/**
 * Generate subnodes config object for a node with AI subnodes.
 *
 * @param node - The parent node that has subnodes
 * @param ctx - Generation context
 * @param options - Options controlling generation behavior
 * @returns The generated config string, or null if no subnodes
 */
export function generateSubnodesConfig(
	node: SemanticNode,
	ctx: SubnodeGenerationContext,
	options: SubnodeGeneratorOptions,
): string | null {
	if (node.subnodes.length === 0) {
		return null;
	}

	if (options.useVarRefs) {
		return generateSubnodesConfigWithVarRefs(node, ctx);
	} else {
		return generateSubnodesConfigInline(node, ctx, options);
	}
}

/**
 * Generate subnodes config with inline calls
 */
function generateSubnodesConfigInline(
	node: SemanticNode,
	ctx: SubnodeGenerationContext,
	options: SubnodeGeneratorOptions,
): string | null {
	// Group subnodes by connection type, tracking indices
	const grouped = new Map<AiConnectionType, Array<{ node: SemanticNode; index: number }>>();

	for (const sub of node.subnodes) {
		const subnodeNode = ctx.graph.nodes.get(sub.subnodeName);
		if (!subnodeNode) continue;

		const existing = grouped.get(sub.connectionType) ?? [];
		existing.push({ node: subnodeNode, index: sub.index });
		grouped.set(sub.connectionType, existing);
	}

	// Generate config entries
	const entries: string[] = [];

	for (const [connType, subnodeEntries] of grouped) {
		const configKey = AI_CONNECTION_TO_CONFIG_KEY[connType];
		const builderName = AI_CONNECTION_TO_BUILDER[connType];

		if (subnodeEntries.length === 0) continue;

		const calls = subnodeEntries.map((e) => generateSubnodeCall(e.node, builderName, ctx, options));

		if (AI_ALWAYS_ARRAY_TYPES.has(connType)) {
			entries.push(`${configKey}: [${calls.join(', ')}]`);
		} else if (AI_OPTIONAL_ARRAY_TYPES.has(connType)) {
			if (subnodeEntries.length === 1) {
				entries.push(`${configKey}: ${calls[0]}`);
			} else if (
				connType === 'ai_languageModel' &&
				subnodeEntries.every((e) => e.index === subnodeEntries[0].index)
			) {
				entries.push(`${configKey}: [[${calls.join(', ')}]]`);
			} else {
				entries.push(`${configKey}: [${calls.join(', ')}]`);
			}
		} else {
			entries.push(`${configKey}: ${calls[0]}`);
		}
	}

	if (entries.length === 0) {
		return null;
	}

	return `{ ${entries.join(', ')} }`;
}

/**
 * Generate subnodes config using variable references
 */
function generateSubnodesConfigWithVarRefs(
	node: SemanticNode,
	ctx: SubnodeGenerationContext,
): string | null {
	// Group subnodes by connection type, tracking indices
	const grouped = new Map<AiConnectionType, Array<{ varName: string; index: number }>>();

	for (const sub of node.subnodes) {
		const varName = getVarName(sub.subnodeName, ctx);
		const existing = grouped.get(sub.connectionType) ?? [];
		existing.push({ varName, index: sub.index });
		grouped.set(sub.connectionType, existing);
	}

	// Generate config entries using variable names
	const entries: string[] = [];

	for (const [connType, varEntries] of grouped) {
		const configKey = AI_CONNECTION_TO_CONFIG_KEY[connType];

		if (varEntries.length === 0) continue;

		const varNames = varEntries.map((e) => e.varName);

		if (AI_ALWAYS_ARRAY_TYPES.has(connType)) {
			entries.push(`${configKey}: [${varNames.join(', ')}]`);
		} else if (AI_OPTIONAL_ARRAY_TYPES.has(connType)) {
			if (varEntries.length === 1) {
				entries.push(`${configKey}: ${varNames[0]}`);
			} else if (
				connType === 'ai_languageModel' &&
				varEntries.every((e) => e.index === varEntries[0].index)
			) {
				entries.push(`${configKey}: [[${varNames.join(', ')}]]`);
			} else {
				entries.push(`${configKey}: [${varNames.join(', ')}]`);
			}
		} else {
			entries.push(`${configKey}: ${varNames[0]}`);
		}
	}

	if (entries.length === 0) {
		return null;
	}

	return `{ ${entries.join(', ')} }`;
}
