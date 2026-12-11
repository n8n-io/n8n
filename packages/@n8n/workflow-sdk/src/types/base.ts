/**
 * Workflow SDK Types
 *
 * Core types for building n8n workflows programmatically.
 */

import type { IWorkflowGroup } from 'n8n-workflow';

import type { ValidationOptions, ValidationResult } from '../validation/index';
import type { PluginRegistry } from '../workflow-builder/plugins/registry';

export type { IWorkflowGroup };

// =============================================================================
// Data Types
// =============================================================================

/**
 * Generic data object for node parameters and data.
 * Supports nested objects and arrays.
 */
export interface IDataObject {
	[key: string]:
		| string
		| number
		| boolean
		| null
		| undefined
		| object
		| IDataObject
		| Array<string | number | boolean | null | object | IDataObject>;
}

/**
 * Binary data attached to an item.
 */
export interface BinaryData {
	[key: string]: {
		fileName?: string;
		mimeType?: string;
		fileExtension?: string;
		fileSize?: string;
		data?: string;
	};
}

/**
 * A single n8n item with JSON data and optional binary attachments.
 */
export interface Item<T = IDataObject> {
	json: T;
	binary?: BinaryData;
}

/**
 * An array of n8n items.
 */
export type Items<T = IDataObject> = Array<Item<T>>;

// =============================================================================
// Credentials
// =============================================================================

/**
 * Reference to existing credentials
 */
export interface CredentialReference {
	name: string;
	id: string;
}

/**
 * Marker for new credentials that need to be created.
 */
export interface NewCredentialValue {
	readonly __newCredential: true;
	readonly name: string;
	readonly id?: string;
}

// =============================================================================
// Error Handling
// =============================================================================

/**
 * Error handling behavior for nodes
 */
export type OnError = 'stopWorkflow' | 'continueRegularOutput' | 'continueErrorOutput';

/** Custom OpenTelemetry span attributes, set for each node in the node's Settings tab. */
export interface CustomTelemetryTags {
	tag?: Array<{ key: string; value: string }>;
}

// =============================================================================
// Workflow Settings (with extensibility)
// =============================================================================

/**
 * Workflow-level settings configuration
 */
export interface WorkflowSettings {
	timezone?: string;
	errorWorkflow?: string;
	saveDataErrorExecution?: 'all' | 'none';
	saveDataSuccessExecution?: 'all' | 'none';
	saveManualExecutions?: boolean;
	saveExecutionProgress?: boolean;
	executionTimeout?: number;
	executionOrder?: 'v0' | 'v1';
	/** The engine that runs the workflow. A workflow without an engine runs on `v1`. */
	engineType?: 'v1' | 'v2';
	callerPolicy?: 'any' | 'none' | 'workflowsFromAList' | 'workflowsFromSameOwner';
	callerIds?: string;
	/** Allow additional settings fields */
	[key: string]: unknown;
}

// =============================================================================
// Internal: n8n-workflow type duplicates
// =============================================================================

/**
 * Generic value type for data objects
 * Duplicate of n8n-workflow GenericValue
 */
export type GenericValue = string | object | number | boolean | undefined | null;

/**
 * Single connection target in n8n workflow
 * Duplicate of n8n-workflow IConnection
 */
export interface IConnection {
	node: string;
	type: string;
	index: number;
}

/**
 * Array of connections for each output index
 */
export type NodeInputConnections = Array<IConnection[] | null>;

/**
 * Node connections organized by input type
 */
export interface INodeConnections {
	[key: string]: NodeInputConnections;
}

/**
 * All connections in a workflow, organized by source node
 */
export interface IConnections {
	[key: string]: INodeConnections;
}

/**
 * Minimal node-info shape needed to resolve a node's error-output index.
 * Accepts either a NodeJSON or a GraphNode instance config, so callers on
 * both import and export paths can hand theirs off without conversion.
 * Without `typeVersion`, the latest node version is assumed.
 */
interface ErrorIndexNodeInfo {
	name?: string;
	type: string;
	typeVersion?: number;
	parameters?: IDataObject;
}

