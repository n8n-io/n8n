import { isRecord } from '@n8n/utils/is-record';
import get from 'lodash/get';
import type { INodeType, INodeTypes, IDisplayOptions, WorkflowEngineType } from 'n8n-workflow';
import { mapConnectionsByDestination, NodeVersionNotFoundError } from 'n8n-workflow';

import { matchesDisplayOptions } from './display-options';
import type { DisplayOptions, DisplayOptionsContext } from './display-options';
import {
	findEngineV2SupportIssues,
	resolveValidationEngine,
	type EngineV2ValidationCode,
} from './engine-v2-support';
import { validateNodeConfig } from './node-parameter-schema/schema-validator';
import { resolveMainInputCount } from './node-port-resolvers/resolve-main-input-count';
import { resolveMainOutputCount } from './node-port-resolvers/resolve-main-output-count';
import { isStickyNoteType, isHttpRequestType } from '../constants/node-types';
import { nodeDeprecationMessage } from '../node-deprecation';
import type { WorkflowBuilder, WorkflowJSON } from '../types/base';
import { isTriggerNodeType } from '../utils/trigger-detection';
import { toEngineConnections } from '../utils/workflow-json-engine-helpers';
import { containsPlaceholderMarker } from '../workflow-builder/string-utils';

/**
 * Validation error codes
 */
export type ValidationErrorCode =
	| 'NO_NODES'
	| 'DUPLICATE_NODE_ID'
	| 'MISSING_TRIGGER'
	| 'DISCONNECTED_NODE'
	| 'MISSING_PARAMETER'
	| 'INVALID_CONNECTION'
	| 'CIRCULAR_REFERENCE'
	| 'INVALID_EXPRESSION'
	| 'AGENT_STATIC_PROMPT'
	| 'AGENT_NO_SYSTEM_MESSAGE'
	| 'HARDCODED_CREDENTIALS'
	| 'SET_CREDENTIAL_FIELD'
	| 'MERGE_SINGLE_INPUT'
	| 'TOOL_NO_PARAMETERS'
	| 'FROM_AI_IN_NON_TOOL'
	| 'MISSING_EXPRESSION_PREFIX'
	| 'UNSUPPORTED_EXPRESSION'
	| 'INVALID_PARAMETER'
	| 'INVALID_INPUT_INDEX'
	| 'INVALID_OUTPUT_INDEX'
	| 'SUBNODE_NOT_CONNECTED'
	| 'DUPLICATE_SUBNODE_CONNECTION'
	| 'MISSING_FALLBACK_MODEL_FLAG'
	| 'SUBNODE_PARAMETER_MISMATCH'
	| 'UNSUPPORTED_SUBNODE_INPUT'
	| 'MISSING_REQUIRED_INPUT'
	| 'INVALID_OUTPUT_FOR_MODE'
	| 'SWITCH_NO_OUTPUT_CONNECTIONS'
	| 'SWITCH_FALLBACK_OUTPUT_DISABLED'
	| 'MAX_NODES_EXCEEDED'
	| 'INVALID_EXPRESSION_PATH'
	| 'PARTIAL_EXPRESSION_PATH'
	| 'INVALID_DATE_METHOD'
	| 'UNKNOWN_CONFIG_KEY'
	| 'UNKNOWN_NODE_VERSION'
	| 'DEPRECATED_NODE_TYPE'
	| 'MOCK_OUTPUT_JSON_ENVELOPE'
	| EngineV2ValidationCode;

/**
 * Validation error class
 */
export class ValidationError {
	readonly code: ValidationErrorCode;
	readonly message: string;
	readonly nodeName?: string;
	readonly parameterName?: string;
	/** Violation level for evaluation scoring (defaults to 'minor' if not set) */
	readonly violationLevel?: 'critical' | 'major' | 'minor';
	readonly severity = 'error' as const;

	constructor(
		code: ValidationErrorCode,
		message: string,
		nodeName?: string,
		parameterName?: string,
		violationLevel?: 'critical' | 'major' | 'minor',
	) {
		this.code = code;
		this.message = message;
		this.nodeName = nodeName;
		this.parameterName = parameterName;
		this.violationLevel = violationLevel;
	}
}

/**
 * Validation warning class (non-fatal for `ValidationResult.valid`).
 *
 * Save/CLI gating uses {@link severity}: `informational` never blocks;
 * `warning` blocks unless the caller chooses otherwise.
 */
export class ValidationWarning {
	readonly code: ValidationErrorCode;
	readonly message: string;
	readonly nodeName?: string;
	readonly parameterPath?: string;
	readonly originalName?: string;
	/** Violation level for evaluation scoring (defaults to 'minor' if not set) */
	readonly violationLevel?: 'critical' | 'major' | 'minor';
	readonly severity: 'warning' | 'informational';

	constructor(
		code: ValidationErrorCode,
		message: string,
		nodeName?: string,
		parameterPath?: string,
		originalName?: string,
		violationLevel?: 'critical' | 'major' | 'minor',
		severity: 'warning' | 'informational' = 'warning',
	) {
		this.code = code;
		this.message = message;
		this.nodeName = nodeName;
		this.parameterPath = parameterPath;
		this.originalName = originalName;
		this.violationLevel = violationLevel;
		this.severity = severity;
	}

	/** Soft graph findings that must not block save / CLI exit. */
	static informational(
		code: ValidationErrorCode,
		message: string,
		nodeName?: string,
		parameterPath?: string,
		originalName?: string,
		violationLevel?: 'critical' | 'major' | 'minor',
	): ValidationWarning {
		return new ValidationWarning(
			code,
			message,
			nodeName,
			parameterPath,
			originalName,
			violationLevel,
			'informational',
		);
	}
}

/**
 * Validation result
 */
export interface ValidationResult {
	/** Whether the workflow is valid */
	valid: boolean;
	/** Fatal errors that prevent the workflow from running */
	errors: ValidationError[];
	/** Warnings about potential issues */
	warnings: ValidationWarning[];
}

/**
 * Validation options
 */
export interface ValidationOptions {
	/** Enable strict mode with more warnings */
	strictMode?: boolean;
	/** Skip disconnected node warnings */
	allowDisconnectedNodes?: boolean;
	/** Skip trigger requirement */
	allowNoTrigger?: boolean;
	/** Enable/disable Zod schema validation (default: true) */
	validateSchema?: boolean;
	/** Optional node types provider for dynamic input index validation */
	nodeTypesProvider?: INodeTypes;
	/**
	 * The engine that runs a workflow without `settings.engineType`. The workflow's own
	 * `engineType` always wins. On `v2`, each node or setting that engine v2 cannot run
	 * is an error. Default: `v1`.
	 */
	engine?: WorkflowEngineType;
}

/**
 * AI connection types used by subnodes to connect to their parent nodes
 */
const AI_CONNECTION_TYPES = [
	'ai_languageModel',
	'ai_memory',
	'ai_tool',
	'ai_outputParser',
	'ai_embedding',
	'ai_vectorStore',
	'ai_retriever',
	'ai_document',
	'ai_textSplitter',
	'ai_reranker',
];

/**
 * Mapping from AI connection type to subnodes field name
 */
