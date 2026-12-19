/**
 * Schema Validator
 *
 * Dynamically loads and applies Zod schemas for node configuration validation.
 * Schemas are loaded from `nodeDefinitionDirs` configured via `setSchemaBaseDirs()`.
 */

import { realpathSync } from 'fs';
import * as path from 'path';
import type { z } from 'zod';

type ZodSchema = z.ZodType;
type ZodIssue = z.core.$ZodIssue;

// Import all schema helpers for factory function support
import * as schemaHelpers from './schema-helpers';

// Directories to search for generated schemas (set via setSchemaBaseDirs)
let schemaBaseDirs: string[] = [];

// Cache for loaded schemas (either ZodSchema or factory function)
// Factory functions receive all schema helpers as parameters
type SchemaOrFactory =
	| ZodSchema
	| ((args: typeof schemaHelpers & { parameters: Record<string, unknown> }) => ZodSchema);
const schemaCache = new Map<string, SchemaOrFactory | null>();

/**
 * Validation result from schema validation
 */
export interface SchemaValidationResult {
	valid: boolean;
	errors: Array<{
		path: string;
		message: string;
		/**
		 * The only problem is an omitted `resource`/`operation`/`mode` discriminator.
		 * n8n falls back to the node default at runtime (the editor strips default
		 * values on save), so consumers may treat this as non-blocking.
		 */
		missingDiscriminator?: boolean;
	}>;
}

/**
 * Get the current schema base directories
 */
export function getSchemaBaseDirs(): string[] {
	return schemaBaseDirs;
}

/**
 * Set the directories to search for generated schemas.
 * These should be the same `nodeDefinitionDirs` that `get_node_types` uses.
 */
export function setSchemaBaseDirs(dirs: string[]): void {
	schemaBaseDirs = dirs;
	// Clear cache when dirs change
	schemaCache.clear();
}

/**
 * Convert node type to schema file path components
 *
 * Examples:
 * - "n8n-nodes-base.httpRequest" -> { pkg: "n8n-nodes-base", nodeName: "httpRequest" }
 * - "@n8n/n8n-nodes-langchain.agent" -> { pkg: "n8n-nodes-langchain", nodeName: "agent" }
 */
