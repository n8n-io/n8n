/**
 * Code Generator
 *
 * Generates LLM-friendly SDK code from a composite tree.
 */

import type { Schema } from 'n8n-workflow';

import { tryFormatCasesCall, tryFormatFieldsCall, tryFormatWhenCall } from './compact-params';
import type {
	CompositeTree,
	CompositeNode,
	LeafNode,
	ChainNode,
	VariableReference,
	IfElseCompositeNode,
	SwitchCaseCompositeNode,
	MergeCompositeNode,
	SplitInBatchesCompositeNode,
	FanOutCompositeNode,
	ExplicitConnectionsNode,
	MultiOutputNode,
} from './composite-tree';
import {
	AI_CONNECTION_TO_CONFIG_KEY,
	AI_CONNECTION_TO_BUILDER,
	AI_ALWAYS_ARRAY_TYPES,
	AI_OPTIONAL_ARRAY_TYPES,
} from './constants';
import { schemaToOutputSample } from './execution-schema-jsdoc';
import type { NodeExecutionStatus } from './execution-status';
import {
	isTriggerType,
	isStickyNote,
	isMergeType,
	generateDefaultNodeName,
} from './node-type-utils';
import { escapeString, escapeRegexChars, formatStringLiteral } from './string-utils';
import { formatValue, formatCredentials, formatCompactCredentials } from './subnode-generator';
import type { SemanticGraph, SemanticNode, AiConnectionType } from './types';
import { getVarName, getUniqueVarName } from './variable-names';
import type { WorkflowJSON } from '../types/base';
import { formatNodeSpec } from '../workflow-builder/compact';
import { parseVersion } from '../workflow-builder/string-utils';

/**
 * Execution context options for code generation
 */
export interface ExecutionContextOptions {
	/** Node output schemas for JSDoc generation */
	nodeSchemas?: Map<string, Schema>;
	/** Node execution statuses (@success/@error) */
	nodeExecutionStatus?: Map<string, NodeExecutionStatus>;
	/** Expression annotations (expression → formatted value) */
	expressionAnnotations?: Map<string, string>;
	/** Workflow-level execution status JSDoc content */
	workflowStatusJSDoc?: string;
	/** Whether execution schema values were excluded (redacted). When true, adds a comment indicating values are redacted. */
	valuesExcluded?: boolean;
	/** Node names whose output schema was derived from pin data */
	pinnedNodes?: Set<string>;
}

/**
 * Options for {@link generateCode}
 */
export interface GenerateCodeOptions extends ExecutionContextOptions {
	/**
	 * Emit each node's saved `id` into its config so a rebuild of the generated code
	 * preserves node identity instead of minting fresh uuids. Off by default: only
	 * surfaces that round-trip code back into a saved workflow should opt in.
	 */
	includeNodeIds?: boolean;
	/** Emit saved node positions. On by default; see `GenerateWorkflowCodeOptions`. */
	includePositions?: boolean;
	/** Output syntax format. Defaults to `'compact'` (LLM-optimized `n()`, `fields()`, `when()`, `cases()`). */
	format?: 'compact' | 'verbose';
}

/**
 * Context for code generation
 */
interface GenerationContext {
	indent: number;
	generatedVars: Set<string>;
	variableNodes: Map<string, SemanticNode>; // Nodes that are declared as variables
	graph: SemanticGraph; // Full graph for looking up subnodes
	nodeNameToVarName: Map<string, string>; // Maps node names to unique variable names
	usedVarNames: Set<string>; // Tracks all used variable names to avoid collisions
	subnodeVariables: Map<string, { node: SemanticNode; builderName: string }>; // Subnodes to declare as variables
	// Execution context
	nodeSchemas?: Map<string, Schema>;
	nodeExecutionStatus?: Map<string, NodeExecutionStatus>;
	expressionAnnotations?: Map<string, string>;
	workflowStatusJSDoc?: string;
	valuesExcluded?: boolean;
	pinnedNodes?: Set<string>;
	/** Graph node names allowed to emit their id; absent when id emission is off */
	nodesWithEmittableId?: ReadonlySet<string>;
	/** Leave `position` out of every node, subnode, and sticky note. */
	omitPositions?: boolean;
	/** Emit compact LLM-native syntax (`n()`, `fields()`, `when()`, `cases()`, inline single-use nodes). */
	compact?: boolean;
	/** Subnodes that must be declared as top-level variables (e.g. shared across >=2 parents). */
	requiredSubnodeVars?: ReadonlySet<string>;
}

/**
 * Collect the graph nodes whose id is safe to emit.
 *
 * Keyed by the graph's node name — deduplicated by `buildSemanticGraph`, unlike the raw
 * `json.name`, a few real workflows of which collide. Ids are claimed in graph order, so a
 * duplicated id (present in ~1% of real saved workflows) is kept only by the node that
 * appears first; two nodes cannot both own one, and the rest are reassigned on save.
 * Precomputing (rather than dropping ids as they are emitted) keeps emission
 * order-independent and idempotent.
 */
function collectNodesWithEmittableId(graph: SemanticGraph): ReadonlySet<string> {
	const claimedIds = new Set<string>();
	const nodeNames = new Set<string>();

	for (const [nodeName, node] of graph.nodes) {
		const id = node.json.id;
		if (!id || claimedIds.has(id)) continue;
		claimedIds.add(id);
		nodeNames.add(nodeName);
	}

	return nodeNames;
}

/**
 * Emit the node's stable id. Pushed before `name` so it stays next to the node head
 * instead of being stranded after a large `parameters` object.
 */
function appendNodeId(parts: string[], node: SemanticNode, ctx: GenerationContext): void {
	if (!node.json.id || !ctx.nodesWithEmittableId?.has(node.name)) return;

	parts.push(`id: '${escapeString(node.json.id)}'`);
}

/**
 * Get indentation string
 */
function getIndent(ctx: GenerationContext): string {
	return '  '.repeat(ctx.indent);
}

function formatNodeParameters(
	node: SemanticNode,
	ctx: GenerationContext,
	consumedKeys: readonly string[] = [],
): string | null {
	const rawParams = node.json.parameters;
	if (!rawParams || Object.keys(rawParams).length === 0) return null;

	const paramCtx = { ...ctx, indent: ctx.indent + (ctx.compact ? 1 : 2) };
	const formatVal = (v: unknown) => formatValue(v, paramCtx);

	if (ctx.compact && !ctx.expressionAnnotations?.size) {
		const ver = parseVersion(node.json.typeVersion);
		if (node.type === 'n8n-nodes-base.set') {
			const compressed = tryFormatFieldsCall(rawParams, ver, formatVal);
			if (compressed) return compressed;
		} else if (node.type === 'n8n-nodes-base.if' || node.type === 'n8n-nodes-base.filter') {
			const compressed = tryFormatWhenCall(rawParams, ver, formatVal);
			if (compressed) return compressed;
		} else if (node.type === 'n8n-nodes-base.switch') {
			const compressed = tryFormatCasesCall(rawParams, ver, formatVal);
			if (compressed) return compressed;
		}

		// Strip keys consumed by spec suffix (/resource:operation, /GET, /POST) and empty `options: {}`
		const consumed = consumedKeys.length > 0 ? new Set(consumedKeys) : undefined;
		const entries = Object.entries(rawParams).filter(([k, v]) => {
			if (consumed?.has(k)) return false;
			if (
				k === 'options' &&
				!node.type.toLowerCase().includes('tool') &&
				typeof v === 'object' &&
				v !== null &&
				!Array.isArray(v) &&
				Object.keys(v).length === 0
			) {
				return false;
			}
			return true;
		});
		if (entries.length === 0) return null;
		const cleaned = Object.fromEntries(entries);
		return formatValue(cleaned, paramCtx);
	}

	return formatValue(rawParams, paramCtx);
}

/**
 * Generate a compact `n('spec', 'Name', params?, opts?)` call for any node or subnode.
 */
function generateCompactNodeCall(node: SemanticNode, ctx: GenerationContext): string {
	const rawParams = node.json.parameters;
	const { spec, consumedKeys } = formatNodeSpec(
		node.type,
		node.json.typeVersion,
		!ctx.expressionAnnotations?.size ? rawParams : undefined,
	);
	const paramsStr = formatNodeParameters(node, ctx, consumedKeys);

	const optParts: string[] = [];
	appendNodeId(optParts, node, ctx);

	if (node.json.credentials && Object.keys(node.json.credentials).length > 0) {
		const formattedCreds = formatCompactCredentials(node.json.credentials);
		optParts.push(`${formattedCreds.key}: ${formattedCreds.value}`);
	}

	const pos = node.json.position;
	if (!ctx.omitPositions && pos && (pos[0] !== 0 || pos[1] !== 0)) {
		optParts.push(`position: [${pos[0]}, ${pos[1]}]`);
	}
	appendNodeConfigOptions(optParts, node);

	const subnodesEntries = generateSubnodeEntriesForNode(node, ctx);
	if (subnodesEntries.length > 0) {
		optParts.push(...subnodesEntries);
	}

	// Add execution schema output sample if available
	const outputComments: string[] = [];
	const nodeName = node.json.name;
	if (nodeName && ctx.nodeSchemas?.has(nodeName)) {
		const schema = ctx.nodeSchemas.get(nodeName)!;
		const outputSample = schemaToOutputSample(schema, ctx.valuesExcluded);
		if (outputSample && Object.keys(outputSample).length > 0) {
			if (ctx.valuesExcluded) {
				outputComments.push('// Output values redacted');
			}
			if (ctx.pinnedNodes?.has(nodeName)) {
				outputComments.push('// Data is pinned. User must unpin node for real data');
			}
			optParts.push(`output: [${formatValue(outputSample, ctx)}]`);
		}
	}

	const args: string[] = [`'${escapeString(spec)}'`];
	if (node.json.name) {
		args.push(`'${escapeString(node.json.name)}'`);
	}
	if (paramsStr !== null) {
		args.push(paramsStr);
	} else if (optParts.length > 0) {
		args.push('{}');
	}
	if (optParts.length > 0) {
		if (outputComments.length > 0) {
			const baseIndent = getIndent(ctx);
			const optIndent = getIndent({ ...ctx, indent: ctx.indent + 1 });
			const formattedOpts = optParts.map((entry, i) => {
				const isLast = i === optParts.length - 1;
				const suffix = isLast ? '' : ',';
				if (isLast) {
					const prefix = outputComments.map((c) => `${optIndent}${c}\n`).join('');
					return `${prefix}${optIndent}${entry}${suffix}`;
				}
				return `${optIndent}${entry}${suffix}`;
			});
			args.push(`{\n${formattedOpts.join('\n')}\n${baseIndent}}`);
		} else {
			args.push(`{ ${optParts.join(', ')} }`);
		}
	}

	return `n(${args.join(', ')})`;
}