const AI_CONNECTION_TO_SUBNODE_FIELD: Record<string, string> = {
	ai_languageModel: 'model',
	ai_memory: 'memory',
	ai_tool: 'tools',
	ai_outputParser: 'outputParser',
	ai_embedding: 'embedding',
	ai_vectorStore: 'vectorStore',
	ai_retriever: 'retriever',
	ai_document: 'documentLoader',
	ai_textSplitter: 'textSplitter',
	ai_reranker: 'reranker',
};

/**
 * AI connection types that should always be arrays in subnodes
 */
const AI_ARRAY_TYPES = new Set(['ai_tool']);

interface NodeJSON {
	id?: string;
	name?: string;
	type: string;
	typeVersion?: number | string;
	position?: [number, number];
	parameters?: Record<string, unknown>;
	onError?: string;
}

/**
 * Reconstruct subnodes object from AI connections in the workflow.
 * When SDK code defines subnodes, they get serialized as separate nodes with AI connections.
 * This function reverses that transformation for validation purposes.
 */
function reconstructSubnodesFromConnections(
	targetNodeName: string,
	json: WorkflowJSON,
): Record<string, unknown> | undefined {
	const subnodes: Record<string, unknown> = {};
	const nodesByName = new Map<string, NodeJSON>();

	// Build a map of node name -> node for quick lookup
	for (const node of json.nodes) {
		if (node.name) {
			nodesByName.set(node.name, node);
		}
	}

	// Scan all nodes' connections to find AI connections TO this target node
	for (const [sourceNodeName, nodeConnections] of Object.entries(json.connections)) {
		for (const connType of AI_CONNECTION_TYPES) {
			const aiConns = nodeConnections[connType as keyof typeof nodeConnections];
			if (!aiConns || !Array.isArray(aiConns)) continue;

			for (const outputs of aiConns) {
				if (!outputs) continue;
				for (const conn of outputs) {
					if (conn.node === targetNodeName) {
						// Found an AI connection to our target node
						const subnodeField = AI_CONNECTION_TO_SUBNODE_FIELD[connType];
						if (!subnodeField) continue;

						const sourceNode = nodesByName.get(sourceNodeName);
						if (!sourceNode) continue;

						// Build a minimal subnode config for validation
						const subnodeConfig = {
							type: sourceNode.type,
							version: sourceNode.typeVersion,
							parameters: sourceNode.parameters ?? {},
						};

						// For array types (like tools), collect into array
						if (AI_ARRAY_TYPES.has(connType)) {
							const existing = subnodes[subnodeField];
							if (Array.isArray(existing)) {
								existing.push(subnodeConfig);
							} else {
								subnodes[subnodeField] = [subnodeConfig];
							}
						} else {
							// Single-value types keep the last connection; duplicates are
							// surfaced by checkDuplicateSingleValueAiConnections instead of
							// being silently dropped here.
							subnodes[subnodeField] = subnodeConfig;
						}
					}
				}
			}
		}
	}

	// Return undefined if no subnodes were found
	return Object.keys(subnodes).length > 0 ? subnodes : undefined;
}

/**
 * Single-value AI inputs (model, memory, embedding, …) accept exactly one connection
 * at runtime. Subnode reconstruction keeps only the last source, so surface duplicates
 * here instead of letting an earlier malformed subnode escape validation.
 *
 * Scoped per input INDEX, not per connection type: a node can declare several slots
 * of one type that each take a single connection. An Agent with `needsFallback` on
 * has two `ai_languageModel` slots — primary at 0, fallback at 1 — and keying only
 * on the type rejected that legitimate pair, which blocked the save outright.
 */
function checkDuplicateSingleValueAiConnections(
	json: WorkflowJSON,
	warnings: ValidationWarning[],
): void {
	const firstSourceByInput = new Map<string, string>();
	const warnedInputs = new Set<string>();

	for (const [sourceNodeName, nodeConnections] of Object.entries(json.connections)) {
		for (const connType of AI_CONNECTION_TYPES) {
			if (AI_ARRAY_TYPES.has(connType)) continue;
			const aiConns = nodeConnections[connType as keyof typeof nodeConnections];
			if (!aiConns || !Array.isArray(aiConns)) continue;

			for (const outputs of aiConns) {
				if (!outputs) continue;
				for (const conn of outputs) {
					const key = `${conn.node}:${connType}:${conn.index ?? 0}`;
					const firstSource = firstSourceByInput.get(key);
					if (firstSource === undefined) {
						firstSourceByInput.set(key, sourceNodeName);
						continue;
					}
					if (firstSource === sourceNodeName || warnedInputs.has(key)) continue;
					warnedInputs.add(key);
					warnings.push(
						new ValidationWarning(
							'DUPLICATE_SUBNODE_CONNECTION',
							`'${conn.node}' has multiple '${connType}' connections ('${firstSource}' and '${sourceNodeName}'), but this input accepts only one. Remove the extra connection.`,
							conn.node,
						),
					);
				}
			}
		}
	}
}

/**
 * Node types whose description declares a `needsFallback` toggle gating a second
 * `ai_languageModel` input (the "Fallback Model" slot). Other multi-model nodes —
 * Model Selector, for one — take many models with no such toggle.
 */
const FALLBACK_MODEL_NODE_TYPES = new Set([
	'@n8n/n8n-nodes-langchain.agent',
	'@n8n/n8n-nodes-langchain.agentTool',
	'@n8n/n8n-nodes-langchain.chainLlm',
	'@n8n/n8n-nodes-langchain.microsoftAgent365Trigger',
]);

/**
 * A model wired to the second `ai_languageModel` slot only takes effect when
 * `needsFallback` is on — the node hides that input otherwise (see `getInputs` in
 * the Agent node), leaving the connection pointing at an input the node does not
 * declare. The workflow then advertises a backup model and has none.
 *
 * Reported rather than silently corrected: flipping the flag would start issuing
 * real (billable) calls to a model the workflow never used.
 *
 * Informational, so it never blocks a save. Real workflows already carry this
 * shape — a user can wire a fallback and switch the toggle back off, and n8n keeps
 * the orphaned connection — and those users must still be able to save unrelated
 * edits. It guides the author; it does not gate them.
 */
function checkFallbackModelFlag(json: WorkflowJSON, warnings: ValidationWarning[]): void {
	const nodesWithFallbackModel = new Set<string>();

	for (const nodeConnections of Object.values(json.connections)) {
		for (const outputs of nodeConnections.ai_languageModel ?? []) {
			for (const conn of outputs ?? []) {
				if ((conn.index ?? 0) >= 1) nodesWithFallbackModel.add(conn.node);
			}
		}
	}

	if (nodesWithFallbackModel.size === 0) return;

	for (const node of json.nodes) {
		if (!node.name || !nodesWithFallbackModel.has(node.name)) continue;
		if (!FALLBACK_MODEL_NODE_TYPES.has(node.type)) continue;
		if (node.parameters?.needsFallback === true) continue;

		warnings.push(
			new ValidationWarning(
				'MISSING_FALLBACK_MODEL_FLAG',
				`'${node.name}' has a model wired to its Fallback Model input, but 'needsFallback' is not enabled, so the node does not declare that input and the fallback never runs. Set parameters.needsFallback: true, or remove the second model.`,
				node.name,
				undefined,
				undefined,
				'major',
				'informational',
			),
		);
	}
}

