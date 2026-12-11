/**
 * Type Generation Script
 *
 * Generates TypeScript types from n8n node definitions.
 *
 * This script reads node definitions from:
 * - packages/nodes-base/dist/types/nodes.json
 * - packages/@n8n/nodes-langchain/dist/types/nodes.json
 *
 * And generates one compact definition file per node version (and per
 * resource/operation or mode). A builder agent reads these files as plain
 * text. They are never compiled, so the text is TypeScript-like, not valid
 * TypeScript: it carries the parameters in as few tokens as possible.
 *
 * Usage:
 *   pnpm generate-types
 *
 * Output:
 *   dist/node-definitions/ (within each node package)
 *
 * @generated - This file generates code, but is itself manually maintained.
 */

import { createHash } from 'crypto';
import * as fs from 'fs';
import { deepCopy } from 'n8n-workflow';
import * as path from 'path';

import {
	TAB,
	cleanText,
	commentLines,
	formatConditions,
	formatDefault,
	includesText,
	quote,
	repeatsName,
	unique,
} from './definition-text';
// oxlint-disable import/no-cycle -- TODO: Refactor shared types/utils to break cycle
// eslint-disable-next-line import-x/no-cycle -- TODO: Refactor shared types/utils to break cycle
import {
	generateSingleVersionSchemaFile,
	isPropertyOptional,
	planSplitVersionSchemaFiles,
} from './generate-zod-schemas';
// oxlint-enable import/no-cycle
import { NODE_TYPES } from '../constants/node-types';
import { NODE_DEPRECATION_NOTICE } from '../node-deprecation';
import { shortenNodeType } from '../node-versions';
import { checkConditions } from '../validation/display-options';

// =============================================================================
// Configuration
// =============================================================================

/** Indentation of the subnode union types file (2 spaces per level) */
const INDENT = '  ';

export const NODES_BASE_TYPES = path.resolve(
	__dirname,
	'../../../../nodes-base/dist/types/nodes.json',
);
const NODES_LANGCHAIN_TYPES = path.resolve(
	__dirname,
	'../../../nodes-langchain/dist/types/nodes.json',
);
/** Dev script output path (local to the package) */
const DEV_OUTPUT_PATH = path.resolve(__dirname, '../../dist/node-definitions');

// Path to nodes-base dist for finding output schemas
const NODES_BASE_DIST = path.resolve(__dirname, '../../../../nodes-base/dist/nodes');

// Discriminator fields that create operation-specific parameter sets
// Only fields that truly benefit from splitting the type are included here
// Other fields like authentication, trigger, agent, promptType are treated as regular properties
const DISCRIMINATOR_FIELDS = ['resource', 'operation', 'mode'];

/** Custom API Call operations don't have fixed schemas - skip them */
const CUSTOM_API_CALL_KEY = '__CUSTOM_API_CALL__';

/**
 * Property types that render UI affordances but carry no data in the saved
 * workflow JSON. They are skipped entirely from generated types/schemas.
 *
 * Note: `button` and `icon` are not in this list — they can carry data.
 * See the type mappers for their dedicated schemas.
 */
const DISPLAY_ONLY_PROPERTY_TYPES = new Set(['notice', 'curlImport', 'credentials', 'callout']);

/**
 * Runtime shape for `type: 'icon'` properties (see N8nIconPicker).
 * Values are stored as `{ type: 'icon' | 'emoji'; value: string }`.
 */
const ICON_TS_TYPE = "{ type: 'icon'|'emoji'; value: string }";

/**
 * Runtime shape for `type: 'workflowSelector'` and `type: 'agentSelector'` properties.
 * Both hardcode two modes (`list` and `id`); see useResourceLocatorModes.ts.
 * Stored as an INodeParameterResourceLocator.
 */
const WORKFLOW_SELECTOR_TS_TYPE =
	"{ __rl: true; mode: 'list'|'id'; value: string | number; cachedResultName?: string; cachedResultUrl?: string }";

// -----------------------------------------------------------------------------
// Helper types of a definition file
//
// The SDK expands short parameter values for some nodes. The versions below must
// match `workflow-builder/node-builders/parameter-shorthands.ts`.
// -----------------------------------------------------------------------------

/** Nodes whose filter value may be the bare array of conditions. */
const SHORT_FILTER_NODES: string[] = [NODE_TYPES.IF, 'n8n-nodes-base.filter'];
/** Switch stores a filter value in each rule from this version on. */
const SWITCH_MIN_FILTER_VERSION = 3;
const SET_NODE_TYPE = 'n8n-nodes-base.set';
/** Edit Fields (Set) takes the bare array of assignments from this version on. */
const SET_MIN_ASSIGNMENT_VERSION = 3.3;

const ASSIGNMENT_TYPES = "'string'|'number'|'boolean'|'array'|'object'|'binary'";

const SHORT_FILTER_HELPER = [
	"// Write the conditions array. The SDK adds combinator 'and' and options { caseSensitive: true, typeValidation: 'strict' }. Use the object form only to change them. Leave out rightValue for a one-value operation such as exists or empty.",
	'type FilterCondition = { leftValue: unknown; operator: { type: string; operation: string }; rightValue?: unknown }',
	"type FilterValue = FilterCondition[] | { conditions: FilterCondition[]; combinator?: 'and'|'or'; options?: { caseSensitive: boolean; typeValidation: 'strict'|'loose' } }",
];

const FULL_FILTER_HELPER = [
	'type FilterCondition = { leftValue: unknown; operator: { type: string; operation: string }; rightValue: unknown }',
	"type FilterValue = { conditions: FilterCondition[]; combinator: 'and'|'or'; options: { caseSensitive?: boolean; leftValue?: string; typeValidation?: 'strict'|'loose' } }",
];

const SHORT_ASSIGNMENT_HELPER = [
	"// Write the array of fields. The SDK adds id, and adds type from a literal value ('string' for a string or an expression). Set type when an expression gives a number, boolean, array or object (an array needs 'array', not 'object'). For 'binary', value is a binary property name or an expression that gives binary data.",
	`type AssignmentCollectionValue = Array<{ name: string; value: unknown; type?: ${ASSIGNMENT_TYPES} }>`,
];

const FULL_ASSIGNMENT_HELPER = [
	"// type: 'array' and 'object' take an expression that gives an array or a plain object. 'binary' takes a binary property name or an expression that gives binary data.",
	`type AssignmentCollectionValue = { assignments: Array<{ id: string; name: string; value: unknown; type: ${ASSIGNMENT_TYPES} }> }`,
];

const RESOURCE_MAPPER_HELPER = [
	'type ResourceMapperValue = { mappingMode: string; value?: null | Record<string, unknown>; matchingColumns?: string[]; schema?: Array<{ id?: string; displayName?: string; required?: boolean; defaultMatch?: boolean; display?: boolean; type?: string; canBeUsedToMatch?: boolean }>; cachedResultName?: string }',
];

const RESOURCE_LOCATOR_HELPER =
	'type ResourceLocator<Mode> = { __rl: true; mode: Mode; value: string; cachedResultName?: string }';

/** The inline resource locator type that `generateResourceLocatorType` emits. */
const INLINE_RESOURCE_LOCATOR =
	/\{ __rl: true; mode: ([^;{}]+); value: string; cachedResultName\?: string \}/g;

/** A file with fewer resource locators than this is shorter with the inline type. */
const RESOURCE_LOCATOR_ALIAS_MIN_USES = 2;

/** True when a parameter of the definition body has the given helper type. */
function usesHelperType(body: string, typeName: string): boolean {
	return new RegExp(`(?:: |<|\\| )${typeName}\\b`).test(body);
}

/**
 * Add the helper types that a definition body refers to.
 * Returns the lines to put above the body, and the body itself.
 */
function addHelperTypes(
	body: string,
	nodeName: string,
	version: number,
): { helpers: string[]; body: string } {
	const helpers: string[] = [];

	if (usesHelperType(body, 'FilterValue')) {
		const isShort =
			SHORT_FILTER_NODES.includes(nodeName) ||
			(nodeName === NODE_TYPES.SWITCH && version >= SWITCH_MIN_FILTER_VERSION);
		helpers.push(...(isShort ? SHORT_FILTER_HELPER : FULL_FILTER_HELPER));
	}
	if (usesHelperType(body, 'AssignmentCollectionValue')) {
		const isShort = nodeName === SET_NODE_TYPE && version >= SET_MIN_ASSIGNMENT_VERSION;
		helpers.push(...(isShort ? SHORT_ASSIGNMENT_HELPER : FULL_ASSIGNMENT_HELPER));
	}
	if (usesHelperType(body, 'ResourceMapperValue')) {
		helpers.push(...RESOURCE_MAPPER_HELPER);
	}

	const locatorUses = body.match(INLINE_RESOURCE_LOCATOR)?.length ?? 0;
	if (locatorUses >= RESOURCE_LOCATOR_ALIAS_MIN_USES) {
		helpers.push(RESOURCE_LOCATOR_HELPER);
		return { helpers, body: body.replace(INLINE_RESOURCE_LOCATOR, 'ResourceLocator<$1>') };
	}

	return { helpers, body };
}

export function isCustomApiCall(operation: string): boolean {
	return operation === CUSTOM_API_CALL_KEY;
}

// TypeScript reserved words that need quoting
const RESERVED_WORDS = new Set([
	'break',
	'case',
	'catch',
	'class',
	'const',
	'continue',
	'debugger',
	'default',
	'delete',
	'do',
	'else',
	'enum',
	'export',
	'extends',
	'false',
	'finally',
	'for',
	'function',
	'if',
	'import',
	'in',
	'instanceof',
	'new',
	'null',
	'return',
	'super',
	'switch',
	'this',
	'throw',
	'true',
	'try',
	'typeof',
	'var',
	'void',
	'while',
	'with',
	'yield',
]);

/**
 * Known values for genericAuthType in HTTP Request node
 * Extracted from HttpRequestV3.node.ts execute() method
 */
const GENERIC_AUTH_TYPE_VALUES = [
	'httpBasicAuth',
	'httpBearerAuth',
	'httpDigestAuth',
	'httpHeaderAuth',
	'httpQueryAuth',
	'httpCustomAuth',
	'httpTemplatedCustomAuth',
	'oAuth1Api',
	'oAuth2Api',
] as const;

/**
 * For each AI connection type: the `subnodes` slot of the parent node that
 * takes it, and the SDK factory that creates a sub-node of that type.
 */
const AI_TYPE_TO_SUBNODE_FIELD: Record<
	string,
	{
		fieldName: string;
		factory: string;
		isArray: boolean;
		canBeMultiple: boolean; // Whether it can be single or array (like model)
	}
> = {
	ai_languageModel: {
		fieldName: 'model',
		factory: 'languageModel',
		isArray: false,
		canBeMultiple: true,
	},
	ai_memory: {
		fieldName: 'memory',
		factory: 'memory',
		isArray: false,
		canBeMultiple: false,
	},
	ai_tool: {
		fieldName: 'tools',
		factory: 'tool',
		isArray: true,
		canBeMultiple: false,
	},
	ai_outputParser: {
		fieldName: 'outputParser',
		factory: 'outputParser',
		isArray: false,
		canBeMultiple: false,
	},
	ai_embedding: {
		fieldName: 'embedding',
		factory: 'embedding',
		isArray: false,
		canBeMultiple: true,
	},
	ai_vectorStore: {
		fieldName: 'vectorStore',
		factory: 'vectorStore',
		isArray: false,
		canBeMultiple: false,
	},
	ai_retriever: {
		fieldName: 'retriever',
		factory: 'retriever',
		isArray: false,
		canBeMultiple: false,
	},
	ai_document: {
		fieldName: 'documentLoader',
		factory: 'documentLoader',
		isArray: false,
		canBeMultiple: true,
	},
	ai_textSplitter: {
		fieldName: 'textSplitter',
		factory: 'textSplitter',
		isArray: false,
		canBeMultiple: false,
	},
	ai_reranker: {
		fieldName: 'reranker',
		factory: 'reranker',
		isArray: false,
		canBeMultiple: false,
	},
};

/** Nodes that the SDK creates with a factory of their own, without a node type argument. */
const FIXED_TYPE_FACTORIES: Record<string, string> = {
	[NODE_TYPES.IF]: 'ifElse',
	[NODE_TYPES.SWITCH]: 'switchCase',
	[NODE_TYPES.MERGE]: 'merge',
	[NODE_TYPES.SPLIT_IN_BATCHES]: 'splitInBatches',
};

// =============================================================================
// Type Definitions
// =============================================================================

/**
 * One variation of `extraTypeDefContent`, optionally gated by `displayOptions`.
 * Variations with `displayOptions` are emitted only in narrowed discriminator
 * types (e.g. per-mode or per-resource/operation files) whose combo matches.
 * Variations without `displayOptions` are emitted unconditionally.
 */
export interface BuilderHintVariation {
	content: string;
	displayOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
}

export interface ParameterBuilderHint {
	propertyHint: string;
	placeholderSupported?: boolean;
	/**
	 * Multi-line content, such as code examples, that goes below the hint.
	 * A property has no discriminator scope, so only the variations without
	 * `displayOptions` are used.
	 */
	extraTypeDefContent?: BuilderHintVariation[];
}

export interface NodePropertyOption {
	name: string;
	value?: string | number | boolean;
	description?: string;
	displayName?: string;
	builderHint?: ParameterBuilderHint;
	values?: NodeProperty[];
	type?: string;
	default?: unknown;
	required?: boolean;
	options?: NodePropertyOption[];
	displayOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
	disabledOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
	typeOptions?: Record<string, unknown>;
	noDataExpression?: boolean;
	modes?: Array<{
		name: string;
		displayName?: string;
		type?: string;
		typeOptions?: Record<string, unknown>;
	}>;
}

export interface NodeProperty {
	name: string;
	displayName: string;
	type: string;
	description?: string;
	hint?: string;
	builderHint?: ParameterBuilderHint;
	default?: unknown;
	required?: boolean;
	options?: NodePropertyOption[];
	displayOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
	disabledOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
	typeOptions?: Record<string, unknown>;
	noDataExpression?: boolean;
	modes?: Array<{
		name: string;
		displayName?: string;
		type?: string;
		typeOptions?: Record<string, unknown>;
	}>;
}

export interface NodeTypeDescription {
	name: string;
	displayName: string;
	description?: string;
	group: string[];
	version: number | number[];
	defaultVersion?: number;
	properties: NodeProperty[];
	credentials?: Array<{ name: string; required?: boolean }>;
	/**
	 * Connections may be a runtime expression string (`={{ ... }}`) for nodes
	 * whose shape depends on parameters (e.g. AI Agent, Merge). Generation
	 * handles those lexically: `ai_*` connection types are extracted from the
	 * expression source, and dynamic `main` connections don't influence
	 * heuristics like trigger detection.
	 */
	inputs: string | string[] | Array<{ type: string; displayName?: string }>;
	outputs: string | string[] | Array<{ type: string; displayName?: string }>;
	subtitle?: string;
	usableAsTool?: boolean;
	hidden?: boolean;
	documentationUrl?: string;
	/** Path to schema directory relative to nodes-base/dist/nodes/ (e.g., "Google/Drive") */
	schemaPath?: string;
}

/**
 * Collection options are nested properties. An options-type choice
 * (`{ name, value }`) or a fixedCollection group (`{ name, values }`) is not.
 */
function isNodeProperty(option: NodePropertyOption | NodeProperty): option is NodeProperty {
	return typeof option.type === 'string' && typeof option.displayName === 'string';
}

export interface DiscriminatorCombination {
	resource?: string;
	operation?: string;
	mode?: string;
	authentication?: string;
	trigger?: string;
	[key: string]: string | undefined;
}

export interface VersionGroup {
	versions: number[];
	highestVersion: number;
	properties: NodeProperty[];
}

/**
 * Represents an output schema discovered from the __schema__ directory
 */
export interface OutputSchema {
	resource: string;
	operation: string;
	/**
	 * `<param>-<value>` for a `<operation>.<param>-<value>.json` file: the shape
	 * returned when the node parameter has that value. Absent for the plain file.
	 */
	variant?: string;
	schema: JsonSchema;
}

/**
 * JSON Schema type definitions for parsing output schemas
 */
export interface JsonSchema {
	type?: string | string[];
	properties?: Record<string, JsonSchema>;
	items?: JsonSchema;
	additionalProperties?: boolean | JsonSchema;
	required?: string[];
	oneOf?: JsonSchema[];
	anyOf?: JsonSchema[];
	allOf?: JsonSchema[];
	enum?: unknown[];
	const?: unknown;
	$ref?: string;
}

// =============================================================================
// Node-level hint helpers
// =============================================================================

/**
 * Determines whether a variation should be emitted in the current scope.
 *
 * The two scopes are mutually exclusive so unconditional variations are
 * NOT duplicated across narrowed types:
 *
 * - File-level header (no `combo`): emit ONLY unconditional variations
 *   (those with no `displayOptions`). They appear once at the top of the
 *   generated `.d.ts` and cover every narrowed type.
 *
 * - Narrowed config block (per `combo`): emit ONLY gated variations
 *   whose `displayOptions` match the combo. Unconditional variations are
 *   skipped here — they were already emitted at the file header.
 */