/**
 * Generate a subnode builder call (languageModel, tool, memory, etc.)
 * Recursively includes nested subnodes if the subnode itself has subnodes.
 */
function generateSubnodeCall(
	subnodeNode: SemanticNode,
	builderName: string,
	ctx: GenerationContext,
): string {
	if (ctx.compact) {
		return generateCompactNodeCall(subnodeNode, ctx);
	}

	const parts: string[] = [];

	parts.push(`type: '${subnodeNode.type}'`);
	parts.push(`version: ${subnodeNode.json.typeVersion ?? 1}`);

	const configParts: string[] = [];

	appendNodeId(configParts, subnodeNode, ctx);

	const defaultName = generateDefaultNodeName(subnodeNode.type);
	if (subnodeNode.json.name && subnodeNode.json.name !== defaultName) {
		configParts.push(`name: '${escapeString(subnodeNode.json.name)}'`);
	}

	if (subnodeNode.json.parameters && Object.keys(subnodeNode.json.parameters).length > 0) {
		configParts.push(`parameters: ${formatValue(subnodeNode.json.parameters, ctx)}`);
	}

	if (subnodeNode.json.credentials && Object.keys(subnodeNode.json.credentials).length > 0) {
		configParts.push(`credentials: ${formatCredentials(subnodeNode.json.credentials)}`);
	}

	const pos = subnodeNode.json.position;
	if (!ctx.omitPositions && pos && (pos[0] !== 0 || pos[1] !== 0)) {
		configParts.push(`position: [${pos[0]}, ${pos[1]}]`);
	}
	appendNodeConfigOptions(configParts, subnodeNode);

	// Recursively include nested subnodes if this subnode has its own subnodes
	const nestedSubnodesConfig = generateSubnodesConfigForNode(subnodeNode, ctx);
	if (nestedSubnodesConfig) {
		configParts.push(`subnodes: ${nestedSubnodesConfig}`);
	}

	if (configParts.length > 0) {
		parts.push(`config: { ${configParts.join(', ')} }`);
	} else {
		parts.push('config: {}');
	}

	return `${builderName}({ ${parts.join(', ')} })`;
}

function generateSubnodeEntriesForNode(node: SemanticNode, ctx: GenerationContext): string[] {
	if (node.subnodes.length === 0) {
		return [];
	}

	// Group subnodes by connection type, tracking indices
	const grouped = new Map<AiConnectionType, Array<{ node: SemanticNode; index: number }>>();

	for (const sub of node.subnodes) {
		// Skip self-referencing subnodes (circular reference in source data)
		if (sub.subnodeName === node.name) continue;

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

		const calls = subnodeEntries.map((e) => {
			if (
				ctx.compact &&
				(ctx.requiredSubnodeVars?.has(e.node.name) || ctx.variableNodes.has(e.node.name))
			) {
				return getVarName(e.node.name, ctx);
			}
			return generateSubnodeCall(e.node, builderName, ctx);
		});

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

	return entries;
}

/**
 * Generate subnodes config object for a specific node (used for recursion)
 */
function generateSubnodesConfigForNode(node: SemanticNode, ctx: GenerationContext): string | null {
	const entries = generateSubnodeEntriesForNode(node, ctx);
	if (entries.length === 0) {
		return null;
	}

	return `{ ${entries.join(', ')} }`;
}

/**
 * Generate subnodes config object for a node with AI subnodes
 */
function generateSubnodesConfig(node: SemanticNode, ctx: GenerationContext): string | null {
	return generateSubnodesConfigForNode(node, ctx);
}

function appendNodeConfigOptions(configParts: string[], node: SemanticNode): void {
	if (node.json.webhookId) {
		configParts.push(`webhookId: '${escapeString(node.json.webhookId)}'`);
	}
	if (node.json.disabled) {
		configParts.push('disabled: true');
	}
	if (node.json.notes) {
		configParts.push(`notes: '${escapeString(node.json.notes)}'`);
	}
	if (node.json.notesInFlow) {
		configParts.push('notesInFlow: true');
	}
	if (node.json.executeOnce) {
		configParts.push('executeOnce: true');
	}
	if (node.json.retryOnFail) {
		configParts.push('retryOnFail: true');
	}
	if (typeof node.json.maxTries === 'number') {
		configParts.push(`maxTries: ${node.json.maxTries}`);
	}
	if (typeof node.json.waitBetweenTries === 'number') {
		configParts.push(`waitBetweenTries: ${node.json.waitBetweenTries}`);
	}
	if (node.json.alwaysOutputData) {
		configParts.push('alwaysOutputData: true');
	}
	if (node.json.onError) {
		configParts.push(`onError: '${node.json.onError}'`);
	}
	if (node.json.extendsCredential) {
		configParts.push(`extendsCredential: '${escapeString(node.json.extendsCredential)}'`);
	}
	if (node.json.customTelemetryTags?.tag?.length) {
		configParts.push(`customTelemetryTags: ${formatValue(node.json.customTelemetryTags)}`);
	}
}

/**
 * Recursively collect all subnodes from a node and add them to the context's subnodeVariables.
 * Processes nested subnodes first so they're declared before their parents.
 * Skips nodes that also participate in the main workflow flow (in variableNodes),
 * since those must be declared as node() calls rather than subnode builder calls.
 */
function collectSubnodesAsVariables(
	node: SemanticNode,
	ctx: GenerationContext,
	visited = new Set<string>(),
): void {
	if (node.subnodes.length === 0) return;

	for (const sub of node.subnodes) {
		// Skip circular subnode references
		if (visited.has(sub.subnodeName)) continue;
		visited.add(sub.subnodeName);

		const subnodeNode = ctx.graph.nodes.get(sub.subnodeName);
		if (!subnodeNode) continue;

		// First, recursively collect nested subnodes (they must be declared first)
		collectSubnodesAsVariables(subnodeNode, ctx, visited);

		// Skip nodes that are also in the main flow (they'll be declared as node() calls)
		// These nodes have main connections and need to participate in the flow chain
		if (ctx.variableNodes.has(sub.subnodeName)) continue;

		// Then add this subnode
		const builderName = AI_CONNECTION_TO_BUILDER[sub.connectionType];
		ctx.subnodeVariables.set(sub.subnodeName, { node: subnodeNode, builderName });
	}
}

/**
 * Generate a subnode builder call using variable references for nested subnodes.
 */
function generateSubnodeCallWithVarRefs(
	subnodeNode: SemanticNode,
	builderName: string,
	ctx: GenerationContext,
): string {
	const parts: string[] = [];

	parts.push(`type: '${subnodeNode.type}'`);
	parts.push(`version: ${subnodeNode.json.typeVersion ?? 1}`);

	const configParts: string[] = [];

	appendNodeId(configParts, subnodeNode, ctx);

	const defaultName = generateDefaultNodeName(subnodeNode.type);
	if (subnodeNode.json.name && subnodeNode.json.name !== defaultName) {
		configParts.push(`name: '${escapeString(subnodeNode.json.name)}'`);
	}

	if (subnodeNode.json.parameters && Object.keys(subnodeNode.json.parameters).length > 0) {
		configParts.push(`parameters: ${formatValue(subnodeNode.json.parameters, ctx)}`);
	}

	if (subnodeNode.json.credentials && Object.keys(subnodeNode.json.credentials).length > 0) {
		configParts.push(`credentials: ${formatCredentials(subnodeNode.json.credentials)}`);
	}

	const pos = subnodeNode.json.position;
	if (!ctx.omitPositions && pos && (pos[0] !== 0 || pos[1] !== 0)) {
		configParts.push(`position: [${pos[0]}, ${pos[1]}]`);
	}
	appendNodeConfigOptions(configParts, subnodeNode);

	// Generate nested subnodes config using variable references
	const nestedSubnodesConfig = generateSubnodesConfigWithVarRefs(subnodeNode, ctx);
	if (nestedSubnodesConfig) {
		configParts.push(`subnodes: ${nestedSubnodesConfig}`);
	}

	if (configParts.length > 0) {
		parts.push(`config: { ${configParts.join(', ')} }`);
	} else {
		parts.push('config: {}');
	}

	return `${builderName}({ ${parts.join(', ')} })`;
}

/**
 * Generate subnodes config object using variable references instead of inline calls.
 */
function generateSubnodesConfigWithVarRefs(
	node: SemanticNode,
	ctx: GenerationContext,
): string | null {
	if (node.subnodes.length === 0) {
		return null;
	}

	// Group subnodes by connection type, using variable names and tracking indices
	const grouped = new Map<AiConnectionType, Array<{ varName: string; index: number }>>();

	for (const sub of node.subnodes) {
		// Skip self-referencing subnodes (circular reference in source data)
		if (sub.subnodeName === node.name) continue;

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
			// Always array type (tools) - generate as array even for single item
			entries.push(`${configKey}: [${varNames.join(', ')}]`);
		} else if (AI_OPTIONAL_ARRAY_TYPES.has(connType)) {
			// Optional array type (model, documentLoader, etc.) - single if one, array if multiple
			if (varEntries.length === 1) {
				entries.push(`${configKey}: ${varNames[0]}`);
			} else if (
				connType === 'ai_languageModel' &&
				varEntries.every((e) => e.index === varEntries[0].index)
			) {
				// Nested array: [[m1, m2]] — all at same input slot (ai_languageModel only)
				entries.push(`${configKey}: [[${varNames.join(', ')}]]`);
			} else {
				// Flat array: [m1, m2] — sequential indices (primary=0, fallback=1)
				entries.push(`${configKey}: [${varNames.join(', ')}]`);
			}
		} else {
			// Single item type (memory, etc.)
			entries.push(`${configKey}: ${varNames[0]}`);
		}
	}

	if (entries.length === 0) {
		return null;
	}

	return `{ ${entries.join(', ')} }`;
}