/**
 * Check if a node has AI connections to a parent node (making it a connected subnode)
 */
function hasAiConnectionToParent(nodeName: string, json: WorkflowJSON): boolean {
	const nodeConnections = json.connections[nodeName];
	if (!nodeConnections) return false;

	for (const connType of AI_CONNECTION_TYPES) {
		const aiConns = nodeConnections[connType as keyof typeof nodeConnections];
		if (aiConns && Array.isArray(aiConns)) {
			for (const outputs of aiConns) {
				if (outputs && outputs.length > 0) {
					return true; // Has AI connection to parent
				}
			}
		}
	}
	return false;
}

/**
 * Check if a node is used as a tool (connected via ai_tool connection type)
 */
function isToolSubnode(nodeName: string, json: WorkflowJSON): boolean {
	const nodeConnections = json.connections[nodeName];
	if (!nodeConnections) return false;

	const toolConns = nodeConnections.ai_tool as unknown as Array<Array<{ node: string }>>;
	if (toolConns && Array.isArray(toolConns)) {
		for (const outputs of toolConns) {
			if (outputs && outputs.length > 0) {
				return true; // Connected as a tool
			}
		}
	}
	return false;
}

/**
 * Find disconnected nodes (nodes that don't receive input from any other node)
 */
function findDisconnectedNodes(json: WorkflowJSON): string[] {
	const hasIncoming = new Set<string>();

	// Find all nodes that have incoming connections
	for (const [_sourceName, nodeConnections] of Object.entries(json.connections)) {
		if (nodeConnections.main) {
			for (const outputs of nodeConnections.main) {
				if (outputs) {
					for (const connection of outputs) {
						hasIncoming.add(connection.node);
					}
				}
			}
		}
	}

	// Find nodes without incoming connections (excluding triggers, sticky notes, and connected subnodes)
	const disconnected: string[] = [];
	for (const node of json.nodes) {
		// Skip nodes without names (e.g., some sticky notes)
		if (!node.name) continue;

		// Skip if node has incoming connection
		if (hasIncoming.has(node.name)) continue;

		// Skip trigger nodes - they don't need incoming connections
		if (isTriggerNodeType(node.type)) continue;

		// Skip sticky notes - they don't participate in data flow
		if (isStickyNoteType(node.type)) continue;

		// Skip subnodes - they connect TO their parent via AI connections
		if (hasAiConnectionToParent(node.name, json)) continue;

		disconnected.push(node.name);
	}

	return disconnected;
}

/** Normalize a node's `typeVersion` (string or number) to a lookup number. */
function resolveTypeVersion(typeVersion: string | number | undefined): number {
	return typeof typeVersion === 'string' ? parseFloat(typeVersion) : (typeVersion ?? 1);
}

/**
 * Wraps a provider so resolving a node at a `typeVersion` its installed node
 * doesn't have returns `undefined` instead of throwing. Every provider-backed
 * check below already null-checks the result; without this guard the
 * `NodeVersionNotFoundError` would escape validation and surface as an opaque
 * crash. The bad version is reported separately as an `UNKNOWN_NODE_VERSION`
 * warning. Other resolution errors (e.g. unknown node type) are left to
 * propagate as before.
 */
function guardNodeTypesProvider(provider: INodeTypes): INodeTypes {
	return {
		getByName: (nodeType) => provider.getByName(nodeType),
		getKnownTypes: () => provider.getKnownTypes(),
		getByNameAndVersion: (nodeType, version) => {
			try {
				return provider.getByNameAndVersion(nodeType, version);
			} catch (error) {
				if (error instanceof NodeVersionNotFoundError) {
					return undefined as unknown as INodeType;
				}
				throw error;
			}
		},
	};
}

/**
 * Emits an `UNKNOWN_NODE_VERSION` warning for each node whose `typeVersion` is
 * absent from its node's version map. Only acts on `NodeVersionNotFoundError`;
 * any other resolution failure is ignored here and left to the checks that
 * already handle it.
 */
function collectUnknownVersionWarnings(
	json: WorkflowJSON,
	provider: INodeTypes,
	warnings: ValidationWarning[],
): void {
	for (const node of json.nodes) {
		try {
			provider.getByNameAndVersion(node.type, resolveTypeVersion(node.typeVersion));
		} catch (error) {
			if (error instanceof NodeVersionNotFoundError) {
				warnings.push(
					new ValidationWarning(
						'UNKNOWN_NODE_VERSION',
						error.message,
						node.name,
						undefined,
						undefined,
						'major',
					),
				);
			}
		}
	}
}

/**
 * Emits a `DEPRECATED_NODE_TYPE` warning for each node whose type is hidden in
 * the node panel. A retired node still builds and still runs, so this stays
 * informational: it never blocks a save or the CLI exit code. It only makes the
 * retirement visible, because a synthesized type definition reads like any
 * other one.
 *
 * The warning stands alone, so it carries the node's own `searchHint` when the
 * node names a replacement. Most retired nodes name none, and those fall back
 * to generic advice.
 */
function collectDeprecatedNodeWarnings(
	json: WorkflowJSON,
	provider: INodeTypes,
	warnings: ValidationWarning[],
): void {
	for (const node of json.nodes) {
		let description: INodeType['description'] | undefined;
		try {
			description = provider.getByNameAndVersion(
				node.type,
				resolveTypeVersion(node.typeVersion),
			)?.description;
		} catch {
			// An unresolvable node type is reported by the checks that own it.
			continue;
		}
		if (description?.hidden !== true) continue;

		const advice = nodeDeprecationMessage(description.builderHint?.searchHint);

		warnings.push(
			ValidationWarning.informational(
				'DEPRECATED_NODE_TYPE',
				`Node '${node.name}' uses the retired node type '${node.type}'. ${advice}`,
				node.name,
				undefined,
				undefined,
				'major',
			),
		);
	}
}

/**
 * Validate a workflow
 *
 * Checks for:
 * - Presence of trigger node (warning if missing)
 * - Disconnected nodes (warning)
 * - Required parameters (in strict mode)
 *
 * @param workflow - The workflow to validate (WorkflowBuilder or WorkflowJSON)
 * @param options - Validation options
 * @returns Validation result with errors and warnings
 *
 * @example
 * ```typescript
 * const wf = workflow('id', 'Test').add(trigger(...)).to(node(...));
 * const result = validateWorkflow(wf);
 *
 * if (!result.valid) {
 *   console.error('Errors:', result.errors);
 * }
 * if (result.warnings.length > 0) {
 *   console.warn('Warnings:', result.warnings);
 * }
 * ```
 */
