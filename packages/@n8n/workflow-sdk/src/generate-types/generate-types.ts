/**
 * Type Generation Script
 *
 * Generates TypeScript types from n8n node definitions.
 *
 * This script reads node definitions from:
 * - packages/nodes-base/dist/types/nodes.json
 * - packages/@n8n/nodes-langchain/dist/types/nodes.json
 *
 * And generates typed interfaces with JSDoc documentation.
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
	generateSingleVersionSchemaFile,
	isPropertyOptional,
	planSplitVersionSchemaFiles,
} from './generate-zod-schemas';
import {
	buildDiscriminatorTree,
	DISPLAY_ONLY_PROPERTY_TYPES,
	extractAIInputTypesFromBuilderHint,
	extractDiscriminatorCombinations,
	filterPropertiesForVersion,
	getPropertiesForCombination,
	isCustomApiCall,
	narrowDisplayOptionsByDisabled,
	type AIInputTypeInfo,
	type BuilderHintVariation,
	type DiscriminatorCombination,
	type DiscriminatorTree,
	type NodeBuilderHint,
	type NodeProperty,
	type NodePropertyOption,
	type NodeTypeDescription,
} from './node-type-description';
import { NODE_DEPRECATION_NOTICE } from '../node-deprecation';
import { checkConditions } from '../validation/display-options';

export {
	buildDiscriminatorTree,
	extractAIInputTypes,
	extractAIInputTypesFromBuilderHint,
	extractDiscriminatorCombinations,
	filterPropertiesForVersion,
	getPropertiesForCombination,
	isCustomApiCall,
	narrowDisplayOptionsByDisabled,
	propertyAppliesToVersion,
	type AIInputTypeInfo,
	type BuilderHintVariation,
	type DiscriminatorCombination,
	type DiscriminatorTree,
	type NodeProperty,
	type NodePropertyOption,
	type NodeTypeDescription,
	type ParameterBuilderHint,
} from './node-type-description';

// =============================================================================
// Configuration
// =============================================================================

/** Indentation string for generated code (2 spaces per level) */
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

function buildNodeConfigType(
	paramsTypeName: string,
	options: {
		credentialsTypeName?: string;
		subnodeConfigTypeName?: string;
		subnodesRequired?: boolean;
	} = {},
): string {
	const parts = [`NodeConfig<${paramsTypeName}>`];

	if (options.credentialsTypeName) {
		parts.push(`{ credentials?: ${options.credentialsTypeName} }`);
	}

	if (options.subnodeConfigTypeName) {
		const optionalMark = options.subnodesRequired ? '' : '?';
		parts.push(`{ subnodes${optionalMark}: ${options.subnodeConfigTypeName} }`);
	}

	return parts.join(' & ');
}

/**
 * Runtime shape for `type: 'icon'` properties (see N8nIconPicker).
 * Values are stored as `{ type: 'icon' | 'emoji'; value: string }`.
 */
const ICON_TS_TYPE = "{ type: 'icon' | 'emoji'; value: string }";

/**
 * Runtime shape for `type: 'workflowSelector'` and `type: 'agentSelector'` properties.
 * Both hardcode two modes (`list` and `id`); see useResourceLocatorModes.ts.
 * Stored as an INodeParameterResourceLocator, or as an Expression string.
 */
const WORKFLOW_SELECTOR_TS_TYPE =
	"{ __rl: true; mode: 'list' | 'id'; value: string | number; cachedResultName?: string; cachedResultUrl?: string } | Expression<string>";

const ASSIGNMENT_TYPE_JSDOC = `/**
 * Assignment type determines how the value is interpreted.
 * - string: Direct string value or expression evaluating to string
 * - number: Direct number value or expression evaluating to number
 * - boolean: Direct boolean value or expression evaluating to boolean
 * - array: Expression that evaluates to an array, e.g. ={{ [1, 2, 3] }} or ={{ $json.items }}
 * - object: Expression that evaluates to a plain object (not an array — use the array type for arrays), e.g. ={{ { key: 'value' } }} or ={{ $json.data }}
 * - binary: Property name of binary data in the input item, or expression to access binary data from previous nodes, e.g. ={{ $('Node').item.binary.data }}
 */`;

function generateFilterTypeDeclaration(exported: boolean): string {
	const prefix = exported ? 'export type' : 'type';
	return [
		`${prefix} FilterOptionsValue = { caseSensitive?: boolean; leftValue?: string; typeValidation?: 'strict' | 'loose' };`,
		`${prefix} FilterConditionValue = { id?: string; leftValue: unknown; operator: { type: string; operation: string }; rightValue: unknown };`,
		`${prefix} FilterValue = { options: FilterOptionsValue; conditions: FilterConditionValue[]; combinator: 'and' | 'or' };`,
	].join('\n');
}

function generateAssignmentTypeDeclarations(exported: boolean): string {
	const prefix = exported ? 'export type' : 'type';
	return `${ASSIGNMENT_TYPE_JSDOC}
${prefix} AssignmentType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'binary';
${prefix} AssignmentCollectionValue = { assignments: Array<{ id: string; name: string; value: unknown; type: AssignmentType }> };`;
}