/**
 * Generate subnode variable declarations
 */
function generateSubnodeVariableDeclarations(ctx: GenerationContext): string[] {
	const declarations: string[] = [];

	for (const [nodeName, { node, builderName }] of ctx.subnodeVariables) {
		if (ctx.compact && !ctx.requiredSubnodeVars?.has(nodeName)) continue;
		const varName = getUniqueVarName(nodeName, ctx);
		const call = ctx.compact
			? generateCompactNodeCall(node, ctx)
			: generateSubnodeCallWithVarRefs(node, builderName, ctx);
		declarations.push(`const ${varName} = ${call};`);
	}

	return declarations;
}

/**
 * Generate node config object
 */
function generateNodeConfig(node: SemanticNode, ctx: GenerationContext): string {
	const indent = getIndent(ctx);
	const innerIndent = getIndent({ ...ctx, indent: ctx.indent + 1 });

	const parts: string[] = [];

	parts.push(`${innerIndent}type: '${node.type}'`);
	parts.push(`${innerIndent}version: ${node.json.typeVersion ?? 1}`);

	const configParts: string[] = [];

	appendNodeId(configParts, node, ctx);

	// Always include name for proper roundtrip - parser defaults may differ from codegen defaults
	if (node.json.name) {
		configParts.push(`name: '${escapeString(node.json.name)}'`);
	}

	if (node.json.parameters && Object.keys(node.json.parameters).length > 0) {
		// Parameters sit two levels inside the node call (call → config → parameters), so a
		// multi-line value lays out relative to the config block, not the file margin.
		configParts.push(
			`parameters: ${formatValue(node.json.parameters, { ...ctx, indent: ctx.indent + 2 })}`,
		);
	}

	if (node.json.credentials && Object.keys(node.json.credentials).length > 0) {
		configParts.push(`credentials: ${formatCredentials(node.json.credentials)}`);
	}

	// Include position if non-zero
	const pos = node.json.position;
	if (!ctx.omitPositions && pos && (pos[0] !== 0 || pos[1] !== 0)) {
		configParts.push(`position: [${pos[0]}, ${pos[1]}]`);
	}
	appendNodeConfigOptions(configParts, node);

	// Include subnodes config if this node has AI subnodes
	// Use variable references if subnodes are declared as variables
	const subnodesConfig =
		ctx.subnodeVariables.size > 0
			? generateSubnodesConfigWithVarRefs(node, ctx)
			: generateSubnodesConfig(node, ctx);
	if (subnodesConfig) {
		configParts.push(`subnodes: ${subnodesConfig}`);
	}

	// Always include config (required by parser), even if empty
	if (configParts.length > 0) {
		const configStr = configParts.join(', ');
		// If config contains @example block comments (expression annotations) OR multi-line content, use multi-line format
		const hasExpressionAnnotations = configStr.includes('/** @example');
		const hasMultiline = configParts.some((entry) => entry.includes('\n'));
		if (hasExpressionAnnotations || hasMultiline) {
			const configIndent = getIndent({ ...ctx, indent: ctx.indent + 2 });
			// Join with commas, ensuring each entry (except last) ends with a comma
			// Note: formatValue already handles commas for nested objects with @example comments,
			// so we only need to add commas at the config entry level
			const withCommas = configParts.map((entry, i) => {
				if (i === configParts.length - 1) return entry; // Last entry, no comma

				// For multi-line entries, check the LAST line to determine comma placement
				const lastLineStart = entry.lastIndexOf('\n');
				const lastLine = lastLineStart >= 0 ? entry.substring(lastLineStart) : entry;

				// If last line already has comma (from formatValue's multi-line handling), no change needed
				if (lastLine.trimEnd().endsWith(',')) {
					return entry;
				}

				// Otherwise, add comma at the end
				return entry + ',';
			});
			parts.push(
				`${innerIndent}config: {\n${withCommas.map((p) => `${configIndent}${p}`).join('\n')}\n${innerIndent}}`,
			);
		} else {
			parts.push(`${innerIndent}config: { ${configStr} }`);
		}
	} else {
		parts.push(`${innerIndent}config: {}`);
	}

	// Add output from execution schema if available (for data flow awareness)
	const nodeName = node.json.name;
	if (nodeName && ctx.nodeSchemas?.has(nodeName)) {
		const schema = ctx.nodeSchemas.get(nodeName)!;
		const outputSample = schemaToOutputSample(schema, ctx.valuesExcluded);
		if (outputSample && Object.keys(outputSample).length > 0) {
			// Add comment if values are excluded (redacted)
			if (ctx.valuesExcluded) {
				parts.push(`${innerIndent}// Output values redacted`);
			}
			if (ctx.pinnedNodes?.has(nodeName)) {
				parts.push(`${innerIndent}// Data is pinned. User must unpin node for real data`);
			}
			parts.push(`${innerIndent}output: [${formatValue(outputSample, ctx)}]`);
		}
		// If schema exists but is empty, don't show output: [{}] - it's not useful
	}

	return `{\n${parts.join(',\n')}\n${indent}}`;
}

/**
 * Get variable reference or generate inline node() call for named syntax composites.
 * Used by ifElse, merge, switchCase (which require pre-declared nodes in named syntax).
 */
function getVarRefOrInlineNode(node: SemanticNode, ctx: GenerationContext): string {
	// Use semantic node name (graph key) for variable lookup, not json.name.
	// For duplicate node names, node.name is the unique graph key.
	const nodeName = node.name;
	if (nodeName && ctx.variableNodes.has(nodeName)) {
		return getVarName(nodeName, ctx);
	}
	// Generate inline node() call for named syntax
	return generateNodeCall(node, ctx);
}

/**
 * Get variable names of nodes whose top-left corner is inside a sticky note's bounds.
 * Excludes other sticky notes from the result.
 */
function getNodesInsideSticky(stickyNode: SemanticNode, ctx: GenerationContext): string[] {
	const pos = stickyNode.json.position ?? [0, 0];
	const params = stickyNode.json.parameters;
	const width = Number(params?.width) || 0;
	const height = Number(params?.height) || 0;

	// If sticky has no dimensions, return empty array
	if (width === 0 || height === 0) return [];

	const containedNodes: string[] = [];

	for (const [nodeName, node] of ctx.graph.nodes) {
		// Skip other sticky notes
		if (isStickyNote(node.type)) continue;

		const nodePos = node.json.position ?? [0, 0];

		// Check if node's top-left corner is inside the sticky bounds
		if (
			nodePos[0] >= pos[0] &&
			nodePos[0] <= pos[0] + width &&
			nodePos[1] >= pos[1] &&
			nodePos[1] <= pos[1] + height
		) {
			if (
				ctx.compact &&
				!ctx.variableNodes.has(nodeName) &&
				!ctx.requiredSubnodeVars?.has(nodeName)
			) {
				continue;
			}
			const varName = ctx.nodeNameToVarName.get(nodeName);
			if (varName) containedNodes.push(varName);
		}
	}

	return containedNodes;
}

/**
 * Generate sticky note call
 * New signature: sticky(content, nodes, config?)
 */