export function validateWorkflow(
	workflowOrJson: WorkflowBuilder | WorkflowJSON,
	options: ValidationOptions = {},
): ValidationResult {
	// Get JSON representation
	const json: WorkflowJSON = 'toJSON' in workflowOrJson ? workflowOrJson.toJSON() : workflowOrJson;

	const errors: ValidationError[] = [];
	const warnings: ValidationWarning[] = [];

	// Resolving a node at a version its installed node lacks throws; guard the
	// provider so that never crashes validation, and report each such node once.
	const nodeTypesProvider = options.nodeTypesProvider
		? guardNodeTypesProvider(options.nodeTypesProvider)
		: undefined;
	if (options.nodeTypesProvider) {
		collectUnknownVersionWarnings(json, options.nodeTypesProvider, warnings);
	}
	if (nodeTypesProvider) {
		collectDeprecatedNodeWarnings(json, nodeTypesProvider, warnings);
	}

	// Check for trigger node
	if (!options.allowNoTrigger) {
		const hasTrigger = json.nodes.some((node) => isTriggerNodeType(node.type));
		if (!hasTrigger) {
			warnings.push(
				ValidationWarning.informational(
					'MISSING_TRIGGER',
					'Workflow has no trigger node. It will need to be started manually.',
				),
			);
		}
	}

	// Check for disconnected nodes
	if (!options.allowDisconnectedNodes) {
		const disconnected = findDisconnectedNodes(json);
		for (const nodeName of disconnected) {
			warnings.push(
				ValidationWarning.informational(
					'DISCONNECTED_NODE',
					`Node '${nodeName}' is not connected to any input. It will not receive data.`,
					nodeName,
				),
			);
		}
	}

	// Strict mode validations
	if (options.strictMode) {
		// Check for potentially missing required parameters
		for (const node of json.nodes) {
			// HTTP Request should have a URL
			const isHttpRequestTool = node.type === 'n8n-nodes-base.httpRequestTool';
			if (isHttpRequestType(node.type) || isHttpRequestTool) {
				const version =
					typeof node.typeVersion === 'string'
						? parseFloat(node.typeVersion)
						: (node.typeVersion ?? 1);
				const usesSplitUrl = isHttpRequestTool && version >= 4.6;
				const hasRequiredUrl = usesSplitUrl
					? Boolean(node.parameters?.baseUrl)
					: Boolean(node.parameters?.url || node.parameters?.requestUrl);

				if (!hasRequiredUrl) {
					warnings.push(
						new ValidationWarning(
							'MISSING_PARAMETER',
							`HTTP Request node '${node.name}' may be missing ${usesSplitUrl ? 'Base URL' : 'URL'} parameter`,
							node.name,
						),
					);
				}
			}
		}
	}

	// Schema validation (enabled by default)
	if (options.validateSchema !== false) {
		for (const node of json.nodes) {
			// Get version number (handle both number and string versions)
			const version =
				typeof node.typeVersion === 'string'
					? parseFloat(node.typeVersion)
					: (node.typeVersion ?? 1);

			// Build config object for validation
			const config: { parameters?: unknown; subnodes?: unknown } = {};
			if (node.parameters !== undefined) {
				config.parameters = node.parameters;
			}
			// Include subnodes if present (for AI nodes)
			const nodeWithSubnodes = node as typeof node & { subnodes?: unknown };
			if (nodeWithSubnodes.subnodes !== undefined) {
				config.subnodes = nodeWithSubnodes.subnodes;
			} else if (node.name) {
				// Try to reconstruct subnodes from AI connections in the workflow
				// This handles the case where subnodes were serialized as separate nodes
				const reconstructed = reconstructSubnodesFromConnections(node.name, json);
				if (reconstructed) {
					config.subnodes = reconstructed;
				}
			}

			// Determine if this node is being used as a tool (for @tool displayOptions)
			// A node is a tool if it's connected via ai_tool connection type
			const isToolNode = node.name ? isToolSubnode(node.name, json) : false;

			const schemaResult = validateNodeConfig(node.type, version, config, { isToolNode });

			if (!schemaResult.valid) {
				for (const error of schemaResult.errors) {
					let message = error.message;

					// Enhance subnode errors with valid options when nodeTypesProvider is available
					if (error.path === 'subnodes' && message.includes('Unknown field') && nodeTypesProvider) {
						const nodeType = nodeTypesProvider.getByNameAndVersion(node.type, version);
						const validInputs = nodeType?.description?.builderHint?.inputs;
						if (validInputs) {
							const validSubnodes = Object.keys(validInputs)
								.map((k) => AI_CONNECTION_TO_SUBNODE_FIELD[k])
								.filter(Boolean);
							if (validSubnodes.length > 0) {
								// Transform message from "Unknown field(s) at "subnodes": "x", "y"."
								// to "Invalid subnode(s) "x", "y". This node only accepts: a, b."
								message = message.replace(
									/Unknown field\(s\) at "subnodes": (.+)\./,
									`Invalid subnode(s) $1. This node only accepts: ${validSubnodes.join(', ')}.`,
								);
							}
						}
					}

					// An omitted discriminator falls back to the node default at runtime
					// (the editor strips defaults on save), so a round-tripped workflow
					// must not fail the build on it — surface it as informational.
					if (error.missingDiscriminator) {
						warnings.push(
							ValidationWarning.informational(
								'INVALID_PARAMETER',
								`Node "${node.name}": ${message}`,
								node.name,
							),
						);
						continue;
					}

					// Report as WARNING (non-blocking) to maintain backwards compatibility
					warnings.push(
						new ValidationWarning(
							'INVALID_PARAMETER',
							`Node "${node.name}": ${message}`,
							node.name,
						),
					);
				}
			}
		}
	}

	// Input index validation (only if provider is given)
	if (nodeTypesProvider) {
		checkNodeInputIndices(json, nodeTypesProvider, warnings);
		// Validate that connections originate from output ports that actually exist
		checkNodeOutputIndices(json, nodeTypesProvider, warnings);
		// Validate subnode parameters match parent's displayOptions requirements
		validateSubnodeParameters(json, nodeTypesProvider, warnings);
		// Validate parent nodes actually support their connected AI input types
		validateParentSupportsInputs(json, nodeTypesProvider, warnings);
		// Validate required AI inputs on parent nodes are actually connected
		validateRequiredInputsConnected(json, nodeTypesProvider, errors);
		// Validate that emitted connection types are actually exposed by the source node's mode
		validateOutputUsage(json, nodeTypesProvider, warnings);
		// Reject placeholder() in slots that opt out via builderHint.placeholderSupported === false
		validatePlaceholderSlots(json, nodeTypesProvider, errors);
	}

	// Switch fallback output validation does not need node metadata. It is derived from
	// the Switch node's dynamic output contract in rules mode.
	validateSwitchHasOutgoingConnections(json, warnings);
	validateSwitchFallbackOutputConnections(json, warnings);

	// Merge node input-count consistency
	checkMergeNodeInputCount(json, warnings);

	// Duplicate connections to single-value AI inputs
	checkDuplicateSingleValueAiConnections(json, warnings);
	checkFallbackModelFlag(json, warnings);

	// A passing test run does not prove that engine v2 can run the workflow, so check it here.
	if (resolveValidationEngine(json, options.engine) === 'v2') {
		for (const issue of findEngineV2SupportIssues(json)) {
			errors.push(new ValidationError(issue.code, issue.message, issue.nodeName));
		}
	}

	return {
		valid: errors.length === 0,
		errors,
		warnings,
	};
}

