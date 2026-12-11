/**
 * Plain node search helper for n8n node type descriptions.
 *
 * Searches nodes by name/description and assembles a formatted result that
 * includes discriminator information (resource/operation, mode) for split
 * type files. Pure function — no LangChain dependency. The LangChain `tool()`
 * wrapper lives in `@n8n/ai-workflow-builder` and re-uses this implementation.
 *
 * LLM agents read this text on every workflow build, so the format is compact:
 * one header line for each node and one line for each resource.
 */

import { isTriggerNodeType, type IParameterBuilderHint, type IRelatedNode } from 'n8n-workflow';

import { getDefaultNodeVersion } from './default-version';
import type { ModeInfo } from './discriminator-utils';
import type { LeanNodeTypeDescription } from './lean-node-type';
import type { NodeTypeParser, ParsedNodeType } from './node-type-parser';
import type { ResourceInfo, OperationInfo } from './resource-operation-extractor';

/**
 * Simplified operation info for discriminator display
 */
interface DiscriminatorOperationInfo {
	value: string;
	displayName?: string;
	description?: string;
	builderHint?: IParameterBuilderHint;
}

/**
 * Simplified resource info for discriminator display
 */
interface DiscriminatorResourceInfo {
	value: string;
	displayName?: string;
	description?: string;
	builderHint?: IParameterBuilderHint;
	operations: DiscriminatorOperationInfo[];
}

/**
 * Discriminator info structure for search results
 */
type DiscriminatorInfo =
	| { type: 'resource_operation'; resources: DiscriminatorResourceInfo[] }
	| { type: 'operation'; operations: DiscriminatorOperationInfo[] }
	| { type: 'mode'; modes: ModeInfo[] }
	| { type: 'none' };

/**
 * Get the default version of a node and the description that serves it. This is the
 * version that the search engine prints, so each part of a result agrees.
 *
 * Without a version, the parser returns the description with the latest version.
 * A newer version can be opt-in, so that is not always the default description.
 */
function getDefaultLeanNodeType(
	nodeTypeParser: NodeTypeParser,
	nodeId: string,
): { nodeType: LeanNodeTypeDescription; version: number } | undefined {
	const latest = nodeTypeParser.getLeanNodeType(nodeId);
	if (!latest) return undefined;

	// All descriptions of a versioned node have the same `defaultVersion`.
	const withDefault =
		latest.defaultVersion !== undefined
			? nodeTypeParser.getLeanNodeType(nodeId, latest.defaultVersion)
			: null;
	const nodeType = withDefault ?? latest;
	return { nodeType, version: getDefaultNodeVersion(nodeType) };
}

/**
 * Format builder hint for a node by reading from its node type definition
 */
function formatBuilderHint(
	nodeTypeParser: NodeTypeParser,
	nodeId: string,
	version: number,
): string {
	const nodeType = nodeTypeParser.getLeanNodeType(nodeId, version);
	const hint = nodeType?.builderHint?.searchHint;
	if (!hint) return '';
	return `  @builderHint ${hint}`;
}

/**
 * Get direct related node IDs for a node from its builderHint.relatedNodes.
 */
function getDirectRelatedNodeIds(
	nodeTypeParser: NodeTypeParser,
	nodeId: string,
	version: number,
): string[] {
	const nodeType = nodeTypeParser.getLeanNodeType(nodeId, version);
	const relatedNodes = nodeType?.builderHint?.relatedNodes;
	if (!relatedNodes) return [];

	return relatedNodes.map((r) => r.nodeType);
}

/**
 * Get related nodes with their hints.
 */
function getRelatedNodesWithHints(
	nodeTypeParser: NodeTypeParser,
	nodeId: string,
	version: number,
	nodeFilter?: (nodeId: string) => boolean,
): IRelatedNode[] | undefined {
	const nodeType = nodeTypeParser.getLeanNodeType(nodeId, version);
	return nodeType?.builderHint?.relatedNodes?.filter((r) => nodeFilter?.(r.nodeType) ?? true);
}