function generateStickyCall(node: SemanticNode, ctx: GenerationContext): string {
	const content = formatStringLiteral((node.json.parameters?.content as string) ?? '');

	// Get nodes inside this sticky's bounds
	const nodesInside = getNodesInsideSticky(node, ctx);
	const nodesStr = `[${nodesInside.join(', ')}]`;

	const options: string[] = [];

	appendNodeId(options, node, ctx);

	// Only include name if it's truthy - parser will generate unique names for unnamed sticky notes
	if (node.json.name) {
		options.push(`name: '${escapeString(node.json.name)}'`);
	}

	const params = node.json.parameters;
	if (params?.color !== undefined) {
		if (typeof params.color === 'number') {
			options.push(`color: ${params.color}`);
		} else if (typeof params.color === 'string') {
			options.push(`color: '${escapeString(params.color)}'`);
		}
		// Skip object/other types — they're invalid color values
	}
	if (params?.width !== undefined) {
		options.push(`width: ${Number(params.width)}`);
	}
	if (params?.height !== undefined) {
		options.push(`height: ${Number(params.height)}`);
	}

	const pos = node.json.position;
	if (!ctx.omitPositions && pos && (pos[0] !== 0 || pos[1] !== 0)) {
		options.push(`position: [${pos[0]}, ${pos[1]}]`);
	}

	const optionsStr = options.length > 0 ? `, { ${options.join(', ')} }` : '';
	return `sticky(${content}, ${nodesStr}${optionsStr})`;
}

/**
 * Generate merge factory call
 * Uses simplified syntax: merge({ version: N, config: {...} })
 */
function generateMergeCall(node: SemanticNode, ctx: GenerationContext): string {
	const indent = getIndent(ctx);
	const innerIndent = getIndent({ ...ctx, indent: ctx.indent + 1 });

	const parts: string[] = [];

	parts.push(`${innerIndent}version: ${node.json.typeVersion ?? 1}`);

	const configParts: string[] = [];

	appendNodeId(configParts, node, ctx);

	// Always include name for proper roundtrip
	if (node.json.name) {
		configParts.push(`name: '${escapeString(node.json.name)}'`);
	}

	if (node.json.parameters && Object.keys(node.json.parameters).length > 0) {
		// Parameters sit two levels inside the node call (call → config → parameters), so a
		// multi-line value lays out relative to the config block, not the file margin.
		configParts.push(
			`parameters: ${formatValue(node.json.parameters, { ...ctx, indent: ctx.indent + 2 })}`,
		);
	}

	if (node.json.credentials && Object.keys(node.json.credentials).length > 0) {
		configParts.push(`credentials: ${formatCredentials(node.json.credentials)}`);
	}

	// Include position if non-zero
	const pos = node.json.position;
	if (!ctx.omitPositions && pos && (pos[0] !== 0 || pos[1] !== 0)) {
		configParts.push(`position: [${pos[0]}, ${pos[1]}]`);
	}
	appendNodeConfigOptions(configParts, node);

	if (configParts.length > 0) {
		parts.push(`${innerIndent}config: { ${configParts.join(', ')} }`);
	}

	return `merge({\n${parts.join(',\n')}\n${indent}})`;
}

/**
 * Generate node call
 */
function generateNodeCall(node: SemanticNode, ctx: GenerationContext): string {
	if (isStickyNote(node.type)) {
		return generateStickyCall(node, ctx);
	}

	if (ctx.compact) {
		return generateCompactNodeCall(node, ctx);
	}

	if (isMergeType(node.type)) {
		return generateMergeCall(node, ctx);
	}

	const config = generateNodeConfig(node, ctx);

	if (isTriggerType(node.type)) {
		return `trigger(${config})`;
	} else {
		return `node(${config})`;
	}
}

/**
 * Generate code for a leaf node, using variable reference if the node is declared as a variable
 */
function generateLeafCode(leaf: LeafNode, ctx: GenerationContext): string {
	// Use semantic node name (graph key) for variable lookup, not json.name.
	// For duplicate node names, node.name is the unique graph key (e.g., "NodeA 2")
	// while json.name is the original shared name (e.g., "NodeA").
	const nodeName = leaf.node.name;
	if (nodeName && ctx.variableNodes.has(nodeName)) {
		// Use variable reference for nodes that are declared as variables
		// (JSDoc is already added in variable declaration)
		return getVarName(nodeName, ctx);
	}

	// For inline nodes, prepend JSDoc if execution context is available
	const nodeCall = generateNodeCall(leaf.node, ctx);
	if (nodeName) {
		const jsdoc = generateNodeJSDoc(nodeName, ctx);
		if (jsdoc) {
			return `${jsdoc}\n${nodeCall}`;
		}
	}

	return nodeCall;
}

/**
 * Generate code for a leaf node
 */
function generateLeaf(leaf: LeafNode, ctx: GenerationContext): string {
	let code = generateLeafCode(leaf, ctx);

	// Add .onError() if node has an error handler
	if (leaf.errorHandler) {
		const errorHandlerCode = generateComposite(leaf.errorHandler, ctx);
		code += `\n${getIndent(ctx)}.onError(${errorHandlerCode})`;
	}

	return code;
}

/**
 * Generate code for a chain
 */
function generateChain(chain: ChainNode, ctx: GenerationContext): string {
	const parts: string[] = [];

	for (let i = 0; i < chain.nodes.length; i++) {
		const node = chain.nodes[i];
		const nodeCode = generateComposite(node, ctx);

		if (i === 0) {
			parts.push(nodeCode);
		} else {
			parts.push(`.to(${nodeCode})`);
		}
	}

	return parts.join('\n' + getIndent(ctx));
}

/**
 * Generate code for a variable reference
 */
function generateVarRef(varRef: VariableReference, ctx: GenerationContext): string {
	return getVarName(varRef.nodeName, ctx);
}

/**
 * Generate code for a branch that may be single, array (fan-out), or null
 */
function generateBranchCode(
	branch: CompositeNode | CompositeNode[] | null,
	ctx: GenerationContext,
): string {
	if (branch === null) return 'null';

	if (Array.isArray(branch)) {
		// Fan-out within branch - generate as plain array [branch1, branch2, ...]
		const branchesCode = branch.map((b) => generateComposite(b, ctx)).join(', ');
		return `[${branchesCode}]`;
	}

	return generateComposite(branch, ctx);
}

/**
 * Generate code for an IF branch using fluent API syntax
 * Generates: ifNode.onTrue(trueHandler).onFalse(falseHandler)
 */
function generateIfElse(ifElse: IfElseCompositeNode, ctx: GenerationContext): string {
	const innerCtx = { ...ctx, indent: ctx.indent + 1 };

	// For fluent syntax, we need a variable reference to the IF node
	const ifNodeRef = getVarRefOrInlineNode(ifElse.ifNode, ctx);

	// Build the fluent chain
	let code = ifNodeRef;

	// Add onTrue if true branch exists
	if (ifElse.trueBranch !== null) {
		const trueBranchCode = generateBranchCode(ifElse.trueBranch, innerCtx);
		code += `.onTrue(${trueBranchCode})`;
	}

	// Add onFalse if false branch exists
	if (ifElse.falseBranch !== null) {
		const falseBranchCode = generateBranchCode(ifElse.falseBranch, innerCtx);
		code += `.onFalse(${falseBranchCode})`;
	}

	// Add onError if error handler exists
	if (ifElse.errorHandler) {
		const errorHandlerCode = generateComposite(ifElse.errorHandler, innerCtx);
		code += `.onError(${errorHandlerCode})`;
	}

	return code;
}

/**
 * Generate code for a switch case using fluent API syntax
 * Generates: switchNode.onCase(0, caseA).onCase(1, caseB)
 */
function generateSwitchCase(switchCase: SwitchCaseCompositeNode, ctx: GenerationContext): string {
	const innerCtx = { ...ctx, indent: ctx.indent + 1 };

	// For fluent syntax, we need a variable reference to the Switch node
	const switchNodeRef = getVarRefOrInlineNode(switchCase.switchNode, ctx);

	// If no cases, just return the switch node reference
	if (switchCase.cases.length === 0) {
		return switchNodeRef;
	}

	// Build the fluent chain with onCase calls
	let code = switchNodeRef;
	switchCase.cases.forEach((c, i) => {
		const caseIndex = switchCase.caseIndices[i] ?? i;
		const caseCode = generateBranchCode(c, innerCtx);
		code += `.onCase(${caseIndex}, ${caseCode})`;
	});

	return code;
}

/**
 * Generate code for a merge (named syntax only)
 * Note: We keep using the old merge() syntax for merges inside branch handlers
 * because the .input(n) syntax would create incorrect connections when the merge
 * is nested inside IF/Switch branches.
 */
function generateMerge(merge: MergeCompositeNode, ctx: GenerationContext): string {
	const innerCtx = { ...ctx, indent: ctx.indent + 1 };

	// Generate named input entries: { input0: ..., input1: ..., ... }
	const inputEntries = merge.branches
		.map((b, i) => {
			const inputIndex = merge.inputIndices[i] ?? i;
			return `input${inputIndex}: ${generateComposite(b, innerCtx)}`;
		})
		.join(', ');

	// For named syntax, we need a variable reference to the Merge node
	const mergeNodeRef = getVarRefOrInlineNode(merge.mergeNode, ctx);

	return `merge(${mergeNodeRef}, { ${inputEntries} })`;
}

/**
 * Check if a branch (single, array, or null) ends with a varRef (for loop detection)
 */
function branchEndsWithVarRef(branch: CompositeNode | CompositeNode[] | null): boolean {
	if (branch === null) return false;

	if (Array.isArray(branch)) {
		// For array branches, check if any branch ends with varRef
		return branch.some((b) => branchEndsWithVarRef(b));
	}

	if (branch.kind === 'chain') {
		const lastNode = branch.nodes[branch.nodes.length - 1];
		return lastNode?.kind === 'varRef';
	}

	return branch.kind === 'varRef';
}