/**
 * Validate that the Merge node's `numberInputs` parameter is consistent with
 * the input indices actually used by incoming connections.
 *
 * The Merge node has expression-based inputs (count derived from
 * `numberInputs`, default 2), so checkNodeInputIndices can't resolve the count
 * statically. Without this check, a workflow with three branches wired into a
 * Merge node that still has `numberInputs=2` passes validation and silently
 * drops the third branch at runtime.
 */
function checkMergeNodeInputCount(json: WorkflowJSON, warnings: ValidationWarning[]): void {
	const connectionsByDest = mapConnectionsByDestination(toEngineConnections(json.connections));

	for (const node of json.nodes) {
		if (!node.name) continue;
		if (node.type !== 'n8n-nodes-base.merge') continue;

		const numberInputsParam = node.parameters?.numberInputs;
		const declaredInputs = typeof numberInputsParam === 'number' ? numberInputsParam : 2;

		const incomingMain = connectionsByDest[node.name]?.main;
		if (!incomingMain) continue;

		let maxConnectedIndex = -1;
		for (let i = 0; i < incomingMain.length; i++) {
			const slot = incomingMain[i];
			if (Array.isArray(slot) && slot.length > 0) {
				maxConnectedIndex = i;
			}
		}

		if (maxConnectedIndex >= declaredInputs) {
			warnings.push(
				new ValidationWarning(
					'INVALID_INPUT_INDEX',
					`Merge node '${node.name}' has a connection to input index ${maxConnectedIndex} but 'numberInputs' is ${declaredInputs}. Set 'numberInputs' to ${maxConnectedIndex + 1} so every branch is accepted.`,
					node.name,
					'numberInputs',
					undefined,
					'major',
				),
			);
		}
	}
}

/**
 * Mapping from AI connection type to SDK function name (for error messages)
 */
const AI_CONNECTION_TO_SDK_FUNCTION: Record<string, string> = {
	ai_languageModel: 'languageModel()',
	ai_memory: 'memory()',
	ai_tool: 'tool()',
	ai_outputParser: 'outputParser()',
	ai_embedding: 'embeddings()',
	ai_vectorStore: 'vectorStore()',
	ai_retriever: 'retriever()',
	ai_document: 'documentLoader()',
	ai_textSplitter: 'textSplitter()',
	ai_reranker: 'reranker()',
};

/**
 * Check if a subnode's parameters satisfy displayOptions conditions
 */
function checkDisplayOptionsMatch(
	subnodeParams: Record<string, unknown>,
	displayOptions: IDisplayOptions,
): {
	matches: boolean;
	mismatches: Array<{ param: string; expected: unknown[]; actual: unknown }>;
} {
	const mismatches: Array<{ param: string; expected: unknown[]; actual: unknown }> = [];

	if (!displayOptions.show) return { matches: true, mismatches };

	for (const [paramName, expectedValues] of Object.entries(displayOptions.show)) {
		if (!expectedValues) continue; // Skip undefined values
		const actualValue = subnodeParams[paramName];
		if (!expectedValues.includes(actualValue as never)) {
			mismatches.push({
				param: paramName,
				expected: expectedValues,
				actual: actualValue,
			});
		}
	}

	return { matches: mismatches.length === 0, mismatches };
}

/**
 * Validate that subnodes connected to parent nodes have parameters
 * matching the displayOptions conditions in builderHint.inputs.
 *
 * For example, if an Agent's ai_tool input has displayOptions.show = { mode: ['retrieve-as-tool'] },
 * then any node connected via ai_tool must have mode='retrieve-as-tool'.
 */
function validateSubnodeParameters(
	json: WorkflowJSON,
	nodeTypesProvider: INodeTypes,
	warnings: ValidationWarning[],
): void {
	// Build a map of node name -> node for quick lookup
	const nodesByName = new Map<string, NodeJSON>();
	for (const node of json.nodes) {
		if (node.name) {
			nodesByName.set(node.name, node);
		}
	}

	// Invert connections to find incoming connections by destination
	// Convert to n8n-workflow IConnections since our local type has string for connection type
	const connectionsByDest = mapConnectionsByDestination(toEngineConnections(json.connections));

	// Check each node that might be a parent with AI inputs
	for (const parentNode of json.nodes) {
		if (!parentNode.name) continue;

		// Try to get the node type to check for builderHint.inputs
		const parentNodeType = nodeTypesProvider.getByNameAndVersion(
			parentNode.type,
			typeof parentNode.typeVersion === 'string'
				? parseFloat(parentNode.typeVersion)
				: (parentNode.typeVersion ?? 1),
		);
		const builderHintInputs = parentNodeType?.description?.builderHint?.inputs;
		if (!builderHintInputs) continue;

		// For each AI input type the parent accepts
		for (const [connectionType, inputConfig] of Object.entries(builderHintInputs)) {
			if (!connectionType.startsWith('ai_')) continue;
			if (!inputConfig?.displayOptions?.show) continue;

			// Find subnodes connected via this type
			const incomingConnections = connectionsByDest[parentNode.name]?.[connectionType];
			if (!incomingConnections) continue;

			for (const connList of incomingConnections) {
				if (!connList) continue;
				for (const conn of connList) {
					const subnodeName = conn.node;
					const subnode = nodesByName.get(subnodeName);
					if (!subnode?.parameters) continue;

					// Check if subnode params match displayOptions conditions
					const { matches, mismatches } = checkDisplayOptionsMatch(
						subnode.parameters,
						inputConfig.displayOptions,
					);

					if (!matches) {
						// `displayOptions` on `builderHint.inputs[type]` can describe
						// either subnode-relative params (e.g. ai_vectorStore wants
						// vector-store mode='retrieve-as-tool') or parent-relative
						// params (e.g. ai_memory wants chatTrigger mode='hostedChat').
						// If every mismatched param is absent from the subnode, those
						// params don't belong to the subnode at all — blaming it is a
						// false-positive misdirect. Defer to validateParentSupportsInputs.
						const subnodeOwnsAnyParam = mismatches.some((m) => m.actual !== undefined);
						if (!subnodeOwnsAnyParam) continue;

						const sdkFn = AI_CONNECTION_TO_SDK_FUNCTION[connectionType] || connectionType;

						// Build error message with actual parameter names from displayOptions
						const mismatchDetails = mismatches
							.map(
								(m) =>
									`${m.param}='${String(m.actual)}' (expected: ${m.expected.map((v) => `'${String(v)}'`).join(' or ')})`,
							)
							.join(', ');

						warnings.push(
							new ValidationWarning(
								'SUBNODE_PARAMETER_MISMATCH',
								`'${subnodeName}' is connected to '${parentNode.name}' using ${sdkFn} but has ${mismatchDetails}. Update parameters to match the SDK function used.`,
								subnodeName,
								mismatches[0]?.param,
							),
						);
					}
				}
			}
		}
	}
}

/**
 * Build a human-readable summary of which displayOptions conditions are not met.
 */