/**
 * Format related nodes with hints for display.
 * Returns formatted string or empty string if no related nodes with hints.
 */
function formatRelatedNodesWithHints(relatedNodes: IRelatedNode[]): string {
	if (relatedNodes.length === 0) return '';

	const lines = ['  @relatedNodes'];
	for (const related of relatedNodes) {
		lines.push(`    - ${related.nodeType}: "${related.relationHint}"`);
	}
	return lines.join('\n');
}

/**
 * Recursively collect all related nodes for a set of node IDs.
 * Uses a visited set to prevent infinite recursion from circular references.
 */
function collectAllRelatedNodeIds(
	nodeTypeParser: NodeTypeParser,
	initialNodeIds: Array<{ id: string; version: number }>,
	excludeNodeIds: Set<string>,
): Set<string> {
	const allRelated = new Set<string>();
	const visited = new Set<string>();

	// Add initial nodes to visited to avoid re-processing them
	for (const node of initialNodeIds) {
		visited.add(node.id);
	}

	// Also mark excluded nodes as visited
	for (const id of excludeNodeIds) {
		visited.add(id);
	}

	// Process queue of nodes to check for related nodes
	const queue: Array<{ id: string; version: number }> = [...initialNodeIds];

	while (queue.length > 0) {
		const current = queue.shift()!;
		const relatedIds = getDirectRelatedNodeIds(nodeTypeParser, current.id, current.version);

		for (const relatedId of relatedIds) {
			if (visited.has(relatedId)) {
				continue; // Already processed or excluded
			}

			visited.add(relatedId);
			allRelated.add(relatedId);

			// Get the related node's version and add to queue for recursive processing
			const related = getDefaultLeanNodeType(nodeTypeParser, relatedId);
			if (related) {
				queue.push({ id: relatedId, version: related.version });
			}
		}
	}

	return allRelated;
}

/**
 * Maps NodeConnectionType to SDK function and subnode field
 */
const CONNECTION_TYPE_TO_SDK: Record<string, { fn: string; subnodeField: string }> = {
	ai_tool: { fn: 'tool()', subnodeField: 'subnodes.tools' },
	ai_vectorStore: { fn: 'vectorStore()', subnodeField: 'subnodes.vectorStore' },
	ai_retriever: { fn: 'retriever()', subnodeField: 'subnodes.retriever' },
	ai_languageModel: { fn: 'languageModel()', subnodeField: 'subnodes.model' },
	ai_memory: { fn: 'memory()', subnodeField: 'subnodes.memory' },
	ai_outputParser: { fn: 'outputParser()', subnodeField: 'subnodes.outputParser' },
	ai_embedding: { fn: 'embeddings()', subnodeField: 'subnodes.embeddings' },
	ai_document: { fn: 'documentLoader()', subnodeField: 'subnodes.documentLoader' },
	ai_textSplitter: { fn: 'textSplitter()', subnodeField: 'subnodes.textSplitter' },
};

/**
 * Display name overrides for confusing mode names
 * Maps mode value -> original display name -> clearer display name
 */
const MODE_DISPLAY_NAME_OVERRIDES: Record<string, Record<string, string>> = {
	retrieve: {
		'Retrieve Documents (As Vector Store for Chain/Tool)':
			'Retrieve Documents (As Vector Store for Chain)',
	},
};

/**
 * Consumers outside this package match on this label. Prompts also name the
 * resource, operation and mode values "discriminators".
 */
const DISCRIMINATORS_LABEL = '  Discriminators:';

/** A description with this many words or fewer does not say more than the name. */
const MAX_TRIVIAL_DESCRIPTION_WORDS = 4;

/** Words that add no information to an operation or resource description. */
const FILLER_WORDS = new Set([
	'a',
	'an',
	'the',
	'of',
	'to',
	'in',
	'on',
	'for',
	'from',
	'by',
	'with',
	'about',
	'all',
	'many',
	'one',
	'or',
	'and',
	'new',
	'list',
	'information',
	'info',
	'data',
	'details',
]);