/**
 * Strip the trailing varRef from a branch code string.
 * For example: "process.to(sibVar)" -> "process"
 * Or just "sibVar" -> null (entire branch is just the varRef)
 */
function stripTrailingVarRefFromCode(code: string, varName: string): string | null {
	// Pattern: ".to(varName)" at end - strip it
	const toPattern = new RegExp(`\\.to\\(${escapeRegexChars(varName)}\\)$`);
	if (toPattern.test(code)) {
		return code.replace(toPattern, '');
	}

	// Pattern: entire code is just the varName (self-loop with no processing)
	if (code.trim() === varName) {
		return null;
	}

	return code;
}

/**
 * Generate code for split in batches using fluent API syntax:
 * splitInBatches(sibVar).onEachBatch(eachCode.to(nextBatch(sibVar))).onDone(doneCode)
 */
function generateSplitInBatches(sib: SplitInBatchesCompositeNode, ctx: GenerationContext): string {
	const innerCtx = { ...ctx, indent: ctx.indent + 1 };

	// Get the SIB node variable name (it should always be a variable for cycle reference)
	const sibVarName = getVarName(sib.sibNode.name, ctx);

	// Start with splitInBatches(sibVar)
	let code = `splitInBatches(${sibVarName})`;

	// Add .onEachBatch() if there's a loop chain (output 1)
	if (sib.loopChain) {
		let eachCode: string;

		// Handle array (fan-out) case specially - need to process nextBatch for each branch
		if (Array.isArray(sib.loopChain)) {
			const transformedBranches = sib.loopChain.map((branch) => {
				let branchCode = generateComposite(branch, innerCtx);

				// Check if this branch ends with cycle back to SIB
				if (branchEndsWithVarRef(branch)) {
					const strippedCode = stripTrailingVarRefFromCode(branchCode, sibVarName);
					if (strippedCode === null) {
						// Branch is just the self-loop
						branchCode = `nextBatch(${sibVarName})`;
					} else if (strippedCode !== branchCode) {
						// Has processing nodes before the loop back to SIB
						branchCode = `${strippedCode}.to(nextBatch(${sibVarName}))`;
					}
					// else: VarRef is NOT to the SIB - leave unchanged.
					// The loop-back connection already exists via the main chain.
				}

				return branchCode;
			});
			eachCode = `[${transformedBranches.join(', ')}]`;
		} else {
			// Single composite case
			eachCode = generateBranchCode(sib.loopChain, innerCtx);

			// Check if loop chain ends with cycle back to SIB
			if (branchEndsWithVarRef(sib.loopChain)) {
				// Strip trailing varRef and replace with nextBatch()
				const strippedCode = stripTrailingVarRefFromCode(eachCode, sibVarName);
				if (strippedCode === null) {
					// Entire each branch is just the self-loop (no processing nodes)
					eachCode = `nextBatch(${sibVarName})`;
				} else if (strippedCode !== eachCode) {
					// Has processing nodes before the loop back to SIB
					eachCode = `${strippedCode}.to(nextBatch(${sibVarName}))`;
				}
				// else: VarRef is NOT to the SIB - leave unchanged.
				// The loop-back connection already exists via the main chain.
			}
		}

		code += `\n${getIndent(ctx)}.onEachBatch(${eachCode})`;
	}

	// Add .onDone() if there's a done chain (output 0)
	if (sib.doneChain) {
		const doneCode = generateBranchCode(sib.doneChain, innerCtx);
		code += `\n${getIndent(ctx)}.onDone(${doneCode})`;
	}

	return code;
}

/**
 * Generate code for a fan-out pattern (one source to multiple parallel targets)
 */
function generateFanOut(fanOut: FanOutCompositeNode, ctx: GenerationContext): string {
	const innerCtx = { ...ctx, indent: ctx.indent + 1 };

	// Generate source node code
	const sourceCode = generateComposite(fanOut.sourceNode, ctx);

	// Generate all target branches as plain array
	const targetsCode = fanOut.targets
		.map((target) => generateComposite(target, innerCtx))
		.join(',\n' + getIndent(innerCtx));

	// Return with plain array syntax for clarity
	return `${sourceCode}\n${getIndent(ctx)}.to([\n${getIndent(innerCtx)}${targetsCode}])`;
}

/**
 * Generate code for explicit connections pattern (e.g., SIB→Merge at different inputs)
 */
function generateExplicitConnections(
	explicitConns: ExplicitConnectionsNode,
	ctx: GenerationContext,
): string {
	// Generate variable references to the nodes involved
	// The actual .add() and .connect() calls will be generated at the root level
	// For now, just return the variable reference to the first node
	if (explicitConns.nodes.length > 0) {
		const firstNode = explicitConns.nodes[0];
		const varName = getVarName(firstNode.name, ctx);
		return varName;
	}
	return '';
}

/**
 * Generate code for multi-output node (generates variable reference, actual connections at root level)
 */
function generateMultiOutput(multiOutput: MultiOutputNode, ctx: GenerationContext): string {
	// The multi-output node becomes a variable reference
	// The actual .output(n).to() calls are generated at the root level via flattenToWorkflowCalls
	const varName = getVarName(multiOutput.sourceNode.name, ctx);
	return varName;
}

/**
 * Generate code for any composite node
 */
function generateComposite(node: CompositeNode, ctx: GenerationContext): string {
	switch (node.kind) {
		case 'leaf':
			return generateLeaf(node, ctx);
		case 'chain':
			return generateChain(node, ctx);
		case 'varRef':
			return generateVarRef(node, ctx);
		case 'ifElse':
			return generateIfElse(node, ctx);
		case 'switchCase':
			return generateSwitchCase(node, ctx);
		case 'merge':
			return generateMerge(node, ctx);
		case 'splitInBatches':
			return generateSplitInBatches(node, ctx);
		case 'fanOut':
			return generateFanOut(node, ctx);
		case 'explicitConnections':
			return generateExplicitConnections(node, ctx);
		case 'multiOutput':
			return generateMultiOutput(node, ctx);
	}
}

/**
 * Generate JSDoc comment for a node based on execution context
 */
function generateNodeJSDoc(nodeName: string, ctx: GenerationContext): string | null {
	const jsdocParts: string[] = [];

	// Add execution status if available (output schema is now in the output property)
	const status = ctx.nodeExecutionStatus?.get(nodeName);
	if (status?.status === 'error') {
		jsdocParts.push(`@nodeExecutionStatus error - ${status.errorMessage}`);
	} else if (status?.status === 'success') {
		jsdocParts.push('@nodeExecutionStatus success');
	}

	if (jsdocParts.length === 0) return null;

	const lines: string[] = ['/**'];
	for (const part of jsdocParts) {
		for (const line of part.split('\n')) {
			lines.push(` * ${line}`);
		}
	}
	lines.push(' */');

	return lines.join('\n');
}

/**
 * Generate variable declarations
 */
function generateVariableDeclarations(
	variables: Map<string, SemanticNode>,
	ctx: GenerationContext,
): string {
	const declarations: string[] = [];

	for (const [nodeName, node] of variables) {
		const varName = getUniqueVarName(nodeName, ctx);
		const nodeCall = generateNodeCall(node, ctx);

		// Add JSDoc if execution context is available
		const jsdoc = generateNodeJSDoc(nodeName, ctx);
		if (jsdoc) {
			declarations.push(`${jsdoc}\nconst ${varName} = ${nodeCall};`);
		} else {
			declarations.push(`const ${varName} = ${nodeCall};`);
		}

		ctx.generatedVars.add(nodeName);
	}

	return declarations.join(ctx.compact ? '\n' : '\n\n');
}

/**
 * Check whether a SplitInBatches composite at the workflow root level can use
 * inline auto-loopback syntax:
 * `.to(n('splitInBatches@3', ...)).onEachBatch(body).onDone(done)`
 */
function canInlineAutoLoopSib(
	sib: SplitInBatchesCompositeNode,
	nonSelfLoopRefs: ReadonlySet<string>,
): boolean {
	if (nonSelfLoopRefs.has(sib.sibNode.name)) return false;
	if (!sib.loopChain) return true;
	if (Array.isArray(sib.loopChain)) return false;

	// Must be a single leaf or linear chain whose tail loops back to sib.sibNode.name
	if (sib.loopChain.kind === 'varRef') {
		// Bare self-loop (sib -> sib) needs explicit nextBatch
		return false;
	}
	if (sib.loopChain.kind === 'chain') {
		const nodes = sib.loopChain.nodes;
		if (nodes.length < 2) return false;
		const last = nodes[nodes.length - 1];
		if (last.kind !== 'varRef' || last.nodeName !== sib.sibNode.name) return false;
		// Ensure all earlier steps are simple leaves (no nested composites whose tail differs)
		return nodes.slice(0, -1).every((step) => step.kind === 'leaf' && !step.errorHandler);
	}
	return false;
}

/**
 * Compute the minimal set of node names that actually require top-level `const`
 * variable declarations in compact mode. All other single-use nodes are inlined.
 */