function buildConditionSummary(
	displayOptions: IDisplayOptions,
	parentParams: Record<string, unknown>,
): string {
	if (!displayOptions.show) return '';

	const parts: string[] = [];
	for (const [paramName, expectedValues] of Object.entries(displayOptions.show)) {
		if (!expectedValues) continue;
		// Use lodash get so nested paths (e.g. 'options.loadPreviousSession')
		// resolve correctly — direct property access would read the literal
		// dotted key and report 'undefined' even when the nested value is set.
		const actual = get(parentParams, paramName);
		const expectedStr = (expectedValues as unknown[]).map((v) => `'${String(v)}'`).join(' or ');
		parts.push(`${paramName} should be ${expectedStr} (currently '${String(actual)}')`);
	}

	return parts.length > 0 ? `Required: ${parts.join(', ')}.` : '';
}

/**
 * Build a description of which parameters TRIGGERED a requirement.
 * Used by `MISSING_REQUIRED_INPUT` where the displayOptions conditions are
 * already satisfied (that's why the requirement applies) — the agent needs
 * to know which params caused it so it can choose between satisfying the
 * requirement or backing out by changing those params.
 */
function buildTriggeringConditionSummary(
	displayOptions: IDisplayOptions,
	parentParams: Record<string, unknown>,
): string {
	if (!displayOptions.show) return '';

	const parts: string[] = [];
	for (const [paramName, _expectedValues] of Object.entries(displayOptions.show)) {
		const actual = get(parentParams, paramName);
		parts.push(`${paramName}='${String(actual)}'`);
	}

	return parts.join(', ');
}

/**
 * Validate that parent nodes actually support their connected AI input types
 * based on the parent's own parameters and builderHint.inputs displayOptions.
 *
 * For example, if a vector store has mode='retrieve' but a documentLoader is connected,
 * this produces a warning because ai_document requires mode='insert'.
 */
function validateParentSupportsInputs(
	json: WorkflowJSON,
	nodeTypesProvider: INodeTypes,
	warnings: ValidationWarning[],
): void {
	const nodesByName = new Map<string, NodeJSON>();
	for (const node of json.nodes) {
		if (node.name) {
			nodesByName.set(node.name, node);
		}
	}

	const connectionsByDest = mapConnectionsByDestination(toEngineConnections(json.connections));

	for (const parentNode of json.nodes) {
		if (!parentNode.name) continue;

		const version =
			typeof parentNode.typeVersion === 'string'
				? parseFloat(parentNode.typeVersion)
				: (parentNode.typeVersion ?? 1);

		const parentNodeType = nodeTypesProvider.getByNameAndVersion(parentNode.type, version);
		const builderHintInputs = parentNodeType?.description?.builderHint?.inputs;
		if (!builderHintInputs) continue;

		const parentContext: DisplayOptionsContext = {
			parameters: parentNode.parameters ?? {},
			nodeVersion: version,
			rootParameters: parentNode.parameters ?? {},
		};

		for (const [connectionType, inputConfig] of Object.entries(builderHintInputs)) {
			if (!connectionType.startsWith('ai_')) continue;
			if (!inputConfig?.displayOptions) continue;

			const parentSupportsInput = matchesDisplayOptions(
				parentContext,
				inputConfig.displayOptions as DisplayOptions,
			);

			if (parentSupportsInput) continue;

			const incomingConnections = connectionsByDest[parentNode.name]?.[connectionType];
			if (!incomingConnections) continue;

			for (const connList of incomingConnections) {
				if (!connList) continue;
				for (const conn of connList) {
					const subnodeName = conn.node;
					const subnodeField = AI_CONNECTION_TO_SUBNODE_FIELD[connectionType] || connectionType;
					const conditionDetails = buildConditionSummary(
						inputConfig.displayOptions,
						parentNode.parameters ?? {},
					);

					warnings.push(
						new ValidationWarning(
							'UNSUPPORTED_SUBNODE_INPUT',
							`'${parentNode.name}' has a ${subnodeField} subnode ('${subnodeName}') connected, but its current configuration does not accept one. ${conditionDetails} These parameters must be set on '${parentNode.name}' itself, NOT on the ${subnodeField} subnode. Alternatively, remove the ${subnodeField} connection if this capability isn't needed.`,
							parentNode.name,
							undefined,
							undefined,
							'major',
						),
					);
				}
			}
		}
	}
}

/**
 * Validate that required AI inputs declared in a parent node's builderHint.inputs
 * are actually connected.
 *
 * For each parent node with a builderHint.inputs entry that has `required: true`,
 * check whether its displayOptions (if any) match the parent's current parameters;
 * if so, require that a connection of that AI type terminates at the parent.
 * Emits a fatal error when the connection is missing — without it, the workflow
 * silently passes validation but breaks at runtime (see INS-136: chat trigger
 * with `loadPreviousSession: 'memory'` but no memory subnode connected).
 */
function validateRequiredInputsConnected(
	json: WorkflowJSON,
	nodeTypesProvider: INodeTypes,
	errors: ValidationError[],
): void {
	const connectionsByDest = mapConnectionsByDestination(toEngineConnections(json.connections));

	for (const parentNode of json.nodes) {
		if (!parentNode.name) continue;

		const version =
			typeof parentNode.typeVersion === 'string'
				? parseFloat(parentNode.typeVersion)
				: (parentNode.typeVersion ?? 1);

		const parentNodeType = nodeTypesProvider.getByNameAndVersion(parentNode.type, version);
		const builderHintInputs = parentNodeType?.description?.builderHint?.inputs;
		if (!builderHintInputs) continue;

		const parentContext: DisplayOptionsContext = {
			parameters: parentNode.parameters ?? {},
			nodeVersion: version,
			rootParameters: parentNode.parameters ?? {},
		};

		for (const [connectionType, inputConfig] of Object.entries(builderHintInputs)) {
			if (!connectionType.startsWith('ai_')) continue;
			if (!inputConfig?.required) continue;

			if (inputConfig.displayOptions) {
				const conditionsMet = matchesDisplayOptions(
					parentContext,
					inputConfig.displayOptions as DisplayOptions,
				);
				if (!conditionsMet) continue;
			}

			const incoming = connectionsByDest[parentNode.name]?.[connectionType];
			const hasConnection =
				Array.isArray(incoming) && incoming.some((slot) => Array.isArray(slot) && slot.length > 0);
			if (hasConnection) continue;

			const subnodeField = AI_CONNECTION_TO_SUBNODE_FIELD[connectionType] || connectionType;
			const triggerDetails = inputConfig.displayOptions
				? ` (triggered by ${buildTriggeringConditionSummary(
						inputConfig.displayOptions,
						parentNode.parameters ?? {},
					)})`
				: '';
			const alternative = inputConfig.displayOptions
				? ` Either connect a ${subnodeField} subnode, or change those parameters to remove the requirement.`
				: '';

			errors.push(
				new ValidationError(
					'MISSING_REQUIRED_INPUT',
					`'${parentNode.name}' requires a ${subnodeField} subnode connected to its ${connectionType} input${triggerDetails}, but none is connected.${alternative}`,
					parentNode.name,
					undefined,
					'major',
				),
			);
		}
	}
}