function toWords(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((word) => word.length > 0);
}

function splitCamelCase(text: string): string {
	return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
}

/** Crude stem, so that "Archives" equals "archive" and "companies" equals "company". */
function stem(word: string): string {
	return word
		.replace(/ies$/, 'y')
		.replace(/(ing|ed|es|s)$/, '')
		.replace(/e$/, '');
}

/**
 * Return true when a description says more than the names it belongs to.
 * "Create a contact" on `contact` / `create` adds nothing.
 */
function addsInformation(description: string, names: Array<string | undefined>): boolean {
	if (description.trim().split(/\s+/).length <= MAX_TRIVIAL_DESCRIPTION_WORDS) return false;

	const known = new Set(
		names.flatMap((name) => (name ? toWords(splitCamelCase(name)) : [])).map(stem),
	);
	return toWords(description).some(
		(word) => word.length > 1 && !FILLER_WORDS.has(word) && !known.has(stem(word)),
	);
}

/** Format `value` or `value (description)`. The description stays on the same line. */
function formatValueWithDescription(
	value: string,
	description: string | undefined,
	names: Array<string | undefined>,
): string {
	if (!description || !addsInformation(description, names)) return value;
	return `${value} (${description.replace(/\s+/g, ' ').trim()})`;
}

/**
 * Format the operations of one resource (or of an operation-only node) on one line.
 * Operation builder hints follow, one line each, with the operation name as prefix.
 */
function formatOperations(
	operations: DiscriminatorOperationInfo[],
	resource: DiscriminatorResourceInfo | undefined,
	hintIndent: string,
): { inline: string; hintLines: string[] } {
	const inline = operations
		.map((op) =>
			formatValueWithDescription(op.value, op.description, [
				op.value,
				op.displayName,
				resource?.value,
				resource?.displayName,
			]),
		)
		.join(', ');

	const hintLines = operations.flatMap((op) =>
		op.builderHint ? [`${hintIndent}@builderHint ${op.value}: ${op.builderHint.propertyHint}`] : [],
	);

	return { inline, hintLines };
}

function formatResourceOperationLines(resources: DiscriminatorResourceInfo[]): string[] {
	const lines: string[] = ['  resource → operations:'];
	for (const resource of resources) {
		const label = formatValueWithDescription(resource.value, resource.description, [
			resource.value,
			resource.displayName,
		]);
		const { inline, hintLines } = formatOperations(resource.operations, resource, '      ');

		lines.push(`    ${label}: ${inline}`.trimEnd());
		if (resource.builderHint) {
			lines.push(`      @builderHint ${resource.builderHint.propertyHint}`);
		}
		lines.push(...hintLines);
	}
	return lines;
}

function formatOperationLines(operations: DiscriminatorOperationInfo[]): string[] {
	const { inline, hintLines } = formatOperations(operations, undefined, '    ');
	return [`  operations: ${inline}`, ...hintLines];
}

/**
 * Format one mode on one line. The SDK function mapping is included only if showSdkMapping is true.
 */
function formatModeLines(mode: ModeInfo, showSdkMapping: boolean): string[] {
	// Apply display name override if available (to remove confusing text)
	const displayName =
		MODE_DISPLAY_NAME_OVERRIDES[mode.value]?.[mode.displayName] ?? mode.displayName;

	let line = `  mode ${mode.value}: "${displayName}"`;

	if (showSdkMapping) {
		const sdkMapping = mode.outputConnectionType
			? CONNECTION_TYPE_TO_SDK[mode.outputConnectionType]
			: undefined;

		if (sdkMapping) {
			// Include mode parameter in the SDK function call for clarity
			const fnWithMode = sdkMapping.fn.replace('()', `({ mode: '${mode.value}' })`);
			line += ` → use ${fnWithMode} for ${sdkMapping.subnodeField}`;
		} else {
			line += ' → use node()';
		}
	}

	if (mode.description) {
		line += ` — ${mode.description.replace(/\s+/g, ' ').trim()}`;
	}

	const lines = [line];
	if (mode.builderHint) {
		lines.push(`    @builderHint ${mode.builderHint.propertyHint}`);
	}
	return lines;
}