function computeCompactVariables(
	tree: CompositeTree,
	json: WorkflowJSON,
	graph: SemanticGraph,
	ctx: GenerationContext,
): {
	variables: Map<string, SemanticNode>;
	requiredSubnodeVars: Set<string>;
	inlineSibNodes: WeakSet<SplitInBatchesCompositeNode>;
} {
	const counts = new Map<string, number>();
	const mustBeVar = new Set<string>();
	const bump = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);

	// Track root-level SIB nodes separately so their own loop-back varRef doesn't force a variable
	const rootLevelSibs = new Set<SplitInBatchesCompositeNode>();
	for (const root of tree.roots) {
		if (root.kind === 'splitInBatches') rootLevelSibs.add(root);
		else if (root.kind === 'chain') {
			for (const step of root.nodes) {
				if (step.kind === 'splitInBatches') rootLevelSibs.add(step);
			}
		}
	}

	const walkBranch = (
		branch: CompositeNode | CompositeNode[] | null,
		ignoredLoopBackTarget?: string,
	): void => {
		if (!branch) return;
		if (Array.isArray(branch)) {
			for (const b of branch) walkNode(b);
			return;
		}
		walkNode(branch, ignoredLoopBackTarget);
	};

	const walkNode = (node: CompositeNode, ignoredLoopBackTarget?: string): void => {
		switch (node.kind) {
			case 'leaf':
				bump(node.node.name);
				if (node.errorHandler) walkNode(node.errorHandler);
				break;
			case 'varRef':
				if (node.nodeName !== ignoredLoopBackTarget) {
					mustBeVar.add(node.nodeName);
				}
				break;
			case 'chain':
				for (let i = 0; i < node.nodes.length; i++) {
					const isLast = i === node.nodes.length - 1;
					walkNode(node.nodes[i], isLast ? ignoredLoopBackTarget : undefined);
				}
				break;
			case 'ifElse':
				bump(node.ifNode.name);
				walkBranch(node.trueBranch);
				walkBranch(node.falseBranch);
				if (node.errorHandler) walkNode(node.errorHandler);
				break;
			case 'switchCase':
				bump(node.switchNode.name);
				for (const c of node.cases) walkBranch(c);
				break;
			case 'merge':
				bump(node.mergeNode.name);
				for (const b of node.branches) walkNode(b);
				break;
			case 'splitInBatches': {
				bump(node.sibNode.name);
				const ignoreTarget = rootLevelSibs.has(node) ? node.sibNode.name : undefined;
				walkBranch(node.loopChain, ignoreTarget);
				walkBranch(node.doneChain);
				break;
			}
			case 'fanOut':
				walkNode(node.sourceNode);
				for (const t of node.targets) walkNode(t);
				break;
			case 'explicitConnections':
				for (const n of node.nodes) mustBeVar.add(n.name);
				for (const c of node.connections) {
					mustBeVar.add(c.sourceNode);
					mustBeVar.add(c.targetNode);
				}
				break;
			case 'multiOutput':
				mustBeVar.add(node.sourceNode.name);
				for (const [, target] of node.outputTargets) walkNode(target);
				break;
		}
	};

	for (const root of tree.roots) walkNode(root);
	for (const conn of tree.deferredConnections) {
		mustBeVar.add(conn.sourceNodeName);
		mustBeVar.add(conn.targetNode.name);
	}
	for (const ds of tree.deferredMergeDownstreams) {
		mustBeVar.add(ds.mergeNode.name);
		if (ds.downstreamChain) walkNode(ds.downstreamChain);
	}

	// In compact mode, `.group()` references member nodes by name string when they
	// don't already need a variable, avoiding redundant `const` hoisting for grouped pipelines.
	// Nodes with duplicate names still use variable handles to disambiguate.
	if (json.nodeGroups && json.nodeGroups.length > 0) {
		const nameCounts = new Map<string, number>();
		for (const n of json.nodes) {
			if (n.name !== undefined) nameCounts.set(n.name, (nameCounts.get(n.name) ?? 0) + 1);
		}
		const idToName = new Map<string, string>();
		for (const n of json.nodes) {
			if (n.name !== undefined) idToName.set(n.id, n.name);
		}
		for (const g of json.nodeGroups) {
			for (const id of g.nodeIds) {
				const name = idToName.get(id);
				if (name !== undefined && (nameCounts.get(name) ?? 0) > 1) {
					mustBeVar.add(name);
				}
			}
		}
	}

	// Nodes wrapped inside sticky notes must be variables
	for (const [, node] of graph.nodes) {
		if (!isStickyNote(node.type)) continue;
		const pos = node.json.position ?? [0, 0];
		const width = Number(node.json.parameters?.width) || 0;
		const height = Number(node.json.parameters?.height) || 0;
		if (width === 0 || height === 0) continue;
		for (const [otherName, otherNode] of graph.nodes) {
			if (isStickyNote(otherNode.type)) continue;
			const otherPos = otherNode.json.position ?? [0, 0];
			if (
				otherPos[0] >= pos[0] &&
				otherPos[0] <= pos[0] + width &&
				otherPos[1] >= pos[1] &&
				otherPos[1] <= pos[1] + height
			) {
				mustBeVar.add(otherName);
			}
		}
	}

	// Count subnode parent references — inline single-parent subnodes, hoist shared ones
	// (or any pure subnode that must be a variable, e.g., anchored inside a sticky note).
	const subnodeParentCounts = new Map<string, number>();
	for (const [, node] of graph.nodes) {
		for (const sub of node.subnodes) {
			if (sub.subnodeName === node.name) continue;
			subnodeParentCounts.set(sub.subnodeName, (subnodeParentCounts.get(sub.subnodeName) ?? 0) + 1);
			// If a subnode is ALSO a main-flow node, it must be a main variable
			if ((counts.get(sub.subnodeName) ?? 0) > 0) {
				mustBeVar.add(sub.subnodeName);
			}
		}
	}

	const requiredSubnodeVars = new Set<string>();
	for (const [subName, parentCount] of subnodeParentCounts) {
		const isMainFlowNode = (counts.get(subName) ?? 0) > 0;
		if (!isMainFlowNode && (parentCount >= 2 || mustBeVar.has(subName))) {
			requiredSubnodeVars.add(subName);
			// Keep pure subnodes out of main `variables` so they are declared FIRST
			// in topological nested-subnode order before their parent nodes.
			mustBeVar.delete(subName);
		}
	}

	// Any node appearing >= 2 times must be a variable
	for (const [name, c] of counts) {
		if (c >= 2) mustBeVar.add(name);
	}

	// Decide which root-level SplitInBatches composites can inline with auto-loopback
	const inlineSibNodes = new WeakSet<SplitInBatchesCompositeNode>();
	for (const sib of rootLevelSibs) {
		if (canInlineAutoLoopSib(sib, mustBeVar)) {
			inlineSibNodes.add(sib);
		} else {
			mustBeVar.add(sib.sibNode.name);
		}
	}
	// Any non-root SplitInBatches composite needs its sibNode as a variable for splitInBatches(sibVar)
	const markNestedSibs = (node: CompositeNode): void => {
		if (node.kind === 'leaf') {
			if (node.errorHandler) markNestedSibs(node.errorHandler);
		} else if (node.kind === 'splitInBatches') {
			if (!inlineSibNodes.has(node)) mustBeVar.add(node.sibNode.name);
			if (node.loopChain) {
				for (const b of Array.isArray(node.loopChain) ? node.loopChain : [node.loopChain]) {
					markNestedSibs(b);
				}
			}
			if (node.doneChain) {
				for (const b of Array.isArray(node.doneChain) ? node.doneChain : [node.doneChain]) {
					markNestedSibs(b);
				}
			}
		} else if (node.kind === 'chain') {
			for (const s of node.nodes) markNestedSibs(s);
		} else if (node.kind === 'ifElse') {
			if (node.trueBranch) {
				for (const b of Array.isArray(node.trueBranch) ? node.trueBranch : [node.trueBranch]) {
					markNestedSibs(b);
				}
			}
			if (node.falseBranch) {
				for (const b of Array.isArray(node.falseBranch) ? node.falseBranch : [node.falseBranch]) {
					markNestedSibs(b);
				}
			}
			if (node.errorHandler) markNestedSibs(node.errorHandler);
		} else if (node.kind === 'switchCase') {
			for (const c of node.cases) {
				if (c) {
					for (const b of Array.isArray(c) ? c : [c]) markNestedSibs(b);
				}
			}
		} else if (node.kind === 'fanOut') {
			markNestedSibs(node.sourceNode);
			for (const t of node.targets) markNestedSibs(t);
		} else if (node.kind === 'merge') {
			for (const b of node.branches) markNestedSibs(b);
		} else if (node.kind === 'multiOutput') {
			for (const [, t] of node.outputTargets) markNestedSibs(t);
		}
	};
	for (const root of tree.roots) markNestedSibs(root);
	for (const ds of tree.deferredMergeDownstreams) {
		if (ds.downstreamChain) markNestedSibs(ds.downstreamChain);
	}

	// Preserve original declaration order from tree.variables
	const variables = new Map<string, SemanticNode>();
	for (const [name, node] of tree.variables) {
		if (mustBeVar.has(name)) {
			variables.set(name, node);
		}
	}
	for (const name of mustBeVar) {
		if (!variables.has(name) && !requiredSubnodeVars.has(name)) {
			const node = graph.nodes.get(name);
			if (node && !isStickyNote(node.type)) {
				variables.set(name, node);
			}
		}
	}

	// Ensure ctx.nodeNameToVarName has entries for variables needed by getNodesInsideSticky
	void ctx;

	return { variables, requiredSubnodeVars, inlineSibNodes };
}

/**
 * Recursively collect all nested multiOutput nodes from a composite tree.
 * These need to be extracted and their output connections generated as separate .add() calls.
 */