function variationApplies(
	variation: BuilderHintVariation,
	combo: DiscriminatorCombination | undefined,
): boolean {
	const opts = variation.displayOptions;

	// File-level scope: only unconditional variations.
	if (!combo) return !opts;

	// Narrowed scope: only gated variations whose displayOptions match.
	if (!opts) return false;

	if (opts.show) {
		for (const [key, conditions] of Object.entries(opts.show)) {
			const value = combo[key];
			if (value === undefined) return false;
			if (!checkConditions(conditions, [value])) return false;
		}
	}
	if (opts.hide) {
		for (const [key, conditions] of Object.entries(opts.hide)) {
			const value = combo[key];
			if (value === undefined) continue;
			if (checkConditions(conditions, [value])) return false;
		}
	}
	return true;
}

/**
 * `builderHint` is an extended n8n property not part of the upstream
 * `NodeTypeDescription`. Centralized cast keeps the rest of the file clean.
 */
function getNodeBuilderHint(node: NodeTypeDescription): NodeBuilderHint | undefined {
	return (node as NodeTypeDescription & { builderHint?: NodeBuilderHint }).builderHint;
}

/**
 * The comment lines of the node-level `extraTypeDefContent` for one scope:
 * the unconditional variations when there is no `combo`, or the variations
 * that match the `combo`.
 *
 * The content is not cleaned. Its tags, such as `<patterns>`, are cues that
 * the author wrote for the reader.
 */
function extraTypeDefLines(node: NodeTypeDescription, combo?: DiscriminatorCombination): string[] {
	const variations = getNodeBuilderHint(node)?.extraTypeDefContent ?? [];
	return variations
		.filter((variation) => variationApplies(variation, combo))
		.flatMap((variation) => commentLines([variation.content], ''));
}

// =============================================================================
// Schema Discovery & JSON Schema to TypeScript Conversion
// =============================================================================

/**
 * Cache for discovered schemas per node (keyed by nodeName:version)
 */
const schemaCache = new Map<string, OutputSchema[]>();

/**
 * Recursively search for a __schema__ directory matching one of the target names
 *
 * @param dir Directory to search in
 * @param targetNames List of possible folder names to match (e.g., ['Gmail', 'gmail', 'GMAIL'])
 * @returns Path to the __schema__ directory, or undefined if not found
 */
function findNestedSchemaDir(dir: string, targetNames: string[]): string | undefined {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return undefined;
	}

	// Case-insensitive: node names don't round-trip folder casing reliably
	// (chainLlm -> ChainLLM), and exact matching only appeared to work on
	// macOS because APFS ignores case.
	const targetsLower = targetNames.map((n) => n.toLowerCase());

	for (const entry of entries) {
		if (!entry.isDirectory()) continue;

		const entryPath = path.join(dir, entry.name);

		// Check if this directory matches our target and has __schema__
		if (targetsLower.includes(entry.name.toLowerCase())) {
			const schemaPath = path.join(entryPath, '__schema__');
			if (fs.existsSync(schemaPath)) {
				return schemaPath;
			}
		}

		// Recurse into subdirectories (but skip __schema__ dirs and node_modules)
		if (entry.name !== '__schema__' && entry.name !== 'node_modules') {
			const found = findNestedSchemaDir(entryPath, targetNames);
			if (found) return found;
		}
	}

	return undefined;
}

/**
 * Folder name (lowercased) to `__schema__` path for one schema root. It holds the
 * same answers as the direct search in `findSchemaDirectory`, but it reads each
 * directory once.
 */
interface SchemaRootIndex {
	/** Direct children of the root. The flat search checks these first. */
	flat: Map<string, string>;
	/** First match in the pre-order walk that `findNestedSchemaDir` does. */
	nested: Map<string, string>;
}

function buildSchemaRootIndex(root: string): SchemaRootIndex {
	const index: SchemaRootIndex = { flat: new Map(), nested: new Map() };

	const walk = (dir: string, depth: number) => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}

		for (const entry of entries) {
			if (!entry.isDirectory()) continue;

			const entryPath = path.join(dir, entry.name);
			const key = entry.name.toLowerCase();
			const schemaPath = path.join(entryPath, '__schema__');
			if (fs.existsSync(schemaPath)) {
				if (depth === 0 && !index.flat.has(key)) index.flat.set(key, schemaPath);
				if (!index.nested.has(key)) index.nested.set(key, schemaPath);
			}

			if (entry.name !== '__schema__' && entry.name !== 'node_modules') {
				walk(entryPath, depth + 1);
			}
		}
	};

	walk(root, 0);
	return index;
}

/**
 * Schema root indexes for the active generation run. A run looks up hundreds of
 * node versions, and each miss used to walk the whole `dist/nodes` tree again.
 * The indexes live only for one run, because other callers (and tests) can add
 * schema directories between calls.
 */
let activeSchemaIndexes: Map<string, SchemaRootIndex> | undefined;

/** Run `fn` with schema directory lookups served from a one-time index of each root. */
export async function withSchemaDirIndex<T>(fn: () => Promise<T>): Promise<T> {
	if (activeSchemaIndexes) return await fn();

	activeSchemaIndexes = new Map();
	try {
		return await fn();
	} finally {
		activeSchemaIndexes = undefined;
	}
}

function indexedSchemaDirectory(
	indexes: Map<string, SchemaRootIndex>,
	roots: string[],
	baseName: string,
): string | undefined {
	const rootIndexes = roots.map((root) => {
		let index = indexes.get(root);
		if (!index) {
			index = buildSchemaRootIndex(root);
			indexes.set(root, index);
		}
		return index;
	});

	const key = baseName.toLowerCase();
	for (const index of rootIndexes) {
		const found = index.flat.get(key);
		if (found) return found;
	}
	for (const index of rootIndexes) {
		const found = index.nested.get(key);
		if (found) return found;
	}
	return undefined;
}

/**
 * Schema roots to search, in priority order: the package currently being
 * generated (generate-node-defs-cli runs with CWD = that package, so e.g.
 * nodes-langchain's own `__schema__` dirs resolve), then nodes-base as the
 * shared fallback.
 */
export function schemaSearchRoots(): string[] {
	const cwdRoot = path.resolve(process.cwd(), 'dist', 'nodes');
	if (cwdRoot !== NODES_BASE_DIST && fs.existsSync(cwdRoot)) {
		return [cwdRoot, NODES_BASE_DIST];
	}
	return [NODES_BASE_DIST];
}

/**
 * Find the schema directory for a node, searching both flat and nested paths
 *
 * @param baseName The base node name (e.g., 'gmail')
 * @returns Path to the __schema__ directory, or undefined if not found
 */
export function findSchemaDirectory(baseName: string, schemaPath?: string): string | undefined {
	const roots = schemaSearchRoots();

	// If explicit schemaPath is provided, use it directly
	if (schemaPath) {
		for (const root of roots) {
			const explicitPath = path.join(root, schemaPath, '__schema__');
			if (fs.existsSync(explicitPath)) {
				return explicitPath;
			}
		}
	}

	if (activeSchemaIndexes) {
		return indexedSchemaDirectory(activeSchemaIndexes, roots, baseName);
	}

	const possibleNames = [
		baseName.charAt(0).toUpperCase() + baseName.slice(1), // Gmail
		baseName, // gmail
		baseName.toUpperCase(), // GMAIL
	];

	// Try flat paths first (most common case). Match folder names
	// case-insensitively — fs.existsSync with a guessed casing only works on
	// case-insensitive filesystems (macOS), not on Linux CI.
	const namesLower = possibleNames.map((n) => n.toLowerCase());
	for (const root of roots) {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(root, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!entry.isDirectory() || !namesLower.includes(entry.name.toLowerCase())) continue;
			const flatPath = path.join(root, entry.name, '__schema__');
			if (fs.existsSync(flatPath)) {
				return flatPath;
			}
		}
	}

	// Search recursively for nested paths (e.g., Google/Gmail/__schema__)
	for (const root of roots) {
		const found = findNestedSchemaDir(root, possibleNames);
		if (found) return found;
	}
	return undefined;
}

/**
 * Discover output schemas for a node from the __schema__ directory
 * Schema path pattern: dist/nodes/{NodeFolder}/__schema__/v{version}.0.0/{resource}/{operation}.json
 * Also supports nested paths like: dist/nodes/{Parent}/{NodeFolder}/__schema__/...
 *
 * @param nodeName Full node name (e.g., 'n8n-nodes-base.freshservice')
 * @param version The node version number
 * @param schemaPath Optional explicit path to schema directory relative to nodes-base/dist/nodes/
 * @returns Array of discovered output schemas
 */
export function discoverSchemasForNode(
	nodeName: string,
	version: number,
	schemaPath?: string,
): OutputSchema[] {
	const cacheKey = `${nodeName}:${version}`;
	if (schemaCache.has(cacheKey)) {
		return schemaCache.get(cacheKey)!;
	}

	const schemas: OutputSchema[] = [];

	// Extract node folder name from the node name
	// n8n-nodes-base.freshservice -> freshservice
	const baseName = nodeName.split('.').pop() ?? '';

	// Find schema directory (handles both flat and nested paths, or explicit schemaPath)
	const schemaDir = findSchemaDirectory(baseName, schemaPath);
	if (!schemaDir) {
		schemaCache.set(cacheKey, schemas);
		return schemas;
	}

	// Per-file fallback across version directories: the best-matching dir wins
	// for every (resource, operation) it covers, and older dirs only fill the
	// gaps. Without this, a sparse exact-version dir (e.g. Slack v2.7.0 holding
	// only message/search.json) hides every schema a lower minor already has.
	const seen = new Set<string>();
	for (const versionDir of orderedVersionDirectories(schemaDir, version)) {
		collectSchemasFromVersionDir(versionDir, schemas, seen);
	}

	schemaCache.set(cacheKey, schemas);
	return schemas;
}

function collectSchemasFromVersionDir(
	versionDir: string,
	schemas: OutputSchema[],
	seen: Set<string>,
): void {
	try {
		const entries = fs.readdirSync(versionDir, { withFileTypes: true });

		for (const entry of entries) {
			// JSON files directly in the version directory (nodes without resource/operation)
			if (entry.isFile() && entry.name.endsWith('.json')) {
				const operationName = entry.name.replace('.json', '');
				// `output.<variant>.json` files are context-conditional layout
				// variants (e.g. with-parser), not operations — skip them here.
				if (operationName.includes('.')) continue;
				if (seen.has(`/${operationName}`)) continue;
				const filePath = path.join(versionDir, entry.name);

				try {
					const schemaContent = fs.readFileSync(filePath, 'utf-8');
					const schema = JSON.parse(schemaContent) as JsonSchema;
					schemas.push({
						resource: '',
						operation: operationName,
						schema,
					});
					seen.add(`/${operationName}`);
				} catch {
					// Skip invalid JSON files
				}
				continue;
			}

			// Resource subdirectories containing operation JSON files
			if (!entry.isDirectory()) continue;

			const resourceDir = path.join(versionDir, entry.name);
			const operations = fs.readdirSync(resourceDir, { withFileTypes: true });

			for (const opEntry of operations) {
				if (!opEntry.isFile() || !opEntry.name.endsWith('.json')) continue;

				const fileKey = opEntry.name.replace('.json', '');
				if (seen.has(`${entry.name}/${fileKey}`)) continue;
				const schemaPath = path.join(resourceDir, opEntry.name);
				// `<operation>.<variant>.json` is a parameter-dependent shape of the operation.
				const [operationName, variant] = splitOperationVariant(fileKey);

				try {
					const schemaContent = fs.readFileSync(schemaPath, 'utf-8');
					const schema = JSON.parse(schemaContent) as JsonSchema;
					schemas.push({
						resource: entry.name,
						operation: operationName,
						...(variant ? { variant } : {}),
						schema,
					});
					seen.add(`${entry.name}/${fileKey}`);
				} catch {
					// Skip invalid JSON files
				}
			}
		}
	} catch {
		// Skip if directory can't be read
	}
}

/** Pad "1" / "2.3" to the on-disk "1.0.0" / "2.3.0" directory format. */
export function padVersion(version: number): string {
	return String(version).split('.').concat(['0', '0']).slice(0, 3).join('.');
}

/**
 * Hash every `__schema__/**\/*.json` file under the given roots (default: the
 * same roots schema discovery searches). Schema content isn't part of
 * `nodes.json`, so the build-time hash-skip in generate-node-defs-cli needs
 * this to notice schema-only changes (e.g. a newly harvested output schema)
 * and regenerate.
 */
export function computeSchemaCorpusHash(baseDirs: string[] = schemaSearchRoots()): string {
	const hash = createHash('sha256');
	for (const baseDir of baseDirs) {
		const files: string[] = [];
		collectSchemaDirs(baseDir, files);
		files.sort();

		for (const file of files) {
			hash.update(path.relative(baseDir, file));
			hash.update(fs.readFileSync(file));
		}
	}
	return hash.digest('hex');
}

function collectSchemaDirs(dir: string, results: string[]): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}

	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const entryPath = path.join(dir, entry.name);
		if (entry.name === '__schema__') {
			collectJsonFiles(entryPath, results);
		} else {
			collectSchemaDirs(entryPath, results);
		}
	}
}

function collectJsonFiles(dir: string, results: string[]): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}

	for (const entry of entries) {
		const entryPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			collectJsonFiles(entryPath, results);
		} else if (entry.name.endsWith('.json')) {
			results.push(entryPath);
		}
	}
}

/** Parse a `vX.Y.Z` directory name into a comparable [X, Y, Z] tuple. */
function parseVersionDir(name: string): number[] {
	return name.slice(1).split('.').map(Number);
}