/**
 * Read pre-computed discriminator info for a node at a given version.
 * The extractors that produce this metadata are run once at index build
 * time inside `toLeanNodeType`, so this is now a pure dictionary lookup —
 * `properties` does not need to be retained on the lean node-type.
 */
function getDiscriminatorInfo(
	nodeTypeParser: NodeTypeParser,
	nodeId: string,
	version: number,
): DiscriminatorInfo {
	const precomputed = nodeTypeParser.getVersionDiscriminators(nodeId, version);
	if (!precomputed) {
		return { type: 'none' };
	}

	const { resourceOperations, operationDiscriminator, modeDiscriminator } = precomputed;

	if (resourceOperations && resourceOperations.resources.length > 0) {
		const resources: DiscriminatorResourceInfo[] = resourceOperations.resources
			.filter((r: ResourceInfo) => r.value !== '__CUSTOM_API_CALL__')
			.map((r: ResourceInfo) => ({
				value: r.value,
				displayName: r.displayName,
				description: r.description,
				builderHint: r.builderHint,
				operations: r.operations
					.filter((op: OperationInfo) => op.value !== '__CUSTOM_API_CALL__')
					.map((op: OperationInfo) => ({
						value: op.value,
						displayName: op.displayName,
						description: op.description,
						builderHint: op.builderHint,
					})),
			}));

		if (resources.length > 0) {
			return { type: 'resource_operation', resources };
		}
	}

	if (operationDiscriminator && operationDiscriminator.operations.length > 0) {
		const operations: DiscriminatorOperationInfo[] = operationDiscriminator.operations
			.filter((op) => op.value !== '__CUSTOM_API_CALL__')
			.map((op) => ({
				value: op.value,
				displayName: op.displayName,
				description: op.description,
				builderHint: op.builderHint,
			}));

		if (operations.length > 0) {
			return { type: 'operation', operations };
		}
	}

	if (modeDiscriminator && modeDiscriminator.modes.length > 0) {
		return { type: 'mode', modes: modeDiscriminator.modes };
	}

	return { type: 'none' };
}

/**
 * Format discriminator info for display in search results
 */
function formatDiscriminatorInfo(info: DiscriminatorInfo): string {
	if (info.type === 'none') return `${DISCRIMINATORS_LABEL} none`;

	const lines: string[] = [DISCRIMINATORS_LABEL];

	if (info.type === 'resource_operation') {
		lines.push(...formatResourceOperationLines(info.resources));
	} else if (info.type === 'operation') {
		lines.push(...formatOperationLines(info.operations));
	} else {
		const hasSubnodeModes = info.modes.some((m) => m.outputConnectionType);
		lines.push(...info.modes.flatMap((mode) => formatModeLines(mode, hasSubnodeModes)));
	}

	return lines.join('\n');
}

/**
 * Build the `get_node_types` request example for a node with discriminators.
 * Returns `undefined` if the node has no discriminators.
 */
function formatGetNodeTypesExample(nodeId: string, info: DiscriminatorInfo): string | undefined {
	if (info.type === 'none') return undefined;

	let discriminators: string;
	if (info.type === 'resource_operation') {
		const resource = info.resources.find((r) => r.operations.length > 0) ?? info.resources[0];
		const operation = resource.operations[0];
		discriminators = `resource: "${resource.value}"`;
		if (operation) discriminators += `, operation: "${operation.value}"`;
	} else if (info.type === 'operation') {
		discriminators = `operation: "${info.operations[0].value}"`;
	} else {
		discriminators = `mode: "${info.modes[0].value}"`;
	}

	return `Pass the resource and operation (or mode) to get_node_types, e.g. { nodeId: "${nodeId}", ${discriminators} }`;
}