export function collectNestedMultiOutputs(
	node: CompositeNode,
	collected: MultiOutputNode[],
	visited: WeakSet<CompositeNode> = new WeakSet(),
): void {
	if (!node) return;
	if (visited.has(node)) return;
	visited.add(node);

	if (node.kind === 'multiOutput') {
		collected.push(node);
		// Also check the output targets for nested multiOutput nodes
		for (const [, target] of node.outputTargets) {
			collectNestedMultiOutputs(target, collected, visited);
		}
	} else if (node.kind === 'chain') {
		for (const n of node.nodes) {
			collectNestedMultiOutputs(n, collected, visited);
		}
	} else if (node.kind === 'splitInBatches') {
		const sib = node;
		if (sib.doneChain) {
			if (Array.isArray(sib.doneChain)) {
				for (const b of sib.doneChain) collectNestedMultiOutputs(b, collected, visited);
			} else {
				collectNestedMultiOutputs(sib.doneChain, collected, visited);
			}
		}
		if (sib.loopChain) {
			if (Array.isArray(sib.loopChain)) {
				for (const b of sib.loopChain) collectNestedMultiOutputs(b, collected, visited);
			} else {
				collectNestedMultiOutputs(sib.loopChain, collected, visited);
			}
		}
	} else if (node.kind === 'ifElse') {
		const ifElse = node;
		if (ifElse.trueBranch) {
			if (Array.isArray(ifElse.trueBranch)) {
				for (const b of ifElse.trueBranch) collectNestedMultiOutputs(b, collected, visited);
			} else {
				collectNestedMultiOutputs(ifElse.trueBranch, collected, visited);
			}
		}
		if (ifElse.falseBranch) {
			if (Array.isArray(ifElse.falseBranch)) {
				for (const b of ifElse.falseBranch) collectNestedMultiOutputs(b, collected, visited);
			} else {
				collectNestedMultiOutputs(ifElse.falseBranch, collected, visited);
			}
		}
	} else if (node.kind === 'switchCase') {
		const switchCase = node;
		for (const c of switchCase.cases) {
			if (c) {
				if (Array.isArray(c)) {
					for (const b of c) collectNestedMultiOutputs(b, collected, visited);
				} else {
					collectNestedMultiOutputs(c, collected, visited);
				}
			}
		}
	} else if (node.kind === 'fanOut') {
		const fanOut = node;
		collectNestedMultiOutputs(fanOut.sourceNode, collected, visited);
		for (const t of fanOut.targets) {
			collectNestedMultiOutputs(t, collected, visited);
		}
	} else if (node.kind === 'merge') {
		const merge = node;
		for (const b of merge.branches) {
			collectNestedMultiOutputs(b, collected, visited);
		}
	}
	// leaf, varRef, explicitConnections don't need recursive checking
}

/**
 * Generate a multi-output target code string.
 * When a fan-out's source node matches the multi-output source, unwraps it to just the
 * targets array, avoiding self-referencing connections (e.g., webhook.output(1).to(webhook...)).
 */
function generateMultiOutputTarget(
	targetComposite: CompositeNode,
	multiOutputSourceName: string,
	ctx: GenerationContext,
): string {
	if (
		targetComposite.kind === 'fanOut' &&
		targetComposite.sourceNode.kind === 'leaf' &&
		targetComposite.sourceNode.node.name === multiOutputSourceName
	) {
		const innerCtx = { ...ctx, indent: ctx.indent + 1 };
		const targetsCode = targetComposite.targets
			.map((target) => generateComposite(target, innerCtx))
			.join(',\n' + getIndent(innerCtx));
		return `[\n${getIndent(innerCtx)}${targetsCode}]`;
	}
	return generateComposite(targetComposite, ctx);
}

/**
 * Generate the output connections for a multiOutput node as separate .add() calls.
 */
function generateMultiOutputConnections(
	multiOutput: MultiOutputNode,
	ctx: GenerationContext,
): Array<[string, string]> {
	const calls: Array<[string, string]> = [];
	const sourceVarName = getVarName(multiOutput.sourceNode.name, ctx);

	// Sort by output index for consistent ordering
	const sortedOutputs = [...multiOutput.outputTargets.entries()].sort((a, b) => a[0] - b[0]);

	for (const [outputIndex, targetComposite] of sortedOutputs) {
		const targetCode = generateMultiOutputTarget(targetComposite, multiOutput.sourceNode.name, ctx);
		calls.push(['add', `${sourceVarName}.output(${outputIndex}).to(${targetCode})`]);
	}

	return calls;
}

/**
 * Flatten a composite tree into workflow-level calls.
 * Returns array of [method, code] tuples where method is 'add', 'to', or 'connect'.
 */
function flattenToWorkflowCalls(
	root: CompositeNode,
	ctx: GenerationContext,
	inlineSibNodes?: WeakSet<SplitInBatchesCompositeNode>,
): Array<[string, string]> {
	const calls: Array<[string, string]> = [];

	const emitInlineSib = (method: string, sib: SplitInBatchesCompositeNode): void => {
		const innerCtx = { ...ctx, indent: ctx.indent + 1 };
		calls.push([method, generateCompactNodeCall(sib.sibNode, ctx)]);
		if (sib.doneChain) {
			calls.push(['onDone', generateBranchCode(sib.doneChain, innerCtx)]);
		}
		if (sib.loopChain && !Array.isArray(sib.loopChain) && sib.loopChain.kind === 'chain') {
			// Strip the trailing varRef back to sibNode — WorkflowBuilder.onEachBatch auto-loops!
			const bodyNodes = sib.loopChain.nodes.slice(0, -1);
			const bodyCode =
				bodyNodes.length === 1
					? generateComposite(bodyNodes[0], innerCtx)
					: generateChain({ kind: 'chain', nodes: bodyNodes }, innerCtx);
			calls.push(['onEachBatch', bodyCode]);
		}
	};

	if (root.kind === 'multiOutput') {
		// Multi-output node: generate .add(sourceNode) then .add(sourceNode.output(n).to(target)) for each output
		const multiOutput = root;
		const sourceVarName = getVarName(multiOutput.sourceNode.name, ctx);

		// First, add the source node itself
		calls.push(['add', sourceVarName]);

		// Then, for each output with targets, generate sourceNode.output(n).to(target)
		// Sort by output index for consistent ordering
		const sortedOutputs = [...multiOutput.outputTargets.entries()].sort((a, b) => a[0] - b[0]);

		// Collect nested multiOutput nodes from output targets
		const nestedMultiOutputs: MultiOutputNode[] = [];
		for (const [outputIndex, targetComposite] of sortedOutputs) {
			const targetCode = generateMultiOutputTarget(
				targetComposite,
				multiOutput.sourceNode.name,
				ctx,
			);
			calls.push(['add', `${sourceVarName}.output(${outputIndex}).to(${targetCode})`]);
			collectNestedMultiOutputs(targetComposite, nestedMultiOutputs);
		}
		for (const nested of nestedMultiOutputs) {
			const nestedCalls = generateMultiOutputConnections(nested, ctx);
			calls.push(...nestedCalls);
		}
	} else if (root.kind === 'explicitConnections') {
		// Explicit connections pattern: generate .add() for each node, then .connect() for each connection
		const explicitConns = root;

		// Add each node (use variable references since they're already declared)
		for (const node of explicitConns.nodes) {
			const varName = getVarName(node.name, ctx);
			calls.push(['add', varName]);
		}

		// Generate .connect() calls for each explicit connection
		for (const conn of explicitConns.connections) {
			const sourceVar = getVarName(conn.sourceNode, ctx);
			const targetVar = getVarName(conn.targetNode, ctx);
			calls.push([
				'connect',
				`${sourceVar}, ${conn.sourceOutput}, ${targetVar}, ${conn.targetInput}`,
			]);
		}
	} else if (root.kind === 'chain') {
		// Chain: first node is .add(), rest are .to()
		// Special handling when chain contains a multiOutput node
		const nestedMultiOutputsInChain: MultiOutputNode[] = [];

		for (let i = 0; i < root.nodes.length; i++) {
			const node = root.nodes[i];

			if (node.kind === 'multiOutput') {
				// When encountering a multiOutput node in a chain:
				// 1. Generate .to(sourceNode) to connect the previous node to the multi-output source
				// 2. Then generate separate .add() calls for each output
				const multiOutput = node;
				const sourceVarName = getVarName(multiOutput.sourceNode.name, ctx);

				// Connect to the multi-output source node
				const method = i === 0 ? 'add' : 'to';
				calls.push([method, sourceVarName]);

				// Generate .add(sourceNode.output(n).to(target)) for each output
				const sortedOutputs = [...multiOutput.outputTargets.entries()].sort((a, b) => a[0] - b[0]);

				for (const [outputIndex, targetComposite] of sortedOutputs) {
					const targetCode = generateMultiOutputTarget(
						targetComposite,
						multiOutput.sourceNode.name,
						ctx,
					);
					calls.push(['add', `${sourceVarName}.output(${outputIndex}).to(${targetCode})`]);

					// Collect nested multiOutput nodes from output targets
					collectNestedMultiOutputs(targetComposite, nestedMultiOutputsInChain);
				}
			} else if (node.kind === 'splitInBatches' && inlineSibNodes?.has(node)) {
				const method = i === 0 ? 'add' : 'to';
				emitInlineSib(method, node);
				collectNestedMultiOutputs(node, nestedMultiOutputsInChain);
			} else {
				const method = i === 0 ? 'add' : 'to';
				const code = generateComposite(node, ctx);
				calls.push([method, code]);

				// Check for nested multiOutput nodes inside this composite (e.g., inside splitInBatches)
				collectNestedMultiOutputs(node, nestedMultiOutputsInChain);
			}
		}

		// Generate output connections for any nested multiOutput nodes found in the chain
		for (const multiOutput of nestedMultiOutputsInChain) {
			const multiOutputCalls = generateMultiOutputConnections(multiOutput, ctx);
			calls.push(...multiOutputCalls);
		}
	} else if (root.kind === 'splitInBatches' && inlineSibNodes?.has(root)) {
		emitInlineSib('add', root);
		const nestedMultiOutputs: MultiOutputNode[] = [];
		collectNestedMultiOutputs(root, nestedMultiOutputs);
		for (const multiOutput of nestedMultiOutputs) {
			calls.push(...generateMultiOutputConnections(multiOutput, ctx));
		}
	} else {
		// Single node: just .add()
		calls.push(['add', generateComposite(root, ctx)]);

		// Check for nested multiOutput nodes inside composites like splitInBatches
		// These need their output connections generated as separate .add() calls
		const nestedMultiOutputs: MultiOutputNode[] = [];
		collectNestedMultiOutputs(root, nestedMultiOutputs);

		for (const multiOutput of nestedMultiOutputs) {
			const multiOutputCalls = generateMultiOutputConnections(multiOutput, ctx);
			calls.push(...multiOutputCalls);
		}
	}

	return calls;
}