function generateResourceMapperTypeDeclaration(exported: boolean): string {
	const prefix = exported ? 'export type' : 'type';
	return `${prefix} ResourceMapperField = { id?: string; displayName?: string; required?: boolean; defaultMatch?: boolean; display?: boolean; type?: string; canBeUsedToMatch?: boolean; [key: string]: unknown };
${prefix} ResourceMapperCommon = { matchingColumns?: string[]; cachedResultName?: string; [key: string]: unknown };
${prefix} ResourceMapperValue = ResourceMapperCommon & { mappingMode: string; value?: null | Record<string, unknown>; schema?: ResourceMapperField[] };`;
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
 * Mapping from AI input types to their corresponding subnode config field info
 */
const AI_TYPE_TO_SUBNODE_FIELD: Record<
	string,
	{
		fieldName: string;
		instanceType: string;
		isArray: boolean;
		canBeMultiple: boolean; // Whether it can be single or array (like model)
	}
> = {
	ai_languageModel: {
		fieldName: 'model',
		instanceType: 'LanguageModelInstance',
		isArray: false,
		canBeMultiple: true,
	},
	ai_memory: {
		fieldName: 'memory',
		instanceType: 'MemoryInstance',
		isArray: false,
		canBeMultiple: false,
	},
	ai_tool: {
		fieldName: 'tools',
		instanceType: 'ToolInstance',
		isArray: true,
		canBeMultiple: false,
	},
	ai_outputParser: {
		fieldName: 'outputParser',
		instanceType: 'OutputParserInstance',
		isArray: false,
		canBeMultiple: false,
	},
	ai_embedding: {
		fieldName: 'embedding',
		instanceType: 'EmbeddingInstance',
		isArray: false,
		canBeMultiple: true,
	},
	ai_vectorStore: {
		fieldName: 'vectorStore',
		instanceType: 'VectorStoreInstance',
		isArray: false,
		canBeMultiple: false,
	},
	ai_retriever: {
		fieldName: 'retriever',
		instanceType: 'RetrieverInstance',
		isArray: false,
		canBeMultiple: false,
	},
	ai_document: {
		fieldName: 'documentLoader',
		instanceType: 'DocumentLoaderInstance',
		isArray: false,
		canBeMultiple: true,
	},
	ai_textSplitter: {
		fieldName: 'textSplitter',
		instanceType: 'TextSplitterInstance',
		isArray: false,
		canBeMultiple: false,
	},
	ai_reranker: {
		fieldName: 'reranker',
		instanceType: 'RerankerInstance',
		isArray: false,
		canBeMultiple: false,
	},
};

// =============================================================================
// Type Definitions
// =============================================================================

/**
 * Collection options are nested properties. An options-type choice
 * (`{ name, value }`) or a fixedCollection group (`{ name, values }`) is not.
 */
function isNodeProperty(option: NodePropertyOption | NodeProperty): option is NodeProperty {
	return typeof option.type === 'string' && typeof option.displayName === 'string';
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
// JSDoc emission helpers
// =============================================================================

/**
 * Emit `@builderHint` JSDoc plus optional multi-line `extraTypeDefContent` lines.
 *
 * `message` is HTML-escaped (`<` / `>` → entities) because it round-trips through
 * the search engine's `<builder_hint>...</builder_hint>` XML envelope, where bare
 * angle brackets would corrupt the wrapping tag.
 *
 * `extraTypeDefContent` does NOT escape angle brackets — author-written tags such
 * as `<patterns>` must round-trip into the `.d.ts` verbatim so the LLM sees them
 * as structural cues. Only `*\/` is escaped to keep the JSDoc block well-formed.
 */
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

function emitBuilderHint(
	lines: string[],
	indent: string,
	hint: { propertyHint?: string; extraTypeDefContent?: BuilderHintVariation[] },
	combo?: DiscriminatorCombination,
): void {
	if (hint.propertyHint) {
		const safePropertyHint = hint.propertyHint
			.replace(/\*\//g, '*\\/')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;');
		lines.push(`${indent} * @builderHint ${safePropertyHint}`);
	}

	if (!hint.extraTypeDefContent) return;

	for (const variation of hint.extraTypeDefContent) {
		if (!variationApplies(variation, combo)) continue;
		const safe = variation.content.replace(/\*\//g, '*\\/');
		for (const line of safe.split('\n')) {
			lines.push(`${indent} * ${line}`);
		}
	}
}

/**
 * `builderHint` is an extended n8n property not part of the upstream
 * `NodeTypeDescription`. Centralized cast keeps the rest of the file clean.
 */
function getNodeBuilderHint(node: NodeTypeDescription): NodeBuilderHint | undefined {
	return (node as NodeTypeDescription & { builderHint?: NodeBuilderHint }).builderHint;
}

/**
 * Emit a JSDoc block for the node-level builderHint scoped to a single
 * discriminator combination — only variations whose `displayOptions` match the
 * combo are rendered. The `propertyHint` is intentionally not re-emitted per combo
 * (it already lands in the file-level node header).
 */
function emitNodeHintForCombo(
	lines: string[],
	node: NodeTypeDescription,
	combo: DiscriminatorCombination,
): void {
	const hint = getNodeBuilderHint(node);
	if (!hint?.extraTypeDefContent?.some((v) => variationApplies(v, combo))) return;

	const hintLines: string[] = [`${INDENT}/**`];
	emitBuilderHint(hintLines, INDENT, { extraTypeDefContent: hint.extraTypeDefContent }, combo);
	hintLines.push(`${INDENT} */`);
	lines.push(...hintLines);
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
		const found = index.flat.get(key) ?? index.nested.get(key);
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

	// Search each root fully before the next one, so a package's own node wins
	// over a same-named nodes-base node (langchain `vendors/OpenAi` vs the legacy `OpenAi`).
	// Match folder names case-insensitively — fs.existsSync with a guessed casing
	// only works on case-insensitive filesystems (macOS), not on Linux CI.
	const namesLower = possibleNames.map((n) => n.toLowerCase());
	for (const root of roots) {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(root, { withFileTypes: true });
		} catch {
			continue;
		}
		// Flat paths first (most common case)
		for (const entry of entries) {
			if (!entry.isDirectory() || !namesLower.includes(entry.name.toLowerCase())) continue;
			const flatPath = path.join(root, entry.name, '__schema__');
			if (fs.existsSync(flatPath)) {
				return flatPath;
			}
		}
		// Then nested paths (e.g., Google/Gmail/__schema__)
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
				const fileKey = entry.name.replace('.json', '');
				// `<operation>.<variant>.json` is a variant of the operation output, and
				// `output.<variant>.json` a variant of the node output: a parameter variant
				// such as `simple-false`, or a layout variant such as `with-parser` that
				// parameter typing ignores.
				const [operationName, variant] = splitOperationVariant(fileKey);
				if (seen.has(`/${fileKey}`)) continue;
				const filePath = path.join(versionDir, entry.name);

				try {
					const schemaContent = fs.readFileSync(filePath, 'utf-8');
					const schema = JSON.parse(schemaContent) as JsonSchema;
					schemas.push({
						resource: '',
						operation: operationName,
						...(variant ? { variant } : {}),
						schema,
					});
					seen.add(`/${fileKey}`);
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
	// `unknown` already accepts every declared type
	if (additionalType === 'unknown') return 'unknown';
	const members = [additionalType, ...declaredTypes, ...(hasOptional ? ['undefined'] : [])];
	return [...new Set(members)].join(' | ');
}

/**
 * Convert a JSON Schema to TypeScript type string
 *
 * @param schema The JSON Schema to convert
 * @param indent Current indentation level
 * @returns TypeScript type string
 */
export function jsonSchemaToTypeScript(schema: JsonSchema, indent = 0): string {
	const indentStr = INDENT.repeat(indent);
	const nextIndent = INDENT.repeat(indent + 1);

	// Handle array of types (e.g., ["string", "null"])
	if (Array.isArray(schema.type)) {
		const types = schema.type.map((t) => jsonSchemaToTypeScript({ ...schema, type: t }, indent));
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
		return variants.map((v) => jsonSchemaToTypeScript(v, indent)).join(' | ');
	}

	// Handle allOf (intersection)
	if (schema.allOf) {
		return schema.allOf.map((v) => jsonSchemaToTypeScript(v, indent)).join(' & ');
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
				return `Array<${jsonSchemaToTypeScript(schema.items, indent)}>`;
			}
			return 'unknown[]';
		case 'object':
			if (schema.properties && Object.keys(schema.properties).length > 0) {
				const required = new Set(schema.required ?? []);
				const declaredTypes: string[] = [];
				const props = Object.entries(schema.properties).map(([key, propSchema]) => {
					const optional = required.has(key) ? '' : '?';
					const quotedKey = needsQuoting(key) ? `'${key}'` : key;
					const propType = jsonSchemaToTypeScript(propSchema, indent + 1);
					declaredTypes.push(propType);
					return `${nextIndent}${quotedKey}${optional}: ${propType};`;
				});
				if (schema.additionalProperties) {
					const additionalType =
						schema.additionalProperties === true
							? 'unknown'
							: jsonSchemaToTypeScript(schema.additionalProperties, indent + 1);
					const hasOptional = Object.keys(schema.properties).some((key) => !required.has(key));
					props.push(
						`${nextIndent}[key: string]: ${indexSignatureType(additionalType, declaredTypes, hasOptional)};`,
					);
				}
				return `{\n${props.join('\n')}\n${indentStr}}`;
			}
			if (schema.additionalProperties) {
				if (typeof schema.additionalProperties === 'boolean') {
					return 'Record<string, unknown>';
				}
				return `Record<string, ${jsonSchemaToTypeScript(schema.additionalProperties, indent)}>`;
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

/**
 * The root-level schema of a single-discriminator file and its parameter variants.
 * Only `operation` has schemas: the runtime reads `v<X>/<operation>.json` for a node
 * without a resource. The runtime does not look up schemas by `mode`, so mode files
 * get no output type.
 */
function findRootSchemasForDiscriminator(
	schemas: OutputSchema[],
	discriminatorName: string,
	value: string,
): { schema?: OutputSchema; variants: OutputSchema[] } {
	if (discriminatorName !== 'operation') return { variants: [] };
	return {
		schema: findSchemaForOperation(schemas, '', value),
		variants: findVariantSchemasForOperation(schemas, '', value),
	};
}

/**
 * Info about a generated config type for linking with output types
 */
export interface ConfigTypeInfo {
	/** The TypeScript type name (e.g., 'FreshserviceV1TicketGetConfig') */
	typeName: string;
	/** Resource name from discriminator (e.g., 'ticket'), undefined if no resource */
	resource?: string;
	/** Operation name from discriminator (e.g., 'get'), undefined if no operation */
	operation?: string;
	/** Other discriminator values (e.g., mode, authentication) */
	discriminators: Record<string, string>;
}

/**
 * Result of generating discriminated union types
 */
export interface DiscriminatedUnionResult {
	/** The generated TypeScript code */
	code: string;
	/** Info about each config type generated */
	configTypes: ConfigTypeInfo[];
}

// =============================================================================
// Property Type Mapping
// =============================================================================

/**
 * Generate inline type for resourceLocator based on available modes
 */
function generateResourceLocatorType(prop: NodeProperty): string {
	if (prop.modes && prop.modes.length > 0) {
		const modeNames = prop.modes.map((m) => `'${m.name}'`).join(' | ');
		return `{ __rl: true; mode: ${modeNames}; value: string; cachedResultName?: string }`;
	}
	return '{ __rl: true; mode: string; value: string; cachedResultName?: string }';
}

/**
 * Generate inline type for a nested property (used in fixedCollection)
 * This is a forward declaration - the actual function is defined below
 */
function mapNestedPropertyType(
	prop: NodeProperty,
	discriminatorContext?: DiscriminatorCombination,
): string {
	const result = mapNestedPropertyTypeInner(prop, discriminatorContext);
	const expressionAwareResult = prop.noDataExpression ? stripExpressionFromType(result) : result;
	return wrapMultipleValuesType(prop, expressionAwareResult);
}

function mapNestedPropertyTypeInner(
	prop: NodeProperty,
	discriminatorContext?: DiscriminatorCombination,
): string {
	// Handle dynamic options (loadOptionsMethod)
	if (prop.typeOptions?.loadOptionsMethod || prop.typeOptions?.loadOptionsDependsOn) {
		// Dynamic options fallback to string, but preserve complex types
		switch (prop.type) {
			case 'options':
				return 'string | Expression<string>';
			case 'multiOptions':
				return 'string[]';
			case 'resourceLocator':
				return generateResourceLocatorType(prop);
			case 'resourceMapper':
				return 'ResourceMapperValue | Expression<string>';
			case 'filter':
				return 'FilterValue';
			case 'assignmentCollection':
				return 'AssignmentCollectionValue';
			default:
				return 'string | Expression<string>';
		}
	}

	switch (prop.type) {
		case 'string': {
			return 'string | Expression<string>';
		}
		case 'number':
			return 'number | Expression<number>';
		case 'boolean':
			return 'boolean | Expression<boolean>';
		case 'options':
			if (prop.options && prop.options.length > 0 && prop.options[0].value !== undefined) {
				const values = prop.options.map((opt) => {
					if (typeof opt.value === 'string') {
						const escaped = opt.value
							.replace(/\\/g, '\\\\')
							.replace(/'/g, "\\'")
							.replace(/\n/g, '\\n')
							.replace(/\r/g, '\\r')
							.replace(/\t/g, '\\t');
						return `'${escaped}'`;
					}
					return String(opt.value);
				});
				const valueType = typeof prop.options[0].value;
				const expressionType =
					valueType === 'number'
						? 'Expression<number>'
						: valueType === 'boolean'
							? 'Expression<boolean>'
							: 'Expression<string>';
				return `${values.join(' | ')} | ${expressionType}`;
			}
			return 'string | Expression<string>';
		case 'multiOptions':
			if (prop.options && prop.options.length > 0 && prop.options[0].value !== undefined) {
				const values = prop.options.map((opt) => {
					if (typeof opt.value === 'string') {
						return `'${opt.value}'`;
					}
					return String(opt.value);
				});
				return `Array<${values.join(' | ')}>`;
			}
			return 'string[]';
		case 'json':
			return 'IDataObject | string | Expression<string>';
		case 'resourceLocator':
			return generateResourceLocatorType(prop);
		case 'resourceMapper':
			return 'ResourceMapperValue | Expression<string>';
		case 'filter':
			return 'FilterValue';
		case 'assignmentCollection':
			return 'AssignmentCollectionValue';
		case 'fixedCollection':
			return generateFixedCollectionType(prop, discriminatorContext);
		case 'collection':
			return generateCollectionType(prop, discriminatorContext);
		case 'dateTime':
			return 'string | Expression<string>';
		case 'color':
			return 'string | Expression<string>';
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
			return 'string | Expression<string>';
		case 'icon':
			return ICON_TS_TYPE;
		case 'workflowSelector':
		case 'agentSelector':
			return WORKFLOW_SELECTOR_TS_TYPE;
		case 'credentialsSelect':
			// credentialsSelect is a string value (credential type name)
			return 'string | Expression<string>';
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

/**
 * Generate a compact JSDoc comment for a nested property (used in fixedCollections)
 * Returns a multi-line JSDoc that can be placed before property definitions
 */
function generateNestedPropertyJSDoc(
	prop: NodeProperty,
	indent: string,
	discriminatorContext?: DiscriminatorCombination,
	displayOptionsVariants?: Array<NodeProperty['displayOptions']>,
): string {
	const lines: string[] = [];

	// Description
	const description = prop.description ?? prop.displayName;
	if (description) {
		const safeDescription = description
			.replace(/\*\//g, '*\\/')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;');
		lines.push(`${indent}/** ${safeDescription}`);
	} else {
		lines.push(`${indent}/**`);
	}

	// Hint
	if (prop.hint) {
		const safeHint = prop.hint.replace(/\*\//g, '*\\/').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		lines.push(`${indent} * @hint ${safeHint}`);
	}

	// Builder hint - guidance for AI/workflow builders
	if (prop.builderHint) {
		emitBuilderHint(lines, indent, prop.builderHint);
	}

	// Placeholder support flag — signals to the builder agent (and the runtime
	// guard) that placeholder() is rejected for this parameter.
	if (prop.builderHint?.placeholderSupported === false) {
		lines.push(`${indent} * @placeholderSupported false`);
	}

	// Search/load method annotations — signals to the builder agent that
	// explore-node-resources can resolve real IDs for this parameter.
	if (prop.modes) {
		for (const mode of prop.modes) {
			if (typeof mode.typeOptions?.searchListMethod === 'string') {
				lines.push(`${indent} * @searchListMethod ${mode.typeOptions.searchListMethod}`);
				break; // one annotation per property is enough
			}
		}
	}
	if (typeof prop.typeOptions?.loadOptionsMethod === 'string') {
		lines.push(`${indent} * @loadOptionsMethod ${prop.typeOptions.loadOptionsMethod}`);
	}

	// Display options. When the same key is declared several times with the
	// same type, every variant's condition is listed.
	const variants = displayOptionsVariants ?? [prop.displayOptions];
	for (const displayOptions of mergeDisplayOptionsVariants(variants, discriminatorContext)) {
		lines.push(...formatDisplayOptionsJSDocLines(displayOptions, indent, discriminatorContext));
	}

	// Default value - skip multi-line strings to avoid breaking JSDoc comments
	if (prop.default !== undefined && prop.default !== null && prop.default !== '') {
		let defaultStr: string;
		if (typeof prop.default === 'object') {
			defaultStr = JSON.stringify(prop.default);
		} else {
			// eslint-disable-next-line @typescript-eslint/no-base-to-string -- Object case handled above
			defaultStr = String(prop.default);
		}
		if (!defaultStr.includes('\n')) {
			lines.push(`${indent} * @default ${defaultStr}`);
		}
	}

	lines.push(`${indent} */`);
	return lines.join('\n');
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

function formatDisplayOptionsJSDocLines(
	displayOptions: NodeProperty['displayOptions'],
	indent: string,
	discriminatorContext?: DiscriminatorCombination,
): string[] {
	const residual = getResidualDisplayOptions(displayOptions, discriminatorContext);
	const format = (conditions: Record<string, unknown[]>): string =>
		Object.entries(conditions)
			.map(([key, values]) => `${key}: [${values.map((v) => JSON.stringify(v)).join(', ')}]`)
			.join(', ');

	const lines: string[] = [];
	if (residual.show) lines.push(`${indent} * @displayOptions.show { ${format(residual.show)} }`);
	if (residual.hide) lines.push(`${indent} * @displayOptions.hide { ${format(residual.hide)} }`);
	return lines;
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
 * different displayOptions. One key per name keeps the type valid: identical
 * types share one member, different types become a union whose members carry
 * their own JSDoc.
 */
function emitNestedPropertyLines(
	properties: NodeProperty[],
	indent: string,
	discriminatorContext?: DiscriminatorCombination,
): string[] {
	const variantsByName = new Map<string, Array<{ prop: NodeProperty; type: string }>>();
	for (const prop of properties) {
		// Skip notice and other display-only types
		if (DISPLAY_ONLY_PROPERTY_TYPES.has(prop.type)) continue;
		if (!appliesToCombination(prop.displayOptions, discriminatorContext)) continue;
		const type = mapNestedPropertyType(prop, discriminatorContext);
		if (!type) continue;
		const variants = variantsByName.get(prop.name) ?? [];
		variants.push({ prop, type });
		variantsByName.set(prop.name, variants);
	}

	const lines: string[] = [];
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
			const jsDoc = generateNestedPropertyJSDoc(
				props[0],
				indent,
				discriminatorContext,
				props.map((p) => p.displayOptions),
			);
			lines.push(`${jsDoc}\n${indent}${quotedName}?: ${type}`);
			continue;
		}

		const memberIndent = indent + INDENT;
		const members = Array.from(variantsByType.entries()).map(([type, props]) => {
			const jsDoc = generateNestedPropertyJSDoc(
				props[0],
				memberIndent,
				discriminatorContext,
				props.map((p) => p.displayOptions),
			);
			return `${jsDoc}\n${memberIndent}| ${type}`;
		});
		lines.push(`${indent}${quotedName}?:\n${members.join('\n')}`);
	}
	return lines;
}

/**
 * Generate inline type for a fixedCollection property
 * This generates proper nested types instead of Record<string, unknown>
 */
function generateFixedCollectionType(
	prop: NodeProperty,
	discriminatorContext?: DiscriminatorCombination,
): string {
	if (!prop.options || prop.options.length === 0) {
		return 'Record<string, unknown>';
	}

	const isMultipleValues = prop.typeOptions?.multipleValues === true;
	const groups: string[] = [];

	for (const group of prop.options) {
		// Skip if this is an option value (not a fixedCollection group)
		if (group.value !== undefined || !group.values) {
			continue;
		}

		const groupName = quotePropertyName(group.name);
		const nestedProps = emitNestedPropertyLines(
			group.values,
			INDENT.repeat(3),
			discriminatorContext,
		);

		if (nestedProps.length > 0) {
			const innerType = `{\n${nestedProps.join(';\n')};\n${INDENT.repeat(2)}}`;

			const minRequired = prop.typeOptions?.minRequiredFields;
			const maxAllowed = prop.typeOptions?.maxAllowedFields;
			const hasMinRequired = typeof minRequired === 'number' && minRequired > 0;

			let groupType: string;
			if (isMultipleValues) {
				if (hasMinRequired) {
					// Express the min-length constraint at the type level so the
					// generated reference tells the builder the array must have
					// at least N items (not just optional).
					const requiredHead = Array(minRequired).fill(innerType).join(', ');
					groupType = `[${requiredHead}, ...Array<${innerType}>]`;
				} else {
					groupType = `Array<${innerType}>`;
				}
			} else {
				groupType = innerType;
			}

			// When minRequiredFields > 0, the group key itself is required —
			// omitting it produces 0 entries and violates the constraint.
			const groupOptional = hasMinRequired ? '' : '?';

			// Generate JSDoc for the group if it has builderHint, description,
			// or field-count constraints.
			const groupJsDocLines: string[] = [];
			if (group.displayName || group.description) {
				const desc = (group.description ?? group.displayName ?? '')
					.replace(/\*\//g, '*\\/')
					.replace(/</g, '&lt;')
					.replace(/>/g, '&gt;');
				groupJsDocLines.push(`${INDENT.repeat(2)}/** ${desc}`);
			}
			if (group.builderHint) {
				if (groupJsDocLines.length === 0) {
					groupJsDocLines.push(`${INDENT.repeat(2)}/**`);
				}
				emitBuilderHint(groupJsDocLines, INDENT.repeat(2), group.builderHint);
			}
			if (isMultipleValues && hasMinRequired) {
				if (groupJsDocLines.length === 0) {
					groupJsDocLines.push(`${INDENT.repeat(2)}/**`);
				}
				groupJsDocLines.push(`${INDENT.repeat(2)} * @minItems ${minRequired}`);
			}
			if (isMultipleValues && typeof maxAllowed === 'number' && maxAllowed > 0) {
				if (groupJsDocLines.length === 0) {
					groupJsDocLines.push(`${INDENT.repeat(2)}/**`);
				}
				groupJsDocLines.push(`${INDENT.repeat(2)} * @maxItems ${maxAllowed}`);
			}

			if (groupJsDocLines.length > 0) {
				groupJsDocLines.push(`${INDENT.repeat(2)} */`);
				groups.push(
					`${groupJsDocLines.join('\n')}\n${INDENT.repeat(2)}${groupName}${groupOptional}: ${groupType}`,
				);
			} else {
				groups.push(`${groupName}${groupOptional}: ${groupType}`);
			}
		}
	}

	if (groups.length === 0) {
		return 'Record<string, unknown>';
	}

	return `{\n${INDENT.repeat(2)}${groups.join(`;\n${INDENT.repeat(2)}`)};\n${INDENT}}`;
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
	discriminatorContext?: DiscriminatorCombination,
): string {
	if (!prop.options || prop.options.length === 0) {
		return 'Record<string, unknown>';
	}

	// Groups (options with a values array) belong to fixedCollection, not here.
	const nestedProperties = prop.options
		.filter((option) => option.values === undefined)
		.filter(isNodeProperty);
	const nestedProps = emitNestedPropertyLines(
		nestedProperties,
		INDENT.repeat(2),
		discriminatorContext,
	);

	if (nestedProps.length === 0) {
		return 'Record<string, unknown>';
	}

	return `{\n${nestedProps.join(';\n')};\n${INDENT}}`;
}

/**
 * Strip Expression<...> from a type string.
 * Used when noDataExpression is true to produce plain types.
 */
function stripExpressionFromType(typeStr: string): string {
	return typeStr.replace(/\s*\|\s*Expression<[^>]+>/g, '').trim();
}

/**
 * Map n8n property types to TypeScript types with Expression wrappers
 */
export function mapPropertyType(
	prop: NodeProperty,
	discriminatorContext?: DiscriminatorCombination,
): string {
	const result = mapPropertyTypeInner(prop, discriminatorContext);
	const expressionAwareResult = prop.noDataExpression ? stripExpressionFromType(result) : result;
	return wrapMultipleValuesType(prop, expressionAwareResult);
}

function wrapMultipleValuesType(prop: NodeProperty, typeStr: string): string {
	if (!typeStr || prop.type === 'fixedCollection' || prop.type === 'multiOptions') {
		return typeStr;
	}

	return prop.typeOptions?.multipleValues === true ? `Array<${typeStr}>` : typeStr;
}

function mapPropertyTypeInner(
	prop: NodeProperty,
	discriminatorContext?: DiscriminatorCombination,
): string {
	// Special handling for known credentialsSelect fields with fixed values
	if (prop.type === 'credentialsSelect' && prop.name === 'genericAuthType') {
		const values = GENERIC_AUTH_TYPE_VALUES.map((v) => `'${v}'`).join(' | ');
		return `${values} | Expression<string>`;
	}

	// Handle dynamic options (loadOptionsMethod)
	if (prop.typeOptions?.loadOptionsMethod || prop.typeOptions?.loadOptionsDependsOn) {
		// Dynamic options fallback to string, but preserve complex types
		switch (prop.type) {
			case 'options':
				return 'string | Expression<string>';
			case 'multiOptions':
				return 'string[]';
			case 'resourceLocator':
				return generateResourceLocatorType(prop);
			case 'resourceMapper':
				return 'ResourceMapperValue | Expression<string>';
			case 'filter':
				return 'FilterValue';
			case 'assignmentCollection':
				return 'AssignmentCollectionValue';
			default:
				return 'string | Expression<string>';
		}
	}

	switch (prop.type) {
		case 'string': {
			return 'string | Expression<string>';
		}

		case 'number':
			return 'number | Expression<number>';

		case 'boolean':
			return 'boolean | Expression<boolean>';

		case 'options':
			if (prop.options && prop.options.length > 0) {
				const values = prop.options.map((opt) => {
					if (typeof opt.value === 'string') {
						// Escape special characters in string literals
						const escaped = opt.value
							.replace(/\\/g, '\\\\')
							.replace(/'/g, "\\'")
							.replace(/\n/g, '\\n')
							.replace(/\r/g, '\\r')
							.replace(/\t/g, '\\t');
						return `'${escaped}'`;
					}
					return String(opt.value);
				});
				const valueType = typeof prop.options[0].value;
				const expressionType =
					valueType === 'number'
						? 'Expression<number>'
						: valueType === 'boolean'
							? 'Expression<boolean>'
							: 'Expression<string>';
				return `${values.join(' | ')} | ${expressionType}`;
			}
			return 'string | Expression<string>';

		case 'multiOptions':
			if (prop.options && prop.options.length > 0) {
				const values = prop.options.map((opt) => {
					if (typeof opt.value === 'string') {
						return `'${opt.value}'`;
					}
					return String(opt.value);
				});
				return `Array<${values.join(' | ')}>`;
			}
			return 'string[]';

		case 'json':
			return 'IDataObject | string | Expression<string>';

		case 'resourceLocator':
			return generateResourceLocatorType(prop);

		case 'resourceMapper':
			return 'ResourceMapperValue | Expression<string>';

		case 'filter':
			return 'FilterValue';

		case 'assignmentCollection':
			return 'AssignmentCollectionValue';

		case 'fixedCollection':
			return generateFixedCollectionType(prop, discriminatorContext);

		case 'collection':
			return generateCollectionType(prop, discriminatorContext);

		case 'dateTime':
			return 'string | Expression<string>';

		case 'color':
			return 'string | Expression<string>';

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
			return 'string | Expression<string>';

		case 'icon':
			return ICON_TS_TYPE;

		case 'workflowSelector':
		case 'agentSelector':
			return WORKFLOW_SELECTOR_TS_TYPE;

		case 'credentialsSelect':
			// credentialsSelect is a string value (credential type name)
			return 'string | Expression<string>';

		default:
			return 'unknown';
	}
}

// =============================================================================
// Discriminated Union Generation
// =============================================================================

/**
 * Generate discriminated union types for a node
 */
export function generateDiscriminatedUnion(node: NodeTypeDescription): string {
	const combinations = extractDiscriminatorCombinations(node);
	const prefix = getPackagePrefix(node.name);
	const nodeName = prefix + toPascalCase(getNodeBaseName(node.name));
	const version = getHighestVersion(node.version);
	const versionSuffix = versionToTypeName(version);
	const lines: string[] = [];

	if (combinations.length === 0) {
		// No discriminators - generate simple interface
		const configName = `${nodeName}${versionSuffix}Params`;
		lines.push(`export interface ${configName} {`);

		// Merge duplicate collection properties (e.g., multiple 'options' collections with different displayOptions)
		const mergedProps = mergeCollectionProperties(node.properties);
		for (const prop of mergedProps) {
			const propLine = generatePropertyLine(prop, isPropertyOptional(prop));
			if (propLine) {
				lines.push(propLine);
			}
		}

		lines.push('}');
		return lines.join('\n');
	}

	// Generate individual config types for each combination
	const configTypeNames: string[] = [];

	for (const combo of combinations) {
		// Build config name from all discriminator values
		const comboValues = Object.entries(combo)
			.filter(([_, v]) => v !== undefined)
			.map(([_, v]) => toPascalCase(v!));
		const configName = `${nodeName}${comboValues.join('')}Params`;
		configTypeNames.push(configName);

		// Get properties for this combination
		const props = getPropertiesForCombination(node, combo);

		// Find description for JSDoc from any discriminator property
		let description: string | undefined;
		for (const [key, value] of Object.entries(combo)) {
			if (value === undefined) continue;
			const discProp = node.properties.find(
				(p) => p.name === key && p.options?.some((o) => o.value === value),
			);
			if (discProp) {
				description = discProp.options?.find((o) => o.value === value)?.description;
				if (description) break;
			}
		}

		if (description) {
			lines.push(`/** ${description} */`);
		}

		lines.push(`export type ${configName} = {`);

		emitNodeHintForCombo(lines, node, combo);

		// Discriminator literal fields for this combo.
		for (const [key, value] of Object.entries(combo)) {
			if (value !== undefined) {
				lines.push(`${INDENT}${key}: '${value}';`);
			}
		}

		// Merge same-named declarations (e.g. UX forks like BigQuery's sqlQuery)
		// so the emitted type def reflects the OR of variants accurately.
		const mergedProps = mergeCollectionProperties(props);
		for (const prop of mergedProps) {
			// Pass combo as discriminator context to filter redundant displayOptions
			const propLine = generatePropertyLine(prop, isPropertyOptional(prop), combo);
			if (propLine) {
				lines.push(propLine);
			}
		}

		lines.push('};');
		lines.push('');
	}

	return lines.join('\n');
}

// =============================================================================
// JSDoc Generation
// =============================================================================

/**
 * Generate JSDoc comment for a property
 */
export function generatePropertyJSDoc(
	prop: NodeProperty,
	discriminatorContext?: DiscriminatorCombination,
	options?: { conditionallyRequired?: boolean },
): string {
	const lines: string[] = ['/**'];

	// Description
	const description = prop.description ?? prop.displayName;
	// Escape potential JSDoc breakers
	const safeDescription = description
		.replace(/\*\//g, '*\\/')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
	lines.push(` * ${safeDescription}`);

	// Hint - additional guidance for users
	if (prop.hint) {
		const safeHint = prop.hint.replace(/\*\//g, '*\\/').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		lines.push(` * @hint ${safeHint}`);
	}

	// Builder hint - guidance for AI/workflow builders
	if (prop.builderHint) {
		emitBuilderHint(lines, '', prop.builderHint);
	}

	// Placeholder support flag — signals to the builder agent (and the runtime
	// guard) that placeholder() is rejected for this parameter.
	if (prop.builderHint?.placeholderSupported === false) {
		lines.push(' * @placeholderSupported false');
	}

	// Search/load method annotations — signals to the builder agent that
	// explore-node-resources can resolve real IDs for this parameter.
	if (prop.modes) {
		for (const mode of prop.modes) {
			if (typeof mode.typeOptions?.searchListMethod === 'string') {
				lines.push(` * @searchListMethod ${mode.typeOptions.searchListMethod}`);
				break;
			}
		}
	}
	if (typeof prop.typeOptions?.loadOptionsMethod === 'string') {
		lines.push(` * @loadOptionsMethod ${prop.typeOptions.loadOptionsMethod}`);
	}

	// Display options - conditions for when this property is shown/hidden.
	// @version and satisfied discriminators are implicit from the file.
	lines.push(...formatDisplayOptionsJSDocLines(prop.displayOptions, '', discriminatorContext));

	// The type marks a conditionally shown property as optional, so state the
	// requirement here where the condition is visible.
	if (options?.conditionallyRequired) {
		lines.push(' * @required when the displayOptions conditions above match');
	}

	// Default value - skip multi-line strings to avoid breaking JSDoc comments
	if (prop.default !== undefined && prop.default !== null && prop.default !== '') {
		let defaultStr: string;
		if (typeof prop.default === 'object') {
			defaultStr = JSON.stringify(prop.default);
		} else {
			// eslint-disable-next-line @typescript-eslint/no-base-to-string -- Object case handled above
			defaultStr = String(prop.default);
		}
		if (!defaultStr.includes('\n')) {
			lines.push(` * @default ${defaultStr}`);
		}
	}

	lines.push(' */');
	return lines.join('\n');
}

/**
 * Generate JSDoc comment for a node type
 */
export function generateNodeJSDoc(node: NodeTypeDescription): string {
	const lines: string[] = ['/**'];
	lines.push(` * ${node.displayName} Node Types`);
	lines.push(' *');

	// A hidden node is retired. On-disk generation skips it, so this only lands
	// on a definition synthesized at run time — the one path that still hands a
	// retired built-in to a builder. Keep it above the description: the reader
	// must see it before it reads the parameters.
	if (node.hidden) {
		lines.push(` * @deprecated ${NODE_DEPRECATION_NOTICE}`);
		lines.push(' *');
	}

	if (node.description) {
		lines.push(` * ${node.description}`);
	}

	// Check if this is an AI subnode
	const subnodeType = getSubnodeOutputType(node);
	if (subnodeType) {
		lines.push(` * @subnodeType ${subnodeType}`);
	}

	// Node-level builder hint — searchHint and unconditional extraTypeDefContent.
	// `relatedNodes` and `inputs` are consumed elsewhere (search engine, subnode
	// extraction). Variations with `displayOptions` are skipped here — they're
	// emitted per-combo in narrowed config types via `emitNodeHintForCombo`.
	const nodeHint = getNodeBuilderHint(node);
	if (nodeHint && (nodeHint.searchHint || nodeHint.extraTypeDefContent?.length)) {
		emitBuilderHint(lines, '', {
			propertyHint: nodeHint.searchHint,
			extraTypeDefContent: nodeHint.extraTypeDefContent,
		});
	}

	lines.push(' */');

	return lines.join('\n');
}

/**
 * Generate a single property line for an interface
 */
export function generatePropertyLine(
	prop: NodeProperty,
	optional: boolean,
	discriminatorContext?: DiscriminatorCombination,
): string {
	// Steer generic-auth selection at the moment the model reads this type: a
	// bare union invites httpBearerAuth for any provider documenting
	// `Authorization: Bearer <token>`.
	if (prop.type === 'credentialsSelect' && prop.name === 'genericAuthType' && !prop.description) {
		prop = {
			...prop,
			description:
				'For NEW credentials prefer \'httpTemplatedCustomAuth\' whenever the auth fits header/query/body values — `Authorization: Bearer <token>` becomes the template {"headers":{"Authorization":"Bearer {{api_key}}"}}; do NOT use httpBearerAuth for it. Plain generic types are only for reusing an existing credential or for what a template cannot express (basic, digest, OAuth).',
		};
	}

	const tsType = mapPropertyType(prop, discriminatorContext);
	if (!tsType) {
		return ''; // Skip this property
	}

	const lines: string[] = [];

	// A property that is required only while a displayOptions condition holds
	// cannot be required in the type: the other branch must omit it. The Zod
	// schema enforces the condition at run time; the JSDoc documents it.
	const conditionallyRequired =
		!optional && hasResidualDisplayOptions(prop.displayOptions, discriminatorContext);

	// JSDoc - generate if description, displayOptions, hint, builderHint, or non-trivial default exists
	// This ensures LLMs can see dependency information even for properties without descriptions
	/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Logical OR for boolean combination */
	const hasDisplayOptions =
		prop.displayOptions &&
		((prop.displayOptions.show && Object.keys(prop.displayOptions.show).length > 0) ||
			(prop.displayOptions.hide && Object.keys(prop.displayOptions.hide).length > 0));
	/* eslint-enable @typescript-eslint/prefer-nullish-coalescing */
	if (prop.description || hasDisplayOptions || prop.hint || prop.builderHint) {
		lines.push(generatePropertyJSDoc(prop, discriminatorContext, { conditionallyRequired }));
	}

	// Property name (quote if reserved word, has spaces, or other invalid chars)
	let propName = prop.name;
	const needsQuoting = RESERVED_WORDS.has(propName) || !/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(propName);
	if (needsQuoting) {
		// Escape any quotes in the property name
		propName = `'${propName.replace(/'/g, "\\'")}'`;
	}

	const optionalMarker = optional || conditionallyRequired ? '?' : '';
	lines.push(`${INDENT}${propName}${optionalMarker}: ${tsType};`);

	return lines.join(`\n${INDENT}`);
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
 * Get base node name without package prefix
 */
function getNodeBaseName(nodeName: string): string {
	const parts = nodeName.split('.');
	return parts[parts.length - 1];
}

/**
 * Get package prefix for type names (to avoid conflicts)
 */
function getPackagePrefix(nodeName: string): string {
	const pkg = getPackageName(nodeName);
	if (pkg === 'n8n-nodes-base') {
		return ''; // No prefix for main package
	}
	// For langchain nodes, add 'Lc' prefix
	if (pkg.includes('langchain')) {
		return 'Lc';
	}
	return '';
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
 * The node description that decides the file split of one version. A node without a
 * resource can have `operation` in some versions only (Chat has it from 1.1), so this
 * filters its properties by version. Nodes with a resource keep all their properties,
 * which keeps their file layout as it was.
 */
function nodeForVersionSplit(node: NodeTypeDescription, version: number): NodeTypeDescription {
	const hasResource = node.properties.some((p) => p.name === 'resource' && p.type === 'options');
	if (hasResource) return node;
	return { ...node, properties: filterPropertiesForVersion(node.properties, version) };
}

/**
 * Check if a node uses a discriminator pattern that benefits from splitting:
 * resource/operation, operation without resource, or mode.
 * Fields such as trigger, authentication, agent and promptType do not split a node.
 */
export function hasDiscriminatorPattern(node: NodeTypeDescription): boolean {
	return extractDiscriminatorCombinations(node).length > 0;
}

/**
 * Generate the _shared.ts file for a split version directory
 * Contains credentials, base type, and helper types shared across all discriminator files
 *
 * @param node The node type description
 * @param version The specific version number
 * @param importDepth How many levels deep (for import paths)
 */
export function generateSharedFile(
	node: NodeTypeDescription,
	version: number,
	_importDepth: number = 5,
): string {
	const prefix = getPackagePrefix(node.name);
	const nodeName = prefix + toPascalCase(getNodeBaseName(node.name));
	const isTrigger = isTriggerNode(node);
	const versionSuffix = versionToTypeName(version);

	// Filter properties for this version
	const filteredProperties = filterPropertiesForVersion(node.properties, version);

	const lines: string[] = [];

	// Header
	lines.push('/**');
	lines.push(` * ${node.displayName} Node - Version ${version} - Shared Types`);
	lines.push(' * ');
	lines.push(' * Contains credentials, base type, and helper types shared across all');
	lines.push(' * resource/operation combinations.');
	lines.push(' */');
	lines.push('');
	lines.push('');

	// Check properties
	const outputProps = filteredProperties.filter((p) => !DISPLAY_ONLY_PROPERTY_TYPES.has(p.type));

	// Helper types
	const needsFilter = outputProps.some((p) => p.type === 'filter');
	const needsAssignment = outputProps.some((p) => p.type === 'assignmentCollection');
	const needsResourceMapper = outputProps.some((p) => p.type === 'resourceMapper');

	if (needsFilter || needsAssignment || needsResourceMapper) {
		lines.push('// Helper types for special n8n fields');
		if (needsFilter) {
			lines.push(generateFilterTypeDeclaration(true));
		}
		if (needsAssignment) {
			lines.push(generateAssignmentTypeDeclarations(true));
		}
		if (needsResourceMapper) {
			lines.push(generateResourceMapperTypeDeclaration(true));
		}
		lines.push('');
	}

	const credTypeName =
		node.credentials && node.credentials.length > 0
			? `${nodeName}${versionSuffix}Credentials`
			: undefined;

	if (node.credentials && node.credentials.length > 0) {
		lines.push(`export interface ${credTypeName} {`);
		const seenCreds = new Set<string>();
		for (const cred of node.credentials) {
			if (seenCreds.has(cred.name)) continue;
			seenCreds.add(cred.name);
			const optional = !cred.required ? '?' : '';
			lines.push(`${INDENT}${cred.name}${optional}: CredentialReference;`);
		}

		// Add generic auth credentials if node supports genericAuthType
		const hasGenericAuthType = node.properties.some(
			(p) => p.name === 'genericAuthType' && p.type === 'credentialsSelect',
		);
		if (hasGenericAuthType) {
			lines.push(
				`${INDENT}/** Generic auth credentials - set the 'genericAuthType' config parameter to select which one to use */`,
			);
			for (const credName of GENERIC_AUTH_TYPE_VALUES) {
				if (!seenCreds.has(credName)) {
					seenCreds.add(credName);
					lines.push(`${INDENT}${credName}?: CredentialReference;`);
				}
			}
		}

		lines.push('}');
		lines.push('');
	}

	const baseTypeName = `${nodeName}${versionSuffix}NodeBase`;
	lines.push(`export interface ${baseTypeName} {`);
	lines.push(`${INDENT}type: '${node.name}';`);
	lines.push(`${INDENT}version: ${version};`);
	if (isTrigger) {
		lines.push(`${INDENT}isTrigger: true;`);
	}
	lines.push('}');

	return lines.join('\n');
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
 * or no default to attach the plain schema to. A variant whose name does not
 * name a node parameter, such as the `with-parser` layout of `output.json`,
 * is not a parameter variant and is left out first.
 */
function resolveParameterVariants(
	props: NodeProperty[],
	variantSchemas: OutputSchema[],
): ParameterVariants | undefined {
	const parsed = variantSchemas
		.map((s) => ({ ...parseParameterVariant(s.variant ?? ''), schema: s.schema }))
		.filter((entry) => entry.param !== undefined && findPropertyAtPath(props, entry.param));
	const param = parsed[0]?.param;
	if (!param || parsed.some((entry) => entry.param !== param || entry.value === undefined)) {
		return undefined;
	}

	const property = findPropertyAtPath(props, param);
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

type VariantProperty = Pick<NodePropertyOption, 'type' | 'default'>;

/**
 * The property a variant parameter names: a top-level property, or an option
 * of a collection for a dotted path such as `options.simplifyOutput`.
 */
function findPropertyAtPath(props: NodeProperty[], param: string): VariantProperty | undefined {
	const [first, ...rest] = param.split('.');
	let current: NodeProperty | NodePropertyOption | undefined = props.find((p) => p.name === first);
	for (const name of rest) {
		if (current?.type !== 'collection') return undefined;
		current = current.options?.find((option) => option.name === name);
	}
	return current;
}

/**
 * The TypeScript constraint that sets a variant parameter, nesting a dotted
 * path: `options.simplifyOutput` → `options: { simplifyOutput: false }`.
 */
function parameterConstraint(param: string, valueType: string, optional: boolean): string {
	const mark = optional ? '?:' : ':';
	return param
		.split('.')
		.reduceRight(
			(inner, name) => (inner ? `${name}${mark} { ${inner} }` : `${name}${mark} ${valueType}`),
			'',
		);
}

/** The value type of a boolean parameter, or of an options parameter whose default is a string, number or boolean. */
function getParameterValueType(property: VariantProperty): ParameterValueType | undefined {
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

/** `true` / `'raw'` — the TypeScript literal for a parameter value. */
function parameterValueLiteral(variants: ParameterVariants, value: string): string {
	return variants.valueType === 'string' ? `'${value}'` : value;
}

/**
 * Emit the output types and node types of an operation whose output shape
 * depends on one parameter: a node type for each value, plus one for an
 * expression (which can be either), and a union of them under `nodeTypeName`.
 */
function generateParameterVariantTypes(
	variants: ParameterVariants,
	names: { base: string; output: string; node: string },
	nodeBody: (typeName: string, paramsConstraint: string, outputType: string) => string[],
): string[] {
	const { param, defaultValue, others } = variants;
	const suffixOf = (value: string) =>
		`${toPascalCase(param)}${parameterValueSuffix(variants.valueType, value)}`;
	const outputOf = (value: string) => `${names.base}${suffixOf(value)}Output`;
	const nodeOf = (value: string) => `${names.base}${suffixOf(value)}Node`;
	const lines: string[] = [];

	for (const { value, schema: variantSchema } of others) {
		lines.push(`export type ${outputOf(value)} = ${jsonSchemaToTypeScript(variantSchema)};`, '');
	}

	const members = [
		{
			node: nodeOf(defaultValue),
			constraint: parameterConstraint(param, parameterValueLiteral(variants, defaultValue), true),
			output: names.output,
		},
		...others.map(({ value }) => ({
			node: nodeOf(value),
			constraint: parameterConstraint(param, parameterValueLiteral(variants, value), false),
			output: outputOf(value),
		})),
	];
	const allOutputs = members.map((member) => member.output).join(' | ');
	members.push({
		node: `${names.base}${toPascalCase(param)}ExpressionNode`,
		constraint: parameterConstraint(param, `Expression<${variants.valueType}>`, false),
		output: allOutputs,
	});

	for (const member of members) {
		lines.push(...nodeBody(member.node, `{ ${member.constraint} }`, member.output), '');
	}
	lines.push(`export type ${names.node} =`);
	members.forEach((member, index) => {
		lines.push(`${INDENT}| ${member.node}${index === members.length - 1 ? ';' : ''}`);
	});

	return lines;
}

/**
 * Generate a discriminator file for a single resource/operation (or mode, etc.) combination
 *
 * @param node The node type description
 * @param version The specific version number
 * @param combo The discriminator combination (e.g., { resource: 'ticket', operation: 'get' })
 * @param props Properties applicable to this combination
 * @param schema Optional JSON schema for output type
 * @param sharedImportPath Relative path to _shared.ts
 */
export function generateDiscriminatorFile(
	node: NodeTypeDescription,
	version: number,
	combo: DiscriminatorCombination,
	props: NodeProperty[],
	schema?: JsonSchema,
	_importDepth: number = 5,
	variantSchemas: OutputSchema[] = [],
): string {
	const prefix = getPackagePrefix(node.name);
	const nodeName = prefix + toPascalCase(getNodeBaseName(node.name));
	const versionSuffix = versionToTypeName(version);
	const isTrigger = isTriggerNode(node);

	// Build type name from discriminator values
	const comboValues = Object.entries(combo)
		.filter(([_, v]) => v !== undefined)
		.map(([_, v]) => toPascalCase(v!));
	const comboSuffix = comboValues.join('');
	const configName = `${nodeName}${versionSuffix}${comboSuffix}Params`;
	const outputTypeName = `${nodeName}${versionSuffix}${comboSuffix}Output`;
	const nodeTypeName = `${nodeName}${versionSuffix}${comboSuffix}Node`;

	// Extract AI input types for subnode configuration (use builderHint if available)
	const aiInputTypes = extractAIInputTypesFromBuilderHint(node, combo);
	const subnodeConfigTypeName =
		aiInputTypes.length > 0 ? `${nodeName}${versionSuffix}${comboSuffix}SubnodeConfig` : undefined;

	const lines: string[] = [];

	// Build description from discriminator values
	const comboDesc = Object.entries(combo)
		.filter(([_, v]) => v !== undefined)
		.map(([k, v]) => `${k}=${v}`)
		.join(', ');

	// Header
	lines.push('/**');
	lines.push(` * ${node.displayName} Node - Version ${version}`);
	lines.push(` * Discriminator: ${comboDesc}`);
	lines.push(' */');
	lines.push('');
	lines.push('');

	// Check what helper types we need
	const needsFilter = props.some((p) => p.type === 'filter');
	const needsAssignment = props.some((p) => p.type === 'assignmentCollection');
	const needsResourceMapper = props.some((p) => p.type === 'resourceMapper');

	// Inline helper types (only the ones needed)
	if (needsFilter || needsAssignment || needsResourceMapper) {
		lines.push('// Helper types for special n8n fields');
		if (needsFilter) {
			lines.push(generateFilterTypeDeclaration(false));
		}
		if (needsAssignment) {
			lines.push(generateAssignmentTypeDeclarations(false));
		}
		if (needsResourceMapper) {
			lines.push(generateResourceMapperTypeDeclaration(false));
		}
		lines.push('');
	}

	// Inline credentials interface (if node has credentials)
	if (node.credentials && node.credentials.length > 0) {
		lines.push('interface Credentials {');
		const seenCreds = new Set<string>();
		for (const cred of node.credentials) {
			if (seenCreds.has(cred.name)) continue;
			seenCreds.add(cred.name);
			const optional = !cred.required ? '?' : '';
			lines.push(`${INDENT}${cred.name}${optional}: CredentialReference;`);
		}

		// Add generic auth credentials if node supports genericAuthType
		const hasGenericAuthType = node.properties.some(
			(p) => p.name === 'genericAuthType' && p.type === 'credentialsSelect',
		);
		if (hasGenericAuthType) {
			lines.push(
				`${INDENT}/** Generic auth credentials - set the 'genericAuthType' config parameter to select which one to use */`,
			);
			for (const credName of GENERIC_AUTH_TYPE_VALUES) {
				if (!seenCreds.has(credName)) {
					seenCreds.add(credName);
					lines.push(`${INDENT}${credName}?: CredentialReference;`);
				}
			}
		}
		lines.push('}');
		lines.push('');
	}

	// Find description for JSDoc from discriminator option
	let description: string | undefined;
	for (const [key, value] of Object.entries(combo)) {
		if (value === undefined) continue;
		const discProp = node.properties.find(
			(p) => p.name === key && p.options?.some((o) => o.value === value),
		);
		if (discProp) {
			description = discProp.options?.find((o) => o.value === value)?.description;
			if (description) break;
		}
	}

	if (description) {
		lines.push(`/** ${description} */`);
	}
	lines.push(`export type ${configName} = {`);

	emitNodeHintForCombo(lines, node, combo);

	// Discriminator literal fields for this combo.
	for (const [key, value] of Object.entries(combo)) {
		if (value !== undefined) {
			lines.push(`${INDENT}${key}: '${value}';`);
		}
	}

	// Merge same-named declarations (e.g. UX forks like BigQuery's sqlQuery)
	// so the emitted type def reflects the OR of variants accurately.
	const mergedProps = mergeCollectionProperties(props);
	for (const prop of mergedProps) {
		// Pass combo as discriminator context to filter redundant displayOptions
		const propLine = generatePropertyLine(prop, isPropertyOptional(prop), combo);
		if (propLine) {
			lines.push(propLine);
		}
	}

	lines.push('};');
	lines.push('');

	// Output type (if schema provided)
	if (schema) {
		lines.push(`export type ${outputTypeName} = ${jsonSchemaToTypeScript(schema)};`);
		lines.push('');
	}

	// Subnode Configuration (if AI inputs exist)
	if (subnodeConfigTypeName && aiInputTypes.length > 0) {
		const subnodeConfigCode = generateNarrowedSubnodeConfig(
			aiInputTypes,
			nodeName,
			versionSuffix,
			comboSuffix,
		);
		if (subnodeConfigCode) {
			lines.push(subnodeConfigCode);
			lines.push('');
		}
	}

	// Include subnodes in config if AI inputs exist
	// subnodes field is required if any AI input type is required
	const hasRequiredSubnodes = aiInputTypes.some((input) => input.required);
	const nodeBody = (typeName: string, paramsConstraint?: string, outputType?: string) => {
		const paramsType = paramsConstraint ? `${configName} & ${paramsConstraint}` : configName;
		const configType = buildNodeConfigType(paramsType, {
			credentialsTypeName:
				node.credentials && node.credentials.length > 0 ? 'Credentials' : undefined,
			subnodeConfigTypeName: subnodeConfigTypeName ?? undefined,
			subnodesRequired: hasRequiredSubnodes,
		});
		return [
			`export type ${typeName} = {`,
			`${INDENT}type: '${node.name}';`,
			`${INDENT}version: ${version};`,
			...(isTrigger ? [`${INDENT}isTrigger: true;`] : []),
			`${INDENT}config: ${configType};`,
			...(outputType ? [`${INDENT}output?: Items<${outputType}>;`] : []),
			'};',
		];
	};

	const variants = schema ? resolveParameterVariants(props, variantSchemas) : undefined;
	if (variants) {
		lines.push(
			...generateParameterVariantTypes(
				variants,
				{
					base: `${nodeName}${versionSuffix}${comboSuffix}`,
					output: outputTypeName,
					node: nodeTypeName,
				},
				nodeBody,
			),
		);
	} else {
		lines.push(...nodeBody(nodeTypeName, undefined, schema ? outputTypeName : undefined));
	}

	return lines.join('\n');
}

/**
 * Generate index file for a resource directory (e.g., resource_ticket/index.ts)
 * Re-exports all operation files within this resource
 *
 * @param node The node type description
 * @param version The specific version number
 * @param resource The resource name
 * @param operations Array of operation names for this resource
 */
export function generateResourceIndexFile(
	node: NodeTypeDescription,
	version: number,
	resource: string,
	operations: string[],
): string {
	const prefix = getPackagePrefix(node.name);
	const nodeName = prefix + toPascalCase(getNodeBaseName(node.name));
	const versionSuffix = versionToTypeName(version);

	const lines: string[] = [];

	lines.push('/**');
	lines.push(` * ${node.displayName} - ${toPascalCase(resource)} Resource`);
	lines.push(' * Re-exports all operation types for this resource.');
	lines.push(' */');
	lines.push('');

	// Import node types for union
	const nodeTypeNames: string[] = [];
	for (const op of operations.sort()) {
		const fileName = `operation_${toSnakeCase(op)}`;
		const nodeTypeName = `${nodeName}${versionSuffix}${toPascalCase(resource)}${toPascalCase(op)}Node`;
		nodeTypeNames.push(nodeTypeName);
		lines.push(`import type { ${nodeTypeName} } from './${fileName}';`);
	}
	lines.push('');

	// Re-export all operations
	for (const op of operations.sort()) {
		const fileName = `operation_${toSnakeCase(op)}`;
		lines.push(`export * from './${fileName}';`);
	}
	lines.push('');

	// Union type for this resource's nodes
	const resourceNodeTypeName = `${nodeName}${versionSuffix}${toPascalCase(resource)}Node`;
	if (nodeTypeNames.length === 1) {
		lines.push(`export type ${resourceNodeTypeName} = ${nodeTypeNames[0]};`);
	} else {
		lines.push(`export type ${resourceNodeTypeName} =`);
		for (const typeName of nodeTypeNames) {
			lines.push(`${INDENT}| ${typeName}`);
		}
		lines.push(`${INDENT};`);
	}

	return lines.join('\n');
}

/**
 * The default `operation` of a node that splits by operation only. The node
 * definition resolvers read it from the index header, so a request without an
 * operation gets the file of the operation that a new node uses.
 */
function findDefaultOperation(
	node: NodeTypeDescription,
	tree: DiscriminatorTree,
): string | undefined {
	if (tree.type !== 'single' || tree.discriminatorName !== 'operation') return undefined;
	const value = node.properties.find((p) => p.name === 'operation')?.default;
	return typeof value === 'string' && tree.discriminatorValues?.includes(value) ? value : undefined;
}

/**
 * Generate version-level index file for split structure (e.g., v1/index.ts)
 * Re-exports _shared.ts and all discriminator directories
 *
 * @param node The node type description
 * @param version The specific version number
 * @param tree The discriminator tree structure
 */
export function generateSplitVersionIndexFile(
	node: NodeTypeDescription,
	version: number,
	tree: DiscriminatorTree,
): string {
	const prefix = getPackagePrefix(node.name);
	const nodeName = prefix + toPascalCase(getNodeBaseName(node.name));
	const versionSuffix = versionToTypeName(version);

	const lines: string[] = [];

	lines.push('/**');
	lines.push(` * ${node.displayName} Node - Version ${version}`);
	lines.push(' * Re-exports all discriminator combinations.');
	const defaultOperation = findDefaultOperation(node, tree);
	if (defaultOperation) lines.push(` * Default operation: ${defaultOperation}`);
	lines.push(' */');
	lines.push('');

	// Collect all node type names for the union
	const nodeTypeNames: string[] = [];

	if (tree.type === 'resource_operation' && tree.resources) {
		// Import resource node types for union
		for (const [resource] of tree.resources) {
			const resourceNodeTypeName = `${nodeName}${versionSuffix}${toPascalCase(resource)}Node`;
			nodeTypeNames.push(resourceNodeTypeName);
			const resourceDir = `resource_${toSnakeCase(resource)}`;
			lines.push(`import type { ${resourceNodeTypeName} } from './${resourceDir}';`);
		}
		lines.push('');

		// Re-export resource directories
		for (const [resource] of tree.resources) {
			const resourceDir = `resource_${toSnakeCase(resource)}`;
			lines.push(`export * from './${resourceDir}';`);
		}
		lines.push('');
	} else if (tree.type === 'single' && tree.discriminatorName && tree.discriminatorValues) {
		// Single discriminator pattern (mode, etc.)
		const discName = tree.discriminatorName;

		// Import node types
		for (const value of tree.discriminatorValues.sort()) {
			const fileName = `${discName}_${toSnakeCase(value)}`;
			const nodeTypeName = `${nodeName}${versionSuffix}${toPascalCase(value)}Node`;
			nodeTypeNames.push(nodeTypeName);
			lines.push(`import type { ${nodeTypeName} } from './${fileName}';`);
		}
		lines.push('');

		// Re-export discriminator files
		for (const value of tree.discriminatorValues.sort()) {
			const fileName = `${discName}_${toSnakeCase(value)}`;
			lines.push(`export * from './${fileName}';`);
		}
		lines.push('');
	}

	// Generate the combined node type union
	const nodeTypeName = `${nodeName}${versionSuffix}Node`;
	if (nodeTypeNames.length === 1) {
		lines.push(`export type ${nodeTypeName} = ${nodeTypeNames[0]};`);
	} else if (nodeTypeNames.length > 1) {
		lines.push(`export type ${nodeTypeName} =`);
		for (const typeName of nodeTypeNames) {
			lines.push(`${INDENT}| ${typeName}`);
		}
		lines.push(`${INDENT};`);
	}

	return lines.join('\n');
}

/**
 * Plan the file structure for a split version directory
 * Returns a Map of relative file paths to their content
 * This separates the file structure planning from actual filesystem writing
 *
 * @param node The node type description
 * @param version The specific version number
 * @returns Map of relative path -> file content
 */
export function planSplitVersionFiles(
	node: NodeTypeDescription,
	version: number,
): Map<string, string> {
	const files = new Map<string, string>();

	// Get discriminator combinations
	const combinations = extractDiscriminatorCombinations(node);
	const tree = buildDiscriminatorTree(combinations);

	// Discover output schemas for this node/version
	const outputSchemas = discoverSchemasForNode(node.name, version, node.schemaPath);

	// No _shared.ts - each discriminator file is self-contained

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

				// Import depth: 6 levels deep (node/version/resource_x/operation.ts -> base)
				const content = generateDiscriminatorFile(
					node,
					version,
					combo,
					props,
					matchingSchema?.schema,
					6,
					findVariantSchemasForOperation(outputSchemas, resource, operation),
				);
				files.set(filePath, content);
			}

			// Generate resource index file (filter out Custom API Call operations)
			const filteredOperations = operations.filter((op) => !isCustomApiCall(op));
			const resourceIndexContent = generateResourceIndexFile(
				node,
				version,
				resource,
				filteredOperations,
			);
			files.set(`${resourceDir}/index.ts`, resourceIndexContent);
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

			const schemas = findRootSchemasForDiscriminator(outputSchemas, discName, value);
			// Import depth: 5 levels deep (node/version/mode.ts -> base)
			const content = generateDiscriminatorFile(
				node,
				version,
				combo,
				props,
				schemas.schema?.schema,
				5,
				schemas.variants,
			);
			files.set(fileName, content);
		}
	}

	// Generate version index file
	files.set('index.ts', generateSplitVersionIndexFile(node, version, tree));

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
 * Triggers produce main data without consuming any: they emit on the `main`
 * output and have no `main` input. AI sub-tool nodes (mcpClientTool,
 * `*Tool` variants, etc.) also have no `main` input, but they emit on
 * `ai_tool` rather than `main` — so a heuristic that only inspects inputs
 * misclassifies them. Check outputs explicitly.
 */
function isTriggerNode(node: NodeTypeDescription): boolean {
	return hasMainConnection(node.outputs) && !hasMainConnection(node.inputs);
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
 * Generate type file for a single specific version of a node
 * This creates files like v3.ts, v31.ts, v34.ts containing only that version's types
 * Properties are filtered to only include those that apply to the specific version
 *
 * The generated file includes:
 * - Config types for each resource/operation combination
 * - Output types (from JSON schemas if available)
 * - Individual node types pairing each config with its specific output
 * - A union type of all node types for type narrowing
 *
 * @param node The node type description
 * @param specificVersion The specific version number to generate for
 */
export function generateSingleVersionTypeFile(
	node: NodeTypeDescription,
	specificVersion: number,
): string {
	const prefix = getPackagePrefix(node.name);
	const nodeName = prefix + toPascalCase(getNodeBaseName(node.name));
	const isTrigger = isTriggerNode(node);
	const versionSuffix = versionToTypeName(specificVersion);

	// Filter properties to only include those that apply to this specific version
	const filteredProperties = filterPropertiesForVersion(node.properties, specificVersion);

	// Create a filtered node description for use in type generation
	const filteredNode: NodeTypeDescription = {
		...node,
		properties: filteredProperties,
		version: specificVersion, // Single version for this file
	};

	// Discover output schemas for this node/version
	const outputSchemas = discoverSchemasForNode(node.name, specificVersion, node.schemaPath);

	const lines: string[] = [];

	// Header with JSDoc
	lines.push('/**');
	lines.push(` * ${node.displayName} Node - Version ${specificVersion}`);
	if (node.description) {
		lines.push(` * ${node.description}`);
	}
	lines.push(' */');
	lines.push('');
	lines.push('');

	// Extract AI input types for narrowed subnode config (use builderHint if available)
	const aiInputTypes = extractAIInputTypesFromBuilderHint(node);
	const subnodeConfigTypeName =
		aiInputTypes.length > 0 ? `${nodeName}${versionSuffix}SubnodeConfig` : undefined;

	// Check filtered properties that will actually be output
	const outputProps = filteredProperties.filter((p) => !DISPLAY_ONLY_PROPERTY_TYPES.has(p.type));

	// Helper types (if needed) based on filtered properties
	const needsFilter = outputProps.some((p) => p.type === 'filter');
	const needsAssignment = outputProps.some((p) => p.type === 'assignmentCollection');
	const needsResourceMapper = outputProps.some((p) => p.type === 'resourceMapper');

	if (needsFilter || needsAssignment || needsResourceMapper) {
		lines.push('// Helper types for special n8n fields');
		if (needsFilter) {
			lines.push(generateFilterTypeDeclaration(false));
		}
		if (needsAssignment) {
			lines.push(generateAssignmentTypeDeclarations(false));
		}
		if (needsResourceMapper) {
			lines.push(generateResourceMapperTypeDeclaration(false));
		}
		lines.push('');
	}

	// Use filtered node for discriminated union generation
	const unionResult = generateDiscriminatedUnionForEntry(filteredNode, nodeName, versionSuffix);
	lines.push(unionResult.code);
	lines.push('');

	// Map from config type name to output type name (only populated when schema exists)
	const configToOutputType = new Map<string, string>();
	// Parameter variants of `output.json` (`output.<param>-<value>.json`), by config type name
	const configToVariants = new Map<string, ParameterVariants>();

	// Collect output types that have schemas
	const outputTypesToGenerate: Array<{ typeName: string; schema: JsonSchema }> = [];

	for (const configInfo of unionResult.configTypes) {
		// Try to find matching schema
		let matchingSchema =
			configInfo.resource && configInfo.operation
				? findSchemaForOperation(outputSchemas, configInfo.resource, configInfo.operation)
				: undefined;

		// Fallback for nodes without resource/operation discriminators: use the
		// root-level `output.json`, as the runtime does. Other root-level files belong
		// to operations, and a trigger can share its schema folder with an action.
		if (!matchingSchema && !configInfo.resource && !configInfo.operation) {
			matchingSchema = findSchemaForOperation(outputSchemas, '', 'output');
			const outputVariants = outputSchemas.filter(
				(s) => s.resource === '' && s.operation === 'output' && s.variant !== undefined,
			);
			const variants =
				matchingSchema?.operation === 'output' && outputVariants.length > 0
					? resolveParameterVariants(filteredProperties, outputVariants)
					: undefined;
			if (variants) configToVariants.set(configInfo.typeName, variants);
		}

		if (matchingSchema) {
			// Generate output type name by replacing 'Params' with 'Output'
			let outputTypeName = configInfo.typeName.replace(/Params$/, 'Output');
			// Handle case where type name doesn't end with Params (simple interface)
			if (outputTypeName === configInfo.typeName) {
				outputTypeName = `${configInfo.typeName}Output`;
			}

			outputTypesToGenerate.push({ typeName: outputTypeName, schema: matchingSchema.schema });
			configToOutputType.set(configInfo.typeName, outputTypeName);
		}
		// If no schema found, don't add to map - output field will be omitted
	}

	// Only generate Output Types section if there are schemas
	if (outputTypesToGenerate.length > 0) {
		for (const { typeName, schema } of outputTypesToGenerate) {
			lines.push(`export type ${typeName} = ${jsonSchemaToTypeScript(schema)};`);
			lines.push('');
		}
	}

	// Subnode Config section (for AI nodes)
	if (subnodeConfigTypeName) {
		const subnodeConfigCode = generateNarrowedSubnodeConfig(aiInputTypes, nodeName, versionSuffix);
		if (subnodeConfigCode) {
			lines.push(subnodeConfigCode);
			lines.push('');
		}
	}

	const credTypeName =
		node.credentials && node.credentials.length > 0
			? `${nodeName}${versionSuffix}Credentials`
			: undefined;

	if (node.credentials && node.credentials.length > 0) {
		lines.push(`export interface ${credTypeName} {`);
		const seenCreds = new Set<string>();
		for (const cred of node.credentials) {
			if (seenCreds.has(cred.name)) continue;
			seenCreds.add(cred.name);
			const optional = !cred.required ? '?' : '';
			lines.push(`${INDENT}${cred.name}${optional}: CredentialReference;`);
		}

		// Add generic auth credentials if node supports genericAuthType
		const hasGenericAuthType = node.properties.some(
			(p) => p.name === 'genericAuthType' && p.type === 'credentialsSelect',
		);
		if (hasGenericAuthType) {
			lines.push(
				`${INDENT}/** Generic auth credentials - set the 'genericAuthType' config parameter to select which one to use */`,
			);
			for (const credName of GENERIC_AUTH_TYPE_VALUES) {
				if (!seenCreds.has(credName)) {
					seenCreds.add(credName);
					lines.push(`${INDENT}${credName}?: CredentialReference;`);
				}
			}
		}

		lines.push('}');
		lines.push('');
	}

	// Generate base type with common fields to avoid repetition
	const baseTypeName = `${nodeName}${versionSuffix}NodeBase`;
	lines.push(`interface ${baseTypeName} {`);
	lines.push(`${INDENT}type: '${node.name}';`);
	lines.push(`${INDENT}version: ${specificVersion};`);
	if (isTrigger) {
		lines.push(`${INDENT}isTrigger: true;`);
	}
	lines.push('}');
	lines.push('');

	// Generate individual node types pairing each config with its output (if available)
	// Using explicit named types for LLM clarity and self-documentation
	const individualNodeTypes: string[] = [];

	for (const configInfo of unionResult.configTypes) {
		const outputTypeName = configToOutputType.get(configInfo.typeName);
		// Generate individual node type name from config type
		const individualTypeName = configInfo.typeName.replace(/Config$/, 'Node');
		// Handle case where type name doesn't end with Config
		const finalTypeName =
			individualTypeName === configInfo.typeName
				? `${configInfo.typeName}Node`
				: individualTypeName;

		individualNodeTypes.push(finalTypeName);

		// Include narrowed subnode config in the NodeConfig if available
		// subnodes field is required if any AI input type is required
		const hasRequiredSubnodes = aiInputTypes.some((input) => input.required);
		const nodeBody = (typeName: string, paramsConstraint?: string, output?: string) => {
			const configType = buildNodeConfigType(
				paramsConstraint ? `${configInfo.typeName} & ${paramsConstraint}` : configInfo.typeName,
				{
					credentialsTypeName: credTypeName,
					subnodeConfigTypeName: subnodeConfigTypeName ?? undefined,
					subnodesRequired: hasRequiredSubnodes,
				},
			);
			return [
				`export type ${typeName} = ${baseTypeName} & {`,
				`${INDENT}config: ${configType};`,
				...(output ? [`${INDENT}output?: Items<${output}>;`] : []),
				'};',
				'',
			];
		};

		const variants = configToVariants.get(configInfo.typeName);
		if (variants && outputTypeName) {
			const base = finalTypeName.replace(/Node$/, '');
			lines.push(
				...generateParameterVariantTypes(
					variants,
					{ base, output: outputTypeName, node: finalTypeName },
					nodeBody,
				),
				'',
			);
		} else {
			lines.push(...nodeBody(finalTypeName, undefined, outputTypeName));
		}
	}

	// Generate union type of all individual node types
	const nodeTypeName = `${nodeName}${versionSuffix}Node`;

	if (individualNodeTypes.length === 1) {
		// Single node type - just export as alias
		lines.push(`export type ${nodeTypeName} = ${individualNodeTypes[0]};`);
	} else if (individualNodeTypes.length > 1) {
		// Multiple node types - create union
		lines.push(`export type ${nodeTypeName} =`);
		for (let i = 0; i < individualNodeTypes.length; i++) {
			lines.push(`${INDENT}| ${individualNodeTypes[i]}`);
		}
		lines.push(`${INDENT};`);
	} else {
		// No config types - shouldn't happen, but handle gracefully
		lines.push(`export type ${nodeTypeName} = ${baseTypeName} & {`);
		lines.push(
			`${INDENT}config: ${buildNodeConfigType('Record<string, unknown>', { credentialsTypeName: credTypeName })};`,
		);
		lines.push('};');
	}

	return lines.join('\n');
}

/**
 * Generate index file for a node directory that re-exports all individual versions
 * Creates files like set/index.ts that exports from v3.ts, v31.ts, v34.ts and creates union type
 * @param node A sample node description (used for display name and name)
 * @param versions Array of individual version numbers to include
 */
export function generateVersionIndexFile(
	node: NodeTypeDescription,
	versions: number[],
	splitVersions: Set<number> = new Set(),
): string {
	const prefix = getPackagePrefix(node.name);
	const typeName = prefix + toPascalCase(getNodeBaseName(node.name));

	// Sort by version descending (highest first)
	const sortedVersions = [...versions].sort((a, b) => b - a);

	const lines: string[] = [];

	lines.push('/**');
	lines.push(` * ${node.displayName} Node Types`);
	lines.push(' *');
	lines.push(' * Re-exports all version-specific types and provides combined union type.');
	lines.push(' */');
	lines.push('');

	// Import node types from each version file/directory for use in union type
	const nodeTypeNames: string[] = [];
	for (const version of sortedVersions) {
		const fileName = versionToFileName(version);
		const versionSuffix = versionToTypeName(version);
		const nodeTypeName = `${typeName}${versionSuffix}Node`;
		nodeTypeNames.push(nodeTypeName);

		// For split versions, import from directory index; for flat versions, import from file
		const importPath = splitVersions.has(version) ? `./${fileName}` : `./${fileName}`;
		lines.push(`import type { ${nodeTypeName} } from '${importPath}';`);
	}
	lines.push('');

	// Re-export from each version file/directory
	for (const version of sortedVersions) {
		const fileName = versionToFileName(version);
		// Both flat files and directories use the same export syntax
		// TypeScript resolves ./v1 to either ./v1.ts or ./v1/index.ts
		lines.push(`export * from './${fileName}';`);
		// Note: Schema files (.schema.js) are CommonJS JavaScript loaded at runtime via require(),
		// not TypeScript exports. They are not re-exported from this index file.
	}
	lines.push('');

	// Generate combined union type
	lines.push('// Combined union type for all versions');
	lines.push(`export type ${typeName}Node = ${nodeTypeNames.join(' | ')};`);

	return lines.join('\n');
}

/**
 * Generate complete type file for a single node (or multiple version entries of the same node)
 * @deprecated Use generateSingleVersionTypeFile and generateVersionIndexFile instead
 */
export function generateNodeTypeFile(nodes: NodeTypeDescription | NodeTypeDescription[]): string {
	// Handle single node for backwards compatibility
	const nodeArray = Array.isArray(nodes) ? nodes : [nodes];
	const node = nodeArray[0]; // Use first node for metadata
	const prefix = getPackagePrefix(node.name);
	const nodeName = prefix + toPascalCase(getNodeBaseName(node.name));
	const isTrigger = isTriggerNode(node);

	// Collect all versions across all entries
	const allVersions: number[] = [];
	for (const n of nodeArray) {
		const versions = Array.isArray(n.version) ? n.version : [n.version];
		allVersions.push(...versions);
	}

	const lines: string[] = [];

	// Header with JSDoc
	lines.push(generateNodeJSDoc(node));
	lines.push('');
	lines.push('');

	// Check properties that will actually be output across all node entries
	const outputProps = nodeArray.flatMap((n) =>
		n.properties.filter((p) => !DISPLAY_ONLY_PROPERTY_TYPES.has(p.type)),
	);

	// Helper types (if needed) - only add if they'll actually be used in output
	const needsFilter = outputProps.some((p) => p.type === 'filter');
	const needsAssignment = outputProps.some((p) => p.type === 'assignmentCollection');
	const needsResourceMapper = outputProps.some((p) => p.type === 'resourceMapper');

	if (needsFilter || needsAssignment || needsResourceMapper) {
		lines.push('// Helper types for special n8n fields');
		if (needsFilter) {
			lines.push(generateFilterTypeDeclaration(false));
		}
		if (needsAssignment) {
			lines.push(generateAssignmentTypeDeclarations(false));
		}
		if (needsResourceMapper) {
			lines.push(generateResourceMapperTypeDeclaration(false));
		}
		lines.push('');
	}

	// Note: fixedCollection types are represented as Record<string, unknown>
	// to avoid naming conflicts across nodes with different structures

	// Generate discriminated union or simple interface for each node entry
	// Sort by highest version descending so newest is first
	const sortedNodes = [...nodeArray].sort((a, b) => {
		const aHighest = getHighestVersion(a.version);
		const bHighest = getHighestVersion(b.version);
		return bHighest - aHighest;
	});

	for (const n of sortedNodes) {
		const entryVersion = getHighestVersion(n.version);
		const entryVersionSuffix = versionToTypeName(entryVersion);
		const unionResult = generateDiscriminatedUnionForEntry(n, nodeName, entryVersionSuffix);
		lines.push(unionResult.code);
		lines.push('');
	}

	// Collect all credentials from all node entries
	const allCredentials: Array<{ name: string; required?: boolean }> = [];
	const seenCreds = new Set<string>();
	for (const n of nodeArray) {
		if (n.credentials) {
			for (const cred of n.credentials) {
				if (!seenCreds.has(cred.name)) {
					seenCreds.add(cred.name);
					allCredentials.push(cred);
				}
			}
		}
	}

	for (const n of sortedNodes) {
		const entryVersion = getHighestVersion(n.version);
		const entryVersionSuffix = versionToTypeName(entryVersion);

		if (n.credentials && n.credentials.length > 0) {
			lines.push(`export interface ${nodeName}${entryVersionSuffix}Credentials {`);
			const seenCreds = new Set<string>();
			for (const cred of n.credentials) {
				if (seenCreds.has(cred.name)) continue;
				seenCreds.add(cred.name);
				const optional = !cred.required ? '?' : '';
				lines.push(`${INDENT}${cred.name}${optional}: CredentialReference;`);
			}

			// Add generic auth credentials if node supports genericAuthType
			const hasGenericAuthType = n.properties.some(
				(p) => p.name === 'genericAuthType' && p.type === 'credentialsSelect',
			);
			if (hasGenericAuthType) {
				lines.push(
					`${INDENT}/** Generic auth credentials - set the 'genericAuthType' config parameter to select which one to use */`,
				);
				for (const credName of GENERIC_AUTH_TYPE_VALUES) {
					if (!seenCreds.has(credName)) {
						seenCreds.add(credName);
						lines.push(`${INDENT}${credName}?: CredentialReference;`);
					}
				}
			}

			lines.push('}');
			lines.push('');
		}
	}

	const nodeTypeNames: string[] = [];

	for (const n of sortedNodes) {
		const entryVersion = getHighestVersion(n.version);
		const entryVersionSuffix = versionToTypeName(entryVersion);
		const versions = Array.isArray(n.version) ? n.version : [n.version];
		const versionUnion = versions
			.sort((a, b) => a - b)
			.map((v) => String(v))
			.join(' | ');

		const nodeTypeName = `${nodeName}${entryVersionSuffix}Node`;
		nodeTypeNames.push(nodeTypeName);

		const credType =
			n.credentials && n.credentials.length > 0
				? `${nodeName}${entryVersionSuffix}Credentials`
				: undefined;

		lines.push(`export type ${nodeTypeName} = {`);
		lines.push(`${INDENT}type: '${n.name}';`);
		lines.push(`${INDENT}version: ${versionUnion};`);
		lines.push(
			`${INDENT}config: ${buildNodeConfigType(`${nodeName}${entryVersionSuffix}Params`, {
				credentialsTypeName: credType,
			})};`,
		);

		if (isTrigger) {
			lines.push(`${INDENT}isTrigger: true;`);
		}

		lines.push('};');
		lines.push('');
	}

	// Generate union type for all node versions (for backwards compatibility)
	lines.push(`export type ${nodeName}Node = ${nodeTypeNames.join(' | ')};`);

	return lines.join('\n');
}

/**
 * Generate discriminated union for a specific node entry with a given version suffix
 * Returns structured result with config type info for linking with output types
 */
function generateDiscriminatedUnionForEntry(
	node: NodeTypeDescription,
	nodeName: string,
	versionSuffix: string,
): DiscriminatedUnionResult {
	const combinations = extractDiscriminatorCombinations(node);
	const lines: string[] = [];
	const configTypes: ConfigTypeInfo[] = [];

	if (combinations.length === 0) {
		// No discriminators - generate simple interface
		const configName = `${nodeName}${versionSuffix}Params`;
		lines.push(`export interface ${configName} {`);

		// Merge duplicate collection properties (e.g., multiple 'options' collections with different displayOptions)
		const mergedProps = mergeCollectionProperties(node.properties);
		for (const prop of mergedProps) {
			const propLine = generatePropertyLine(prop, isPropertyOptional(prop));
			if (propLine) {
				lines.push(propLine);
			}
		}

		lines.push('}');

		// Single config type with no discriminators
		configTypes.push({
			typeName: configName,
			discriminators: {},
		});

		return {
			code: lines.join('\n'),
			configTypes,
		};
	}

	// Generate individual config types for each combination
	// Include version suffix to avoid duplicate type names when multiple versions exist
	const configTypeNames: string[] = [];

	for (const combo of combinations) {
		// Build config name from all discriminator values + version suffix
		const comboValues = Object.entries(combo)
			.filter(([_, v]) => v !== undefined)
			.map(([_, v]) => toPascalCase(v!));
		const configName = `${nodeName}${versionSuffix}${comboValues.join('')}Params`;
		configTypeNames.push(configName);

		// Track config info for linking with output types
		const configInfo: ConfigTypeInfo = {
			typeName: configName,
			resource: combo.resource,
			operation: combo.operation,
			discriminators: {},
		};
		for (const [key, value] of Object.entries(combo)) {
			if (value !== undefined) {
				configInfo.discriminators[key] = value;
			}
		}
		configTypes.push(configInfo);

		// Get properties for this combination
		const props = getPropertiesForCombination(node, combo);

		// Find description for JSDoc from any discriminator property
		let description: string | undefined;
		for (const [key, value] of Object.entries(combo)) {
			if (value === undefined) continue;
			const discProp = node.properties.find(
				(p) => p.name === key && p.options?.some((o) => o.value === value),
			);
			if (discProp) {
				description = discProp.options?.find((o) => o.value === value)?.description;
				if (description) break;
			}
		}

		if (description) {
			lines.push(`/** ${description} */`);
		}

		lines.push(`export type ${configName} = {`);

		emitNodeHintForCombo(lines, node, combo);

		// Discriminator literal fields for this combo.
		for (const [key, value] of Object.entries(combo)) {
			if (value !== undefined) {
				lines.push(`${INDENT}${key}: '${value}';`);
			}
		}

		// Merge same-named declarations (e.g. UX forks like BigQuery's sqlQuery)
		// so the emitted type def reflects the OR of variants accurately.
		const mergedProps = mergeCollectionProperties(props);
		for (const prop of mergedProps) {
			// Pass combo as discriminator context to filter redundant displayOptions
			const propLine = generatePropertyLine(prop, isPropertyOptional(prop), combo);
			if (propLine) {
				lines.push(propLine);
			}
		}

		lines.push('};');
		lines.push('');
	}

	return {
		code: lines.join('\n'),
		configTypes,
	};
}

/**
 * Generate index file with re-exports
 */
export function generateIndexFile(nodes: NodeTypeDescription[]): string {
	const lines: string[] = [];

	lines.push('/**');
	lines.push(' * Generated Node Types');
	lines.push(' *');
	lines.push(' * This file is auto-generated by scripts/generate-types.ts');
	lines.push(' * Do not edit manually.');
	lines.push(' *');
	lines.push(' * To regenerate:');
	lines.push(' *   pnpm generate-types');
	lines.push(' */');
	lines.push('');

	// Group nodes by package
	const byPackage = new Map<string, NodeTypeDescription[]>();
	for (const node of nodes) {
		const pkg = getPackageName(node.name);
		if (!byPackage.has(pkg)) {
			byPackage.set(pkg, []);
		}
		byPackage.get(pkg)!.push(node);
	}

	// Import all node types for use in AllNodeTypes union (must be at top)
	// (export * re-exports but doesn't bring into scope)
	lines.push('// Import node types for AllNodeTypes union');
	const sortedNodes = [...nodes].sort((a, b) => a.name.localeCompare(b.name));
	for (const [pkg, pkgNodes] of byPackage) {
		const sortedPkgNodes = pkgNodes.sort((a, b) => a.name.localeCompare(b.name));
		// Import each node type from its file
		for (const node of sortedPkgNodes) {
			const fileName = nodeNameToFileName(node.name);
			const prefix = getPackagePrefix(node.name);
			const nodeName = prefix + toPascalCase(getNodeBaseName(node.name));
			lines.push(`import type { ${nodeName}Node } from './nodes/${pkg}/${fileName}';`);
		}
	}
	lines.push('');

	// Generate exports by package
	for (const [pkg, pkgNodes] of byPackage) {
		lines.push(`// ${pkg}`);
		for (const node of pkgNodes.sort((a, b) => a.name.localeCompare(b.name))) {
			const fileName = nodeNameToFileName(node.name);
			lines.push(`export * from './nodes/${pkg}/${fileName}';`);
		}
		lines.push('');
	}

	// Generate KnownNodeType union (string literal union of all node type names)
	lines.push('// Combined type union of node type strings');
	lines.push('export type KnownNodeType =');
	for (let i = 0; i < nodes.length; i++) {
		lines.push(`${INDENT}| '${nodes[i].name}'`);
	}
	lines.push(`${INDENT};`);
	lines.push('');

	// Generate AllNodeTypes union (union of all *Node types for use with NodeFn)
	lines.push('// Union of all node input types for type-safe node() function');
	lines.push('export type AllNodeTypes =');
	for (let i = 0; i < sortedNodes.length; i++) {
		const node = sortedNodes[i];
		const prefix = getPackagePrefix(node.name);
		const nodeName = prefix + toPascalCase(getNodeBaseName(node.name));
		lines.push(`${INDENT}| ${nodeName}Node`);
	}
	lines.push(`${INDENT};`);

	return lines.join('\n');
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
/**
 * Format displayOptions as a JSDoc annotation string.
 * Format: @displayOptions.show { key: [values] }
 */
function formatSubnodeDisplayOptionsAsJSDoc(
	displayOptions: AIInputTypeInfo['displayOptions'],
): string | undefined {
	if (!displayOptions) return undefined;

	const parts: string[] = [];

	if (displayOptions.show && Object.keys(displayOptions.show).length > 0) {
		const showObj = Object.entries(displayOptions.show)
			.map(([key, values]) => `${key}: ${JSON.stringify(values)}`)
			.join(', ');
		parts.push(`@displayOptions.show { ${showObj} }`);
	}

	if (displayOptions.hide && Object.keys(displayOptions.hide).length > 0) {
		const hideObj = Object.entries(displayOptions.hide)
			.map(([key, values]) => `${key}: ${JSON.stringify(values)}`)
			.join(', ');
		parts.push(`@displayOptions.hide { ${hideObj} }`);
	}

	return parts.length > 0 ? parts.join(`\n${INDENT} * `) : undefined;
}

/**
 * Generate a narrowed SubnodeConfig interface for a node based on its accepted AI input types.
 *
 * @param aiInputTypes Array of AI input types with required status
 * @param nodeName The node name (PascalCase, e.g., 'LcAgent')
 * @param versionSuffix The version suffix (e.g., 'V31')
 * @param comboSuffix Optional suffix for discriminator combinations (e.g., 'RetrieveAsTool')
 * @returns TypeScript interface code, or null if no AI inputs
 */
export function generateNarrowedSubnodeConfig(
	aiInputTypes: AIInputTypeInfo[],
	nodeName: string,
	versionSuffix: string,
	comboSuffix: string = '',
): string | null {
	if (aiInputTypes.length === 0) {
		return null;
	}

	const lines: string[] = [];
	const interfaceName = `${nodeName}${versionSuffix}${comboSuffix}SubnodeConfig`;

	lines.push(`export interface ${interfaceName} {`);

	for (const aiInput of aiInputTypes) {
		const fieldInfo = AI_TYPE_TO_SUBNODE_FIELD[aiInput.type];
		if (!fieldInfo) {
			continue;
		}

		let typeStr: string;
		if (fieldInfo.isArray) {
			typeStr = `${fieldInfo.instanceType}[]`;
		} else if (fieldInfo.canBeMultiple) {
			typeStr = `${fieldInfo.instanceType} | ${fieldInfo.instanceType}[]`;
		} else {
			typeStr = fieldInfo.instanceType;
		}

		// Add JSDoc comment for displayOptions if present
		if (aiInput.displayOptions) {
			const displayOptionsJSDoc = formatSubnodeDisplayOptionsAsJSDoc(aiInput.displayOptions);
			if (displayOptionsJSDoc) {
				lines.push(`${INDENT}/**`);
				lines.push(`${INDENT} * ${displayOptionsJSDoc}`);
				lines.push(`${INDENT} */`);
			}
		}

		// Mark field as optional only if not required
		const optional = aiInput.required ? '' : '?';
		lines.push(`${INDENT}${fieldInfo.fieldName}${optional}: ${typeStr};`);
	}

	lines.push('}');

	return lines.join('\n');
}

/**
 * Get the instance type imports needed for a set of AI input types.
 *
 * @param aiInputTypes Array of AI input types
 * @returns Array of instance type names to import
 */
export function getSubnodeInstanceTypeImports(aiInputTypes: AIInputTypeInfo[]): string[] {
	const imports: string[] = [];

	for (const aiInput of aiInputTypes) {
		const fieldInfo = AI_TYPE_TO_SUBNODE_FIELD[aiInput.type];
		if (fieldInfo && !imports.includes(fieldInfo.instanceType)) {
			imports.push(fieldInfo.instanceType);
		}
	}

	return imports;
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
 * Generate version-specific type files for a package
 * Creates directory structure: nodes/{package}/{nodeName}/v{version}.ts (or v{version}/) and index.ts
 * Each individual version gets its own file or directory (for split structure) with filtered properties
 *
 * For nodes with resource/operation or mode discriminators, creates split structure:
 *   v1/
 *     _shared.ts
 *     index.ts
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
			const splitVersionsSet = new Set<number>();

			for (const node of nodes) {
				const versions = Array.isArray(node.version) ? node.version : [node.version];
				for (const version of versions) {
					if (!versionToNode.has(version)) {
						versionToNode.set(version, node);
						allVersions.push(version);
					}
				}
			}

			for (const version of allVersions) {
				const sourceNode = versionToNode.get(version)!;
				const fileName = versionToFileName(version);
				const versionNode = nodeForVersionSplit(sourceNode, version);

				if (hasDiscriminatorPattern(versionNode)) {
					const versionDir = path.join(nodeDir, fileName);
					const plan = planSplitVersionFiles(versionNode, version);
					nodeSplitPlans.push({ baseDir: versionDir, plan });
					splitVersionsSet.add(version);
				} else {
					const content = generateSingleVersionTypeFile(sourceNode, version);
					nodeWrites.push({ path: path.join(nodeDir, `${fileName}.ts`), content });

					const schemaContent = generateSingleVersionSchemaFile(sourceNode, version);
					nodeWrites.push({
						path: path.join(nodeDir, `${fileName}.schema.js`),
						content: schemaContent,
					});
				}
			}

			const indexContent = generateVersionIndexFile(nodes[0], allVersions, splitVersionsSet);
			nodeWrites.push({ path: path.join(nodeDir, 'index.ts'), content: indexContent });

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

	// Generate root index file
	if (allNodes.length > 0) {
		const indexContent = generateIndexFile(allNodes);
		await fs.promises.writeFile(path.join(outputDir, 'index.ts'), indexContent);
	}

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
		// Generate placeholder if no nodes found
		const placeholderContent = `/**
 * Generated Node Types
 *
 * This file is auto-generated by scripts/generate-types.ts
 * Do not edit manually.
 *
 * No nodes were found. Run 'pnpm build' in nodes-base and nodes-langchain first.
 *
 * @generated
 */

export {};
`;
		await fs.promises.writeFile(path.join(DEV_OUTPUT_PATH, 'index.ts'), placeholderContent);
		console.log('Generated placeholder index.ts (no nodes found)');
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