/**
 * Render an outgoing connection type as the SDK syntax that produces it, so warning
 * messages speak the LLM agent's vocabulary instead of raw `main` / `ai_*` types.
 *
 * `target` flips the phrasing between describing the wiring already used by the source
 * (e.g. `wired with .to()`) and describing where the source SHOULD attach instead
 * (e.g. `subnodes.tools`).
 */
function describeOutputWiring(connectionType: string, target = false): string {
	if (connectionType === 'main') return target ? '.to(...)' : 'wired with .to()';
	const field = AI_CONNECTION_TO_SUBNODE_FIELD[connectionType];
	if (field) return target ? `subnodes.${field}` : `attached as subnodes.${field}`;
	return target ? connectionType : `connected via ${connectionType}`;
}

/**
 * Return the connection type from `outputsHint` whose displayOptions match the source
 * node's current parameters — i.e. the output the node actually exposes given how it's
 * configured. Used to suggest the correct wiring fix in `INVALID_OUTPUT_FOR_MODE`.
 */
function findEnabledAlternativeOutput(
	outputsHint: Record<string, { displayOptions?: IDisplayOptions } | undefined>,
	ctx: DisplayOptionsContext,
	excludeType: string,
): string | undefined {
	for (const [type, cfg] of Object.entries(outputsHint)) {
		if (type === excludeType) continue;
		if (!cfg) continue;
		if (cfg.displayOptions && !matchesDisplayOptions(ctx, cfg.displayOptions as DisplayOptions)) {
			continue;
		}
		return type;
	}
	return undefined;
}

/**
 * Validate that connections leaving a node use connection types the node's current
 * parameters actually expose. Driven by `builderHint.outputs` declared on the source node.
 *
 * Example: a vector store in `mode: 'retrieve'` exposes only `ai_vectorStore`. If the workflow
 * has a `main` connection out of that node, this emits `INVALID_OUTPUT_FOR_MODE` because
 * `builderHint.outputs.main.displayOptions` requires `mode` ∈ ['insert', 'load', 'update'].
 */
function validateOutputUsage(
	json: WorkflowJSON,
	nodeTypesProvider: INodeTypes,
	warnings: ValidationWarning[],
): void {
	for (const sourceNode of json.nodes) {
		if (!sourceNode.name) continue;

		const outgoing = json.connections[sourceNode.name];
		if (!outgoing) continue;

		const version =
			typeof sourceNode.typeVersion === 'string'
				? parseFloat(sourceNode.typeVersion)
				: (sourceNode.typeVersion ?? 1);

		const nodeType = nodeTypesProvider.getByNameAndVersion(sourceNode.type, version);
		const outputsHint = nodeType?.description?.builderHint?.outputs;
		if (!outputsHint) continue;

		const ctx: DisplayOptionsContext = {
			parameters: sourceNode.parameters ?? {},
			nodeVersion: version,
			rootParameters: sourceNode.parameters ?? {},
		};

		for (const [connectionType, cfg] of Object.entries(outputsHint)) {
			// No displayOptions => assume the node always emits this connection type.
			if (!cfg?.displayOptions) continue;

			const edges = outgoing[connectionType];
			if (!edges) continue;
			const hasEdges = edges.some((slot) => Array.isArray(slot) && slot.length > 0);
			if (!hasEdges) continue;

			const enabled = matchesDisplayOptions(ctx, cfg.displayOptions as DisplayOptions);
			if (enabled) continue;

			const conditionDetails = buildConditionSummary(
				cfg.displayOptions,
				sourceNode.parameters ?? {},
			);
			const usedWiring = describeOutputWiring(connectionType);
			const enabledAlt = findEnabledAlternativeOutput(outputsHint, ctx, connectionType);
			const altSuggestion = enabledAlt
				? ` To use this node as-is, attach it as ${describeOutputWiring(enabledAlt, true)} of a parent (it exposes ${enabledAlt} in this configuration).`
				: '';

			warnings.push(
				new ValidationWarning(
					'INVALID_OUTPUT_FOR_MODE',
					`'${sourceNode.name}' is ${usedWiring} but its current parameters disable that output. ${conditionDetails}${altSuggestion}`,
					sourceNode.name,
					undefined,
					undefined,
					'major',
				),
			);
		}
	}
}

function getSwitchRulesCount(parameters: Record<string, unknown> | undefined): number {
	const rules = parameters?.rules;
	if (!isRecord(rules)) return 0;

	const values = rules.values;
	if (Array.isArray(values)) return values.length;

	const legacyRules = rules.rules;
	if (Array.isArray(legacyRules)) return legacyRules.length;

	return 0;
}

function getSwitchFallbackOutput(parameters: Record<string, unknown> | undefined): unknown {
	const options = parameters?.options;
	if (!isRecord(options)) return undefined;

	return options.fallbackOutput;
}

function hasOutputConnections(
	outputs: Array<Array<{ node: string; type: string; index: number }> | null>,
	outputIndex: number,
): boolean {
	const output = outputs[outputIndex];
	return Array.isArray(output) && output.length > 0;
}

function hasAnyMainOutputConnection(nodeConnections: unknown): boolean {
	if (!isRecord(nodeConnections)) return false;
	const main = nodeConnections.main;
	if (!Array.isArray(main)) return false;

	return main.some((slot) => Array.isArray(slot) && slot.length > 0);
}

/**
 * A Switch with no outgoing branches is almost always an incomplete router:
 * every matched item is dropped and downstream side effects never run.
 */
function validateSwitchHasOutgoingConnections(
	json: WorkflowJSON,
	warnings: ValidationWarning[],
): void {
	for (const sourceNode of json.nodes) {
		if (!sourceNode.name || sourceNode.type !== 'n8n-nodes-base.switch') continue;
		// Disabled nodes pass data through without evaluating Switch routing rules.
		if (sourceNode.disabled === true) continue;
		if (hasAnyMainOutputConnection(json.connections[sourceNode.name])) continue;

		warnings.push(
			new ValidationWarning(
				'SWITCH_NO_OUTPUT_CONNECTIONS',
				`Switch node '${sourceNode.name}' has no outgoing connections. Connect at least one output branch to downstream action nodes, or remove the Switch node.`,
				sourceNode.name,
				'connections',
				undefined,
				'major',
			),
		);
	}
}

/**
 * Validate that Switch fallback branches are only connected when the node
 * actually exposes an extra fallback output.
 */
function validateSwitchFallbackOutputConnections(
	json: WorkflowJSON,
	warnings: ValidationWarning[],
): void {
	for (const sourceNode of json.nodes) {
		if (!sourceNode.name || sourceNode.type !== 'n8n-nodes-base.switch') continue;

		const mode = sourceNode.parameters?.mode;
		if (mode !== undefined && mode !== 'rules') continue;

		const outgoing = json.connections[sourceNode.name];
		const mainOutputs = outgoing?.main;
		if (!Array.isArray(mainOutputs)) continue;

		const rulesCount = getSwitchRulesCount(sourceNode.parameters);
		const fallbackOutput = getSwitchFallbackOutput(sourceNode.parameters);
		if (fallbackOutput === 'extra') continue;

		for (let outputIndex = rulesCount; outputIndex < mainOutputs.length; outputIndex++) {
			if (!hasOutputConnections(mainOutputs, outputIndex)) continue;

			const isErrorOutput =
				sourceNode.onError === 'continueErrorOutput' && outputIndex === rulesCount;
			if (isErrorOutput) continue;

			warnings.push(
				new ValidationWarning(
					'SWITCH_FALLBACK_OUTPUT_DISABLED',
					`Switch node '${sourceNode.name}' has a connection from output ${outputIndex}, but rules mode only creates fallback output ${rulesCount} when options.fallbackOutput is set to 'extra'. Set options.fallbackOutput to 'extra' before wiring a catch-all branch, or route unmatched items to an existing rule output with a numeric fallbackOutput value.`,
					sourceNode.name,
					'options.fallbackOutput',
					undefined,
					'major',
				),
			);
		}
	}
}