/**
 * Generate SDK code from a composite tree
 *
 * @param tree - The composite tree
 * @param json - Original workflow JSON (for metadata)
 * @param graph - The semantic graph
 * @param executionContext - Optional execution context for annotations
 * @returns Generated SDK code
 */
export function generateCode(
	tree: CompositeTree,
	json: WorkflowJSON,
	graph: SemanticGraph,
	executionContext?: GenerateCodeOptions,
): string {
	const compact = executionContext?.format !== 'verbose';

	const ctx: GenerationContext = {
		indent: 0,
		generatedVars: new Set(),
		variableNodes: tree.variables,
		graph,
		nodeNameToVarName: new Map(),
		usedVarNames: new Set(),
		subnodeVariables: new Map(),
		// Execution context
		nodeSchemas: executionContext?.nodeSchemas,
		nodeExecutionStatus: executionContext?.nodeExecutionStatus,
		expressionAnnotations: executionContext?.expressionAnnotations,
		workflowStatusJSDoc: executionContext?.workflowStatusJSDoc,
		valuesExcluded: executionContext?.valuesExcluded,
		pinnedNodes: executionContext?.pinnedNodes,
		nodesWithEmittableId: executionContext?.includeNodeIds
			? collectNodesWithEmittableId(graph)
			: undefined,
		omitPositions: executionContext?.includePositions === false,
		compact,
	};

	let inlineSibNodes: WeakSet<SplitInBatchesCompositeNode> | undefined;
	if (compact) {
		const computed = computeCompactVariables(tree, json, graph, ctx);
		ctx.variableNodes = computed.variables;
		ctx.requiredSubnodeVars = computed.requiredSubnodeVars;
		inlineSibNodes = computed.inlineSibNodes;
	}

	// Pre-register all node variable names to detect and resolve collisions.
	// This ensures getVarName() lookups always find the deduplicated name,
	// even for nodes whose names normalize to the same variable (e.g.,
	// "Get_Analysis" vs "Get Analysis" both → get_Analysis).
	for (const nodeName of graph.nodes.keys()) {
		getUniqueVarName(nodeName, ctx);
	}

	// Collect all subnodes from all nodes in the graph (not just variable nodes)
	for (const node of graph.nodes.values()) {
		collectSubnodesAsVariables(node, ctx);
	}

	const lines: string[] = [];

	// Generate subnode variable declarations FIRST (since they're referenced by regular nodes)
	const subnodeDeclarations = generateSubnodeVariableDeclarations(ctx);
	if (subnodeDeclarations.length > 0) {
		lines.push(...subnodeDeclarations);
		lines.push('');
	}

	// Generate regular node variable declarations
	if (ctx.variableNodes.size > 0) {
		lines.push(generateVariableDeclarations(ctx.variableNodes, ctx));
		lines.push('');
	}

	// Generate workflow call
	const workflowId = escapeString(json.id ?? '');
	const workflowName = escapeString(json.name ?? '');

	// Include settings if present
	const settingsStr =
		json.settings && Object.keys(json.settings).length > 0
			? `, ${formatValue(json.settings, compact ? { compact: true } : undefined)}`
			: '';

	const derivedId =
		(json.name ?? '')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-|-$/g, '') || 'workflow';
	const useSingleArgWorkflow =
		compact &&
		(json.id ?? '') === derivedId &&
		(!json.settings || Object.keys(json.settings).length === 0);
	const workflowHeader = useSingleArgWorkflow
		? `workflow('${workflowName}')`
		: `workflow('${workflowId}', '${workflowName}'${settingsStr})`;

	if (!compact) {
		// Start with workflow variable declaration
		lines.push(`const wf = ${workflowHeader};`);
	}

	// Generate each root, flattening chains to workflow-level calls
	ctx.indent = 1;
	const workflowCalls: string[] = [];
	for (const root of tree.roots) {
		const calls = flattenToWorkflowCalls(root, ctx, inlineSibNodes);
		for (const [method, code] of calls) {
			const effectiveMethod =
				compact && workflowCalls.length === 0 && method === 'add' ? 'to' : method;
			workflowCalls.push(`  .${effectiveMethod}(${code})`);
		}
	}

	// Generate deferred input connections with .input(n) syntax
	// These are connections from IF/Switch branches to multi-input nodes (like Merge)
	// that need to be expressed at root level rather than nested inside branches
	for (const conn of tree.deferredConnections) {
		const sourceVarName = getVarName(conn.sourceNodeName, ctx);
		const targetVarName = getVarName(conn.targetNode.name, ctx);

		if (conn.isErrorOutput) {
			// Error outputs use .onError() with target.input(n) for specific input indices
			const targetRef =
				conn.targetInputIndex > 0
					? `${targetVarName}.input(${conn.targetInputIndex})`
					: targetVarName;
			workflowCalls.push(`  .add(${sourceVarName}.onError(${targetRef}))`);
		} else {
			// Handle output index if not default (0)
			const sourceRef =
				conn.sourceOutputIndex > 0
					? `${sourceVarName}.output(${conn.sourceOutputIndex})`
					: sourceVarName;

			// Generate: .add(source.to(target.input(n)))
			workflowCalls.push(
				`  .add(${sourceRef}.to(${targetVarName}.input(${conn.targetInputIndex})))`,
			);
		}
	}

	// Generate deferred merge downstream chains
	// These are the output chains from merge nodes that received deferred connections
	for (const downstream of tree.deferredMergeDownstreams) {
		const mergeVarName = getVarName(downstream.mergeNode.name, ctx);
		if (downstream.downstreamChain) {
			const chainCode = generateComposite(downstream.downstreamChain, ctx);
			workflowCalls.push(`  .add(${mergeVarName})`);
			workflowCalls.push(`  .to(${chainCode})`);

			// Collect and generate nested multiOutput nodes inside the downstream chain
			const nestedMultiOutputs: MultiOutputNode[] = [];
			collectNestedMultiOutputs(downstream.downstreamChain, nestedMultiOutputs);
			for (const nested of nestedMultiOutputs) {
				const nestedCalls = generateMultiOutputConnections(nested, ctx);
				for (const [method, args] of nestedCalls) {
					workflowCalls.push(`  .${method}(${args})`);
				}
			}
		}
	}

	// Emit node group definitions. In compact mode, reference inline nodes by name string
	// and pass description as a plain 3rd string arg; variable nodes still use handles.
	if (json.nodeGroups && json.nodeGroups.length > 0) {
		const idToNodeName = new Map<string, string>();
		for (const node of json.nodes) {
			if (node.name !== undefined) idToNodeName.set(node.id, node.name);
		}
		for (const group of json.nodeGroups) {
			const memberRefs = group.nodeIds.flatMap((id) => {
				const nodeName = idToNodeName.get(id);
				if (nodeName === undefined) return [];
				if (compact && !ctx.variableNodes.has(nodeName)) {
					return [`'${escapeString(nodeName)}'`];
				}
				return [getVarName(nodeName, ctx)];
			});

			const options = group.description
				? compact
					? `, '${escapeString(group.description)}'`
					: `, { description: '${escapeString(group.description)}' }`
				: '';

			workflowCalls.push(
				`  .group('${escapeString(group.name)}', [${memberRefs.join(', ')}]${options})`,
			);
		}
	}

	// Add workflow calls and return statement
	if (!compact) {
		lines.push('');
	}

	// Add workflow-level execution status JSDoc if available
	if (ctx.workflowStatusJSDoc) {
		const jsdocLines = ['/**'];
		for (const line of ctx.workflowStatusJSDoc.split('\n')) {
			jsdocLines.push(` * ${line}`);
		}
		jsdocLines.push(' */');
		lines.push(jsdocLines.join('\n'));
	}

	const exportPrefix = compact ? `export default ${workflowHeader}` : 'export default wf';
	if (workflowCalls.length > 0) {
		lines.push(exportPrefix);
		lines.push(...workflowCalls);
	} else {
		lines.push(exportPrefix);
	}

	return lines.join('\n');
}