function readOption(value: unknown, key: string): unknown {
	return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

function countSwitchRules(parameters: IDataObject | undefined): number | undefined {
	const rules = parameters?.rules;
	const rulesArray = readOption(rules, 'values') ?? readOption(rules, 'rules');
	return Array.isArray(rulesArray) ? rulesArray.length : undefined;
}

/**
 * Count the outputs of a Switch node, as each node version defines them:
 * - V1 always has 4 outputs.
 * - V2 and V3 in expression mode have `outputsAmount` (V2) or `numberOutputs`
 *   (V3) outputs, 4 by default.
 * - V2 in rules mode has one output for each rule, no rules by default.
 * - V3 in rules mode has one output for each rule (one rule by default), plus
 *   one when `options.fallbackOutput` is `'extra'`.
 */
function countSwitchOutputs(parameters: IDataObject | undefined, typeVersion = 3): number {
	if (typeVersion < 2) return 4;
	const isV2 = typeVersion < 3;

	if (parameters?.mode === 'expression') {
		const amount = parameters[isV2 ? 'outputsAmount' : 'numberOutputs'];
		return typeof amount === 'number' ? amount : 4;
	}

	const rulesCount = countSwitchRules(parameters) ?? (isV2 ? 0 : 1);
	const hasFallbackOutput = !isV2 && readOption(parameters?.options, 'fallbackOutput') === 'extra';
	return hasFallbackOutput ? rulesCount + 1 : rulesCount;
}

/**
 * Resolve the output index at which a node's error pin should live in the
 * modern (main[n]) format. The serializer, the codegen and the validators
 * share this rule. The rule is always `natural output count`, with 1 as the
 * fallback for community / unknown nodes.
 */
export function resolveErrorOutputIndex(node: ErrorIndexNodeInfo): number {
	const { type, parameters, typeVersion } = node;
	if (type === 'n8n-nodes-base.if') return 2; // trueBranch + falseBranch
	if (type === 'n8n-nodes-base.switch') return countSwitchOutputs(parameters, typeVersion);
	if (type === 'n8n-nodes-base.splitInBatches') return 2; // done + loop
	if (type === 'n8n-nodes-base.merge') return 1; // single output
	return 1;
}

/**
 * Fold legacy top-level `error` connection entries into the `main` output
 * array in-place.
 *
 * Older n8n workflows serialized error-pin connections under a sibling
 * `"error"` key next to `"main"` on a source node. The modern format — what
 * the editor canvas renders and what `onError: 'continueErrorOutput'` exposes
 * at runtime — puts the error pin as an extra slot at the end of the `main`
 * array (index 1 for single-output nodes, index 2 for IF, etc.).
 *
 * Pass `nodes` when available so the error pin lands at the correct index
 * for multi-output nodes (IF / Switch / SplitInBatches). Without node info
 * the helper falls back to index 1, which is right for the common
 * single-main-output case but wrong for sparse multi-output nodes.
 *
 * Applied on both import and export so the SDK only ever hands out the
 * modern shape, while still accepting legacy workflows as input.
 */
export function foldLegacyErrorConnections(
	connections: IConnections,
	nodes?: readonly ErrorIndexNodeInfo[],
): void {
	const nodeLookup = new Map<string, ErrorIndexNodeInfo>();
	if (nodes) {
		for (const n of nodes) {
			if (n.name) nodeLookup.set(n.name, n);
		}
	}

	for (const [nodeName, nodeConns] of Object.entries(connections)) {
		const errorOutputs = nodeConns.error;
		if (!Array.isArray(errorOutputs) || errorOutputs.length === 0) continue;

		const errorTargets = errorOutputs[0];
		delete nodeConns.error;
		if (!Array.isArray(errorTargets) || errorTargets.length === 0) continue;

		const node = nodeLookup.get(nodeName);
		const targetIndex = node ? resolveErrorOutputIndex(node) : 1;

		const main = Array.isArray(nodeConns.main) ? nodeConns.main : [];
		// Pad any missing earlier output slots with empty arrays so the error
		// target lands at its type-correct index (e.g. main[2] for IF even when
		// neither branch was wired up).
		while (main.length < targetIndex) main.push([]);
		const existing = main[targetIndex] ?? [];
		main[targetIndex] = [...existing, ...errorTargets];
		nodeConns.main = main;
	}
}

/**
 * Normalize workflow connections in-place.
 * Some workflows store connections as flat tuples [nodeName, type, index]
 * instead of the standard {node, type, index} objects. This converts them
 * to canonical object format so all downstream code sees a consistent shape.
 */
export function normalizeConnections(connections: IConnections): void {
	for (const nodeConns of Object.values(connections)) {
		for (const [connType, outputs] of Object.entries(nodeConns)) {
			if (!Array.isArray(outputs)) continue;
			for (let i = 0; i < outputs.length; i++) {
				const slot = outputs[i] as unknown;
				if (!Array.isArray(slot)) continue;
				// Flat tuple: [string, string, number] instead of [{node, type, index}]
				if (slot.length > 0 && slot.length <= 3 && typeof slot[0] === 'string') {
					outputs[i] = [
						{
							node: slot[0],
							type: (slot[1] as string) ?? 'main',
							index: (slot[2] as number) ?? 0,
						},
					];
				}
			}
			nodeConns[connType] = outputs;
		}
	}

	// Ensure every connection object has an explicit `index` property.
	// Some original JSON omits it (semantically equivalent to 0).
	for (const nodeConns of Object.values(connections)) {
		for (const outputs of Object.values(nodeConns)) {
			if (!Array.isArray(outputs)) continue;
			for (const slot of outputs) {
				if (!Array.isArray(slot)) continue;
				for (const conn of slot) {
					if (typeof conn === 'object' && conn !== null && conn.index === undefined) {
						conn.index = 0;
					}
				}
			}
		}
	}
}

/**
 * Generate a unique name by appending an incrementing counter (starting at 2).
 * The first instance keeps the original baseName; duplicates get "baseName 2", "baseName 3", etc.
 *
 * @param baseName - The original name to deduplicate
 * @param exists - Callback that returns true if a name is already taken
 * @returns A unique name derived from baseName
 */
export function generateUniqueName(baseName: string, exists: (name: string) => boolean): string {
	let counter = 2;
	let uniqueName = `${baseName} ${counter}`;
	while (exists(uniqueName)) {
		counter++;
		uniqueName = `${baseName} ${counter}`;
	}
	return uniqueName;
}

// =============================================================================
// Internal: Serialization types
// =============================================================================

/** Persisted managed references use a null ID with the managed marker. */
type NodeJSONCredential =
	| { id?: string; name: string; __aiGatewayManaged?: boolean }
	| { id: null; name: string; __aiGatewayManaged?: boolean };

/**
 * Node JSON representation (for serialization)
 */
export interface NodeJSON {
	id: string;
	name?: string; // Optional - some nodes like sticky notes may not have a name
	type: string;
	typeVersion: number;
	position: [number, number];
	parameters?: IDataObject;
	credentials?: Record<string, NodeJSONCredential>;
	webhookId?: string;
	disabled?: boolean;
	notes?: string;
	notesInFlow?: boolean;
	executeOnce?: boolean;
	retryOnFail?: boolean;
	maxTries?: number;
	waitBetweenTries?: number;
	alwaysOutputData?: boolean;
	onError?: OnError;
	extendsCredential?: string;
	customTelemetryTags?: CustomTelemetryTags;
}

/**
 * n8n workflow JSON format
 */
export interface WorkflowJSON {
	id?: string;
	name: string;
	nodes: NodeJSON[];
	connections: IConnections;
	settings?: WorkflowSettings;
	pinData?: Record<string, IDataObject[]>;
	meta?: {
		templateId?: string;
		instanceId?: string;
	};
	/**
	 * Node groups, referencing their members by node ID. Internally the SDK carries
	 * group members by node *handle* (the value from `node(...)`) and resolves them to
	 * the emitted node IDs here at the JSON boundary, so groups survive
	 * `regenerateNodeIds()` like connections do.
	 */
	nodeGroups?: IWorkflowGroup[];
}

// =============================================================================
// Internal: Graph representation
// =============================================================================

/**
 * Connection target in workflow connections
 */
export interface ConnectionTarget {
	node: string;
	type: string;
	index: number;
}

/**
 * Internal graph node representation for workflow builder
 */
export interface GraphNode {
	instance: NodeInstance<string, string, unknown>;
	connections: Map<string, Map<number, ConnectionTarget[]>>;
}

/**
 * Declared connection from a node to a target
 */
export interface DeclaredConnection {
	target: NodeInstance<string, string, unknown> | InputTarget;
	outputIndex: number;
	targetInputIndex?: number;
	connectionType?: string;
}

/**
 * Terminal input target marker for connecting to a specific input index.
 * Created by calling .input(n) on a NodeInstance.
 * Cannot be chained further (no .to() method).
 */
export interface InputTarget {
	readonly _isInputTarget: true;
	readonly node: NodeInstance<string, string, unknown>;
	readonly inputIndex: number;
}

/**
 * Output selector for connecting from a specific output index.
 * Created by calling .output(n) on a NodeInstance.
 * Can chain .to() to connect to targets from this specific output.
 */
export interface OutputSelector<TType extends string, TVersion extends string, TOutput = unknown> {
	readonly _isOutputSelector: true;
	readonly node: NodeInstance<TType, TVersion, TOutput>;
	readonly outputIndex: number;

	/**
	 * Connect from this output to a target node.
	 */
	to<T extends NodeInstance<string, string, unknown>>(
		target: T | T[] | InputTarget,
	): NodeChain<NodeInstance<TType, TVersion, TOutput>, T>;
}

// =============================================================================
// Internal: Expression context types (full versions)
// =============================================================================

/**
 * Execution context
 */
export interface ExecutionContext {
	id: string;
	mode: 'test' | 'production';
	resumeUrl?: string;
}

/**
 * Workflow metadata context
 */
export interface WorkflowContext {
	id?: string;
	name?: string;
	active: boolean;
}

// =============================================================================
// Node configuration (full version with all options)
// =============================================================================

/**
 * Configuration options for creating a node
 */
export interface NodeConfig<TParams = IDataObject> {
	/**
	 * Stable n8n node id. Keep it verbatim when editing an existing node — execution
	 * logs, poll cursors, dedupe state and the version diff are all keyed on it, and a
	 * rename does not change it. Omit it for a node you are adding; one is assigned on save.
	 */
	id?: string;
	parameters?: TParams;
	credentials?: Record<
		string,
		string | CredentialReference | NewCredentialValue | { value: string }
	>;
	name?: string;
	position?: [number, number];
	webhookId?: string;
	disabled?: boolean;
	notes?: string;
	notesInFlow?: boolean;
	executeOnce?: boolean;
	retryOnFail?: boolean;
	maxTries?: number;
	waitBetweenTries?: number;
	alwaysOutputData?: boolean;
	onError?: OnError;
	extendsCredential?: string;
	customTelemetryTags?: CustomTelemetryTags;
	pinData?: IDataObject[];
	/**
	 * Declared output shape for data flow validation.
	 * Used by the code builder agent to declare what output a node produces.
	 * Takes priority over pinData for expression path validation.
	 */
	output?: IDataObject[];
	subnodes?: SubnodeConfig;
}

/**
 * Configuration for sticky notes
 */
export interface StickyNoteConfig {
	/** Stable n8n node id — see {@link NodeConfig.id}. */
	id?: string;
	color?: number;
	position?: [number, number];
	width?: number;
	height?: number;
	name?: string;
}

// =============================================================================
// Subnode configuration
// =============================================================================

/**
 * Subnode configuration for AI nodes
 */
export interface SubnodeConfig {
	/**
	 * Language model(s) for the parent node.
	 *
	 * - single instance, or `[m]` — the primary model, on input index 0.
	 * - flat `[primary, fallback]` — sequential input indices (0, 1, …). On an Agent
	 *   or Basic LLM Chain, index 1 is the Fallback Model input, which the node only
	 *   declares when its `needsFallback` parameter is `true` — set that alongside,
	 *   or the fallback never runs. Model Selector takes many models this way and
	 *   has no such toggle.
	 * - nested `[[m1, m2]]` — every model on the SAME input index; not a fallback.
	 */
	model?: LanguageModelInstance | LanguageModelInstance[] | LanguageModelInstance[][];
	memory?: MemoryInstance;
	tools?: ToolInstance[];
	outputParser?: OutputParserInstance;
	embedding?: EmbeddingInstance | EmbeddingInstance[];
	/** @deprecated Use 'embedding' instead. Alias for backward compatibility. */
	embeddings?: EmbeddingInstance | EmbeddingInstance[];
	vectorStore?: VectorStoreInstance;
	retriever?: RetrieverInstance;
	documentLoader?: DocumentLoaderInstance | DocumentLoaderInstance[];
	textSplitter?: TextSplitterInstance;
	reranker?: RerankerInstance | RerankerInstance[];
}

// =============================================================================
// Node instances (full version with implementation details)
// =============================================================================

/**
 * Node instance representing a configured node in the workflow
 */
export interface NodeInstance<TType extends string, TVersion extends string, TOutput = unknown> {
	readonly type: TType;
	readonly version: TVersion;
	readonly config: NodeConfig;
	readonly id: string;
	readonly name: string;
	readonly _outputType?: TOutput;

	update(config: Partial<NodeConfig>): NodeInstance<TType, TVersion, TOutput>;

	to<T extends NodeInstance<string, string, unknown>>(
		target: T | T[] | InputTarget,
		outputIndex?: number,
	): NodeChain<NodeInstance<TType, TVersion, TOutput>, T>;

	to<T>(
		target: IfElseBuilder<T>,
		outputIndex?: number,
	): NodeChain<
		NodeInstance<TType, TVersion, TOutput>,
		NodeInstance<'n8n-nodes-base.if', string, T>
	>;

	to<T>(
		target: SwitchCaseBuilder<T>,
		outputIndex?: number,
	): NodeChain<
		NodeInstance<TType, TVersion, TOutput>,
		NodeInstance<'n8n-nodes-base.switch', string, T>
	>;

	to<T>(
		target: SplitInBatchesBuilder<T>,
		outputIndex?: number,
	): NodeChain<NodeInstance<TType, TVersion, TOutput>, NodeInstance<TType, TVersion, TOutput>>;

	/**
	 * Create a terminal input target for connecting to a specific input index.
	 * Use this to connect a node to a specific input of a multi-input node like Merge.
	 *
	 * Index is **0-based**: `.input(0)` is the FIRST input, `.input(1)` is the SECOND.
	 *
	 * @example
	 * // Wire two sources to a merge node — first source to input 0, second to input 1
	 * sourceA.to(mergeNode.input(0)) // first input
	 * sourceB.to(mergeNode.input(1)) // second input
	 */
	input(index: number): InputTarget;

	/**
	 * Create an output selector for connecting from a specific output index.
	 * Use this for multi-output nodes (like text classifiers) to connect from specific outputs.
	 *
	 * Index is **0-based**: `.output(0)` is the FIRST output, `.output(1)` is the SECOND.
	 *
	 * @example
	 * classifier.output(0).to(categoryA) // first output
	 * classifier.output(1).to(categoryB) // second output
	 */
	output(index: number): OutputSelector<TType, TVersion, TOutput>;

	/**
	 * Start building an IF branch with the true branch target.
	 * Only available on IF nodes (n8n-nodes-base.if).
	 *
	 * @example
	 * ifNode.onTrue(trueHandler).onFalse(falseHandler)
	 */
	onTrue?(target: IfElseTarget): IfElseBuilder<TOutput>;

	/**
	 * Start building an IF branch with the false branch target.
	 * Only available on IF nodes (n8n-nodes-base.if).
	 *
	 * @example
	 * ifNode.onFalse(falseHandler).onTrue(trueHandler)
	 */
	onFalse?(target: IfElseTarget): IfElseBuilder<TOutput>;

	/**
	 * Start building a Switch case with a case target.
	 * Only available on Switch nodes (n8n-nodes-base.switch).
	 *
	 * @example
	 * switchNode.onCase(0, caseA).onCase(1, caseB)
	 */
	onCase?(index: number, target: SwitchCaseTarget): SwitchCaseBuilder<TOutput>;

	onError<T extends NodeInstance<string, string, unknown>>(handler: T): this;

	getConnections(): DeclaredConnection[];
}

/**
 * Trigger node instance
 */
export interface TriggerInstance<TType extends string, TVersion extends string, TOutput = unknown>
	extends NodeInstance<TType, TVersion, TOutput> {
	readonly isTrigger: true;
}

/**
 * NodeChain with implementation details
 */
export interface NodeChain<
	THead extends NodeInstance<string, string, unknown> = NodeInstance<string, string, unknown>,
	TTail extends NodeInstance<string, string, unknown> = NodeInstance<string, string, unknown>,
> extends NodeInstance<TTail['type'], TTail['version'], TTail['_outputType']> {
	readonly _isChain: true;
	readonly head: THead;
	readonly tail: TTail;
	readonly allNodes: Array<NodeInstance<string, string, unknown>>;

	to<T extends NodeInstance<string, string, unknown>>(
		target: T | T[] | InputTarget,
		outputIndex?: number,
	): NodeChain<THead, T>;

	to<T>(
		target: IfElseBuilder<T>,
		outputIndex?: number,
	): NodeChain<THead, NodeInstance<'n8n-nodes-base.if', string, T>>;

	to<T>(
		target: SwitchCaseBuilder<T>,
		outputIndex?: number,
	): NodeChain<THead, NodeInstance<'n8n-nodes-base.switch', string, T>>;

	to<T>(target: SplitInBatchesBuilder<T>, outputIndex?: number): NodeChain<THead, TTail>;
}

/**
 * Type guard to check if a value is a NodeChain
 */
export function isNodeChain(
	value: unknown,
): value is NodeChain<
	NodeInstance<string, string, unknown>,
	NodeInstance<string, string, unknown>
> {
	if (value === null || typeof value !== 'object') return false;
	if (!('_isChain' in value)) return false;
	// After 'in' check, access the property safely
	const isChainValue = (value as Record<string, unknown>)._isChain;
	return isChainValue === true;
}

/**
 * Type guard to check if a value is a NodeInstance (has type, version, config, to method)
 */
export function isNodeInstance(value: unknown): value is NodeInstance<string, string, unknown> {
	if (value === null || typeof value !== 'object') return false;
	if (!('type' in value && 'version' in value && 'config' in value && 'to' in value)) {
		return false;
	}
	// After 'in' checks, safely access the to property
	const toProp = (value as Record<string, unknown>).to;
	return typeof toProp === 'function';
}

/**
 * A sticky note that was asked to wrap a set of nodes.
 *
 * Only the anchor node IDs are recorded at construction time: node positions do not
 * exist yet when `sticky()` runs, so the box is resolved during serialization from
 * wherever the anchors ended up. IDs rather than names, because a node can be
 * auto-renamed on its way into the workflow.
 */
export interface AnchoredStickyNote {
	readonly stickyAnchorIds: readonly string[];
}

/** Type guard for {@link AnchoredStickyNote}. */
export function isAnchoredStickyNote(value: object): value is AnchoredStickyNote {
	return (
		'stickyAnchorIds' in value &&
		Array.isArray(value.stickyAnchorIds) &&
		value.stickyAnchorIds.every((id) => typeof id === 'string')
	);
}

// =============================================================================
// Subnode instance types (with category markers)
// =============================================================================

/**
 * Base interface for subnode instances with a category marker
 */
export interface SubnodeInstance<
	TType extends string,
	TVersion extends string,
	TOutput,
	TSubnodeType extends string,
> extends NodeInstance<TType, TVersion, TOutput> {
	readonly _subnodeType: TSubnodeType;
}

export type LanguageModelInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_languageModel'>;

export type MemoryInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_memory'>;

export type ToolInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_tool'>;

export type OutputParserInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_outputParser'>;

export type EmbeddingInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_embedding'>;

export type VectorStoreInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_vectorStore'>;

export type RetrieverInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_retriever'>;

export type DocumentLoaderInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_document'>;

export type TextSplitterInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_textSplitter'>;

export type RerankerInstance<
	TType extends string = string,
	TVersion extends string = string,
	TOutput = unknown,
> = SubnodeInstance<TType, TVersion, TOutput, 'ai_reranker'>;

// =============================================================================
// Composite types
// =============================================================================

/**
 * Configuration for IF else
 */
export interface IfElseConfig {
	/** Node version (required) */
	version: number;
	/** Node configuration (name, parameters, etc.) */
	config?: NodeConfig;
}

/**
 * IF else composite
 * trueBranch/falseBranch can be:
 * - single NodeInstance: one target
 * - array of NodeInstance: fan-out to multiple parallel targets
 */
export interface IfElseComposite {
	readonly ifNode: NodeInstance<'n8n-nodes-base.if', string, unknown>;
	readonly trueBranch:
		| NodeInstance<string, string, unknown>
		| Array<NodeInstance<string, string, unknown>>;
	readonly falseBranch:
		| NodeInstance<string, string, unknown>
		| Array<NodeInstance<string, string, unknown>>;
}

/**
 * Configuration for Switch case
 */
export interface SwitchCaseConfig {
	/** Node version (required) */
	version: number;
	/** Node configuration (name, parameters, etc.) */
	config?: NodeConfig;
}

/**
 * Switch case composite
 */
export interface SwitchCaseComposite {
	readonly switchNode: NodeInstance<'n8n-nodes-base.switch', string, unknown>;
	/** Cases can be null (no connection), single node, or array (fan-out to multiple parallel nodes) */
	readonly cases: Array<
		NodeInstance<string, string, unknown> | Array<NodeInstance<string, string, unknown>> | null
	>;
}

// =============================================================================
// Fluent API builders for IF and Switch nodes
// =============================================================================

/**
 * Target type for IF else branches - can be a node, chain, null, plain array (fan-out), nested builder,
 * or an `InputTarget` (e.g. `merge.input(1)`) that wires a branch directly to a specific input index.
 */
export type IfElseTarget =
	| null
	| NodeInstance<string, string, unknown>
	| NodeChain<NodeInstance<string, string, unknown>, NodeInstance<string, string, unknown>>
	| Array<
			| NodeInstance<string, string, unknown>
			| NodeChain<NodeInstance<string, string, unknown>, NodeInstance<string, string, unknown>>
	  >
	| IfElseBuilder<unknown>
	| SwitchCaseBuilder<unknown>
	| SplitInBatchesBuilder<unknown>
	| InputTarget;

/**
 * Target type for Switch case branches - can be a node, chain, null, plain array (fan-out), nested builder,
 * or an `InputTarget` (e.g. `merge.input(1)`) that wires a case directly to a specific input index.
 */
export type SwitchCaseTarget =
	| null
	| NodeInstance<string, string, unknown>
	| NodeChain<NodeInstance<string, string, unknown>, NodeInstance<string, string, unknown>>
	| Array<
			| NodeInstance<string, string, unknown>
			| NodeChain<NodeInstance<string, string, unknown>, NodeInstance<string, string, unknown>>
	  >
	| IfElseBuilder<unknown>
	| SwitchCaseBuilder<unknown>
	| SplitInBatchesBuilder<unknown>
	| InputTarget;

/**
 * Target type for SplitInBatches `onEachBatch` / `onDone` branches - can be a node,
 * chain, null, plain array (fan-out), or nested control-flow builder.
 */
export type SplitInBatchesTarget =
	| null
	| NodeInstance<string, string, unknown>
	| NodeChain<NodeInstance<string, string, unknown>, NodeInstance<string, string, unknown>>
	| Array<
			| NodeInstance<string, string, unknown>
			| NodeChain<NodeInstance<string, string, unknown>, NodeInstance<string, string, unknown>>
	  >
	| IfElseBuilder<unknown>
	| SwitchCaseBuilder<unknown>
	| SplitInBatchesBuilder<unknown>;

/**
 * Fluent builder for IF nodes with onTrue/onFalse methods.
 * Created by calling .onTrue() or .onFalse() on an IF node instance.
 *
 * @example
 * ```typescript
 * const ifNode = node({ type: 'n8n-nodes-base.if', version: 2.2, config: {...} });
 * workflow('id', 'Test')
 *   .add(trigger)
 *   .to(ifNode.onTrue(trueHandler).onFalse(falseHandler))
 * ```
 */
export interface IfElseBuilder<TOutput = unknown> {
	/** Marker for workflow-builder detection */
	readonly _isIfElseBuilder: true;
	/** The IF node this builder wraps */
	readonly ifNode: NodeInstance<'n8n-nodes-base.if', string, TOutput>;
	/** The true branch target (set via .onTrue()) */
	readonly trueBranch: IfElseTarget;
	/** The false branch target (set via .onFalse()) */
	readonly falseBranch: IfElseTarget;
	/** The error branch target (set via .onError()) */
	readonly errorBranch?: IfElseTarget;

	/**
	 * Set the target for the true branch (output 0).
	 * Can be called in any order with onFalse().
	 *
	 * @param target - The node, chain, or array (fan-out) to execute when condition is true
	 */
	onTrue(target: IfElseTarget): IfElseBuilder<TOutput>;

	/**
	 * Set the target for the false branch (output 1).
	 * Can be called in any order with onTrue().
	 *
	 * @param target - The node, chain, or array (fan-out) to execute when condition is false
	 */
	onFalse(target: IfElseTarget): IfElseBuilder<TOutput>;

	/**
	 * Set the target for the IF node's own error output (output 2).
	 *
	 * This wires the IF node's error branch — it is NOT a generic per-node
	 * "on-error" output. Only applicable when the IF node's config sets
	 * `onError: 'continueErrorOutput'`. For wiring a regular node's error
	 * output, use `node.onError(handler)` on the source node instead.
	 *
	 * @param target - The node or chain to execute when the IF condition errors
	 */
	onError(target: IfElseTarget): IfElseBuilder<TOutput>;

	/**
	 * Chain a target node after the IF branches.
	 */
	to<T extends NodeInstance<string, string, unknown>>(
		target: T | T[],
		outputIndex?: number,
	): NodeChain<NodeInstance<'n8n-nodes-base.if', string, TOutput>, T>;
}

/**
 * Fluent builder for Switch nodes with onCase method.
 * Created by calling .onCase() on a Switch node instance.
 *
 * @example
 * ```typescript
 * const switchNode = node({ type: 'n8n-nodes-base.switch', version: 3.4, config: {...} });
 * workflow('id', 'Test')
 *   .add(trigger)
 *   .to(switchNode.onCase(0, caseA).onCase(1, caseB).onCase(2, caseC))
 * ```
 */
export interface SwitchCaseBuilder<TOutput = unknown> {
	/** Marker for workflow-builder detection */
	readonly _isSwitchCaseBuilder: true;
	/** The Switch node this builder wraps */
	readonly switchNode: NodeInstance<'n8n-nodes-base.switch', string, TOutput>;
	/** Map from output index to case target */
	readonly caseMapping: Map<number, SwitchCaseTarget>;

	/**
	 * Set the target for a specific case (output index).
	 * Can be called multiple times for different cases.
	 *
	 * @param index - The output index (0-based)
	 * @param target - The node, chain, or array (fan-out) to execute for this case
	 */
	onCase(index: number, target: SwitchCaseTarget): SwitchCaseBuilder<TOutput>;

	/**
	 * Chain a target node after the Switch branches.
	 */
	to<T extends NodeInstance<string, string, unknown>>(
		target: T | T[],
		outputIndex?: number,
	): NodeChain<NodeInstance<'n8n-nodes-base.switch', string, TOutput>, T>;
}

// =============================================================================
// Split in batches
// =============================================================================

/**
 * Configuration for splitInBatches() factory function.
 * Uses { version, config } pattern matching ifElse/merge/switchCase.
 */
export interface SplitInBatchesFactoryConfig {
	/** Node version (required) */
	version: number | string;
	/** Node configuration (name, parameters, etc.) */
	config?: NodeConfig;
}

/**
 * @deprecated Use SplitInBatchesFactoryConfig instead (the { version, config } pattern)
 */
export interface SplitInBatchesConfig extends NodeConfig {
	version?: number | string;
	id?: string;
}

export interface SplitInBatchesBuilder<TOutput = unknown> {
	readonly sibNode: NodeInstance<'n8n-nodes-base.splitInBatches', string, unknown>;

	/**
	 * Fluent API: Set the "each batch" branch target (output 1).
	 * This executes for each batch and can loop back to the SIB node.
	 * Methods can be called in any order.
	 *
	 * @example
	 * splitInBatches(sibNode)
	 *   .onEachBatch(processNode.to(sibNode))
	 *   .onDone(finalizeNode)
	 */
	onEachBatch(target: SplitInBatchesTarget): SplitInBatchesBuilder<TOutput>;

	/**
	 * Fluent API: Set the "done" branch target (output 0).
	 * This executes when all batches are processed.
	 * Methods can be called in any order.
	 *
	 * @example
	 * splitInBatches(sibNode)
	 *   .onDone(finalizeNode)
	 *   .onEachBatch(processNode.to(sibNode))
	 */
	onDone(target: SplitInBatchesTarget): SplitInBatchesBuilder<TOutput>;
}

// =============================================================================
// Workflow builder
// =============================================================================

/**
 * Options for generating pin data from node output declarations
 */
export interface GeneratePinDataOptions {
	/** Only generate for nodes not in this workflow (new nodes) */
	beforeWorkflow?: WorkflowJSON;
}

/** The ports that set a node's size on the canvas. */
export interface NodePorts {
	mainInputs: number;
	mainOutputs: number;
	nonMainInputs: number;
	/** Has a non-main output, as a chat model or a tool does. */
	configuration: boolean;
	/** Has a non-main input, as an AI agent does. */
	configurable: boolean;
}

export interface ToJSONOptions {
	/** Use Dagre-based layout matching the FE's tidy-up algorithm. Defaults to false (BFS layout). */
	tidyUp?: boolean;
	/**
	 * Node ports for the tidy-up layout, from `resolveNodePorts`. With them, each node gets
	 * the size the canvas draws for it. Without them, the size comes from the wired ports only.
	 */
	nodePorts?: ReadonlyMap<string, NodePorts>;
	/**
	 * Reuse existing group IDs (keyed by group name) instead of deriving deterministic ones.
	 * Lets an edit of an existing workflow keep its (UI-assigned, random) group IDs so the diff
	 * isn't skewed; groups without a match fall back to a deterministic ID.
	 */
	existingGroupIdsByName?: Map<string, string>;
}

/**
 * Workflow builder for constructing workflows with a fluent API
 */
/**
 * A reference to a node when defining a group: a node handle — the value
 * returned by `node(...)`. Trigger nodes cannot be grouped.
 */
export type GroupMember = NodeInstance<string, string, unknown>;

/** Accepted member argument in `.group(name, members, ...)`: either a node handle or a node name string. */
export type GroupMemberInput = GroupMember | string;

/** Optional group settings passed as `.group()`'s third argument. */
export type GroupOptions = {
	/**
	 * Description shown when the group is collapsed on the canvas. Capped to
	 * `GROUP_DESCRIPTION_MAX_LENGTH` characters on serialization; blank is
	 * treated as no description.
	 */
	description?: string;
};

/**
 * A node group as authored: members are node handles, resolved to the emitted node
 * IDs only at serialization. `id` is present for a group carried in from JSON.
 */
export type AuthoredNodeGroup<TMember = GroupMemberInput> = GroupOptions & {
	id?: string;
	name: string;
	members: TMember[];
};

export interface WorkflowBuilder {
	readonly id: string;
	readonly name: string;

	add<
		N extends
			| NodeInstance<string, string, unknown>
			| TriggerInstance<string, string, unknown>
			| NodeChain
			| IfElseBuilder<unknown>
			| SwitchCaseBuilder<unknown>,
	>(node: N): WorkflowBuilder;

	to<N extends NodeInstance<string, string, unknown>>(node: N): WorkflowBuilder;
	to(inputTarget: InputTarget): WorkflowBuilder;
	to(ifElse: IfElseComposite): WorkflowBuilder;
	to(switchCase: SwitchCaseComposite): WorkflowBuilder;
	to<T>(splitInBatches: SplitInBatchesBuilder<T>): WorkflowBuilder;
	to<T>(ifElseBuilder: IfElseBuilder<T>): WorkflowBuilder;
	to<T>(switchCaseBuilder: SwitchCaseBuilder<T>): WorkflowBuilder;
	/** Connect to multiple outputs (branching). Each array element connects to incrementing output index. Use null to skip an output. */
	to(nodes: Array<NodeInstance<string, string, unknown> | NodeChain | null>): WorkflowBuilder;

	/**
	 * Wire the true output of the IF node the cursor is on (the node just added
	 * via `.to()`/`.add()`). Chains with `.onFalse()`, e.g.
	 * `.to(ifNode).onTrue(yes).onFalse(no)`. Throws if the current node is not an IF.
	 */
	onTrue(target: IfElseTarget): WorkflowBuilder;
	/** Wire the false output of the IF node the cursor is on. See {@link onTrue}. */
	onFalse(target: IfElseTarget): WorkflowBuilder;
	/**
	 * Wire a case output of the Switch node the cursor is on, e.g.
	 * `.to(switchNode).onCase(0, a).onCase(1, b)`. Throws if the current node is not a Switch.
	 */
	onCase(index: number, target: SwitchCaseTarget): WorkflowBuilder;
	/**
	 * Wire the done output (output 0) of the SplitInBatches node the cursor is on.
	 */
	onDone(target: SplitInBatchesTarget): WorkflowBuilder;
	/**
	 * Wire the loop body (output 1) of the SplitInBatches node the cursor is on.
	 * Automatically loops the tail of a linear node/chain back to the SplitInBatches
	 * node when no explicit `nextBatch()` connection is present.
	 */
	onEachBatch(target: SplitInBatchesTarget): WorkflowBuilder;
	/**
	 * Route the error output of the node the cursor is on to `handler`, e.g.
	 * `.to(httpNode).onError(notifyFailure).to(next)`. The cursor stays on that node,
	 * so a following `.to()` continues the main branch. Equivalent to
	 * `.to(httpNode.onError(notifyFailure))`.
	 */
	onError(handler: NodeInstance<string, string, unknown> | InputTarget): WorkflowBuilder;

	settings(settings: WorkflowSettings): WorkflowBuilder;

	/**
	 * Create an explicit connection between two nodes with specific output and input indices.
	 * This is useful for patterns where the same source node needs to connect to different
	 * inputs of the same target node (e.g., SplitInBatches outputs to Merge inputs).
	 *
	 * @param source - The source node
	 * @param sourceOutput - The output index of the source node (0-based)
	 * @param target - The target node
	 * @param targetInput - The input index of the target node (0-based)
	 * @returns The workflow builder for chaining
	 *
	 * @example
	 * ```typescript
	 * const sib = node({ type: 'n8n-nodes-base.splitInBatches', ... });
	 * const mergeNode = node({ type: 'n8n-nodes-base.merge', ... });
	 *
	 * workflow('id', 'Test')
	 *   .add(sib)
	 *   .add(mergeNode)
	 *   .connect(sib, 0, mergeNode, 0)  // done → merge input 0
	 *   .connect(sib, 1, mergeNode, 1)  // each → merge input 1
	 *   .connect(mergeNode, 0, sib, 0); // merge → sib
	 * ```
	 */
	connect(
		source: NodeInstance<string, string, unknown>,
		sourceOutput: number,
		target: NodeInstance<string, string, unknown>,
		targetInput: number,
	): WorkflowBuilder;

	getNode(name: string): NodeInstance<string, string, unknown> | undefined;

	/**
	 * Define a node group — a named, semantic grouping of nodes shown as a frame on
	 * the canvas. Members are referenced the same way connections reference nodes: by
	 * node handle (the `const` from `node(...)`). Trigger nodes cannot be grouped.
	 * Members resolve to the emitted node IDs in `toJSON()`, so groups survive
	 * `regenerateNodeIds()` like connections do. Chainable.
	 *
	 * Pass `{ description }` to add the text shown when the group is collapsed.
	 *
	 * @example
	 * ```typescript
	 * const fetch = node({ ... });
	 * const transform = node({ ... });
	 * workflow('id', 'Name')
	 *   .add(fetch)
	 *   .to(transform)
	 *   .group('Data ingestion', [fetch, transform], {
	 *     description: 'Pulls the CRM contacts and normalizes them',
	 *   });
	 * ```
	 */
	group(
		name: string,
		members: GroupMemberInput[],
		options?: GroupOptions | string,
	): WorkflowBuilder;

	/**
	 * Validate the workflow graph structure.
	 * Returns errors and warnings without converting to JSON.
	 */
	validate(options?: ValidationOptions): ValidationResult;

	toJSON(options?: ToJSONOptions): WorkflowJSON;

	/**
	 * Serialize the workflow to a specific format using registered serializers.
	 * @param format - The format identifier (e.g., 'json')
	 * @returns The serialized workflow in the requested format
	 * @throws Error if no serializer is registered for the format
	 */
	toFormat<T>(format: string): T;

	toString(): string;

	/**
	 * Generate pin data from node output declarations.
	 * Uses the `output` property from each node's config directly as pinData.
	 * Pin data allows running workflows without credentials by providing mock data.
	 *
	 * @param options - Options for filtering which nodes to generate pin data for
	 * @returns The workflow builder for chaining
	 */
	generatePinData(options?: GeneratePinDataOptions): WorkflowBuilder;

	/**
	 * Regenerate all node IDs using deterministic hashing based on workflow ID, node type, and node name.
	 * This ensures that the same workflow structure always produces the same node IDs,
	 * which is critical for the AI workflow builder where code may be re-parsed multiple times.
	 *
	 * Node IDs are generated using SHA-256 hash of `${workflowId}:${nodeType}:${nodeName}`,
	 * formatted as a valid UUID v4 structure.
	 *
	 * @param existingIdsByName - reuse these IDs (keyed by node name) instead of regenerating.
	 */
	regenerateNodeIds(existingIdsByName?: Map<string, string>): void;
}

/**
 * Options for creating a workflow builder
 */
export interface WorkflowBuilderOptions {
	/** Workflow settings */
	settings?: WorkflowSettings;
	/** Plugin registry to use (optional, defaults to global registry) */
	registry?: PluginRegistry;
}

/**
 * Options for `workflow.fromJSON()`
 */
export interface FromJSONOptions {
	/**
	 * Mock `output` items by node name, as `generatePinData()` returns them.
	 * WorkflowJSON does not carry `output`, so pass them to give validators the
	 * authored mocks back.
	 */
	declaredOutputs?: Record<string, IDataObject[]>;
}

/**
 * Static workflow builder methods
 */
export interface WorkflowBuilderStatic {
	(name: string, options?: WorkflowBuilderOptions): WorkflowBuilder;
	(id: string, name: string, options?: WorkflowSettings | WorkflowBuilderOptions): WorkflowBuilder;
	fromJSON(json: WorkflowJSON, options?: FromJSONOptions): WorkflowBuilder;
}

// =============================================================================
// Factory function types
// =============================================================================

/**
 * Input shape for node factory function
 */
export interface NodeInput<
	TType extends string = string,
	TVersion extends number = number,
	TParams = unknown,
> {
	type: TType;
	version: TVersion;
	config: NodeConfig<TParams>;
	/** Declared output data for data flow validation and pinData generation */
	output?: IDataObject[];
}

/**
 * Input shape for trigger factory function
 */
export interface TriggerInput<
	TType extends string = string,
	TVersion extends number = number,
	TParams = unknown,
> {
	type: TType;
	version: TVersion;
	config: NodeConfig<TParams>;
	/** Declared output data for data flow validation and pinData generation */
	output?: IDataObject[];
}

export type WorkflowFn = WorkflowBuilderStatic;

export type NodeFn = <TNode extends NodeInput>(
	input: TNode,
) => NodeInstance<TNode['type'], `${TNode['version']}`, unknown>;

export type TriggerFn = <TTrigger extends TriggerInput>(
	input: TTrigger,
) => TriggerInstance<TTrigger['type'], `${TTrigger['version']}`, unknown>;

export type StickyFn = (
	content: string,
	nodes?: Array<NodeInstance<string, string, unknown>>,
	config?: StickyNoteConfig,
) => NodeInstance<'n8n-nodes-base.stickyNote', 'v1', void>;

export type PlaceholderFn = (hint: string) => string;

export type NewCredentialFn = (name: string, id?: string) => NewCredentialValue;

export type IfElseFn = (
	branches: [
		NodeInstance<string, string, unknown> | null,
		NodeInstance<string, string, unknown> | null,
	],
	config?: IfElseConfig,
) => IfElseComposite;

export type SwitchCaseFn = (
	config?: SwitchCaseConfig,
) => NodeInstance<'n8n-nodes-base.switch', string, unknown>;

export type SplitInBatchesFn = (
	configOrNode:
		| SplitInBatchesFactoryConfig
		| NodeInstance<'n8n-nodes-base.splitInBatches', string, unknown>,
) => SplitInBatchesBuilder<unknown>;

// =============================================================================
// Code helper types
// =============================================================================

/**
 * Code node execution context for runOnceForAllItems
 */
export interface AllItemsContext {
	$input: {
		all(): IDataObject[];
		first(): IDataObject;
		last(): IDataObject;
		itemMatching(index: number): IDataObject;
	};
	$env: IDataObject;
	$vars: IDataObject;
	$secrets: IDataObject;
	$now: Date;
	$today: Date;
	$runIndex: number;
	$execution: ExecutionContext;
	$workflow: WorkflowContext;
	(nodeName: string): { json: IDataObject };
	$jmespath: (data: unknown, expr: string) => unknown;
}

/**
 * Code node execution context for runOnceForEachItem
 */
export interface EachItemContext {
	$input: {
		item: IDataObject;
	};
	$itemIndex: number;
	$env: IDataObject;
	$vars: IDataObject;
	$secrets: IDataObject;
	$now: Date;
	$today: Date;
	$runIndex: number;
	$execution: ExecutionContext;
	$workflow: WorkflowContext;
	(nodeName: string): { json: IDataObject };
	$jmespath: (data: unknown, expr: string) => unknown;
}

/**
 * Code helper result type
 */
export interface CodeResult<T> {
	mode: 'runOnceForAllItems' | 'runOnceForEachItem';
	jsCode: string;
	_outputType?: T;
}

export type RunOnceForAllItemsFn = <T = unknown>(
	fn: (ctx: AllItemsContext) => Array<{ json: T }>,
) => CodeResult<T>;

export type RunOnceForEachItemFn = <T = unknown>(
	fn: (ctx: EachItemContext) => { json: T } | null,
) => CodeResult<T>;

// =============================================================================
// $fromAI types for Tool Nodes
// =============================================================================

/**
 * Valid types for $fromAI parameter values
 */
export type FromAIArgumentType = 'string' | 'number' | 'boolean' | 'json';