function nodeTypeToPathComponents(nodeType: string): { pkg: string; nodeName: string } {
	// Handle @n8n/ prefix for langchain nodes
	const normalized = nodeType.replace(/^@n8n\//, '');
	const [pkg, ...rest] = normalized.split('.');
	const nodeName = rest.join('.'); // Handle multi-part names (shouldn't happen, but be safe)
	return { pkg, nodeName };
}

/**
 * Whether a node-type-derived path component is a single, safe path segment.
 * A legitimate `pkg`/`nodeName` never contains separators or parent references.
 */
function isSafePathComponent(component: string): boolean {
	if (component.includes('\0')) return false;
	if (component.includes('/') || component.includes('\\')) return false;
	if (component === '.' || component === '..') return false;
	return true;
}

/**
 * Real (symlink-resolved) path of `child` if it lands on `parent` itself or
 * somewhere beneath it, otherwise null. Comparing fully resolved paths means
 * neither a `..` sequence nor a symlinked directory or file can point outside
 * `parent`. Both paths must already exist. Callers should use the returned path
 * so the resolved real file is what gets loaded.
 */
function realPathWithin(parent: string, child: string): string | null {
	const realParent = realpathSync(parent);
	const realChild = realpathSync(child);
	const contained = realChild === realParent || realChild.startsWith(realParent + path.sep);
	return contained ? realChild : null;
}

/**
 * Convert version number to version string for file path
 *
 * Examples:
 * - 1 -> "v1"
 * - 4.2 -> "v42"
 * - 1.7 -> "v17"
 */
function versionToString(version: number): string {
	// Remove decimal point: 4.2 -> "42", 1.7 -> "17"
	const versionStr = String(version).replace('.', '');
	return `v${versionStr}`;
}

/**
 * Build the expected ConfigSchema export name for a node
 *
 * Schema naming conventions:
 * - n8n-nodes-base.set v2 -> SetV2ConfigSchema
 * - n8n-nodes-langchain.agent v1 -> LcAgentV1ConfigSchema (Lc prefix for langchain)
 * - n8n-nodes-base.httpRequest v4.2 -> HttpRequestV42ConfigSchema
 *
 * @param nodeName - Node name from node type (e.g., "set", "agent", "httpRequest")
 * @param versionStr - Version string (e.g., "v2", "v42")
 * @param isLangchain - Whether this is a langchain node
 * @returns Expected schema export name
 */
function buildExpectedSchemaName(
	nodeName: string,
	versionStr: string,
	isLangchain: boolean,
): string {
	// Convert first letter to uppercase for PascalCase
	const pascalName = nodeName.charAt(0).toUpperCase() + nodeName.slice(1);
	// Convert versionStr to PascalCase: "v2" -> "V2", "v42" -> "V42"
	const pascalVersion = versionStr.charAt(0).toUpperCase() + versionStr.slice(1);
	// Add Lc prefix for langchain nodes
	const prefix = isLangchain ? 'Lc' : '';
	return `${prefix}${pascalName}${pascalVersion}ConfigSchema`;
}

/**
 * Build the expected factory function name for a node
 *
 * Factory naming conventions (for nodes with displayOptions):
 * - n8n-nodes-base.set v2 -> getSetV2ConfigSchema
 * - n8n-nodes-langchain.agent v1 -> getLcAgentV1ConfigSchema (Lc prefix for langchain)
 *
 * @param nodeName - Node name from node type
 * @param versionStr - Version string (e.g., "v2", "v42")
 * @param isLangchain - Whether this is a langchain node
 * @returns Expected factory function name
 */
function buildExpectedFactoryName(
	nodeName: string,
	versionStr: string,
	isLangchain: boolean,
): string {
	// Convert first letter to uppercase for PascalCase
	const pascalName = nodeName.charAt(0).toUpperCase() + nodeName.slice(1);
	// Convert versionStr to PascalCase: "v2" -> "V2", "v42" -> "V42"
	const pascalVersion = versionStr.charAt(0).toUpperCase() + versionStr.slice(1);
	// Add Lc prefix for langchain nodes
	const prefix = isLangchain ? 'Lc' : '';
	return `get${prefix}${pascalName}${pascalVersion}ConfigSchema`;
}

/**
 * Try to load a schema module from a given path, but only if the file `require()`
 * would actually open resolves inside `nodesRoot`. Resolving the module first
 * (with its real extension, following any symlinks) and checking containment on
 * the realpath closes both `..` traversal and symlinked directory/leaf escapes.
 * @returns The module if found and contained, null otherwise
 */
function tryLoadSchemaModule(
	schemaPath: string,
	nodesRoot: string,
): Record<string, unknown> | null {
	try {
		const safePath = realPathWithin(nodesRoot, require.resolve(schemaPath));
		if (!safePath) {
			return null;
		}
		// eslint-disable-next-line @typescript-eslint/no-require-imports -- Dynamic module loading requires CommonJS require
		return require(safePath) as Record<string, unknown>;
	} catch {
		return null;
	}
}

/**
 * Try to resolve a schema from a loaded module
 * @returns SchemaOrFactory if a valid schema export is found, null otherwise
 */
function resolveSchemaFromModule(
	schemaModule: Record<string, unknown>,
	nodeName: string,
	versionStr: string,
	isLangchain: boolean,
): SchemaOrFactory | null {
	// Build the expected names to find the right export
	const expectedSchemaName = buildExpectedSchemaName(nodeName, versionStr, isLangchain);
	const expectedFactoryName = buildExpectedFactoryName(nodeName, versionStr, isLangchain);

	// For CommonJS modules with module.exports = function, require() returns the function directly
	if (typeof schemaModule === 'function') {
		return schemaModule;
	}

	// Try default export for ESM interop (for split structure factory functions)
	if (typeof schemaModule.default === 'function') {
		return schemaModule.default as SchemaOrFactory;
	}

	// Try exact match for static schema
	if (schemaModule[expectedSchemaName]) {
		return schemaModule[expectedSchemaName] as ZodSchema;
	}

	// Try exact match for factory function
	if (typeof schemaModule[expectedFactoryName] === 'function') {
		return schemaModule[expectedFactoryName] as SchemaOrFactory;
	}

	// Fallback: find any export ending with ConfigSchema but NOT SubnodeConfigSchema
	const schemaName = Object.keys(schemaModule).find(
		(k) => k.endsWith('ConfigSchema') && !k.includes('Subnode'),
	);

	if (schemaName && schemaModule[schemaName]) {
		return schemaModule[schemaName] as ZodSchema;
	}

	// Fallback: find any factory function (starts with 'get', ends with 'ConfigSchema')
	const factoryName = Object.keys(schemaModule).find(
		(k) =>
			k.startsWith('get') &&
			k.endsWith('ConfigSchema') &&
			!k.includes('Subnode') &&
			typeof schemaModule[k] === 'function',
	);

	if (factoryName && schemaModule[factoryName]) {
		return schemaModule[factoryName] as SchemaOrFactory;
	}

	// No ConfigSchema found
	return null;
}

/**
 * Try to load a schema for a specific node type and version.
 * Searches all configured `schemaBaseDirs` in order.
 * @returns SchemaOrFactory if found, null otherwise
 */
function tryLoadSchemaForNodeType(nodeType: string, version: number): SchemaOrFactory | null {
	const { pkg, nodeName } = nodeTypeToPathComponents(nodeType);
	const versionStr = versionToString(version);
	const isLangchain = pkg === 'n8n-nodes-langchain';

	// Reject node types whose path components could escape the schema directory.
	// Only built-in nodes have generated schemas, so a rejected type would resolve
	// to nothing anyway; returning null falls back to skip-validation.
	if (!isSafePathComponent(pkg) || !isSafePathComponent(nodeName)) {
		return null;
	}

	for (const baseDir of schemaBaseDirs) {
		const nodesRoot = path.resolve(baseDir, 'nodes');
		// Try flat structure first: nodes/{pkg}/{nodeName}/{version}.schema.js
		const flatSchemaPath = path.join(nodesRoot, pkg, nodeName, `${versionStr}.schema`);
		// Try split structure: nodes/{pkg}/{nodeName}/{version}/index.schema.js
		const splitSchemaPath = path.join(nodesRoot, pkg, nodeName, versionStr, 'index.schema');

		// Try flat structure first, then split structure. `tryLoadSchemaModule`
		// refuses to require() a file that resolves outside the schema root.
		const schemaModule =
			tryLoadSchemaModule(flatSchemaPath, nodesRoot) ??
			tryLoadSchemaModule(splitSchemaPath, nodesRoot);

		if (!schemaModule) {
			continue;
		}

		const result = resolveSchemaFromModule(schemaModule, nodeName, versionStr, isLangchain);
		if (result) {
			return result;
		}
	}

	return null;
}

/**
 * Load and cache schema for a node type/version
 *
 * Supports both:
 * - Static schemas: ConfigSchema exports (ZodSchema)
 * - Factory functions: getConfigSchema exports (for nodes with displayOptions)
 * - Flat structure: {version}.schema.js
 * - Split structure: {version}/index.schema.js (for discriminated nodes)
 *
 * For tool variants (e.g., "googleCalendarTool"), falls back to the base node
 * (e.g., "googleCalendar") since tool variants don't have separate schemas.
 *
 * @param nodeType - Full node type string (e.g., "n8n-nodes-base.set", "@n8n/n8n-nodes-langchain.agent")
 * @param version - Node version (e.g., 2, 4.2, 1.7)
 * @returns ZodSchema or factory function if found, null otherwise
 */
export function loadSchema(nodeType: string, version: number): SchemaOrFactory | null {
	const cacheKey = `${nodeType}@${version}`;

	// Check cache first
	if (schemaCache.has(cacheKey)) {
		return schemaCache.get(cacheKey) ?? null;
	}

	// Try loading schema for the exact node type first
	let schema = tryLoadSchemaForNodeType(nodeType, version);

	// If not found and node name ends with 'Tool', try base node as fallback
	// (e.g., n8n-nodes-base.googleCalendarTool -> n8n-nodes-base.googleCalendar)
	// Note: Some nodes legitimately end in Tool (agentTool, mcpClientTool) but those
	// have their own schemas, so this fallback only triggers when no schema is found
	if (!schema && nodeType.endsWith('Tool')) {
		const baseNodeType = nodeType.slice(0, -4);
		schema = tryLoadSchemaForNodeType(baseNodeType, version);
	}

	schemaCache.set(cacheKey, schema);
	return schema;
}

/**
 * The issues of each variant of a failed union. Zod gives the path of a variant
 * issue from the union, so this puts the union's own path in front of it.
 */
function unionVariants(iss: ZodIssue): ZodIssue[][] {
	if (iss.code !== 'invalid_union') return [];
	return iss.errors.map((variant) =>
		variant.map((inner) => ({ ...inner, path: [...iss.path, ...inner.path] })),
	);
}

/** The value that failed. Parse with `reportInput: true`, or this is always undefined. */
function received(iss: ZodIssue): unknown {
	return iss.input;
}

/** The type name of the value that failed, for example `undefined`, `array` or `string`. */
function receivedType(iss: ZodIssue): string {
	// Zod names a rejected number (`NaN`, `Infinity`) or an invalid Date here, where `typeof` gives `number` or `object`.
	if ('received' in iss && typeof iss.received === 'string') return iss.received;
	const value = received(iss);
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'array';
	return typeof value;
}

/**
 * The expected type of an `invalid_type` issue, in words users know. Zod calls a `z.record` a
 * `record`, and a missing value for `z.unknown()` or `z.any()` `nonoptional`.
 */
function expectedType(iss: ZodIssue): string {
	const expected = iss.code === 'invalid_type' ? iss.expected : 'unknown';
	if (expected === 'record') return 'object';
	if (expected === 'nonoptional') return 'a value';
	return expected;
}

/**
 * Score a union variant by how well it matches - lower score = better match.
 * Returns the number of discriminator mismatches.
 */
function scoreUnionVariant(issues: ZodIssue[]): number {
	const discriminatorFields = ['mode', 'resource', 'operation'];
	let discriminatorMismatches = 0;

	for (const iss of issues) {
		if (iss.code === 'invalid_value') {
			const lastPart = iss.path[iss.path.length - 1];
			if (typeof lastPart === 'string' && discriminatorFields.includes(lastPart)) {
				discriminatorMismatches++;
			}
		} else if (iss.code === 'invalid_union') {
			// For nested unions, find the best scoring nested variant
			const nestedScores = unionVariants(iss).map(scoreUnionVariant);
			if (nestedScores.length > 0) discriminatorMismatches += Math.min(...nestedScores);
		}
	}

	return discriminatorMismatches;
}

/**
 * Find the best matching union variant (one with fewest discriminator mismatches).
 */
function findBestMatchingVariant(variants: ZodIssue[][]): ZodIssue[] | null {
	if (variants.length === 0) return null;

	let bestVariant = variants[0];
	let bestScore = scoreUnionVariant(bestVariant);

	for (let i = 1; i < variants.length; i++) {
		const score = scoreUnionVariant(variants[i]);
		if (score < bestScore) {
			bestScore = score;
			bestVariant = variants[i];
		}
	}

	return bestVariant;
}

/**
 * Recursively collect issues from the best matching path through nested unions.
 */
function collectIssuesFromBestPath(variants: ZodIssue[][]): ZodIssue[] {
	const bestVariant = findBestMatchingVariant(variants);
	if (!bestVariant) return [];

	const result: ZodIssue[] = [];

	for (const iss of bestVariant) {
		if (iss.code === 'invalid_union') {
			// Recursively follow the best path for nested unions
			result.push(...collectIssuesFromBestPath(unionVariants(iss)));
		} else {
			result.push(iss);
		}
	}

	return result;
}

/**
 * Discriminators from outermost to innermost. An `operation` is chosen within a
 * `resource`, so a variant for a different resource offers different operations.
 */
const DISCRIMINATOR_ORDER = ['mode', 'resource', 'operation'];

function discriminatorRank(path: string): number {
	return DISCRIMINATOR_ORDER.findIndex((field) => path.endsWith(field));
}

/**
 * Whether a union variant already failed on a discriminator that outranks `rank`.
 *
 * When listing the operations valid for `resource: "lead"`, the `account` variant
 * describes a different resource, so its operations are not valid answers. Zod
 * still reports them, because a failing object surfaces an issue per key.
 */
function failsHigherLevelDiscriminator(issues: ZodIssue[], rank: number): boolean {
	return issues.some((iss) => {
		if (iss.code !== 'invalid_value') return false;
		const otherRank = discriminatorRank(iss.path.join('.'));
		return otherRank !== -1 && otherRank < rank;
	});
}

/**
 * Recursively collect ALL discriminator values from the union variants that are
 * reachable given the discriminators already supplied. Used to list valid options
 * for a discriminator that is missing or invalid.
 */
function collectAllDiscriminatorValues(
	variants: ZodIssue[][],
	discriminatorPath: string,
): unknown[] {
	const values: unknown[] = [];
	const rank = discriminatorRank(discriminatorPath);

	for (const variant of variants) {
		// Nested unions surface the resource literal one level down, so this check
		// applies at every level rather than only at the top.
		if (rank !== -1 && failsHigherLevelDiscriminator(variant, rank)) {
			continue;
		}

		for (const iss of variant) {
			if (iss.code === 'invalid_value' && iss.path.join('.') === discriminatorPath) {
				values.push(...iss.values);
			} else if (iss.code === 'invalid_union') {
				values.push(...collectAllDiscriminatorValues(unionVariants(iss), discriminatorPath));
			}
		}
	}

	return [...new Set(values)];
}

/** Formatted issue with structured metadata alongside the human-readable message. */
interface FormattedIssue {
	message: string;
	missingDiscriminator?: boolean;
}

/**
 * Extract the most useful error information from union validation failures.
 * Returns a clear, actionable error message summarizing what went wrong.
 */
function extractUnionErrorSummary(variants: ZodIssue[][]): FormattedIssue | null {
	// Find the best matching variant and collect its issues (handles nested unions)
	const bestPathIssues = collectIssuesFromBestPath(variants);

	if (bestPathIssues.length === 0) {
		return null;
	}

	// Group issues by path
	const issuesByPath = new Map<string, ZodIssue[]>();
	for (const iss of bestPathIssues) {
		const path = iss.path.join('.');
		if (!issuesByPath.has(path)) {
			issuesByPath.set(path, []);
		}
		issuesByPath.get(path)!.push(iss);
	}

	// Check for discriminator issues first (invalid_value on resource/operation/mode)
	const discriminatorFields = ['mode', 'resource', 'operation'];
	for (const field of discriminatorFields) {
		for (const [path, issues] of issuesByPath) {
			if (path.endsWith(field)) {
				const literalIssues = issues.filter((i) => i.code === 'invalid_value');
				if (literalIssues.length > 0) {
					const receivedValue = received(literalIssues[0]);

					// Collect ALL valid values from ALL variants, not just the best-matching
					// one — otherwise a node with 12 resources reports only the first.
					// The best-path literals are a fallback for schemas whose variants
					// don't surface an issue at this exact path.
					const allValues = collectAllDiscriminatorValues(variants, path);
					const expectedValues =
						allValues.length > 0
							? allValues
							: [
									...new Set(
										literalIssues.flatMap((i) => (i.code === 'invalid_value' ? i.values : [])),
									),
								];

					const expectedStr = expectedValues.map((v) => `"${String(v)}"`).join(', ');
					if (receivedValue === undefined) {
						// The downgrade signal only applies when there EXISTS a variant this
						// config satisfies apart from the omitted discriminator(s). Quantified
						// over all variants, not the best-path one: best-path selection breaks
						// score ties by order, so a variant failing only on discriminators
						// could win while the config satisfies no variant at all.
						const isOmittedDiscriminator = (iss: ZodIssue) =>
							iss.code === 'invalid_value' &&
							received(iss) === undefined &&
							discriminatorFields.some((discriminator) =>
								iss.path.join('.').endsWith(discriminator),
							);
						const onlyOmittedDiscriminators = variants.some((variant) =>
							variant.every(isOmittedDiscriminator),
						);
						return {
							message: `Missing discriminator "${path}". Expected one of: ${expectedStr}. When "${field}" is omitted, n8n falls back to the node default at runtime (the editor strips default values on save), so this can be intentional. If you set it, make sure "${field}" is inside "parameters".`,
							...(onlyOmittedDiscriminators ? { missingDiscriminator: true } : {}),
						};
					}
					let receivedStr: string;
					if (typeof receivedValue === 'object') {
						receivedStr = JSON.stringify(receivedValue);
					} else {
						// eslint-disable-next-line @typescript-eslint/no-base-to-string -- Object case handled above
						receivedStr = String(receivedValue);
					}
					return {
						message: `Invalid value for "${path}": got "${receivedStr}", expected one of: ${expectedStr}.`,
					};
				}
			}
		}
	}

	// Check for type mismatches
	const typeMismatches: Array<{ path: string; expected: string; received: string }> = [];
	for (const [path, issues] of issuesByPath) {
		for (const iss of issues) {
			if (iss.code === 'invalid_type') {
				typeMismatches.push({ path, expected: expectedType(iss), received: receivedType(iss) });
			}
		}
	}

	const messages: string[] = [];
	if (typeMismatches.length > 0) {
		// Find unique type mismatches
		const uniqueMismatches = new Map<
			string,
			{ path: string; expected: string; received: string }
		>();
		for (const m of typeMismatches) {
			uniqueMismatches.set(JSON.stringify(m), m);
		}

		if (uniqueMismatches.size === 1) {
			const { path, expected, received } = [...uniqueMismatches.values()][0];
			messages.push(`Field "${path}" has wrong type: expected ${expected}, got ${received}.`);
		} else {
			const summaries = [...uniqueMismatches.values()].map(
				({ path, expected, received }) => `"${path}" (expected ${expected}, got ${received})`,
			);
			messages.push(`Type mismatches: ${summaries.join(', ')}.`);
		}
	}

	// Include other failures from the selected variant, even when types also fail.
	const specificIssues = bestPathIssues.filter(
		(i) => i.code !== 'invalid_union' && i.code !== 'invalid_type',
	);
	if (specificIssues.length > 0) {
		const summaries = specificIssues.map((iss: ZodIssue) => {
			const path = iss.path.join('.') || 'config';
			if (iss.code === 'invalid_value' && iss.values.length === 1) {
				return `"${path}" must be "${String(iss.values[0])}"`;
			}
			return `"${path}": ${iss.message}`;
		});
		messages.push(`Validation failed: ${[...new Set(summaries)].join('; ')}.`);
	}

	return messages.length > 0 ? { message: messages.join(' ') } : null;
}

/**
 * Issue formatter function type
 */
type IssueFormatter = (issue: ZodIssue, path: string) => string;

/**
 * Format invalid_type issues
 */
function formatInvalidType(issue: ZodIssue, path: string): string {
	const received = receivedType(issue);
	const expected = expectedType(issue);
	if (received === 'undefined') {
		return `Required field "${path}" is missing. Expected ${expected}.`;
	}
	return `Field "${path}" has wrong type. Expected ${expected}, but got ${received}.`;
}

/**
 * Format invalid_union issues. Returns structured metadata so callers can tell
 * a missing-discriminator finding apart from other union failures.
 */
function formatInvalidUnion(issue: ZodIssue, path: string): FormattedIssue {
	const variants = unionVariants(issue);
	if (variants.length > 0) {
		// Check if all union errors are about undefined/missing value
		const allMissing = variants.every((variant) =>
			variant.some((i) => i.code === 'invalid_type' && received(i) === undefined),
		);
		if (allMissing) {
			return { message: `Required field "${path}" is missing.` };
		}

		// Extract the most useful error summary from the union
		const errorSummary = extractUnionErrorSummary(variants);
		if (errorSummary) {
			return errorSummary;
		}
	}
	return { message: `Field "${path}" has invalid value. None of the expected types matched.` };
}

/**
 * Format invalid_value issues (a literal or enum value that does not match)
 */
function formatInvalidValue(issue: ZodIssue, path: string): string {
	if (issue.code !== 'invalid_value') return `Field "${path}": ${issue.message}`;
	if (issue.values.length === 1) {
		return `Field "${path}" must be exactly "${String(issue.values[0])}", but got "${String(received(issue))}".`;
	}
	return `Field "${path}" must be one of: ${issue.values.map((o) => `"${String(o)}"`).join(', ')}.`;
}

/**
 * Format too_small issues
 */
function formatTooSmall(issue: ZodIssue, path: string): string {
	const issueType = (issue as { origin?: string }).origin;
	const minimum = (issue as { minimum?: number }).minimum;
	if (issueType === 'string') {
		return `Field "${path}" is too short. Minimum length is ${minimum}.`;
	}
	if (issueType === 'array') {
		return `Field "${path}" must have at least ${minimum} item(s).`;
	}
	return `Field "${path}" is too small.`;
}

/**
 * Format too_big issues
 */
function formatTooBig(issue: ZodIssue, path: string): string {
	const issueType = (issue as { origin?: string }).origin;
	const maximum = (issue as { maximum?: number }).maximum;
	if (issueType === 'string') {
		return `Field "${path}" is too long. Maximum length is ${maximum}.`;
	}
	if (issueType === 'array') {
		return `Field "${path}" must have at most ${maximum} item(s).`;
	}
	return `Field "${path}" is too large.`;
}

/**
 * Format unrecognized_keys issues
 */
function formatUnrecognizedKeys(issue: ZodIssue, path: string): string {
	if ('keys' in issue && Array.isArray(issue.keys)) {
		return `Unknown field(s) at "${path}": ${issue.keys.map((k) => `"${String(k)}"`).join(', ')}.`;
	}
	return `Unknown fields at "${path}".`;
}

/**
 * Map of Zod issue codes to their formatter functions
 */
const ISSUE_FORMATTERS: Partial<Record<string, IssueFormatter>> = {
	invalid_type: formatInvalidType,
	invalid_value: formatInvalidValue,
	too_small: formatTooSmall,
	too_big: formatTooBig,
	unrecognized_keys: formatUnrecognizedKeys,
};

/**
 * Format a single Zod issue into a clear, actionable error message
 */
function formatZodIssue(issue: ZodIssue): FormattedIssue {
	const path = issue.path.length > 0 ? issue.path.join('.') : 'config';

	// Union issues carry structured metadata (missing-discriminator detection)
	if (issue.code === 'invalid_union') {
		return formatInvalidUnion(issue, path);
	}

	const formatter = ISSUE_FORMATTERS[issue.code];
	if (formatter) {
		return { message: formatter(issue, path) };
	}

	// Fallback to Zod's default message with path context
	return { message: `Field "${path}": ${issue.message}` };
}

/**
 * Convert Zod issues to our error format with clear, actionable messages
 */
function formatZodErrors(issues: ZodIssue[]): SchemaValidationResult['errors'] {
	return issues.map((issue) => {
		const { message, missingDiscriminator } = formatZodIssue(issue);
		return {
			path: issue.path.join('.'),
			message,
			...(missingDiscriminator ? { missingDiscriminator } : {}),
		};
	});
}

/**
 * Check if a value is a Zod schema (has safeParse method)
 */
function isZodSchema(value: SchemaOrFactory): value is ZodSchema {
	return typeof value === 'object' && value !== null && 'safeParse' in value;
}

/**
 * Validate node config against its Zod schema
 *
 * Supports both static schemas and factory functions.
 * For factory functions, calls them with the node's parameters to get
 * a context-aware schema that respects displayOptions conditions.
 *
 * @param nodeType - Full node type string
 * @param version - Node version
 * @param config - Node configuration (parameters, subnodes, etc.)
 * @param options - Optional validation options (e.g., isToolNode for tool subnodes)
 * @returns Validation result with errors if invalid
 */
export function validateNodeConfig(
	nodeType: string,
	version: number,
	config: { parameters?: unknown; subnodes?: unknown },
	options?: { isToolNode?: boolean },
): SchemaValidationResult {
	const schemaOrFactory = loadSchema(nodeType, version);

	if (!schemaOrFactory) {
		// No schema available - skip validation (graceful fallback)
		return { valid: true, errors: [] };
	}

	// Determine if this is a static schema or factory function
	let schema: ZodSchema;
	if (isZodSchema(schemaOrFactory)) {
		// Static schema - use directly
		schema = schemaOrFactory;
	} else {
		// Factory function - call it with parameters and all schema helpers
		const parameters = (config.parameters ?? {}) as Record<string, unknown>;
		const isToolNode = options?.isToolNode ?? false;
		schema = schemaOrFactory({
			...schemaHelpers,
			parameters,
			// Override resolveSchema to inject isToolNode
			resolveSchema: (cfg) => schemaHelpers.resolveSchema({ ...cfg, isToolNode }),
			resolveOneOfSchemas: (cfg) => schemaHelpers.resolveOneOfSchemas({ ...cfg, isToolNode }),
		});
	}

	// The error messages show the received value, which zod reports only on request.
	const result = schema.safeParse(config, { reportInput: true });

	if (result.success) {
		return { valid: true, errors: [] };
	}

	return {
		valid: false,
		errors: formatZodErrors(result.error.issues),
	};
}