interface NodeHeader {
	id: string;
	displayName: string;
	description: string;
	version: number;
	isTrigger: boolean;
	/** Extra tag after the node ID, e.g. ` [RELATED]`. */
	tag?: string;
}

function formatHeaderLine(node: NodeHeader): string {
	const triggerTag = node.isTrigger ? ' [TRIGGER]' : '';
	return `- ${node.id}${triggerTag}${node.tag ?? ''} — ${node.displayName} v${node.version}: ${node.description}`;
}

interface FormattedNode {
	text: string;
	/** `get_node_types` example. Set only if the node has discriminators. */
	example?: string;
}

/**
 * Format a node in full: header line, builder hint, related nodes and discriminators.
 */
function formatFullNode(
	nodeTypeParser: NodeTypeParser,
	node: NodeHeader,
	relatedNodes?: IRelatedNode[],
): FormattedNode {
	const parts = [formatHeaderLine(node)];

	const builderHint = formatBuilderHint(nodeTypeParser, node.id, node.version);
	if (builderHint) parts.push(builderHint);

	if (relatedNodes && relatedNodes.length > 0) {
		parts.push(formatRelatedNodesWithHints(relatedNodes));
	}

	const discInfo = getDiscriminatorInfo(nodeTypeParser, node.id, node.version);
	parts.push(formatDiscriminatorInfo(discInfo));

	return { text: parts.join('\n'), example: formatGetNodeTypesExample(node.id, discInfo) };
}

/**
 * Format a single node result with basic info, builder hint, related nodes, and discriminators.
 * Produces the same text block that the search tool generates for a node that it prints in full.
 *
 * Returns `undefined` if the node is not found in the parser.
 */
export function formatNodeResult(
	nodeTypeParser: NodeTypeParser,
	nodeId: string,
	version?: number,
): string | undefined {
	const resolved =
		version === undefined
			? getDefaultLeanNodeType(nodeTypeParser, nodeId)
			: { nodeType: nodeTypeParser.getLeanNodeType(nodeId, version), version };
	if (!resolved?.nodeType) return undefined;

	const { nodeType, version: resolvedVersion } = resolved;

	const header: NodeHeader = {
		id: nodeId,
		displayName: nodeType.displayName,
		description: nodeType.description,
		version: resolvedVersion,
		isTrigger: isTriggerNodeType(nodeId),
	};
	const relatedNodes = getRelatedNodesWithHints(nodeTypeParser, nodeId, resolvedVersion);

	return formatFullNode(nodeTypeParser, header, relatedNodes).text;
}

export interface CodeBuilderSearchToolOptions {
	/** Optional predicate to exclude nodes from results. Return `false` to filter a node out. */
	nodeFilter?: (nodeId: string) => boolean;
}

export interface CodeBuilderSearchResult {
	results: string;
	queriesWithNoResults: string[];
}

interface SearchForQueryResult {
	result: string;
	hasResults: boolean;
	/** `get_node_types` example from the first node printed with discriminators. */
	example?: string;
}

/**
 * Return true when every word of the query is a whole word of the node's
 * display name or of the last segment of its ID. A fuzzy match that fails this
 * test is usually noise (`if` finds `Drift`), so it gets a header line only.
 */
function queryNamesNode(queryWords: string[], node: ParsedNodeType): boolean {
	if (queryWords.length === 0) return false;

	const idSegment = node.id.slice(node.id.lastIndexOf('.') + 1);
	const nameWords = new Set([...toWords(node.displayName), ...toWords(splitCamelCase(idSegment))]);
	return queryWords.every((word) => nameWords.has(word));
}

/**
 * Legacy format: expand the related nodes of a node as full `[RELATED]` entries.
 * Marks each expanded node as shown to prevent duplicates.
 */