/**
 * Reject `placeholder()` markers found in parameter slots whose property
 * description carries `builderHint.placeholderSupported === false`.
 *
 * This is the runtime side of the type-level signal that used to live in the
 * generated `string | Expression<string>` union (which previously omitted
 * `PlaceholderValue`). Now that `placeholder()` returns a plain `string`, the
 * type system can no longer block placement; this validator does at runtime.
 *
 * Uses `containsPlaceholderMarker` (not `isPlaceholderValue`) so that the
 * marker is rejected anywhere in the value — including `expr(placeholder())`,
 * which produces `=<__PLACEHOLDER_VALUE__…__>`, and placeholders embedded
 * inside `={{ … }}` expressions.
 *
 * Walks top-level properties only — the known declarations
 * (webhook `path`, langchain agent `text`) are top-level fields. Nested
 * collection / fixedCollection support can be added later if a node opts out
 * of placeholders for a nested field.
 */
function validatePlaceholderSlots(
	json: WorkflowJSON,
	nodeTypesProvider: INodeTypes,
	errors: ValidationError[],
): void {
	for (const node of json.nodes) {
		if (!node.name || !node.parameters) continue;

		const version =
			typeof node.typeVersion === 'string' ? parseFloat(node.typeVersion) : (node.typeVersion ?? 1);

		const nodeType = nodeTypesProvider.getByNameAndVersion(node.type, version);
		const properties = nodeType?.description?.properties;
		if (!properties) continue;

		const params = node.parameters as Record<string, unknown>;
		for (const prop of properties) {
			if (prop.builderHint?.placeholderSupported !== false) continue;
			const value = params[prop.name];
			if (!containsPlaceholderMarker(value)) continue;

			errors.push(
				new ValidationError(
					'INVALID_PARAMETER',
					`Node "${node.name}": placeholder() is not supported for parameter '${prop.name}'. Use a literal value or expr() instead.`,
					node.name,
					prop.name,
				),
			);
		}
	}
}

/**
 * Check if connections use valid input indices for their target nodes.
 * Reports warnings for connections to input indices that don't exist.
 */
/**
 * Validate that every main connection originates from an output port the
 * source node actually has. The legal slots are the node type's natural main
 * outputs, plus one trailing error pin when the node sets
 * `onError: 'continueErrorOutput'`. Connections from any higher index render
 * as impossible edges on the canvas (INS-425).
 */
function checkNodeOutputIndices(
	json: WorkflowJSON,
	nodeTypesProvider: INodeTypes,
	warnings: ValidationWarning[],
): void {
	const nodesByName = new Map<string, NodeJSON>();
	for (const node of json.nodes) {
		if (node.name) {
			nodesByName.set(node.name, node);
		}
	}

	for (const [sourceName, nodeConnections] of Object.entries(json.connections)) {
		const mainConnections = nodeConnections.main;
		if (!mainConnections || !Array.isArray(mainConnections)) continue;

		const sourceNode = nodesByName.get(sourceName);
		if (!sourceNode) continue;

		const version =
			typeof sourceNode.typeVersion === 'string'
				? parseFloat(sourceNode.typeVersion)
				: (sourceNode.typeVersion ?? 1);

		const mainOutputCount = resolveMainOutputCount(nodeTypesProvider, sourceNode.type, version);

		// If we couldn't resolve (dynamic outputs or unknown node), skip validation
		if (mainOutputCount === undefined) continue;

		const errorPinCount = sourceNode.onError === 'continueErrorOutput' ? 1 : 0;
		const allowedOutputCount = mainOutputCount + errorPinCount;

		for (let outputIndex = 0; outputIndex < mainConnections.length; outputIndex++) {
			const outputs = mainConnections[outputIndex];
			if (!outputs || outputs.length === 0) continue;

			if (outputIndex >= allowedOutputCount) {
				warnings.push(
					new ValidationWarning(
						'INVALID_OUTPUT_INDEX',
						`Connection from '${sourceName}' uses output index ${outputIndex}, but node only has ${allowedOutputCount} output(s) (indices 0-${allowedOutputCount - 1}). To route the error output, set onError: 'continueErrorOutput' on the node and use .onError(target).`,
						sourceName,
					),
				);
			}
		}
	}
}

function checkNodeInputIndices(
	json: WorkflowJSON,
	nodeTypesProvider: INodeTypes,
	warnings: ValidationWarning[],
): void {
	// Build a map of node name -> node for quick lookup
	const nodesByName = new Map<string, NodeJSON>();
	for (const node of json.nodes) {
		if (node.name) {
			nodesByName.set(node.name, node);
		}
	}

	// Track which (nodeName, inputIndex) pairs we've already warned about
	// to avoid duplicate warnings when multiple sources connect to the same invalid input
	const warnedInputs = new Set<string>();

	// Scan all connections to check input indices
	for (const [_sourceName, nodeConnections] of Object.entries(json.connections)) {
		// Only check main connections (not AI connections)
		const mainConnections = nodeConnections.main;
		if (!mainConnections || !Array.isArray(mainConnections)) continue;

		for (const outputs of mainConnections) {
			if (!outputs) continue;
			for (const conn of outputs) {
				const targetNodeName = conn.node;
				const targetInputIndex = conn.index;

				const targetNode = nodesByName.get(targetNodeName);
				if (!targetNode) continue;

				// Get version number
				const version =
					typeof targetNode.typeVersion === 'string'
						? parseFloat(targetNode.typeVersion)
						: (targetNode.typeVersion ?? 1);

				// Resolve the number of main inputs for this node type
				const mainInputCount = resolveMainInputCount(nodeTypesProvider, targetNode.type, version);

				// If we couldn't resolve (dynamic inputs or unknown node), skip validation
				if (mainInputCount === undefined) continue;

				// Check if the input index is valid
				if (targetInputIndex < 0 || targetInputIndex >= mainInputCount) {
					const warnKey = `${targetNodeName}:${targetInputIndex}`;
					if (!warnedInputs.has(warnKey)) {
						warnedInputs.add(warnKey);
						warnings.push(
							new ValidationWarning(
								'INVALID_INPUT_INDEX',
								`Connection to '${targetNodeName}' uses input index ${targetInputIndex}, but node only has ${mainInputCount} input(s) (indices 0-${mainInputCount - 1})`,
								targetNodeName,
							),
						);
					}
				}
			}
		}
	}
}