function compareVersionTuplesDesc(a: number[], b: number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (b[i] ?? 0) - (a[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

/**
 * Order version directories by how well they match the target version:
 * exact/nearest same-major below first, then nearest same-major above (a v2.x
 * node must not lose its schemas just because only a higher v2 minor was
 * recorded), then lower majors newest-first. Schemas resolve per file across
 * this list — the first directory covering a (resource, operation) wins.
 *
 * NOTE: unlike n8n-core's runtime resolver this never falls forward to a
 * NEWER major — generated types should not describe a next-generation API
 * shape; converging the two is tracked in the harmonization spec.
 */
function orderedVersionDirectories(schemaDir: string, version: number): string[] {
	const target = padVersion(version).split('.').map(Number);
	try {
		const entries = fs.readdirSync(schemaDir, { withFileTypes: true });
		const versionDirs = entries
			.filter((e) => e.isDirectory() && /^v\d+(\.\d+)*$/.test(e.name))
			.map((e) => ({ name: e.name, tuple: parseVersionDir(e.name) }));

		const sameMajor = versionDirs.filter((v) => v.tuple[0] === target[0]);
		const ordered = [
			...sameMajor
				.filter((v) => compareVersionTuplesDesc(v.tuple, target) >= 0)
				.sort((a, b) => compareVersionTuplesDesc(a.tuple, b.tuple)),
			...sameMajor
				.filter((v) => compareVersionTuplesDesc(v.tuple, target) < 0)
				.sort((a, b) => compareVersionTuplesDesc(b.tuple, a.tuple)),
			...versionDirs
				.filter((v) => v.tuple[0] < target[0])
				.sort((a, b) => compareVersionTuplesDesc(a.tuple, b.tuple)),
		];
		return ordered.map((v) => path.join(schemaDir, v.name));
	} catch {
		return [];
	}
}

/**
 * The type of an index signature that sits next to declared properties. It must
 * accept the declared property types too, and `undefined` for optional ones.
 */
function indexSignatureType(
	additionalType: string,
	declaredTypes: string[],
	hasOptional: boolean,
): string {
	const members = [additionalType, ...declaredTypes, ...(hasOptional ? ['undefined'] : [])];
	return [...new Set(members)].join(' | ');
}

/**
 * One member of an object type: its comment lines (`// ...`, without
 * indentation) and its declaration, which can span several lines.
 */
interface TypeMember {
	comment: string[];
	declaration: string;
}

/**
 * The lines of a member. A one-line comment goes at the end of the first
 * line of the declaration, which saves a line. A longer comment goes above.
 */
function memberLines(member: TypeMember, indent: string): string[] {
	if (member.comment.length === 1) {
		const [first, ...rest] = member.declaration.split('\n');
		return [`${indent}${first} ${member.comment[0]}`, ...rest];
	}
	return [...member.comment.map((line) => `${indent}${line}`), `${indent}${member.declaration}`];
}

/** An object type without comments goes on one line when it is not longer than this. */
const INLINE_OBJECT_MAX_LENGTH = 80;

/**
 * Render an object type. Its members are at `depth + 1` and its closing brace
 * is at `depth`. Members have no trailing semicolon: the text is not compiled.
 */
function renderObjectType(members: TypeMember[], depth: number): string {
	if (members.length === 0) return '{}';

	const isPlain = members.every(
		(member) => member.comment.length === 0 && !member.declaration.includes('\n'),
	);
	if (isPlain) {
		const inline = `{ ${members.map((member) => member.declaration).join('; ')} }`;
		if (inline.length <= INLINE_OBJECT_MAX_LENGTH) return inline;
	}

	const lines = members.flatMap((member) => memberLines(member, TAB.repeat(depth + 1)));
	return `{\n${lines.join('\n')}\n${TAB.repeat(depth)}}`;
}

/**
 * Declare the members that share one simple type together: `id?, name?: string`.
 * An output schema has many fields of few types, so this form is much shorter.
 * The group takes the position of its first member.
 */
function groupMembersByType(
	members: Array<{ name: string; type: string }>,
): Array<{ name: string; type: string }> {
	const groups = new Map<string, { name: string; type: string }>();
	const result: Array<{ name: string; type: string }> = [];
	for (const member of members) {
		const isSimple = !/[{\n]/.test(member.type);
		const group = isSimple ? groups.get(member.type) : undefined;
		if (group) {
			group.name += `, ${member.name}`;
			continue;
		}
		const entry = { ...member };
		if (isSimple) groups.set(member.type, entry);
		result.push(entry);
	}
	return result;
}

/**
 * A union of literal values, such as `'GET'|'POST'`, without duplicates.
 * It has no spaces: `'a'|'b'` is one token shorter for each member than `'a' | 'b'`.
 */
function literalUnion(literals: string[]): string {
	return unique(literals).join('|');
}

/** `string[]` for a plain type name, `Array<...>` for every other type. */
function arrayOf(type: string): string {
	return /^\w+$/.test(type) ? `${type}[]` : `Array<${type}>`;
}

/**
 * Convert a JSON Schema to TypeScript type string
 *
 * @param schema The JSON Schema to convert
 * @param indent Nesting depth of the line that the type starts on
 * @param groupFields Declare the fields that share a simple type together
 *   (`id?, name?: string`). This is shorter, but it is not valid TypeScript.
 * @returns TypeScript type string
 */
export function jsonSchemaToTypeScript(
	schema: JsonSchema,
	indent = 0,
	groupFields = false,
): string {
	// Handle array of types (e.g., ["string", "null"])
	if (Array.isArray(schema.type)) {
		const types = schema.type.map((t) =>
			jsonSchemaToTypeScript({ ...schema, type: t }, indent, groupFields),
		);
		return types.join(' | ');
	}

	// Handle enum
	if (schema.enum) {
		return schema.enum
			.map((v) => {
				if (typeof v === 'string') return `'${v}'`;
				if (v === null) return 'null';
				if (typeof v === 'object') return JSON.stringify(v);
				// eslint-disable-next-line @typescript-eslint/no-base-to-string -- Objects already handled above
				return String(v);
			})
			.join(' | ');
	}

	// Handle const
	if (schema.const !== undefined) {
		if (typeof schema.const === 'string') return `'${schema.const}'`;
		if (schema.const === null) return 'null';
		if (typeof schema.const === 'object') return JSON.stringify(schema.const);
		// eslint-disable-next-line @typescript-eslint/no-base-to-string -- Objects already handled above
		return String(schema.const);
	}

	// Handle oneOf/anyOf
	if (schema.oneOf || schema.anyOf) {
		const variants = schema.oneOf ?? schema.anyOf ?? [];
		return variants.map((v) => jsonSchemaToTypeScript(v, indent, groupFields)).join(' | ');
	}

	// Handle allOf (intersection)
	if (schema.allOf) {
		return schema.allOf.map((v) => jsonSchemaToTypeScript(v, indent, groupFields)).join(' & ');
	}

	// Handle type-specific conversions
	switch (schema.type) {
		case 'string':
			return 'string';
		case 'integer':
		case 'number':
			return 'number';
		case 'boolean':
			return 'boolean';
		case 'null':
			return 'null';
		case 'array':
			if (schema.items) {
				return arrayOf(jsonSchemaToTypeScript(schema.items, indent, groupFields));
			}
			return 'unknown[]';
		case 'object':
			if (schema.properties && Object.keys(schema.properties).length > 0) {
				const required = new Set(schema.required ?? []);
				const declaredTypes: string[] = [];
				const fields = Object.entries(schema.properties).map(([key, propSchema]) => {
					const propType = jsonSchemaToTypeScript(propSchema, indent + 1, groupFields);
					declaredTypes.push(propType);
					return {
						name: `${quotePropertyName(key)}${required.has(key) ? '' : '?'}`,
						type: propType,
					};
				});
				const members: TypeMember[] = (groupFields ? groupMembersByType(fields) : fields).map(
					(field) => ({ comment: [], declaration: `${field.name}: ${field.type}` }),
				);
				if (typeof schema.additionalProperties === 'object') {
					const additionalType = jsonSchemaToTypeScript(
						schema.additionalProperties,
						indent + 1,
						groupFields,
					);
					const hasOptional = Object.keys(schema.properties).some((key) => !required.has(key));
					members.push({
						comment: [],
						declaration: `[key: string]: ${indexSignatureType(additionalType, declaredTypes, hasOptional)}`,
					});
				}
				return renderObjectType(members, indent);
			}
			if (schema.additionalProperties) {
				if (typeof schema.additionalProperties === 'boolean') {
					return 'Record<string, unknown>';
				}
				return `Record<string, ${jsonSchemaToTypeScript(schema.additionalProperties, indent, groupFields)}>`;
			}
			return 'Record<string, unknown>';
		default:
			return 'unknown';
	}
}

/**
 * Find the output schema for a specific resource/operation combination
 *
 * @param schemas Array of discovered schemas for the node
 * @param resource The resource name (e.g., 'ticket')
 * @param operation The operation name (e.g., 'get')
 * @returns The matching schema, or undefined if not found
 */
export function findSchemaForOperation(
	schemas: OutputSchema[],
	resource: string,
	operation: string,
): OutputSchema | undefined {
	return schemas.find(
		(s) =>
			!s.variant &&
			s.resource.toLowerCase() === resource.toLowerCase() &&
			s.operation === operation,
	);
}

/** `get.simple-false` → `['get', 'simple-false']`; a name without a dot has no variant. */
function splitOperationVariant(fileKey: string): [string, string | undefined] {
	const dot = fileKey.indexOf('.');
	if (dot <= 0) return [fileKey, undefined];
	return [fileKey.slice(0, dot), fileKey.slice(dot + 1)];
}

/** The parameter-dependent shapes of one operation (`<operation>.<param>-<value>.json`). */
export function findVariantSchemasForOperation(
	schemas: OutputSchema[],
	resource: string,
	operation: string,
): OutputSchema[] {
	return schemas.filter(
		(s) =>
			s.variant !== undefined &&
			s.resource.toLowerCase() === resource.toLowerCase() &&
			s.operation === operation,
	);
}

// =============================================================================
// Property Type Mapping
// =============================================================================

/**
 * Generate inline type for resourceLocator based on available modes
 */
function generateResourceLocatorType(prop: NodeProperty): string {
	if (prop.modes && prop.modes.length > 0) {
		const modeNames = literalUnion(prop.modes.map((m) => `'${m.name}'`));
		return `{ __rl: true; mode: ${modeNames}; value: string; cachedResultName?: string }`;
	}
	return '{ __rl: true; mode: string; value: string; cachedResultName?: string }';
}

/**
 * The type of a nested property (a collection option or a fixedCollection value).
 * `depth` is the nesting depth of the line that the property is on.
 */
function mapNestedPropertyType(
	prop: NodeProperty,
	discriminatorContext: DiscriminatorCombination | undefined,
	depth: number,
): string {
	return wrapMultipleValuesType(
		prop,
		mapNestedPropertyTypeInner(prop, discriminatorContext, depth),
	);
}

function mapNestedPropertyTypeInner(
	prop: NodeProperty,
	discriminatorContext: DiscriminatorCombination | undefined,
	depth: number,
): string {
	// Handle dynamic options (loadOptionsMethod)
	if (prop.typeOptions?.loadOptionsMethod || prop.typeOptions?.loadOptionsDependsOn) {
		// Dynamic options fallback to string, but preserve complex types
		switch (prop.type) {
			case 'options':
				return 'string';
			case 'multiOptions':
				return 'string[]';
			case 'resourceLocator':
				return generateResourceLocatorType(prop);
			case 'resourceMapper':
				return 'ResourceMapperValue';
			case 'filter':
				return 'FilterValue';
			case 'assignmentCollection':
				return 'AssignmentCollectionValue';
			default:
				return 'string';
		}
	}

	switch (prop.type) {
		case 'string': {
			return 'string';
		}
		case 'number':
			return 'number';
		case 'boolean':
			return 'boolean';
		case 'options':
			if (prop.options && prop.options.length > 0 && prop.options[0].value !== undefined) {
				const values = prop.options.map((opt) => {
					return typeof opt.value === 'string' ? quote(opt.value) : String(opt.value);
				});
				return literalUnion(values);
			}
			return 'string';
		case 'multiOptions':
			if (prop.options && prop.options.length > 0 && prop.options[0].value !== undefined) {
				const values = prop.options.map((opt) => {
					if (typeof opt.value === 'string') {
						return `'${opt.value}'`;
					}
					return String(opt.value);
				});
				return `Array<${literalUnion(values)}>`;
			}
			return 'string[]';
		case 'json':
			return 'object | string';
		case 'resourceLocator':
			return generateResourceLocatorType(prop);
		case 'resourceMapper':
			return 'ResourceMapperValue';
		case 'filter':
			return 'FilterValue';
		case 'assignmentCollection':
			return 'AssignmentCollectionValue';
		case 'fixedCollection':
			return generateFixedCollectionType(prop, discriminatorContext, depth);
		case 'collection':
			return generateCollectionType(prop, discriminatorContext, depth);
		case 'dateTime':
			return 'string';
		case 'color':
			return 'string';
		case 'hidden':
			return 'unknown';
		case 'notice':
		case 'curlImport':
		case 'credentials':
		case 'callout':
			return '';
		case 'button':
			// Buttons with `hasInputField: true` (e.g. AiTransform's instructions)
			// store the user-typed text; pure-action buttons store the default ''.
			return 'string';
		case 'icon':
			return ICON_TS_TYPE;
		case 'workflowSelector':
		case 'agentSelector':
			return WORKFLOW_SELECTOR_TS_TYPE;
		case 'credentialsSelect':
			// credentialsSelect is a string value (credential type name)
			return 'string';
		default:
			return 'unknown';
	}
}

/**
 * Check if a property name needs quoting in TypeScript
 */
function needsQuoting(name: string): boolean {
	return RESERVED_WORDS.has(name) || !/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name);
}

/**
 * Quote a property name if needed for TypeScript
 */
function quotePropertyName(name: string): string {
	if (needsQuoting(name)) {
		return `'${name.replace(/'/g, "\\'")}'`;
	}
	return name;
}

export interface PropertyCommentOptions {
	discriminatorContext?: DiscriminatorCombination;
	/**
	 * The displayOptions of every same-named declaration that the comment
	 * stands for. Default: the displayOptions of the property.
	 */
	displayOptionsVariants?: Array<NodeProperty['displayOptions']>;
	/** The property is required while its display condition holds. */
	conditionallyRequired?: boolean;
}

/**
 * The description of a property, or undefined when it only repeats the name.
 * A property without a description falls back to its display name, because a
 * display name such as "Fields to Set" on `assignments` says more than the name.
 */
function describeProperty(
	prop: Pick<NodeProperty, 'name' | 'description' | 'displayName'>,
): string | undefined {
	const label = cleanText(prop.description ?? prop.displayName ?? '');
	return label && !repeatsName(label, prop.name) ? label : undefined;
}

/** True for a default that holds no value: `''`, `{}`, `[{ name: '', value: '' }]`. */
function isBlankDefault(value: unknown): boolean {
	if (value === undefined || value === null || value === '') return true;
	if (Array.isArray(value)) return value.every(isBlankDefault);
	if (typeof value === 'object') return Object.values(value).every(isBlankDefault);
	return false;
}

/**
 * `@default` text of a property. A blank default is left out: it is the
 * empty row or the empty picker that the editor starts with, not a value.
 */
function describeDefault(prop: NodeProperty): string | undefined {
	const value = prop.default;
	if (isBlankDefault(value)) return undefined;
	if (
		prop.type === 'resourceLocator' &&
		typeof value === 'object' &&
		value !== null &&
		'value' in value &&
		isBlankDefault(value.value)
	) {
		return undefined;
	}
	return formatDefault(value);
}

/**
 * Generate the comment lines of a property: its description and its tags,
 * packed into as few `//` lines as possible.
 *
 * Builder agent instructions refer to the tags by name (`@builderHint`,
 * `@searchListMethod`, `@loadOptionsMethod`, `@displayOptions`, `@default`),
 * so the tag names must not change.
 */
export function generatePropertyComment(
	prop: NodeProperty,
	options: PropertyCommentOptions = {},
): string[] {
	const { discriminatorContext } = options;

	let description = describeProperty(prop);
	let hint = prop.hint ? cleanText(prop.hint) : undefined;
	const builderHint = prop.builderHint?.propertyHint
		? cleanText(prop.builderHint.propertyHint)
		: undefined;

	// Say each text once. The builder hint wins, because agents look for its tag.
	if (builderHint && hint && includesText(builderHint, hint)) hint = undefined;
	const label = description;
	if (label && [builderHint, hint].some((text) => text && includesText(text, label))) {
		description = undefined;
	}
	if (description && hint && includesText(description, hint)) hint = undefined;

	const parts: Array<string | undefined> = [
		description,
		hint && `@hint ${hint}`,
		builderHint && `@builderHint ${builderHint}`,
	];

	// The content is not cleaned, and it gets lines of its own: its tags,
	// such as `<patterns>`, are cues that the author wrote for the reader.
	for (const variation of prop.builderHint?.extraTypeDefContent ?? []) {
		if (variationApplies(variation, undefined)) parts.push(`\n${variation.content}\n`);
	}

	// The builder agent and the runtime guard reject placeholder() for this parameter.
	if (prop.builderHint?.placeholderSupported === false) {
		parts.push('@placeholderSupported false');
	}

	// The method names that explore-node-resources takes to resolve real IDs.
	const searchListMethod = prop.modes
		?.map((mode) => mode.typeOptions?.searchListMethod)
		.find((method): method is string => typeof method === 'string');
	if (searchListMethod) parts.push(`@searchListMethod ${searchListMethod}`);
	if (typeof prop.typeOptions?.loadOptionsMethod === 'string') {
		parts.push(`@loadOptionsMethod ${prop.typeOptions.loadOptionsMethod}`);
	}

	// `@version` and the discriminators of the file are implicit. When the same
	// key is declared several times with the same type, every condition is listed.
	const variants = options.displayOptionsVariants ?? [prop.displayOptions];
	for (const displayOptions of mergeDisplayOptionsVariants(variants, discriminatorContext)) {
		if (displayOptions.show) {
			parts.push(`@displayOptions.show ${formatConditions(displayOptions.show)}`);
		}
		if (displayOptions.hide) {
			parts.push(`@displayOptions.hide ${formatConditions(displayOptions.hide)}`);
		}
	}

	// The type marks a conditionally shown property as optional, so state the
	// requirement here where the condition is visible.
	if (options.conditionallyRequired) parts.push('@required when shown');

	const defaultText = describeDefault(prop);
	if (defaultText) parts.push(`@default ${defaultText}`);

	return commentLines(parts, '');
}

type PropertyDisplayOptions = NonNullable<NodeProperty['displayOptions']>;

/**
 * Remove the conditions that the generated file already implies: `@version`
 * is implicit from the file path, and every key the current combination
 * defines is already decided. A property only reaches a combination's file
 * when its show and hide conditions on those keys hold (see
 * `getPropertiesForCombination` and `appliesToCombination`), so a remaining
 * `hide: { operation: ['execute'] }` in the insert file is not a condition.
 * What remains is the condition the builder still has to meet at run time.
 */
function getResidualDisplayOptions(
	displayOptions: NodeProperty['displayOptions'],
	discriminatorContext?: DiscriminatorCombination,
): PropertyDisplayOptions {
	const residual: PropertyDisplayOptions = {};
	if (!displayOptions) return residual;

	const keep = ([key]: [string, unknown[]]): boolean => {
		if (key === '@version') return false;
		// Strip leading '/' from key for root-level property references
		const normalizedKey = key.startsWith('/') ? key.slice(1) : key;
		return discriminatorContext?.[normalizedKey] === undefined;
	};

	const show = Object.entries(displayOptions.show ?? {}).filter(keep);
	if (show.length > 0) residual.show = Object.fromEntries(show);
	const hide = Object.entries(displayOptions.hide ?? {}).filter(keep);
	if (hide.length > 0) residual.hide = Object.fromEntries(hide);
	return residual;
}

function hasResidualDisplayOptions(
	displayOptions: NodeProperty['displayOptions'],
	discriminatorContext?: DiscriminatorCombination,
): boolean {
	const residual = getResidualDisplayOptions(displayOptions, discriminatorContext);
	return residual.show !== undefined || residual.hide !== undefined;
}

/**
 * Reduce the displayOptions of same-named declarations to the list of
 * conditions to document. An unconditional variant makes the key
 * unconditional. A two-variant UX fork collapses into one condition.
 */
function mergeDisplayOptionsVariants(
	variants: Array<NodeProperty['displayOptions']>,
	discriminatorContext?: DiscriminatorCombination,
): PropertyDisplayOptions[] {
	const residuals = new Map<string, PropertyDisplayOptions>();
	for (const variant of variants) {
		const residual = getResidualDisplayOptions(variant, discriminatorContext);
		if (residual.show === undefined && residual.hide === undefined) return [];
		residuals.set(JSON.stringify(residual), residual);
	}

	const merged: PropertyDisplayOptions[] = [];
	for (const residual of residuals.values()) {
		const last = merged[merged.length - 1];
		const combined = last
			? (tryMergeUxForkVariants(last, residual) ?? tryMergeShowValueVariants(last, residual))
			: null;
		if (combined) {
			merged[merged.length - 1] = combined;
		} else {
			merged.push(residual);
		}
	}
	return merged;
}

/**
 * Merge two show-only conditions that differ in the values of one key, e.g.
 * `show: { type: ['text'] }` and `show: { type: ['number'] }` become
 * `show: { type: ['text', 'number'] }`. Returns null for every other shape.
 */
function tryMergeShowValueVariants(
	a: PropertyDisplayOptions,
	b: PropertyDisplayOptions,
): PropertyDisplayOptions | null {
	if (a.hide !== undefined || b.hide !== undefined) return null;
	if (a.show === undefined || b.show === undefined) return null;
	const aShow = a.show;
	const bShow = b.show;
	const keys = Object.keys(aShow);
	if (keys.length !== Object.keys(bShow).length || keys.some((key) => !(key in bShow))) {
		return null;
	}

	const differing = keys.filter((key) => JSON.stringify(aShow[key]) !== JSON.stringify(bShow[key]));
	if (differing.length !== 1) return null;

	const [key] = differing;
	const seen = new Set(aShow[key].map((value) => JSON.stringify(value)));
	const values = [...aShow[key], ...bShow[key].filter((v) => !seen.has(JSON.stringify(v)))];
	return { show: { ...aShow, [key]: values } };
}

/**
 * Whether a nested property can display in the file of a combination.
 * `getPropertiesForCombination` applies this rule to top-level properties
 * only, so nested values need it here. Otherwise a value that the
 * combination can never show would be documented as available, and
 * `getResidualDisplayOptions` would then drop its condition. Root references
 * (`/operation`) and bare keys both resolve against the combination.
 */
function appliesToCombination(
	displayOptions: NodeProperty['displayOptions'],
	combination?: DiscriminatorCombination,
): boolean {
	if (!displayOptions || !combination) return true;
	const valueFor = (key: string): string | undefined =>
		combination[key.startsWith('/') ? key.slice(1) : key];

	for (const [key, conditions] of Object.entries(displayOptions.show ?? {})) {
		const value = valueFor(key);
		if (value !== undefined && !checkConditions(conditions, [value])) return false;
	}
	for (const [key, conditions] of Object.entries(displayOptions.hide ?? {})) {
		const value = valueFor(key);
		if (value !== undefined && checkConditions(conditions, [value])) return false;
	}
	return true;
}

/**
 * Emit one type member per nested property name. Collection options and
 * fixedCollection values often declare the same name several times with
 * different displayOptions. One key per name keeps the type readable:
 * identical types share one member, different types become a union whose
 * members carry their own comment.
 *
 * `depth` is the nesting depth of the member lines.
 */
function nestedTypeMembers(
	properties: NodeProperty[],
	depth: number,
	discriminatorContext?: DiscriminatorCombination,
): TypeMember[] {
	const variantsByName = new Map<string, Array<{ prop: NodeProperty; type: string }>>();
	for (const prop of properties) {
		// Skip notice and other display-only types
		if (DISPLAY_ONLY_PROPERTY_TYPES.has(prop.type)) continue;
		if (!appliesToCombination(prop.displayOptions, discriminatorContext)) continue;
		const type = mapNestedPropertyType(prop, discriminatorContext, depth);
		if (!type) continue;
		const variants = variantsByName.get(prop.name) ?? [];
		variants.push({ prop, type });
		variantsByName.set(prop.name, variants);
	}

	const members: TypeMember[] = [];
	for (const [name, variants] of variantsByName) {
		const quotedName = quotePropertyName(name);
		const variantsByType = new Map<string, NodeProperty[]>();
		for (const { prop, type } of variants) {
			const props = variantsByType.get(type) ?? [];
			props.push(prop);
			variantsByType.set(type, props);
		}

		if (variantsByType.size === 1) {
			const [type, props] = Array.from(variantsByType.entries())[0];
			members.push({
				comment: generatePropertyComment(props[0], {
					discriminatorContext,
					displayOptionsVariants: props.map((p) => p.displayOptions),
				}),
				declaration: `${quotedName}?: ${type}`,
			});
			continue;
		}

		// A union member sits one level deeper than the property name.
		const unionLines = Array.from(variantsByType.values()).flatMap((props) =>
			memberLines(
				{
					comment: generatePropertyComment(props[0], {
						discriminatorContext,
						displayOptionsVariants: props.map((p) => p.displayOptions),
					}),
					declaration: `| ${mapNestedPropertyType(props[0], discriminatorContext, depth + 1)}`,
				},
				TAB.repeat(depth + 1),
			),
		);
		members.push({ comment: [], declaration: `${quotedName}?:\n${unionLines.join('\n')}` });
	}
	return members;
}

/**
 * Generate inline type for a fixedCollection property
 * This generates proper nested types instead of Record<string, unknown>
 *
 * `depth` is the nesting depth of the line that the property is on.
 */
function generateFixedCollectionType(
	prop: NodeProperty,
	discriminatorContext: DiscriminatorCombination | undefined,
	depth: number,
): string {
	if (!prop.options || prop.options.length === 0) {
		return 'Record<string, unknown>';
	}

	const isMultipleValues = prop.typeOptions?.multipleValues === true;
	const minRequired = prop.typeOptions?.minRequiredFields;
	const maxAllowed = prop.typeOptions?.maxAllowedFields;
	const hasMinRequired = typeof minRequired === 'number' && minRequired > 0;
	const hasMaxAllowed = typeof maxAllowed === 'number' && maxAllowed > 0;
	const groups: TypeMember[] = [];

	for (const group of prop.options) {
		// Skip if this is an option value (not a fixedCollection group)
		if (group.value !== undefined || !group.values) {
			continue;
		}

		const valueMembers = nestedTypeMembers(group.values, depth + 2, discriminatorContext);
		if (valueMembers.length === 0) continue;

		const itemType = renderObjectType(valueMembers, depth + 1);

		// The group label often repeats the name of the collection ("Query
		// Parameter" in `queryParameters.parameters`), so both names count.
		const builderHint = group.builderHint?.propertyHint
			? cleanText(group.builderHint.propertyHint)
			: undefined;
		const label = cleanText(group.description ?? group.displayName ?? '');
		const isLabelUseful =
			label !== '' &&
			!repeatsName(label, `${prop.name} ${group.name}`) &&
			!(builderHint && includesText(builderHint, label));

		groups.push({
			comment: commentLines(
				[
					isLabelUseful ? label : undefined,
					builderHint && `@builderHint ${builderHint}`,
					isMultipleValues && hasMinRequired ? `@minItems ${minRequired}` : undefined,
					isMultipleValues && hasMaxAllowed ? `@maxItems ${maxAllowed}` : undefined,
				],
				'',
			),
			// When minRequiredFields > 0, the group key itself is required:
			// omitting it produces 0 entries and violates the constraint.
			declaration: `${quotePropertyName(group.name)}${hasMinRequired ? '' : '?'}: ${
				isMultipleValues ? `Array<${itemType}>` : itemType
			}`,
		});
	}

	if (groups.length === 0) {
		return 'Record<string, unknown>';
	}

	return renderObjectType(groups, depth);
}

/**
 * Translate a property's disabledOptions into effective displayOptions that
 * exclude the disabled states from the generated type. Returns
 * { displayOptions, fullyDisabled } where fullyDisabled is true when every
 * visible state is read-only.
 *
 * - For keys present in both displayOptions.show and disabledOptions.show, the
 *   disabled values are subtracted from the show list. If any key is left with
 *   no settable values, the property is fully disabled.
 * - For keys in disabledOptions.show that aren't covered by displayOptions.show,
 *   they are merged into displayOptions.hide — "disabled" is equivalent to
 *   "unsettable" for schema purposes, so the field is excluded from those
 *   states.
 */
export function narrowDisplayOptionsByDisabled(prop: NodeProperty): {
	displayOptions: NodeProperty['displayOptions'];
	fullyDisabled: boolean;
} {
	const { displayOptions, disabledOptions } = prop;
	if (!disabledOptions?.show) {
		return { displayOptions, fullyDisabled: false };
	}

	const currentShow = displayOptions?.show;
	const narrowedShow: Record<string, unknown[]> = {};
	const mergedHide: Record<string, unknown[]> = {};
	for (const [key, values] of Object.entries(displayOptions?.hide ?? {})) {
		mergedHide[key] = [...values];
	}

	if (currentShow) {
		for (const [key, values] of Object.entries(currentShow)) {
			const disabledValues = disabledOptions.show[key];
			if (!disabledValues) {
				narrowedShow[key] = values;
				continue;
			}
			const remaining = values.filter(
				(v) => !disabledValues.some((d) => JSON.stringify(d) === JSON.stringify(v)),
			);
			if (remaining.length === 0) {
				return { displayOptions: undefined, fullyDisabled: true };
			}
			narrowedShow[key] = remaining;
		}
	}

	for (const [key, values] of Object.entries(disabledOptions.show)) {
		if (currentShow && key in currentShow) continue;
		const existing = mergedHide[key] ?? [];
		const seen = new Set(existing.map((v) => JSON.stringify(v)));
		for (const v of values) {
			if (!seen.has(JSON.stringify(v))) {
				existing.push(v);
			}
		}
		mergedHide[key] = existing;
	}

	const result: NonNullable<NodeProperty['displayOptions']> = {};
	if (Object.keys(narrowedShow).length > 0) result.show = narrowedShow;
	if (Object.keys(mergedHide).length > 0) result.hide = mergedHide;

	return {
		displayOptions: Object.keys(result).length > 0 ? result : undefined,
		fullyDisabled: false,
	};
}

/**
 * Collapse a two-variant UX fork into a single displayOptions. Returns null if
 * the two variants don't form a clean single-key partition.
 *
 * A fork qualifies when:
 *  - all show/hide entries are equal across `a` and `b` except for exactly one
 *    key K, and
 *  - one variant has `hide: { K: H }` (with K absent from its `show`) while the
 *    other has `show: { K: S }` (with K absent from its `hide`).
 *
 * The collapsed result is `hide: { K: H \ S }` plus the shared entries; if
 * `H \ S` is empty the K constraint is dropped entirely (fully partitioned).
 *
 * Example — BigQuery `sqlQuery`:
 *   variant a: `{ hide: { useLegacySql: [true] } }`
 *   variant b: `{ show: { useLegacySql: [true] } }`
 *   collapse → `{}` (no constraint — sqlQuery is settable in either mode)
 *
 * Multi-key forks (e.g. Cortex's 5-way `parameters`) return null and the caller
 * keeps the first variant's displayOptions; the runtime path uses
 * resolveOneOfSchemas so validation stays correct, only the .d.ts shows
 * variant-1 only as a documented limitation.
 */
export function tryMergeUxForkVariants(
	a: NodeProperty['displayOptions'] | undefined,
	b: NodeProperty['displayOptions'] | undefined,
): NodeProperty['displayOptions'] | null {
	if (!a || !b) return null;

	const aShow = a.show ?? {};
	const aHide = a.hide ?? {};
	const bShow = b.show ?? {};
	const bHide = b.hide ?? {};

	const allKeys = new Set<string>([
		...Object.keys(aShow),
		...Object.keys(aHide),
		...Object.keys(bShow),
		...Object.keys(bHide),
	]);

	const sharedShow: Record<string, unknown[]> = {};
	const sharedHide: Record<string, unknown[]> = {};
	let forkKey: string | null = null;
	let hideValues: unknown[] | null = null;
	let showValues: unknown[] | null = null;

	for (const key of allKeys) {
		const aS = aShow[key];
		const bS = bShow[key];
		const aH = aHide[key];
		const bH = bHide[key];

		const showEqual = JSON.stringify(aS ?? null) === JSON.stringify(bS ?? null);
		const hideEqual = JSON.stringify(aH ?? null) === JSON.stringify(bH ?? null);

		if (showEqual && hideEqual) {
			if (aS !== undefined) sharedShow[key] = aS;
			if (aH !== undefined) sharedHide[key] = aH;
			continue;
		}

		if (forkKey !== null) return null; // more than one differing key
		forkKey = key;

		// Clean partition: K appears in hide of one variant and show of the other,
		// with K absent from the opposite clause on each side.
		if (aH !== undefined && aS === undefined && bS !== undefined && bH === undefined) {
			hideValues = aH;
			showValues = bS;
		} else if (bH !== undefined && bS === undefined && aS !== undefined && aH === undefined) {
			hideValues = bH;
			showValues = aS;
		} else {
			return null;
		}
	}

	const result: { show?: Record<string, unknown[]>; hide?: Record<string, unknown[]> } = {};
	if (Object.keys(sharedShow).length > 0) result.show = sharedShow;

	if (forkKey === null) {
		if (Object.keys(sharedHide).length > 0) result.hide = sharedHide;
		return result;
	}

	const showSerialized = (showValues ?? []).map((s) => JSON.stringify(s));
	const remainingHide = (hideValues ?? []).filter(
		(h) => !showSerialized.includes(JSON.stringify(h)),
	);

	if (remainingHide.length > 0) {
		result.hide = { ...sharedHide, [forkKey]: remainingHide };
	} else if (Object.keys(sharedHide).length > 0) {
		result.hide = sharedHide;
	}

	return result;
}

/**
 * Merge properties with the same name for collection/fixedCollection types.
 * When multiple properties have the same name (e.g., multiple 'options' collections
 * with different displayOptions), their nested options should be merged.
 *
 * For same-named declarations whose displayOptions form a two-variant UX fork
 * (e.g. BigQuery's `sqlQuery` `hide: { useLegacySql: [true] }` paired with
 * `show: { useLegacySql: [true] }`), the displayOptions are collapsed to a
 * single accurate representation via `tryMergeUxForkVariants`. Multi-key forks
 * fall through and keep the first variant — the runtime path uses
 * `resolveOneOfSchemas` so validation stays correct.
 *
 * @param properties - Array of node properties, possibly with duplicates
 * @returns Array of properties with duplicates merged
 */
function mergeCollectionProperties(properties: NodeProperty[]): NodeProperty[] {
	const seenProps = new Map<string, NodeProperty>();

	for (const prop of properties) {
		// Skip display-only types
		if (DISPLAY_ONLY_PROPERTY_TYPES.has(prop.type)) {
			continue;
		}

		// Narrow displayOptions so the emitted type reflects the actually-settable
		// states: drop the property entirely if every visible state is read-only
		// (e.g. the expression-prefilled sessionKey variant of the memory nodes,
		// which lives only to render a disabled UI field in 'fromInput' mode).
		const { displayOptions: narrowedDisplayOptions, fullyDisabled } =
			narrowDisplayOptionsByDisabled(prop);
		if (fullyDisabled) {
			continue;
		}
		const normalizedProp: NodeProperty = { ...prop, displayOptions: narrowedDisplayOptions };

		if (seenProps.has(normalizedProp.name)) {
			const existingProp = seenProps.get(normalizedProp.name)!;

			// Collapse a UX fork (e.g. hide+show partition of one key) into a
			// single accurate displayOptions for the emitted type def.
			if (existingProp.displayOptions && normalizedProp.displayOptions) {
				const mergedDisplayOptions = tryMergeUxForkVariants(
					existingProp.displayOptions,
					normalizedProp.displayOptions,
				);
				if (mergedDisplayOptions !== null) {
					existingProp.displayOptions = mergedDisplayOptions;
				}
			}

			// For collection/fixedCollection types, merge nested options
			if (
				(normalizedProp.type === 'collection' || normalizedProp.type === 'fixedCollection') &&
				normalizedProp.options &&
				existingProp.options
			) {
				// Merge options, avoiding duplicates by name
				const existingOptionNames = new Set(existingProp.options.map((o) => o.name));
				for (const opt of normalizedProp.options) {
					if (!existingOptionNames.has(opt.name)) {
						existingProp.options.push(opt);
					}
				}
			}
			// Don't add duplicate to output - we've merged into existing
			continue;
		}

		// Create a shallow copy to avoid mutating the original when merging
		seenProps.set(normalizedProp.name, {
			...normalizedProp,
			options: normalizedProp.options ? [...normalizedProp.options] : undefined,
		});
	}

	return Array.from(seenProps.values());
}

/**
 * Generate inline type for a collection property
 * Collections have a flat structure with optional nested properties
 */
function generateCollectionType(
	prop: NodeProperty,
	discriminatorContext: DiscriminatorCombination | undefined,
	depth: number,
): string {
	if (!prop.options || prop.options.length === 0) {
		return 'Record<string, unknown>';
	}

	// Groups (options with a values array) belong to fixedCollection, not here.
	const nestedProperties = prop.options
		.filter((option) => option.values === undefined)
		.filter(isNodeProperty);
	const members = nestedTypeMembers(nestedProperties, depth + 1, discriminatorContext);

	if (members.length === 0) {
		return 'Record<string, unknown>';
	}

	return renderObjectType(members, depth);
}

/**
 * Map an n8n property type to a TypeScript-like type.
 *
 * Every parameter value may also be an n8n expression string. The types do
 * not say so: it holds for all of them, and the reader knows it.
 *
 * `depth` is the nesting depth of the line that the property is on.
 */
export function mapPropertyType(
	prop: NodeProperty,
	discriminatorContext?: DiscriminatorCombination,
	depth = 1,
): string {
	return wrapMultipleValuesType(prop, mapPropertyTypeInner(prop, discriminatorContext, depth));
}

function wrapMultipleValuesType(prop: NodeProperty, typeStr: string): string {
	if (!typeStr || prop.type === 'fixedCollection' || prop.type === 'multiOptions') {
		return typeStr;
	}

	return prop.typeOptions?.multipleValues === true ? arrayOf(typeStr) : typeStr;
}

function mapPropertyTypeInner(
	prop: NodeProperty,
	discriminatorContext: DiscriminatorCombination | undefined,
	depth: number,
): string {
	// Special handling for known credentialsSelect fields with fixed values
	if (prop.type === 'credentialsSelect' && prop.name === 'genericAuthType') {
		return literalUnion(GENERIC_AUTH_TYPE_VALUES.map((v) => `'${v}'`));
	}

	// Handle dynamic options (loadOptionsMethod)
	if (prop.typeOptions?.loadOptionsMethod || prop.typeOptions?.loadOptionsDependsOn) {
		// Dynamic options fallback to string, but preserve complex types
		switch (prop.type) {
			case 'options':
				return 'string';
			case 'multiOptions':
				return 'string[]';
			case 'resourceLocator':
				return generateResourceLocatorType(prop);
			case 'resourceMapper':
				return 'ResourceMapperValue';
			case 'filter':
				return 'FilterValue';
			case 'assignmentCollection':
				return 'AssignmentCollectionValue';
			default:
				return 'string';
		}
	}

	switch (prop.type) {
		case 'string': {
			return 'string';
		}

		case 'number':
			return 'number';

		case 'boolean':
			return 'boolean';

		case 'options':
			if (prop.options && prop.options.length > 0) {
				const values = prop.options.map((opt) => {
					return typeof opt.value === 'string' ? quote(opt.value) : String(opt.value);
				});
				return literalUnion(values);
			}
			return 'string';

		case 'multiOptions':
			if (prop.options && prop.options.length > 0) {
				const values = prop.options.map((opt) => {
					if (typeof opt.value === 'string') {
						return `'${opt.value}'`;
					}
					return String(opt.value);
				});
				return `Array<${literalUnion(values)}>`;
			}
			return 'string[]';

		case 'json':
			return 'object | string';

		case 'resourceLocator':
			return generateResourceLocatorType(prop);

		case 'resourceMapper':
			return 'ResourceMapperValue';

		case 'filter':
			return 'FilterValue';

		case 'assignmentCollection':
			return 'AssignmentCollectionValue';

		case 'fixedCollection':
			return generateFixedCollectionType(prop, discriminatorContext, depth);

		case 'collection':
			return generateCollectionType(prop, discriminatorContext, depth);

		case 'dateTime':
			return 'string';

		case 'color':
			return 'string';

		case 'hidden':
			return 'unknown';

		case 'notice':
		case 'curlImport':
		case 'credentials':
		case 'callout':
			return ''; // Skip display-only types

		case 'button':
			// Buttons with `hasInputField: true` (e.g. AiTransform's instructions)
			// store the user-typed text; pure-action buttons store the default ''.
			return 'string';

		case 'icon':
			return ICON_TS_TYPE;

		case 'workflowSelector':
		case 'agentSelector':
			return WORKFLOW_SELECTOR_TS_TYPE;

		case 'credentialsSelect':
			// credentialsSelect is a string value (credential type name)
			return 'string';

		default:
			return 'unknown';
	}
}

// =============================================================================
// Discriminated Union Generation
// =============================================================================

/**
 * Extract all discriminator combinations from a node's properties
 * Handles resource/operation, agent, promptType, mode, authentication patterns
 */
export function extractDiscriminatorCombinations(
	node: NodeTypeDescription,
): DiscriminatorCombination[] {
	const combinations: DiscriminatorCombination[] = [];

	// Find discriminator properties
	const resourceProp = node.properties.find((p) => p.name === 'resource' && p.type === 'options');
	const operationProps = node.properties.filter(
		(p) => p.name === 'operation' && p.type === 'options',
	);

	// Check for resource/operation pattern (most common)
	if (resourceProp && operationProps.length > 0) {
		// Extract resource values
		const resources = resourceProp.options?.map((o) => String(o.value)) ?? [];

		// For each resource, find its operations
		for (const resource of resources) {
			// Find operation prop that shows for this resource
			const opProp = operationProps.find((op) => {
				const showResource = op.displayOptions?.show?.resource;
				return showResource?.includes(resource);
			});

			if (opProp?.options) {
				for (const opOption of opProp.options) {
					combinations.push({
						resource,
						operation: String(opOption.value),
					});
				}
			}
		}

		return combinations;
	}

	// Check for other single-discriminator patterns
	// Only 'mode' benefits from splitting - other fields like 'authentication', 'promptType', 'agent'
	// should be treated as regular properties with union types, not as discriminators
	const otherDiscriminators = ['mode'];
	for (const discName of otherDiscriminators) {
		const discProp = node.properties.find(
			(p) => p.name === discName && p.type === 'options' && p.options && p.options.length > 1,
		);

		// Skip if this discriminator has displayOptions (it's conditionally shown)
		// Exception: @version displayOptions are fine since version filtering is handled separately
		if (discProp?.displayOptions) {
			/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Logical OR for boolean combination */
			const hasNonVersionDisplayOptions =
				(discProp.displayOptions.show &&
					Object.keys(discProp.displayOptions.show).some((k) => k !== '@version')) ||
				(discProp.displayOptions.hide &&
					Object.keys(discProp.displayOptions.hide).some((k) => k !== '@version'));
			/* eslint-enable @typescript-eslint/prefer-nullish-coalescing */
			if (hasNonVersionDisplayOptions) {
				continue;
			}
		}

		if (discProp?.options) {
			// Check if any properties depend on this discriminator
			const hasDependentProps = node.properties.some(
				(p) =>
					p.displayOptions?.show?.[discName] !== undefined ||
					p.displayOptions?.hide?.[discName] !== undefined,
			);

			if (hasDependentProps) {
				for (const opt of discProp.options) {
					combinations.push({
						[discName]: String(opt.value),
					});
				}
				return combinations;
			}
		}
	}

	return [];
}

/**
 * Get properties applicable to a specific discriminator combination.
 *
 * This function filters properties for code generation purposes.
 * It checks if a property "potentially applies" to a given discriminator combination
 * (resource, operation, mode) by evaluating show/hide conditions.
 *
 * Uses the centralized checkConditions function to support _cnd operators.
 */
export function getPropertiesForCombination(
	node: NodeTypeDescription,
	combination: DiscriminatorCombination,
): NodeProperty[] {
	const result: NodeProperty[] = [];

	for (const prop of node.properties) {
		// Skip discriminator fields themselves
		if (DISCRIMINATOR_FIELDS.includes(prop.name)) {
			continue;
		}

		// Skip display-only types
		if (DISPLAY_ONLY_PROPERTY_TYPES.has(prop.type)) {
			continue;
		}

		// Check if this property applies to the combination
		if (prop.displayOptions?.show) {
			let matches = true;

			// Check each discriminator in the show condition
			for (const [key, conditions] of Object.entries(prop.displayOptions.show)) {
				if (combination[key] !== undefined) {
					// This property has a condition on this discriminator
					// Use checkConditions to support _cnd operators
					if (!checkConditions(conditions, [combination[key]])) {
						matches = false;
						break;
					}
				}
			}

			if (matches) {
				result.push(prop);
			}
		} else if (prop.displayOptions?.hide) {
			// Check hide conditions - only exclude if combination explicitly matches hide
			let excluded = false;

			for (const [key, conditions] of Object.entries(prop.displayOptions.hide)) {
				if (combination[key] !== undefined) {
					if (checkConditions(conditions, [combination[key]])) {
						excluded = true;
						break;
					}
				}
			}

			if (!excluded) {
				result.push(prop);
			}
		} else {
			// Property has no conditions - include it (global property)
			result.push(prop);
		}
	}

	return result;
}

/**
 * Represents a conditional version check (e.g., { _cnd: { gte: 3.1 } })
 */
interface VersionCondition {
	_cnd: {
		eq?: number;
		not?: number;
		gt?: number;
		gte?: number;
		lt?: number;
		lte?: number;
		between?: { from: number; to: number };
	};
}

/**
 * Check if a version matches a single condition item (number or VersionCondition)
 */
function versionMatchesCondition(version: number, condition: number | VersionCondition): boolean {
	// If it's a simple number, check for equality
	if (typeof condition === 'number') {
		return version === condition;
	}

	// It's a conditional expression like { _cnd: { gte: 3.1 } }
	if (condition._cnd) {
		const { eq, not, gt, gte, lt, lte, between } = condition._cnd;
		if (eq !== undefined && version !== eq) return false;
		if (not !== undefined && version === not) return false;
		if (gt !== undefined && !(version > gt)) return false;
		if (gte !== undefined && !(version >= gte)) return false;
		if (lt !== undefined && !(version < lt)) return false;
		if (lte !== undefined && !(version <= lte)) return false;
		if (between !== undefined && !(version >= between.from && version <= between.to)) return false;
		return true;
	}

	return false;
}

/**
 * Check if a property applies to a specific version based on displayOptions
 * @param prop The property to check
 * @param version The specific version number to check for
 * @returns true if the property applies to this version
 */
export function propertyAppliesToVersion(
	prop: Pick<NodeProperty, 'displayOptions'>,
	version: number,
): boolean {
	// If no displayOptions, property applies to all versions
	if (!prop.displayOptions) {
		return true;
	}

	// Check show conditions for @version
	if (prop.displayOptions.show?.['@version']) {
		const allowedVersions = prop.displayOptions.show['@version'] as Array<
			number | VersionCondition
		>;
		// Property should show if ANY version condition matches
		const anyMatches = allowedVersions.some((cond) => versionMatchesCondition(version, cond));
		if (!anyMatches) {
			return false;
		}
	}

	// Check hide conditions for @version
	if (prop.displayOptions.hide?.['@version']) {
		const hiddenVersions = prop.displayOptions.hide['@version'] as Array<number | VersionCondition>;
		// Property should hide if ANY version condition matches
		const anyMatches = hiddenVersions.some((cond) => versionMatchesCondition(version, cond));
		if (anyMatches) {
			return false;
		}
	}

	return true;
}

/**
 * Drop nested collection options and fixedCollection values that do not apply
 * to the version. Nested `@version` gates are common (Slack's `botProfile`,
 * the Form node's `fieldName`), and the UI evaluates them at any depth.
 * Returns the same object when nothing changes.
 */
function filterNestedOptionsForVersion<T extends NodePropertyOption | NodeProperty>(
	prop: T,
	version: number,
): T {
	if (!prop.options) return prop;

	let changed = false;
	const options: NodePropertyOption[] = [];
	for (const option of prop.options) {
		if (!propertyAppliesToVersion(option, version)) {
			changed = true;
			continue;
		}
		let next = filterNestedOptionsForVersion(option, version);
		if (next.values) {
			const values = filterPropertiesForVersion(next.values, version);
			if (values.length !== next.values.length || values.some((v, i) => v !== next.values?.[i])) {
				next = { ...next, values };
			}
		}
		if (next !== option) changed = true;
		options.push(next);
	}

	return changed ? { ...prop, options } : prop;
}

/**
 * Filter node properties to only include those that apply to a specific version.
 * Nested options and fixedCollection values are filtered too.
 * @param properties The full list of node properties
 * @param version The specific version to filter for
 * @returns Properties that apply to the given version
 */
export function filterPropertiesForVersion(
	properties: NodeProperty[],
	version: number,
): NodeProperty[] {
	return properties
		.filter((prop) => propertyAppliesToVersion(prop, version))
		.map((prop) => filterNestedOptionsForVersion(prop, version));
}

// =============================================================================
// Definition File Rendering
// =============================================================================

/**
 * One parameter set of a node: all the parameters of a node without
 * discriminators, or the parameters of one resource/operation or mode.
 */
export interface DefinitionSection {
	combo?: DiscriminatorCombination;
	/** The properties of the section, already filtered by version and combination. */
	properties: NodeProperty[];
	/** JSON schema of the output items, when one is known. */
	schema?: JsonSchema;
	/** Output schemas that apply when one parameter has another value. */
	variantSchemas?: OutputSchema[];
}

export interface DefinitionOptions {
	/**
	 * The latest version of the node. The usage line leaves out `version` for
	 * this version, because the SDK uses the latest version by default.
	 * Default: the highest of the versions and `defaultVersion` of the node.
	 */
	latestVersion?: number;
}

/** The latest version that a node description knows about. */
function latestKnownVersion(node: NodeTypeDescription): number {
	return Math.max(getHighestVersion(node.version), node.defaultVersion ?? 0);
}

/** `resource=message, operation=send` */
function describeCombination(combo: DiscriminatorCombination): string {
	return Object.entries(combo)
		.filter(([, value]) => value !== undefined)
		.map(([key, value]) => `${key}=${value}`)
		.join(', ');
}

/**
 * The description of the option that a discriminator value selects.
 *
 * A node declares `operation` once for each resource, and often again for
 * another version. Only the declaration that this combination and version
 * show has the right description: "get" of a contact is not "get" of a deal.
 */
function findCombinationDescription(
	node: NodeTypeDescription,
	combo: DiscriminatorCombination,
	version: number,
): string | undefined {
	for (const [key, value] of Object.entries(combo)) {
		if (value === undefined) continue;
		for (const prop of node.properties) {
			if (prop.name !== key) continue;
			if (!propertyAppliesToVersion(prop, version)) continue;
			if (!appliesToCombination(prop.displayOptions, combo)) continue;
			const description = prop.options?.find((option) => option.value === value)?.description;
			if (description) return description;
		}
	}
	return undefined;
}

/** `MessageSend` for `{ resource: 'message', operation: 'send' }`. */
function combinationTypePrefix(combo: DiscriminatorCombination | undefined): string {
	if (!combo) return '';
	return Object.values(combo)
		.filter((value): value is string => value !== undefined)
		.map(toPascalCase)
		.join('');
}

/**
 * The sections of a node: one for each discriminator combination, or one for
 * all the properties when the node has no discriminators. Custom API Call
 * operations have no fixed parameters, so they get no section.
 */
function buildSections(node: NodeTypeDescription): DefinitionSection[] {
	const sections = extractDiscriminatorCombinations(node)
		.filter((combo) => !combo.operation || !isCustomApiCall(combo.operation))
		.map((combo) => ({ combo, properties: getPropertiesForCombination(node, combo) }));
	return sections.length > 0 ? sections : [{ properties: node.properties }];
}

/** The `Params` type of one section. */
function renderParamsType(typeName: string, section: DefinitionSection): string[] {
	const members: string[] = [];

	// Discriminator literal fields for this combo.
	for (const [key, value] of Object.entries(section.combo ?? {})) {
		if (value !== undefined) members.push(`${TAB}${key}: ${quote(value)}`);
	}

	// Merge same-named declarations (e.g. several `options` collections, or UX
	// forks like BigQuery's sqlQuery), so that each name has one member.
	for (const prop of mergeCollectionProperties(section.properties)) {
		const propLine = generatePropertyLine(prop, isPropertyOptional(prop), section.combo);
		if (propLine) members.push(propLine);
	}

	return members.length > 0 ? [`type ${typeName} = {`, ...members, '}'] : [`type ${typeName} = {}`];
}

/**
 * The `OutputItem` types of one section. Builder agents use them to write
 * `$json.field` expressions for the nodes that follow.
 */
function renderOutputTypes(prefix: string, section: DefinitionSection): string[] {
	if (!section.schema) return [];

	// The name says that the type is one output item, the `$json` of an expression.
	const typeName = `${prefix}OutputItem`;
	const outputType = jsonSchemaToTypeScript(section.schema, 0, true);
	const variants = resolveParameterVariants(section.properties, section.variantSchemas ?? []);
	if (!variants) return [`type ${typeName} = ${outputType}`];

	// The output shape depends on one parameter. The plain schema describes
	// the default value of that parameter.
	const lines = [
		`// when ${variants.param}=${variants.defaultValue} (default)`,
		`type ${typeName} = ${outputType}`,
	];
	for (const { value, schema } of variants.others) {
		const suffix = `${toPascalCase(variants.param)}${parameterValueSuffix(variants.valueType, value)}`;
		lines.push(
			`// when ${variants.param}=${value}`,
			`type ${typeName}${suffix} = ${jsonSchemaToTypeScript(schema, 0, true)}`,
		);
	}
	return lines;
}

/** Credential keys that the node accepts. A key with `?` is optional. */
function credentialKeys(node: NodeTypeDescription): string[] {
	const keys = new Map<string, string>();
	for (const credential of node.credentials ?? []) {
		if (!keys.has(credential.name)) {
			keys.set(credential.name, `${credential.name}${credential.required ? '' : '?'}`);
		}
	}

	// The `genericAuthType` parameter selects one of the generic credentials.
	const hasGenericAuthType = node.properties.some(
		(p) => p.name === 'genericAuthType' && p.type === 'credentialsSelect',
	);
	if (hasGenericAuthType) {
		for (const name of GENERIC_AUTH_TYPE_VALUES) {
			if (!keys.has(name)) keys.set(name, `${name}?`);
		}
	}

	return [...keys.values()];
}

/**
 * The AI connection type that the node gives to its parent node, if any.
 * Nodes with dynamic outputs declare them per mode in `builderHint.outputs`.
 */
function getSubnodeOutputKind(
	node: NodeTypeDescription,
	combo?: DiscriminatorCombination,
): string | undefined {
	if (Array.isArray(node.outputs)) {
		return extractOutputTypes(node).find((type) => type in AI_TYPE_TO_SUBNODE_FIELD);
	}

	const declared = getNodeBuilderHint(node)?.outputs ?? {};
	for (const [type, config] of Object.entries(declared)) {
		if (!(type in AI_TYPE_TO_SUBNODE_FIELD)) continue;
		const show = Object.entries(config.displayOptions?.show ?? {});
		// Without a combination, an output that depends on a parameter is unknown.
		if (show.length > 0 && !combo) continue;
		if (show.every(([key, values]) => combo?.[key] === undefined || values.includes(combo[key]))) {
			return type;
		}
	}
	return undefined;
}

/** `{ model (one or array), memory?, tools? (array) }` — a slot with `?` is optional. */
function formatSubnodeSlots(aiInputTypes: AIInputTypeInfo[]): string | undefined {
	const slots = aiInputTypes.flatMap((aiInput) => {
		const field = AI_TYPE_TO_SUBNODE_FIELD[aiInput.type];
		if (!field) return [];
		const shape = field.isArray ? ' (array)' : field.canBeMultiple ? ' (one or array)' : '';
		return [`${field.fieldName}${aiInput.required ? '' : '?'}${shape}`];
	});
	return slots.length > 0 ? `{ ${slots.join(', ')} }` : undefined;
}

/** A comment line for each sub-node slot that the node takes only on a condition. */
function subnodeConditionLines(aiInputTypes: AIInputTypeInfo[]): string[] {
	return aiInputTypes.flatMap((aiInput) => {
		const field = AI_TYPE_TO_SUBNODE_FIELD[aiInput.type];
		const { show, hide } = aiInput.displayOptions ?? {};
		const hasShow = show !== undefined && Object.keys(show).length > 0;
		const hasHide = hide !== undefined && Object.keys(hide).length > 0;
		if (!field || (!hasShow && !hasHide)) return [];
		return commentLines(
			[
				`subnodes.${field.fieldName}`,
				hasShow ? `@displayOptions.show ${formatConditions(show)}` : undefined,
				hasHide ? `@displayOptions.hide ${formatConditions(hide)}` : undefined,
			],
			'',
		);
	});
}

/**
 * The line that shows the SDK call to copy, for example
 * `// node('gmail', name, params, { credentials: { gmailOAuth2 | googleApi } })`.
 */
function renderUsageLine(
	node: NodeTypeDescription,
	version: number,
	aiInputTypes: AIInputTypeInfo[],
	combo: DiscriminatorCombination | undefined,
	latestVersion: number,
): string {
	const fixedFactory = FIXED_TYPE_FACTORIES[node.name];
	const subnodeKind = getSubnodeOutputKind(node, combo);
	const factory =
		fixedFactory ??
		(subnodeKind ? AI_TYPE_TO_SUBNODE_FIELD[subnodeKind].factory : undefined) ??
		(isTriggerNode(node) ? 'trigger' : 'node');

	const args = [...(fixedFactory ? [] : [quote(shortenNodeType(node.name))]), 'name', 'params'];

	const options: string[] = [];
	if (version < latestVersion) options.push(`version: ${version}`);
	const credentials = credentialKeys(node);
	if (credentials.length > 0) options.push(`credentials: { ${credentials.join(' | ')} }`);
	const slots = formatSubnodeSlots(aiInputTypes);
	if (slots) options.push(`subnodes: ${slots}`);
	if (options.length > 0) args.push(`{ ${options.join(', ')} }`);

	return `// ${factory}(${args.join(', ')})`;
}

/**
 * Render the definition of one node version.
 *
 * With one section the types are `Params` and `OutputItem`. With several
 * sections (a node with discriminators in one file) each section has its own
 * type names, such as `MessageSendParams`.
 *
 * @param node The node, with the properties of this version only
 * @param options.includeNodeHint Add the node-level builder hint to the header.
 *   The definition files on disk do not have it: the node search returns it.
 */
function renderDefinition(
	node: NodeTypeDescription,
	version: number,
	sections: DefinitionSection[],
	options: DefinitionOptions & { includeNodeHint?: boolean } = {},
): string {
	const single = sections.length === 1 ? sections[0] : undefined;
	const combo = single?.combo;
	const latestVersion = options.latestVersion ?? version;

	// Line 1: what the file describes.
	let title = `// ${node.displayName} v${version}`;
	const summary = cleanText(
		(combo ? findCombinationDescription(node, combo, version) : node.description) ?? '',
	).replace(/\n/g, ' ');
	if (combo) title += ` — ${describeCombination(combo)}`;
	if (summary) title += combo ? `: ${summary}` : ` — ${summary}`;
	const header = [title];

	// A hidden node is retired. On-disk generation skips it, so this only lands
	// on a definition synthesized at run time. Keep it above the usage line:
	// the reader must see it before it reads the parameters.
	if (node.hidden) header.push(`// @deprecated ${NODE_DEPRECATION_NOTICE}`);

	// Line 2: the call to copy.
	const aiInputTypes = extractAIInputTypesFromBuilderHint(node, combo);
	header.push(renderUsageLine(node, version, aiInputTypes, combo, latestVersion));
	if (node.usableAsTool) {
		// A node that an AI agent can call has a tool variant with the same parameters.
		header.push(`// As AI tool: tool(${quote(`${shortenNodeType(node.name)}Tool`)}, ...)`);
	}
	header.push(...subnodeConditionLines(aiInputTypes));

	// Variations with `displayOptions` go to the section that they match.
	if (options.includeNodeHint) {
		const searchHint = getNodeBuilderHint(node)?.searchHint;
		if (searchHint) header.push(...commentLines([`@builderHint ${cleanText(searchHint)}`], ''));
		header.push(...extraTypeDefLines(node));
	}

	const blocks = sections.map((section) => {
		const lines: string[] = [];
		if (section.combo && !single) {
			const description = cleanText(
				findCombinationDescription(node, section.combo, version) ?? '',
			).replace(/\n/g, ' ');
			lines.push(
				...commentLines(
					[`${describeCombination(section.combo)}${description ? `: ${description}` : ''}`],
					'',
				),
			);
		}
		if (section.combo) lines.push(...extraTypeDefLines(node, section.combo));
		const prefix = single ? '' : combinationTypePrefix(section.combo);
		lines.push(...renderParamsType(`${prefix}Params`, section));
		lines.push(...renderOutputTypes(prefix, section));
		return lines.join('\n');
	});

	const { helpers, body } = addHelperTypes(blocks.join('\n\n'), node.name, version);
	// An empty line keeps the comment of the first of several sections apart from the header.
	return [...header, ...helpers, ...(single ? [] : ['']), body].join('\n');
}

/**
 * Generate the parameter types of a node: `Params`, or one type for each
 * discriminator combination.
 */
export function generateDiscriminatedUnion(node: NodeTypeDescription): string {
	const sections = buildSections(node);
	const isSingle = sections.length === 1;
	return sections
		.map((section) => {
			const prefix = isSingle ? '' : combinationTypePrefix(section.combo);
			return [
				...(section.combo ? extraTypeDefLines(node, section.combo) : []),
				...renderParamsType(`${prefix}Params`, section),
			].join('\n');
		})
		.join('\n\n');
}

/**
 * Generate a single property line for a parameter type, with its comment.
 *
 * `depth` is the nesting depth of the line that the property is on.
 */
export function generatePropertyLine(
	prop: NodeProperty,
	optional: boolean,
	discriminatorContext?: DiscriminatorCombination,
	depth = 1,
): string {
	// Steer generic-auth selection at the moment the model reads this type: a
	// bare union invites httpBearerAuth for any provider documenting
	// `Authorization: Bearer <token>`. A node that has a builder hint of its
	// own already says this.
	if (
		prop.type === 'credentialsSelect' &&
		prop.name === 'genericAuthType' &&
		!prop.description &&
		!prop.builderHint?.propertyHint
	) {
		prop = {
			...prop,
			description:
				'For NEW credentials prefer \'httpTemplatedCustomAuth\' whenever the auth fits header/query/body values — `Authorization: Bearer <token>` becomes the template {"headers":{"Authorization":"Bearer {{api_key}}"}}; do NOT use httpBearerAuth for it. Plain generic types are only for reusing an existing credential or for what a template cannot express (basic, digest, OAuth).',
		};
	}

	const tsType = mapPropertyType(prop, discriminatorContext, depth);
	if (!tsType) {
		return ''; // Skip this property
	}

	// A property that is required only while a displayOptions condition holds
	// cannot be required in the type: the other branch must omit it. The Zod
	// schema enforces the condition at run time; the comment documents it.
	const conditionallyRequired =
		!optional && hasResidualDisplayOptions(prop.displayOptions, discriminatorContext);

	const optionalMarker = optional || conditionallyRequired ? '?' : '';
	return memberLines(
		{
			comment: generatePropertyComment(prop, { discriminatorContext, conditionallyRequired }),
			declaration: `${quotePropertyName(prop.name)}${optionalMarker}: ${tsType}`,
		},
		TAB.repeat(depth),
	).join('\n');
}

// =============================================================================
// Version Handling
// =============================================================================

/**
 * Group nodes by their properties (versions with identical props grouped together)
 */
export function groupVersionsByProperties(nodes: NodeTypeDescription[]): VersionGroup[] {
	const groups: VersionGroup[] = [];

	for (const node of nodes) {
		const versions = Array.isArray(node.version) ? node.version : [node.version];
		const propsHash = JSON.stringify(node.properties.map((p) => p.name).sort());

		// Find existing group with same properties
		const existing = groups.find(
			(g) => JSON.stringify(g.properties.map((p) => p.name).sort()) === propsHash,
		);

		if (existing) {
			existing.versions.push(...versions);
			existing.highestVersion = Math.max(existing.highestVersion, ...versions);
		} else {
			groups.push({
				versions,
				highestVersion: Math.max(...versions),
				properties: node.properties,
			});
		}
	}

	return groups;
}

/**
 * Get the highest version from a version spec
 */
export function getHighestVersion(version: number | number[]): number {
	if (Array.isArray(version)) {
		return Math.max(...version);
	}
	return version;
}

/**
 * Convert version number to valid TypeScript identifier
 */
export function versionToTypeName(version: number): string {
	return `V${String(version).replace('.', '')}`;
}

// =============================================================================
// File Generation
// =============================================================================

/**
 * Convert node name to valid file name
 */
export function nodeNameToFileName(nodeName: string): string {
	// n8n-nodes-base.httpRequest -> httpRequest
	// @n8n/n8n-nodes-langchain.lmChatOpenAi -> lmChatOpenAi
	const parts = nodeName.split('.');
	return parts[parts.length - 1];
}

/**
 * Get package name from node type
 */
export function getPackageName(nodeName: string): string {
	// n8n-nodes-base.httpRequest -> n8n-nodes-base
	// @n8n/n8n-nodes-langchain.agent -> n8n-nodes-langchain
	const parts = nodeName.split('.');
	const pkg = parts[0];
	// Handle @n8n/ prefix
	if (pkg.startsWith('@n8n/')) {
		return pkg.replace('@n8n/', '');
	}
	return pkg;
}

/**
 * Convert string to PascalCase
 */
function toPascalCase(str: string): string {
	return str
		.replace(/[-_]+/g, ' ')
		.replace(/\./g, ' ')
		.split(' ')
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join('');
}

/**
 * Convert string to snake_case (lowercase with underscores)
 * Used for folder/file naming in split type structure
 */
function toSnakeCase(str: string): string {
	return str
		.replace(/([A-Z])/g, '_$1')
		.toLowerCase()
		.replace(/^_/, '')
		.replace(/[-\s]+/g, '_');
}

/**
 * Build discriminator path from a combination
 * Examples:
 *   { resource: 'ticket', operation: 'get' } -> 'resource_ticket/operation_get'
 *   { mode: 'runOnceForAllItems' } -> 'mode_run_once_for_all_items'
 *   { authentication: 'oauth2' } -> 'authentication_oauth2'
 */
export function buildDiscriminatorPath(combo: DiscriminatorCombination): string {
	const parts: string[] = [];

	// Handle resource/operation pattern (nested directories)
	if (combo.resource && combo.operation) {
		parts.push(`resource_${toSnakeCase(combo.resource)}`);
		parts.push(`operation_${toSnakeCase(combo.operation)}`);
		return parts.join('/');
	}

	// Handle single discriminators (flat files)
	for (const [key, value] of Object.entries(combo)) {
		if (value !== undefined) {
			parts.push(`${key}_${toSnakeCase(value)}`);
		}
	}

	return parts.join('/');
}

/**
 * Check if a node uses ANY discriminator pattern that benefits from splitting
 * Only returns true for: resource/operation, mode
 * Does NOT split for: trigger, authentication, agent, promptType (these don't benefit from splitting)
 */
export function hasDiscriminatorPattern(node: NodeTypeDescription): boolean {
	const combinations = extractDiscriminatorCombinations(node);
	if (combinations.length === 0) {
		return false;
	}

	// Check the first combination to see what kind of discriminators it has
	const first = combinations[0];

	// Resource/operation pattern
	if (first.resource !== undefined && first.operation !== undefined) {
		return true;
	}

	// Mode pattern
	if (first.mode !== undefined) {
		return true;
	}

	// Other discriminators don't benefit from splitting
	return false;
}

/**
 * Represents the discriminator tree structure for a node version
 * Used for generating index files at different levels
 */
export interface DiscriminatorTree {
	/** Type of discriminator pattern: 'resource_operation' or 'single' (mode, auth, etc.) */
	type: 'resource_operation' | 'single';
	/** For resource_operation: map of resource -> operations */
	resources?: Map<string, string[]>;
	/** For single discriminators: discriminator name and its values */
	discriminatorName?: string;
	discriminatorValues?: string[];
}

/**
 * Build a discriminator tree from combinations
 */
export function buildDiscriminatorTree(
	combinations: DiscriminatorCombination[],
): DiscriminatorTree {
	if (combinations.length === 0) {
		return { type: 'single' };
	}

	const first = combinations[0];

	// Resource/operation pattern
	if (first.resource !== undefined && first.operation !== undefined) {
		const resources = new Map<string, string[]>();
		for (const combo of combinations) {
			if (combo.resource && combo.operation) {
				if (!resources.has(combo.resource)) {
					resources.set(combo.resource, []);
				}
				resources.get(combo.resource)!.push(combo.operation);
			}
		}
		return { type: 'resource_operation', resources };
	}

	// Single discriminator pattern
	const discName = Object.keys(first).find((k) => first[k] !== undefined);
	if (discName) {
		const values = combinations.map((c) => c[discName]!).filter(Boolean);
		return {
			type: 'single',
			discriminatorName: discName,
			discriminatorValues: [...new Set(values)],
		};
	}

	return { type: 'single' };
}

/**
 * The parameter that selects between several output shapes of one operation,
 * with the shape for each of its values.
 */
type ParameterValueType = 'boolean' | 'number' | 'string';

interface ParameterVariants {
	param: string;
	/** Primitive type of the parameter values: it decides the literal and expression types. */
	valueType: ParameterValueType;
	/** The value used when the parameter is absent. The plain schema describes it. */
	defaultValue: string;
	others: Array<{ value: string; schema: JsonSchema }>;
}

/** `simple-false` → parameter `simple`, value `false`. */
function parseParameterVariant(variant: string): { param: string; value: string } | undefined {
	const separator = variant.indexOf('-');
	if (separator <= 0) return undefined;
	return { param: variant.slice(0, separator), value: variant.slice(separator + 1) };
}

/**
 * Turn the variant schemas of an operation into one `ParameterVariants`, or
 * undefined when they cannot be typed: no plain schema, several parameters,
 * a parameter the node does not have, or no default to attach the plain schema to.
 */
function resolveParameterVariants(
	props: NodeProperty[],
	variantSchemas: OutputSchema[],
): ParameterVariants | undefined {
	const parsed = variantSchemas.map((s) => ({
		...parseParameterVariant(s.variant ?? ''),
		schema: s.schema,
	}));
	const param = parsed[0]?.param;
	if (!param || parsed.some((entry) => entry.param !== param || entry.value === undefined)) {
		return undefined;
	}

	const property = props.find((p) => p.name === param);
	const valueType = property ? getParameterValueType(property) : undefined;
	if (!property || !valueType) return undefined;

	const defaultValue = String(property.default);
	const others = parsed.map((entry) => ({ value: entry.value!, schema: entry.schema }));
	if (
		others.some((entry) => entry.value === defaultValue || !isTypeSafeValue(valueType, entry.value))
	) {
		return undefined;
	}

	const suffixes = [defaultValue, ...others.map((entry) => entry.value)].map((value) =>
		parameterValueSuffix(valueType, value),
	);
	if (new Set(suffixes).size !== suffixes.length) return undefined;

	return {
		param,
		valueType,
		defaultValue,
		others: others.sort((a, b) => a.value.localeCompare(b.value)),
	};
}

/** The value type of a boolean parameter, or of an options parameter whose default is a string, number or boolean. */
function getParameterValueType(property: NodeProperty): ParameterValueType | undefined {
	if (property.type === 'boolean') {
		return typeof property.default === 'boolean' ? 'boolean' : undefined;
	}
	if (property.type !== 'options') return undefined;
	if (typeof property.default === 'number') return 'number';
	if (typeof property.default === 'boolean') return 'boolean';
	return typeof property.default === 'string' ? 'string' : undefined;
}

/**
 * The part of a type name that stands for a parameter value. Signs and decimal
 * points get words, because `toPascalCase` drops them and `-1` and `1` would
 * share a name.
 */
function parameterValueSuffix(valueType: ParameterValueType, value: string): string {
	if (valueType === 'number') return value.replace('-', 'Minus').replace('.', 'Point');
	return toPascalCase(value);
}

/** A value comes from a file name, so it must be a valid literal of its type and safe to emit. */
function isTypeSafeValue(valueType: ParameterValueType, value: string): boolean {
	if (valueType === 'boolean') return value === 'true' || value === 'false';
	if (valueType === 'number')
		return Number.isFinite(Number(value)) && String(Number(value)) === value;
	return /^[\w-]+$/.test(value);
}

/**
 * Generate the definition file of one resource/operation (or mode) combination.
 *
 * @param node The node type description
 * @param version The specific version number
 * @param combo The discriminator combination (e.g., { resource: 'ticket', operation: 'get' })
 * @param props Properties applicable to this combination
 * @param schema Optional JSON schema for output type
 */
export function generateDiscriminatorFile(
	node: NodeTypeDescription,
	version: number,
	combo: DiscriminatorCombination,
	props: NodeProperty[],
	schema?: JsonSchema,
	options: DefinitionOptions & { variantSchemas?: OutputSchema[] } = {},
): string {
	return renderDefinition(
		node,
		version,
		[{ combo, properties: props, schema, variantSchemas: options.variantSchemas }],
		{ latestVersion: options.latestVersion ?? latestKnownVersion(node) },
	);
}

/**
 * Plan the file structure for a split version directory
 * Returns a Map of relative file paths to their content
 * This separates the file structure planning from actual filesystem writing
 *
 * The plan has no `index.ts` files. The node lookup lists the directories and
 * reads the definition files by name, so an index would only add files.
 *
 * @param node The node type description
 * @param version The specific version number
 * @returns Map of relative path -> file content
 */
export function planSplitVersionFiles(
	node: NodeTypeDescription,
	version: number,
	options: DefinitionOptions = {},
): Map<string, string> {
	const files = new Map<string, string>();
	const latestVersion = options.latestVersion ?? latestKnownVersion(node);

	// Get discriminator combinations
	const combinations = extractDiscriminatorCombinations(node);
	const tree = buildDiscriminatorTree(combinations);

	// Discover output schemas for this node/version
	const outputSchemas = discoverSchemasForNode(node.name, version, node.schemaPath);

	// Each discriminator file is self-contained

	if (tree.type === 'resource_operation' && tree.resources) {
		// Resource/operation pattern: nested directories
		for (const [resource, operations] of tree.resources) {
			const resourceDir = `resource_${toSnakeCase(resource)}`;

			// Generate operation files within resource directory
			for (const operation of operations) {
				// Skip Custom API Call operations - they don't have fixed schemas
				if (isCustomApiCall(operation)) continue;

				const combo = { resource, operation };
				// Filter properties by version before getting combination-specific props
				const versionFilteredProps = filterPropertiesForVersion(node.properties, version);
				const nodeForCombination = { ...node, properties: versionFilteredProps };
				const props = getPropertiesForCombination(nodeForCombination, combo);
				const fileName = `operation_${toSnakeCase(operation)}.ts`;
				const filePath = `${resourceDir}/${fileName}`;

				// Find matching output schema for this resource/operation
				const matchingSchema = findSchemaForOperation(outputSchemas, resource, operation);

				const content = generateDiscriminatorFile(
					node,
					version,
					combo,
					props,
					matchingSchema?.schema,
					{
						latestVersion,
						variantSchemas: findVariantSchemasForOperation(outputSchemas, resource, operation),
					},
				);
				files.set(filePath, content);
			}
		}
	} else if (tree.type === 'single' && tree.discriminatorName && tree.discriminatorValues) {
		// Single discriminator pattern (mode, etc.): flat files
		const discName = tree.discriminatorName;

		for (const value of tree.discriminatorValues) {
			const combo: DiscriminatorCombination = { [discName]: value };
			// Filter properties by version before getting combination-specific props
			const versionFilteredProps = filterPropertiesForVersion(node.properties, version);
			const nodeForCombination = { ...node, properties: versionFilteredProps };
			const props = getPropertiesForCombination(nodeForCombination, combo);
			const fileName = `${discName}_${toSnakeCase(value)}.ts`;

			const content = generateDiscriminatorFile(node, version, combo, props, undefined, {
				latestVersion,
			});
			files.set(fileName, content);
		}
	}

	// Generate Zod schema files alongside type files
	const schemaFiles = planSplitVersionSchemaFiles(node, version);
	for (const [path, content] of schemaFiles) {
		files.set(path, content);
	}

	return files;
}

/**
 * Check if node is a trigger.
 *
 * A node in the `trigger` group is a trigger. That also covers triggers with
 * dynamic or no outputs (Webhook, MCP Server Trigger).
 *
 * For other nodes: triggers produce main data without consuming any. They
 * emit on the `main` output and have no `main` input. AI sub-tool nodes
 * (mcpClientTool, `*Tool` variants, etc.) also have no `main` input, but they
 * emit on `ai_tool` rather than `main`, so the outputs are checked too. Inputs
 * that are an expression (AI Agent, Merge) are unknown, not absent.
 */
function isTriggerNode(node: NodeTypeDescription): boolean {
	if (Array.isArray(node.group) && node.group.includes('trigger')) return true;
	return (
		Array.isArray(node.inputs) && hasMainConnection(node.outputs) && !hasMainConnection(node.inputs)
	);
}

function hasMainConnection(connections: NodeTypeDescription['inputs']): boolean {
	if (!Array.isArray(connections)) return false;
	return connections.some((connection) =>
		typeof connection === 'string' ? connection === 'main' : connection.type === 'main',
	);
}

/**
 * Convert version number to valid filename (lowercase)
 */
export function versionToFileName(version: number): string {
	return `v${String(version).replace('.', '')}`;
}

/**
 * A section for each discriminator combination of a node version, with the
 * output schema of each. A node without discriminators uses the root-level
 * schema file (resource === '').
 */
function buildSectionsWithSchemas(
	node: NodeTypeDescription,
	outputSchemas: OutputSchema[],
): DefinitionSection[] {
	return buildSections(node).map((section) => {
		const { resource, operation } = section.combo ?? {};
		if (resource && operation) {
			return {
				...section,
				schema: findSchemaForOperation(outputSchemas, resource, operation)?.schema,
				variantSchemas: findVariantSchemasForOperation(outputSchemas, resource, operation),
			};
		}
		if (!resource && !operation) {
			return { ...section, schema: outputSchemas.find((s) => s.resource === '')?.schema };
		}
		return section;
	});
}

/**
 * Generate the definition file for a single specific version of a node.
 * This creates files like v3.ts, v31.ts, v34.ts containing only that version.
 * Properties are filtered to only include those that apply to the specific version.
 *
 * The file has:
 * - A header with the SDK call to copy, the credentials and the sub-node slots
 * - The parameters as one type (or one type for each resource/operation)
 * - The output type (from JSON schemas if available)
 *
 * @param node The node type description
 * @param specificVersion The specific version number to generate for
 */
export function generateSingleVersionTypeFile(
	node: NodeTypeDescription,
	specificVersion: number,
	options: DefinitionOptions = {},
): string {
	// Create a description with only the properties of this version
	const filteredNode: NodeTypeDescription = {
		...node,
		properties: filterPropertiesForVersion(node.properties, specificVersion),
		version: specificVersion, // Single version for this file
	};

	// Discover output schemas for this node/version
	const outputSchemas = discoverSchemasForNode(node.name, specificVersion, node.schemaPath);

	return renderDefinition(
		filteredNode,
		specificVersion,
		buildSectionsWithSchemas(filteredNode, outputSchemas),
		{ latestVersion: options.latestVersion ?? latestKnownVersion(node) },
	);
}

/**
 * Generate the complete definition of a node in one text, from one description
 * or from several version entries of the same node.
 *
 * This is the run-time path for nodes that have no definition files on disk:
 * community nodes, custom nodes and MCP registry nodes. Each entry describes
 * its highest version. A node with resource/operation or mode discriminators
 * gets one parameter type for each combination.
 */
export function generateNodeTypeFile(nodes: NodeTypeDescription | NodeTypeDescription[]): string {
	const entries = Array.isArray(nodes) ? nodes : [nodes];
	const latestVersion = Math.max(...entries.map(latestKnownVersion));

	return [...entries]
		.sort((a, b) => getHighestVersion(b.version) - getHighestVersion(a.version))
		.map((entry) => {
			const version = getHighestVersion(entry.version);
			const filteredNode: NodeTypeDescription = {
				...entry,
				properties: filterPropertiesForVersion(entry.properties, version),
			};
			return renderDefinition(filteredNode, version, buildSections(filteredNode), {
				latestVersion,
				includeNodeHint: true,
			});
		})
		.join('\n\n');
}

// =============================================================================
// Subnode Union Type Generation
// =============================================================================

/**
 * AI subnode output types and their corresponding union type names and factory functions
 */
const AI_SUBNODE_TYPES: Array<{
	outputType: string;
	unionTypeName: string;
	factoryName: string;
}> = [
	{
		outputType: 'ai_languageModel',
		unionTypeName: 'ValidLanguageModelType',
		factoryName: 'languageModel',
	},
	{ outputType: 'ai_memory', unionTypeName: 'ValidMemoryType', factoryName: 'memory' },
	{ outputType: 'ai_tool', unionTypeName: 'ValidToolType', factoryName: 'tool' },
	{
		outputType: 'ai_outputParser',
		unionTypeName: 'ValidOutputParserType',
		factoryName: 'outputParser',
	},
	{ outputType: 'ai_embedding', unionTypeName: 'ValidEmbeddingType', factoryName: 'embedding' },
	{
		outputType: 'ai_vectorStore',
		unionTypeName: 'ValidVectorStoreType',
		factoryName: 'vectorStore',
	},
	{ outputType: 'ai_retriever', unionTypeName: 'ValidRetrieverType', factoryName: 'retriever' },
	{
		outputType: 'ai_document',
		unionTypeName: 'ValidDocumentLoaderType',
		factoryName: 'documentLoader',
	},
	{
		outputType: 'ai_textSplitter',
		unionTypeName: 'ValidTextSplitterType',
		factoryName: 'textSplitter',
	},
];

// =============================================================================
// AI Input Type Extraction and Narrowed Subnode Config Generation
// =============================================================================

export interface AIInputTypeInfo {
	type: string;
	required: boolean;
	displayOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
}

// Types for builderHint.inputs
interface BuilderHintInput {
	required?: boolean;
	displayOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
}

interface NodeBuilderHint {
	searchHint?: string;
	relatedNodes?: Array<{ nodeType: string; relationHint: string }>;
	inputs?: Record<string, BuilderHintInput>;
	/** Connection types of a node whose outputs depend on a parameter, such as `mode`. */
	outputs?: Record<string, BuilderHintInput>;
	/**
	 * Multi-line content (typically code examples wrapped in `<patterns>...</patterns>`)
	 * emitted into the generated `.d.ts` but NOT surfaced in
	 * `nodes(action="search")` results. Each variation may carry `displayOptions`
	 * so per-mode / per-resource / per-operation examples land only in their
	 * corresponding narrowed type. Variations with no `displayOptions` emit
	 * once at the file-level node header.
	 */
	extraTypeDefContent?: BuilderHintVariation[];
}

/**
 * Extract AI input types from a node definition.
 * Handles both static array inputs and dynamic expression inputs.
 *
 * @param node The node type description
 * @returns Array of AI input types with required status (e.g., [{ type: 'ai_languageModel', required: true }])
 */
export function extractAIInputTypes(node: NodeTypeDescription): AIInputTypeInfo[] {
	const inputs = node.inputs;
	// Use Map to track type -> required status (true if ANY input of that type is required)
	const aiTypes: Map<string, boolean> = new Map();

	// Handle string inputs (expression format like "={{ ... }}")
	if (typeof inputs === 'string') {
		// Extract ai_* types from the expression string using regex
		// For expression inputs, we also try to extract required status
		const aiTypeRegex = /["']ai_(\w+)["']/g;
		let match;
		while ((match = aiTypeRegex.exec(inputs)) !== null) {
			const aiType = `ai_${match[1]}`;
			// Check if this type has required: true in the expression
			// Look for pattern like: { type: "ai_languageModel", ... required: true }
			const requiredRegex = new RegExp(
				`\\{[^}]*type:\\s*["']${aiType}["'][^}]*required:\\s*true[^}]*\\}`,
				'g',
			);
			const isRequired = requiredRegex.test(inputs);
			// Only update if not already set to true (any required input makes it required)
			if (!aiTypes.has(aiType) || isRequired) {
				aiTypes.set(aiType, isRequired);
			}
		}
		return [...aiTypes.entries()].map(([type, required]) => ({ type, required }));
	}

	// Handle array inputs
	if (!Array.isArray(inputs)) {
		return [];
	}

	for (const input of inputs) {
		let inputType: string | undefined;
		let isRequired = false;

		if (typeof input === 'string') {
			inputType = input;
		} else if (typeof input === 'object' && input !== null && 'type' in input) {
			inputType = input.type;
			// Extract required status from object input
			if ('required' in input && input.required === true) {
				isRequired = true;
			}
		}

		// Only include AI input types (starting with 'ai_')
		if (inputType?.startsWith('ai_')) {
			// If any input of this type is required, mark it as required
			const existingRequired = aiTypes.get(inputType) ?? false;
			aiTypes.set(inputType, existingRequired || isRequired);
		}
	}

	return [...aiTypes.entries()].map(([type, required]) => ({ type, required }));
}

/**
 * Extract AI input types from builderHint.inputs when available.
 * Falls back to extractAIInputTypes when no builderHint is present.
 *
 * This function:
 * - Uses builderHint.inputs for explicit subnode configuration
 * - Filters subnodes based on discriminator combo (mode, resource, operation)
 * - Strips discriminator keys from displayOptions (they're used for filtering)
 * - Preserves non-discriminator displayOptions for JSDoc generation
 *
 * @param node The node type description
 * @param combo Optional discriminator combination for filtering
 * @returns Array of AI input types with required status and displayOptions
 */
export function extractAIInputTypesFromBuilderHint(
	node: NodeTypeDescription,
	combo?: DiscriminatorCombination,
): AIInputTypeInfo[] {
	// builderHint is an extended property not yet in the official type definition
	const nodeWithBuilderHint = node as NodeTypeDescription & { builderHint?: NodeBuilderHint };
	const builderHint = nodeWithBuilderHint.builderHint;
	if (!builderHint?.inputs) {
		// Fall back to existing extraction, but mark all as optional
		// since we can't reliably determine required status from expressions
		return extractAIInputTypes(node).map((input) => ({
			...input,
			required: false,
		}));
	}

	const result: AIInputTypeInfo[] = [];

	for (const [inputType, config] of Object.entries(builderHint.inputs)) {
		if (!inputType.startsWith('ai_')) continue;

		// Check if this input applies to the current discriminator combo
		if (combo && config.displayOptions?.show) {
			let applies = true;
			for (const [key, values] of Object.entries(config.displayOptions.show)) {
				if (DISCRIMINATOR_FIELDS.includes(key) && combo[key as keyof DiscriminatorCombination]) {
					// This is a discriminator check
					const comboValue = combo[key as keyof DiscriminatorCombination];
					if (!values.includes(comboValue)) {
						applies = false;
						break;
					}
				}
			}
			if (!applies) continue;
		}

		// Determine if required (default to false for safety)
		const isRequired = config.required === true;

		// Extract non-discriminator displayOptions for JSDoc
		const nonDiscriminatorOptions = getNonDiscriminatorDisplayOptions(config.displayOptions);

		const aiInput: AIInputTypeInfo = {
			type: inputType,
			required: isRequired,
		};

		// Only add displayOptions if there are non-discriminator ones
		if (nonDiscriminatorOptions) {
			aiInput.displayOptions = nonDiscriminatorOptions;
		}

		result.push(aiInput);
	}

	return result;
}

/**
 * Extract non-discriminator displayOptions from a displayOptions object.
 * Discriminators (mode, resource, operation) are stripped as they're used for filtering.
 */
function getNonDiscriminatorDisplayOptions(
	displayOptions?: BuilderHintInput['displayOptions'],
): AIInputTypeInfo['displayOptions'] | undefined {
	if (!displayOptions) return undefined;

	const result: AIInputTypeInfo['displayOptions'] = {};

	if (displayOptions.show) {
		const filteredShow: Record<string, unknown[]> = {};
		for (const [key, values] of Object.entries(displayOptions.show)) {
			if (!DISCRIMINATOR_FIELDS.includes(key)) {
				filteredShow[key] = values;
			}
		}
		if (Object.keys(filteredShow).length > 0) {
			result.show = filteredShow;
		}
	}

	if (displayOptions.hide) {
		const filteredHide: Record<string, unknown[]> = {};
		for (const [key, values] of Object.entries(displayOptions.hide)) {
			if (!DISCRIMINATOR_FIELDS.includes(key)) {
				filteredHide[key] = values;
			}
		}
		if (Object.keys(filteredHide).length > 0) {
			result.hide = filteredHide;
		}
	}

	// Return undefined if empty
	if (!result.show && !result.hide) {
		return undefined;
	}

	return result;
}

/**
 * Extract output types from a node definition
 * @param node The node type description
 * @returns Array of output type strings (e.g., ['main'], ['ai_languageModel'])
 */
export function extractOutputTypes(node: NodeTypeDescription): string[] {
	const outputs = node.outputs;
	if (!Array.isArray(outputs)) {
		return [];
	}

	const outputTypes: string[] = [];
	for (const output of outputs) {
		if (typeof output === 'string') {
			outputTypes.push(output);
		} else if (typeof output === 'object' && output !== null && 'type' in output) {
			outputTypes.push(output.type);
		}
	}

	return outputTypes;
}

/**
 * Group nodes by their output types
 * @param nodes Array of node type descriptions
 * @returns Map of output type to array of node names
 */
export function groupNodesByOutputType(nodes: NodeTypeDescription[]): Record<string, string[]> {
	const grouped: Record<string, string[]> = {};

	for (const node of nodes) {
		const outputTypes = extractOutputTypes(node);
		for (const outputType of outputTypes) {
			if (!grouped[outputType]) {
				grouped[outputType] = [];
			}
			if (!grouped[outputType].includes(node.name)) {
				grouped[outputType].push(node.name);
			}
		}
	}

	return grouped;
}

/**
 * Generate union types for all AI subnode categories
 * @param nodes Array of node type descriptions
 * @returns TypeScript code with union type definitions
 */
export function generateSubnodeUnionTypes(nodes: NodeTypeDescription[]): string {
	const grouped = groupNodesByOutputType(nodes);
	const lines: string[] = [];

	for (const { outputType, unionTypeName, factoryName } of AI_SUBNODE_TYPES) {
		const nodeNames = grouped[outputType] ?? [];

		// JSDoc comment
		lines.push('/**');
		lines.push(` * Union of all valid ${outputType.replace('ai_', '')} node types.`);
		lines.push(` * Use with ${factoryName}() factory for type-safe subnode creation.`);
		lines.push(' */');

		if (nodeNames.length === 0) {
			// Empty category - use never type
			lines.push(`export type ${unionTypeName} = never;`);
		} else {
			// Generate union of literal types
			lines.push(`export type ${unionTypeName} =`);
			for (let i = 0; i < nodeNames.length; i++) {
				lines.push(`${INDENT}| '${nodeNames[i]}'`);
			}
			lines.push(`${INDENT};`);
		}

		lines.push('');
	}

	return lines.join('\n');
}

/**
 * Generate the complete subnodes.ts file with all union types
 * @param nodes Array of node type descriptions
 * @returns Complete TypeScript file content
 */
export function generateSubnodesFile(nodes: NodeTypeDescription[]): string {
	const lines: string[] = [];

	// File header
	lines.push('/**');
	lines.push(' * Generated Subnode Union Types');
	lines.push(' *');
	lines.push(' * This file is auto-generated by scripts/generate-types.ts');
	lines.push(' * Do not edit manually.');
	lines.push(' *');
	lines.push(' * These union types define valid node types for each subnode category.');
	lines.push(' * Use with the corresponding factory functions for type-safe subnode creation.');
	lines.push(' */');
	lines.push('');

	// Add union types
	lines.push(generateSubnodeUnionTypes(nodes));

	return lines.join('\n');
}

/**
 * Get the primary AI subnode output type for a node (if any)
 * @param node The node type description
 * @returns The AI subnode output type (e.g., 'ai_languageModel') or undefined
 */
export function getSubnodeOutputType(node: NodeTypeDescription): string | undefined {
	const outputTypes = extractOutputTypes(node);
	for (const outputType of outputTypes) {
		if (AI_SUBNODE_TYPES.some((t) => t.outputType === outputType)) {
			return outputType;
		}
	}
	return undefined;
}

// =============================================================================
// Node Loading
// =============================================================================

/**
 * Load node types from JSON file
 * @param jsonPath Path to the nodes.json file
 * @param packageName Package name to prefix node names with (e.g., 'n8n-nodes-base')
 */
export async function loadNodeTypes(
	jsonPath: string,
	packageName?: string,
): Promise<NodeTypeDescription[]> {
	const content = await fs.promises.readFile(jsonPath, 'utf-8');
	let nodes: NodeTypeDescription[];
	try {
		nodes = JSON.parse(content) as NodeTypeDescription[];
	} catch (error) {
		throw new Error(
			`Failed to parse node types from ${jsonPath}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	// If package name provided and node names don't have package prefix, add it
	if (packageName) {
		for (const node of nodes) {
			if (!node.name.includes('.')) {
				node.name = `${packageName}.${node.name}`;
			}
		}
	}

	return nodes;
}

/**
 * Convert a node to its tool variant.
 * Mirrors the logic from cli/src/load-nodes-and-credentials.ts convertNodeToAiTool()
 *
 * Tool variants:
 * - Have name ending with 'Tool'
 * - Have displayName ending with ' Tool'
 * - Have outputs set to ai_tool
 * - Have toolDescription property added (with required: true and default from node description)
 *
 * @param node The base node to convert
 * @returns The tool variant node, or null if node is not usable as tool
 */
function convertNodeToToolVariant(node: NodeTypeDescription): NodeTypeDescription | null {
	if (!node.usableAsTool) {
		return null;
	}

	// Deep copy to avoid mutating original
	const toolNode: NodeTypeDescription = deepCopy(node);

	// Update name and displayName
	toolNode.name = toolNode.name + 'Tool';
	toolNode.displayName = toolNode.displayName + ' Tool';

	// Set outputs to ai_tool
	toolNode.outputs = [{ type: 'ai_tool', displayName: 'Tool' }];

	// Clear inputs (tools don't have main input)
	toolNode.inputs = [];

	// Remove usableAsTool flag
	delete toolNode.usableAsTool;

	// Add toolDescription property if not already present
	const hasToolDescription = toolNode.properties.some((p) => p.name === 'toolDescription');
	if (!hasToolDescription) {
		const hasResource = toolNode.properties.some((p) => p.name === 'resource');
		const hasOperation = toolNode.properties.some((p) => p.name === 'operation');

		// Create toolDescription property
		const toolDescriptionProp: NodeProperty = {
			displayName: 'Description',
			name: 'toolDescription',
			type: 'string',
			default: toolNode.description ?? '',
			required: true,
			description:
				'Explain to the LLM what this tool does, a good, specific description would allow LLMs to produce expected results much more often',
		};

		// If node has resource/operation, add descriptionType selector and displayOptions
		if (hasResource || hasOperation) {
			const descriptionTypeProp: NodeProperty = {
				displayName: 'Tool Description',
				name: 'descriptionType',
				type: 'options',
				options: [
					{
						name: 'Set Automatically',
						value: 'auto',
						description: 'Automatically set based on resource and operation',
					},
					{
						name: 'Set Manually',
						value: 'manual',
						description: 'Manually set the description',
					},
				],
				default: 'auto',
			};

			// Add displayOptions to toolDescription
			toolDescriptionProp.displayOptions = {
				show: {
					descriptionType: ['manual'],
				},
			};

			// Insert at beginning of properties (after any notice/callout)
			const firstNonNoticeIdx = toolNode.properties.findIndex((p) => p.type !== 'notice');
			const insertIdx = firstNonNoticeIdx >= 0 ? firstNonNoticeIdx : 0;
			toolNode.properties.splice(insertIdx, 0, descriptionTypeProp, toolDescriptionProp);
		} else {
			// Insert toolDescription at beginning
			const firstNonNoticeIdx = toolNode.properties.findIndex((p) => p.type !== 'notice');
			const insertIdx = firstNonNoticeIdx >= 0 ? firstNonNoticeIdx : 0;
			toolNode.properties.splice(insertIdx, 0, toolDescriptionProp);
		}
	}

	return toolNode;
}

// =============================================================================
// Main Entry Point
// =============================================================================

/** Batch size for parallel file writes to avoid file descriptor exhaustion */
const WRITE_BATCH_SIZE = 100;

/**
 * Write files in parallel batches to stay within OS file descriptor limits.
 */
async function writeFilesInBatches(files: Array<{ path: string; content: string }>): Promise<void> {
	for (let i = 0; i < files.length; i += WRITE_BATCH_SIZE) {
		const batch = files.slice(i, i + WRITE_BATCH_SIZE);
		// eslint-disable-next-line @typescript-eslint/promise-function-async
		await Promise.all(batch.map((f) => fs.promises.writeFile(f.path, f.content)));
	}
}

/**
 * Generate version-specific definition files for a package
 * Creates directory structure: nodes/{package}/{nodeName}/v{version}.ts (or v{version}/)
 * Each individual version gets its own file or directory (for split structure) with filtered properties
 *
 * For nodes with resource/operation or mode discriminators, creates split structure:
 *   v1/
 *     resource_ticket/
 *       operation_get.ts
 *       ...
 *
 * For nodes without discriminators, creates flat files:
 *   v1.ts
 *   v2.ts
 */
async function generateVersionSpecificFiles(
	packageDir: string,
	_packageName: string,
	nodesByName: Map<string, NodeTypeDescription[]>,
): Promise<NodeTypeDescription[]> {
	const allNodes: NodeTypeDescription[] = [];

	// Phase 1: Pure computation — generate all file contents in memory
	const allDirs = new Set<string>();
	const allWrites: Array<{ path: string; content: string }> = [];
	// Track split plans that need their own directory creation + writes
	const splitPlans: Array<{ baseDir: string; plan: Map<string, string> }> = [];

	for (const [nodeName, nodes] of nodesByName) {
		try {
			const nodeDir = path.join(packageDir, nodeName);

			// Accumulate writes locally — only commit to allWrites on success
			const nodeWrites: Array<{ path: string; content: string }> = [];
			const nodeDirs = new Set<string>([nodeDir]);
			const nodeSplitPlans: Array<{ baseDir: string; plan: Map<string, string> }> = [];

			const versionToNode = new Map<number, NodeTypeDescription>();
			const allVersions: number[] = [];

			for (const node of nodes) {
				const versions = Array.isArray(node.version) ? node.version : [node.version];
				for (const version of versions) {
					if (!versionToNode.has(version)) {
						versionToNode.set(version, node);
						allVersions.push(version);
					}
				}
			}

			// The SDK uses the highest version when builder code gives none, so
			// only the definitions of the older versions name their version.
			const definitionOptions: DefinitionOptions = { latestVersion: Math.max(...allVersions) };

			for (const version of allVersions) {
				const sourceNode = versionToNode.get(version)!;
				const fileName = versionToFileName(version);

				if (hasDiscriminatorPattern(sourceNode)) {
					const versionDir = path.join(nodeDir, fileName);
					const plan = planSplitVersionFiles(sourceNode, version, definitionOptions);
					nodeSplitPlans.push({ baseDir: versionDir, plan });
				} else {
					const content = generateSingleVersionTypeFile(sourceNode, version, definitionOptions);
					nodeWrites.push({ path: path.join(nodeDir, `${fileName}.ts`), content });

					const schemaContent = generateSingleVersionSchemaFile(sourceNode, version);
					nodeWrites.push({
						path: path.join(nodeDir, `${fileName}.schema.js`),
						content: schemaContent,
					});
				}
			}

			// Commit: all generation succeeded for this node, merge into global arrays
			allWrites.push(...nodeWrites);
			for (const d of nodeDirs) allDirs.add(d);
			splitPlans.push(...nodeSplitPlans);
			allNodes.push(nodes[0]);
		} catch (error) {
			console.error(`  Error generating ${nodeName}:`, error);
		}
	}

	// Collect directories from split plans
	for (const { baseDir, plan } of splitPlans) {
		for (const [relativePath, content] of plan) {
			const fullPath = path.join(baseDir, relativePath);
			allDirs.add(path.dirname(fullPath));
			allWrites.push({ path: fullPath, content });
		}
	}

	// Phase 2: Create all directories in parallel
	// eslint-disable-next-line @typescript-eslint/promise-function-async
	await Promise.all([...allDirs].map((d) => fs.promises.mkdir(d, { recursive: true })));

	// Phase 3: Write all files in parallel batches
	await writeFilesInBatches(allWrites);

	return allNodes;
}

// =============================================================================
// Orchestration - Reusable generation logic
// =============================================================================

export interface GenerationOptions {
	nodes: NodeTypeDescription[];
	outputDir: string;
}

export interface GenerationResult {
	nodeCount: number;
}

/**
 * Orchestrate generation of node definition files (types + schemas) for a set of nodes.
 * This is the core reusable function used by both the dev-time script and build-time CLI.
 *
 * @param options.nodes - Array of node type descriptions to generate for
 * @param options.outputDir - Directory to write generated files to
 * @returns Result with count of nodes processed
 */
export async function orchestrateGeneration(options: GenerationOptions): Promise<GenerationResult> {
	return await withSchemaDirIndex(async () => await generateAll(options));
}

async function generateAll(options: GenerationOptions): Promise<GenerationResult> {
	const { nodes, outputDir } = options;

	// Group nodes by package, filtering hidden
	const nodesByPackage = new Map<string, Map<string, NodeTypeDescription[]>>();

	for (const node of nodes) {
		if (node.hidden) continue;

		const packageName = getPackageName(node.name);
		const fileName = nodeNameToFileName(node.name);

		if (!nodesByPackage.has(packageName)) {
			nodesByPackage.set(packageName, new Map());
		}

		const packageNodes = nodesByPackage.get(packageName)!;
		if (!packageNodes.has(fileName)) {
			packageNodes.set(fileName, []);
		}
		packageNodes.get(fileName)!.push(node);
	}

	const allNodes: NodeTypeDescription[] = [];

	// Generate files for each package, cleaning stale output first
	for (const [packageName, nodesByName] of nodesByPackage) {
		const packageDir = path.join(outputDir, 'nodes', packageName);
		await fs.promises.rm(packageDir, { recursive: true, force: true });
		const packageNodes = await generateVersionSpecificFiles(packageDir, packageName, nodesByName);
		allNodes.push(...packageNodes);
	}

	// Earlier generator versions wrote a root index of every node type. Nothing
	// reads it, so remove the one that an earlier run left behind.
	await fs.promises.rm(path.join(outputDir, 'index.ts'), { force: true });

	return { nodeCount: allNodes.length };
}

/**
 * Generate all types (dev-time script entry point).
 * Loads nodes from built packages and generates to the default output path.
 */
export async function generateTypes(): Promise<void> {
	console.log('Starting type generation...');

	const allNodes: NodeTypeDescription[] = [];

	// Load nodes-base
	if (fs.existsSync(NODES_BASE_TYPES)) {
		console.log(`Loading nodes from ${NODES_BASE_TYPES}...`);
		const nodesBase = await loadNodeTypes(NODES_BASE_TYPES, 'n8n-nodes-base');
		console.log(`  Found ${nodesBase.length} node entries in nodes-base`);
		allNodes.push(...groupAndAddToolVariants(nodesBase));
	} else {
		console.log(`Warning: ${NODES_BASE_TYPES} not found. Run 'pnpm build' in nodes-base first.`);
	}

	// Load nodes-langchain
	if (fs.existsSync(NODES_LANGCHAIN_TYPES)) {
		console.log(`Loading nodes from ${NODES_LANGCHAIN_TYPES}...`);
		const nodesLangchain = await loadNodeTypes(NODES_LANGCHAIN_TYPES, '@n8n/n8n-nodes-langchain');
		console.log(`  Found ${nodesLangchain.length} node entries in nodes-langchain`);
		allNodes.push(...groupAndAddToolVariants(nodesLangchain));
	} else {
		console.log(
			`Warning: ${NODES_LANGCHAIN_TYPES} not found. Run 'pnpm build' in nodes-langchain first.`,
		);
	}

	const result = await orchestrateGeneration({ nodes: allNodes, outputDir: DEV_OUTPUT_PATH });

	if (result.nodeCount === 0) {
		console.log("No nodes found. Run 'pnpm build' in nodes-base and nodes-langchain first.");
	} else {
		console.log(`Generated definitions for ${result.nodeCount} nodes`);
	}

	console.log('Type generation complete!');
}

/**
 * Takes raw loaded nodes and returns a flat array with tool variants added.
 * Filters hidden nodes.
 */
function groupAndAddToolVariants(nodes: NodeTypeDescription[]): NodeTypeDescription[] {
	const result: NodeTypeDescription[] = [];
	for (const node of nodes) {
		if (node.hidden) continue;
		result.push(node);

		const toolVariant = convertNodeToToolVariant(node);
		if (toolVariant) {
			result.push(toolVariant);
		}
	}
	return result;
}

// Run if called directly
if (require.main === module) {
	generateTypes().catch((error) => {
		console.error('Type generation failed:', error);
		process.exit(1);
	});
}