function formatLegacyRelatedNodes(
	nodeTypeParser: NodeTypeParser,
	node: ParsedNodeType,
	shownNodeIds: Set<string>,
	nodeFilter?: (nodeId: string) => boolean,
): FormattedNode[] {
	const relatedNodeIds = collectAllRelatedNodeIds(
		nodeTypeParser,
		[{ id: node.id, version: node.version }],
		shownNodeIds,
	);

	const formatted: FormattedNode[] = [];
	for (const relatedId of relatedNodeIds) {
		if (nodeFilter && !nodeFilter(relatedId)) continue;

		const related = getDefaultLeanNodeType(nodeTypeParser, relatedId);
		if (!related) continue;

		const { nodeType, version } = related;

		formatted.push(
			formatFullNode(nodeTypeParser, {
				id: relatedId,
				displayName: nodeType.displayName,
				description: nodeType.description,
				version,
				isTrigger: isTriggerNodeType(relatedId),
				tag: ' [RELATED]',
			}),
		);
		shownNodeIds.add(relatedId);
	}
	return formatted;
}

/**
 * Search for a single query and return the formatted result block with match metadata.
 * Extracted to keep the tool handler's cyclomatic complexity within limits.
 */
function searchForQuery(
	nodeTypeParser: NodeTypeParser,
	query: string,
	nodeFilter?: (nodeId: string) => boolean,
): SearchForQueryResult {
	const results = nodeTypeParser.searchNodeTypes(query, 5, nodeFilter);

	if (results.length === 0) {
		return {
			result: `## "${query}"\nNo nodes found. Try a different search term.`,
			hasResults: false,
		};
	}

	// Track which node IDs have been shown to avoid duplicates
	const shownNodeIds = new Set<string>(results.map((node: ParsedNodeType) => node.id));
	const queryWords = toWords(query);

	const fullNodes: FormattedNode[] = [];
	const allNodeLines: string[] = [];
	let totalRelatedCount = 0;
	let hasHeaderOnlyResults = false;

	for (const [index, node] of results.entries()) {
		// Print a result in full only if it is the best match or the query names it.
		if (index > 0 && !queryNamesNode(queryWords, node)) {
			allNodeLines.push(formatHeaderLine(node));
			hasHeaderOnlyResults = true;
			continue;
		}

		const relatedNodesWithHints = getRelatedNodesWithHints(
			nodeTypeParser,
			node.id,
			node.version,
			nodeFilter,
		);

		const formatted = [formatFullNode(nodeTypeParser, node, relatedNodesWithHints)];

		// A node with relation hints shows them in its @relatedNodes section instead.
		if (!relatedNodesWithHints || relatedNodesWithHints.length === 0) {
			const related = formatLegacyRelatedNodes(nodeTypeParser, node, shownNodeIds, nodeFilter);
			formatted.push(...related);
			totalRelatedCount += related.length;
		}

		fullNodes.push(...formatted);
		allNodeLines.push(...formatted.map(({ text }) => text));
	}

	if (hasHeaderOnlyResults) {
		allNodeLines.push('  (search the exact node name for details)');
	}

	const countSuffix = totalRelatedCount > 0 ? ` (+ ${totalRelatedCount} related)` : '';
	return {
		result: `## "${query}"\nFound ${results.length} nodes${countSuffix}:\n${allNodeLines.join('\n')}`,
		hasResults: true,
		example: fullNodes.find(({ example }) => example !== undefined)?.example,
	};
}

export function searchCodeBuilderNodes(
	nodeTypeParser: NodeTypeParser,
	queries: string[],
	options?: CodeBuilderSearchToolOptions,
): CodeBuilderSearchResult {
	const { nodeFilter } = options ?? {};
	const searchResults = queries.map((query) => ({
		query,
		...searchForQuery(nodeTypeParser, query, nodeFilter),
	}));

	let results = searchResults.map(({ result }) => result).join('\n\n---\n\n');

	// One example for the whole response replaces one example for each node.
	const example = searchResults.find((result) => result.example !== undefined)?.example;
	if (example) results += `\n\n${example}`;

	return {
		results,
		queriesWithNoResults: searchResults
			.filter(({ hasResults }) => !hasResults)
			.map(({ query }) => query),
	};
}
