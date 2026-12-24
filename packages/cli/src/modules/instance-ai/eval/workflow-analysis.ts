import { extractJsonCandidate } from '@n8n/ai-utilities/llm-output';
import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { createEvalAgent, extractText } from '@n8n/instance-ai';
import { isRecord } from '@n8n/utils/is-record';
// AI root node types (single source in @n8n/workflow-sdk mock-data) — lets
// the typo guard accept a no-sub-node Agent.
import { isAiRootNodeType } from '@n8n/workflow-sdk';
import {
	findAiRootNodeNames,
	type INode,
	type IPinData,
	type IWorkflowBase,
	jsonParse,
	MANUAL_TRIGGER_NODE_TYPE,
	mapConnectionsByDestination,
} from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import { NON_HTTP_NODE_TYPES } from '@/modules/agents/simulation/non-http-node-types';

import { buildDateAnchors } from '@/llm-mock/date-anchors';
import { extractNodeConfig } from '@/llm-mock/node-config';

export { isAiRootNodeType };

/** Sources of `ai_*` connections — LLM/tool/memory sub-nodes. Handled via their root, never pinned individually. */
function findAiSubNodeNames(workflow: IWorkflowBase): Set<string> {
	const subNodes = new Set<string>();
	for (const [sourceName, nodeConns] of Object.entries(workflow.connections)) {
		for (const connType of Object.keys(nodeConns)) {
			if (connType.startsWith('ai_')) {
				subNodes.add(sourceName);
			}
		}
	}
	return subNodes;
}

/** LLM sub-node types whose vendor URL can be rewritten to the wire server (must match `EVAL_PROVIDER_URL_FIELD`). */
const SUPPORTED_VENDOR_LLM_SUB_NODE_TYPES = new Set(['@n8n/n8n-nodes-langchain.lmChatOpenAi']);

/** `lm*` nodes bake the vendor base URL into the SDK; only credential URL rewrite can intercept them. */
function isVendorLlmSubNode(nodeType: string): boolean {
	return nodeType.startsWith('@n8n/n8n-nodes-langchain.lm');
}

/** `embeddings*` nodes bake the vendor base URL into the SDK, exactly as `lm*` do. */
function isVendorEmbeddingsSubNode(nodeType: string): boolean {
	return nodeType.startsWith('@n8n/n8n-nodes-langchain.embeddings');
}

/** Sub-nodes the HTTP mock never sees: only a credential URL rewrite intercepts them. */
export function isVendorSdkSubNode(nodeType: string | undefined): boolean {
	if (!nodeType) return false;
	return isVendorLlmSubNode(nodeType) || isVendorEmbeddingsSubNode(nodeType);
}

/** MCP registry nodes talk via the MCP SDK's own transport, not n8n's HTTP helper — the mock can't reach them, so their root must stay pinned. */
function isMcpRegistryNode(nodeType: string): boolean {
	return nodeType.startsWith('@n8n/mcp-registry.');
}

/** Non-empty `options.baseURL` on the LangChain OpenAI node beats credentials.url — credential rewrite isn't enough. */
function hasUnsafeBaseUrlOverride(node: INode): boolean {
	if (node.type === '@n8n/n8n-nodes-langchain.lmChatOpenAi') {
		const options = (node.parameters?.options ?? {}) as Record<string, unknown>;
		const baseURL = options.baseURL;
		return typeof baseURL === 'string' && baseURL.trim().length > 0;
	}
	return false;
}

/** AI sub-nodes that speak non-HTTP protocols — can't be intercepted, so their root must stay pinned. */
const PROTOCOL_BINARY_SUB_NODE_TYPES = new Set([
	// Memory backends
	'@n8n/n8n-nodes-langchain.memoryPostgresChat',
	'@n8n/n8n-nodes-langchain.memoryRedisChat',
	'@n8n/n8n-nodes-langchain.memoryMongoDbChat',
	// Vector stores
	'@n8n/n8n-nodes-langchain.vectorStorePGVector',
	'@n8n/n8n-nodes-langchain.vectorStoreMongoDBAtlas',
	'@n8n/n8n-nodes-langchain.vectorStoreRedis',
	'@n8n/n8n-nodes-langchain.vectorStoreMilvus',
	'@n8n/n8n-nodes-langchain.chatHubVectorStorePGVector',
]);

/** Returns nodes that need pin data — AI roots (unless in `exclusionSet`). */
export function identifyNodesForPinData(
	workflow: IWorkflowBase,
	exclusionSet?: Set<string>,
): INode[] {
	const aiRootNodes = findAiRootNodeNames(workflow.connections);

	return workflow.nodes.filter((node) => {
		if (node.disabled) return false;
		return aiRootNodes.has(node.name) && !exclusionSet?.has(node.name);
	});
}

/** Returns the nodes the run-time node mock answers for: nodes the HTTP mock cannot reach, and
 *  send-and-wait nodes, which park the run until a person answers. */
export function identifyNodesForRunMock(workflow: IWorkflowBase): INode[] {
	return workflow.nodes.filter(
		(node) =>
			!node.disabled &&
			(NON_HTTP_NODE_TYPES.has(node.type) || node.parameters?.operation === 'sendAndWait'),
	);
}

// ---------------------------------------------------------------------------
// Binary dependency detection
// ---------------------------------------------------------------------------

/**
 * Trigger-side binary requirement: a downstream node consumes a binary
 * attachment from the trigger, either by expression (`$binary.data`) or
 * because its node type is known to read binary input.
 */
export interface TriggerBinaryRequirement {
	/** Binary map key on the pinned item (defaults to `data`). */
	propertyName: string;
	/** MIME type for the synthesized fixture. */
	contentType: string;
	/** Filename for the synthesized fixture. */
	filename: string;
}

/**
 * Node types that ALWAYS read a binary attachment from their upstream item,
 * regardless of resource/operation. Service-style nodes (Telegram, Slack, S3,
 * Drive, Dropbox) only consume binary on specific operations — those flows
 * always reference `$binary.<key>` in their parameters, so the expression
 * detector below handles them without needing entries here.
 */
const BINARY_CONSUMER_NODE_TYPES: Record<string, Omit<TriggerBinaryRequirement, 'propertyName'>> = {
	'n8n-nodes-base.extractFromFile': { contentType: 'application/pdf', filename: 'input.pdf' },
};

/**
 * Preferred content-type defaults when an upload-flavored node references
 * `$binary.<key>` but the expression alone doesn't say what MIME to use.
 * Looked up ONLY after a positive expression match — never on node type alone.
 */
const PREFERRED_BINARY_DEFAULTS: Record<string, Omit<TriggerBinaryRequirement, 'propertyName'>> = {
	'n8n-nodes-base.telegram': { contentType: 'audio/ogg', filename: 'voice.ogg' },
};

const BINARY_EXPRESSION_RE = /\$binary\.([A-Za-z_][\w-]*)/;

/**
 * Parameter names n8n uses on upload-flavored operations to declare which
 * binary key on the input item to read from. The literal value is the key
 * name — there's no `$binary.X` reference because the node looks it up via
 * `assertBinaryData(itemIndex, binaryPropertyName)` internally.
 */
const BINARY_PROPERTY_PARAM_NAMES = new Set([
	'binaryPropertyName',
	'binaryProperty',
	'dataPropertyName',
	'dataPropertyNameUpload',
	'binaryDataKey',
	'inputDataFieldName',
]);

/**
 * Try to pull a literal string from an n8n expression like `={{ "image" }}` or
 * `={{ 'image' }}`. Returns undefined when the expression has interpolations or
 * references — those can't be resolved without an execution context.
 */
function extractLiteralFromExpression(value: string): string | undefined {
	const trimmed = value.slice(1).trim();
	if (!trimmed.startsWith('{{') || !trimmed.endsWith('}}')) return undefined;
	const inner = trimmed.slice(2, -2).trim();
	const m = /^(["'])(.+)\1$/.exec(inner);
	return m ? m[2] : undefined;
}

function findBinaryPropertyNameParam(params: unknown): { propertyName: string } | undefined {
	if (!params || typeof params !== 'object') return undefined;
	for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
		if (BINARY_PROPERTY_PARAM_NAMES.has(key) && typeof value === 'string' && value.length > 0) {
			if (!value.startsWith('=')) return { propertyName: value };
			// `={{ "image" }}` style — extract the literal if we can; otherwise
			// fall back to `data` (the n8n default) so we still attach SOMETHING
			// for the upload node to read.
			const literal = extractLiteralFromExpression(value);
			return { propertyName: literal ?? 'data' };
		}
		if (typeof value === 'object' && value !== null) {
			const nested = findBinaryPropertyNameParam(value);
			if (nested) return nested;
		}
	}
	return undefined;
}

/**
 * Find the binary-attachment requirement for the workflow's trigger, if any
 * downstream node consumes a binary attachment from it. Walks every node
 * parameter looking for (a) `$binary.<key>` expressions, (b) literal
 * `binaryPropertyName: '<key>'` parameters used by upload-flavored operations,
 * or (c) a node type allowlist (Extract from File, Read Binary File, etc.).
 *
 * Returns `undefined` when no downstream consumer reads binary, in which case
 * the trigger emits only its `json` payload.
 */
export function detectBinaryDependencies(
	workflow: IWorkflowBase,
): TriggerBinaryRequirement | undefined {
	let match: { propertyName: string; nodeType: string } | undefined;

	for (const node of workflow.nodes) {
		if (node.disabled) continue;

		const serialized = JSON.stringify(node.parameters ?? {});
		const exprMatch = BINARY_EXPRESSION_RE.exec(serialized);
		if (exprMatch && !match) {
			match = { propertyName: exprMatch[1], nodeType: node.type };
			continue;
		}

		// Literal `binaryPropertyName: 'image'` style — common on upload operations
		// (Slack files.upload, S3 PutObject, Telegram sendVoice, etc.) where the
		// node reads `binary[<value>]` from the input item directly.
		const paramMatch = findBinaryPropertyNameParam(node.parameters);
		if (paramMatch && !match) {
			match = { propertyName: paramMatch.propertyName, nodeType: node.type };
		}
	}

	if (match) {
		const defaults = BINARY_CONSUMER_NODE_TYPES[match.nodeType] ??
			PREFERRED_BINARY_DEFAULTS[match.nodeType] ?? {
				contentType: 'application/octet-stream',
				filename: 'input.bin',
			};
		return { propertyName: match.propertyName, ...defaults };
	}

	for (const node of workflow.nodes) {
		if (node.disabled) continue;
		const defaults = BINARY_CONSUMER_NODE_TYPES[node.type];
		if (defaults) {
			return { propertyName: 'data', ...defaults };
		}
	}

	return undefined;
}

export type AutoPinReason =
	| 'protocol_binary'
	| 'unsupported_vendor_llm'
	| 'unsupported_vendor_embeddings'
	| 'unsafe_baseurl_override'
	| 'shared_vendor_llm_subnode';

export interface AutoPinEntry {
	root: string;
	subNode: string;
	subNodeType: string;
	reason: AutoPinReason;
}

// Routing maps for vendor SDK interception. `partitionAiRoots` auto-pins
// shared-sub-node topologies, so each remaining sub-node maps to one root.
export interface VendorLlmRouting {
	subNodeToRoot: Map<string, string>;
	rootToSubNode: Map<string, INode>;
}

/** Walk inbound `ai_languageModel` connections per unpinned root and build the routing maps. */
export function buildVendorLlmRouting(
	workflow: IWorkflowBase,
	unpinNodes: string[],
): VendorLlmRouting {
	const subNodeToRoot = new Map<string, string>();
	const rootToSubNode = new Map<string, INode>();

	if (unpinNodes.length === 0) return { subNodeToRoot, rootToSubNode };

	const nodesByName = new Map(workflow.nodes.map((n) => [n.name, n]));
	const connectionsByDestination = mapConnectionsByDestination(workflow.connections);

	for (const rootName of unpinNodes) {
		const inbound = connectionsByDestination[rootName];
		if (!inbound) continue;

		for (const [connType, groups] of Object.entries(inbound)) {
			if (connType !== 'ai_languageModel' || !Array.isArray(groups)) continue;
			for (const group of groups) {
				if (!Array.isArray(group)) continue;
				for (const conn of group) {
					const subNode = nodesByName.get(conn.node);
					if (!subNode || subNode.disabled) continue;
					if (!SUPPORTED_VENDOR_LLM_SUB_NODE_TYPES.has(subNode.type)) continue;

					if (!subNodeToRoot.has(subNode.name)) {
						subNodeToRoot.set(subNode.name, rootName);
					}
					if (!rootToSubNode.has(rootName)) {
						rootToSubNode.set(rootName, subNode);
						// Self-map the root: `LmChatOpenAi.supplyData()` reads
						// `getCredentials('openAiApi')` from a context whose
						// `executeData.node` is sometimes the parent Agent rather
						// than the LLM sub-node — observed empirically against a
						// real LangChain Agent. Without this entry the credential
						// helper's lookup misses, falls back to the no-root URL,
						// and the wire server's loud-fail handler rejects the
						// SDK call. Self-mapping the root keeps the lookup honest
						// regardless of which side of the supplyData boundary
						// asked for the credential.
						subNodeToRoot.set(rootName, rootName);
					}
				}
			}
		}
	}

	return { subNodeToRoot, rootToSubNode };
}

export interface PartitionedAiRoots {
	/** Names of AI roots that will run through the wire-server interception path. */
	unpinNodes: string[];
	/** Names of AI roots that will remain pinned — explicit `pinNodes` + auto-pinned roots. */
	pinNodes: string[];
	/** Per-(root, sub-node) reasons a root was auto-pinned, for diagnostic logging. */
	autoPinned: AutoPinEntry[];
}

/**
 * Default-on partition: every AI root in the workflow runs through the wire
 * server unless one of these applies:
 *   - It's in the caller-supplied `explicitPinNodes` list (opt-out for nodes
 *     the caller wants to keep pinned, e.g. for an A/B comparison).
 *   - One of its inbound `ai_*` sub-nodes is incompatible (protocol-binary
 *     memory/vector store, unsupported vendor LLM, configured
 *     `options.baseURL` that bypasses the credential rewrite).
 *   - It shares a supported vendor LLM sub-node with another root — wire-
 *     server attribution is path-based and first-wins, so multiple roots
 *     fanning into the same sub-node would mis-attribute later turns. Both
 *     sides get auto-pinned.
 *
 * `explicitPinNodes` is validated up front: unknown / disabled / non-AI-root
 * entries throw a `UserError` to surface typos as actionable errors instead
 * of being silently ignored.
 */
export function partitionAiRoots(
	workflow: IWorkflowBase,
	explicitPinNodes: string[] = [],
): PartitionedAiRoots {
	const nodesByName = new Map(workflow.nodes.map((n) => [n.name, n]));
	const connectionsByDestination = mapConnectionsByDestination(workflow.connections);
	const allRoots = findAiRootNodeNames(workflow.connections);

	validateExplicitPinNodes(nodesByName, allRoots, explicitPinNodes);

	const explicitPinSet = new Set(explicitPinNodes);
	const sharedSupportedSubNodes = trackSharedSupportedSubNodes(
		connectionsByDestination,
		nodesByName,
		allRoots,
		explicitPinSet,
	);

	const autoPinned: AutoPinEntry[] = [];
	const pinSet = new Set<string>(explicitPinNodes);

	for (const rootName of allRoots) {
		if (explicitPinSet.has(rootName)) continue;

		const inbound = connectionsByDestination[rootName];
		if (!inbound) continue;

		for (const [connType, groups] of Object.entries(inbound)) {
			if (!connType.startsWith('ai_') || !Array.isArray(groups)) continue;
			for (const group of groups) {
				if (!Array.isArray(group)) continue;
				for (const conn of group) {
					const sourceNode = nodesByName.get(conn.node);
					if (!sourceNode || sourceNode.disabled) continue;

					const reason = categorizeSubNodeIncompatibility(sourceNode, sharedSupportedSubNodes);
					if (reason === null) continue;

					autoPinned.push({
						root: rootName,
						subNode: sourceNode.name,
						subNodeType: sourceNode.type,
						reason,
					});
					pinSet.add(rootName);
				}
			}
		}
	}

	const unpinNodes: string[] = [];
	const pinNodes: string[] = [];
	for (const rootName of allRoots) {
		if (pinSet.has(rootName)) pinNodes.push(rootName);
		else unpinNodes.push(rootName);
	}

	return { unpinNodes, pinNodes, autoPinned };
}

/** Throw `UserError` if any explicit pin entry isn't a real, enabled AI root in the workflow. */
function validateExplicitPinNodes(
	nodesByName: Map<string, INode>,
	aiRootNodes: Set<string>,
	explicitPinNodes: string[],
): void {
	const unknownRoots: string[] = [];
	const disabledRoots: string[] = [];
	const nonAiRoots: string[] = [];
	for (const rootName of explicitPinNodes) {
		const node = nodesByName.get(rootName);
		if (!node) unknownRoots.push(rootName);
		else if (node.disabled) disabledRoots.push(rootName);
		else if (!aiRootNodes.has(rootName) && !isAiRootNodeType(node.type)) {
			nonAiRoots.push(rootName);
		}
	}
	if (unknownRoots.length || disabledRoots.length || nonAiRoots.length) {
		const formatNames = (names: string[]) => names.map((n) => `"${n}"`).join(', ');
		const parts: string[] = [];
		if (unknownRoots.length) parts.push(`not found in workflow: ${formatNames(unknownRoots)}`);
		if (disabledRoots.length) parts.push(`disabled: ${formatNames(disabledRoots)}`);
		if (nonAiRoots.length) parts.push(`not AI root nodes: ${formatNames(nonAiRoots)}`);
		throw new UserError(`Cannot pin — ${parts.join('; ')}.`);
	}
}

/**
 * Walk every AI root in the workflow and record which supported vendor LLM
 * sub-nodes feed more than one root. Used by `categorizeSubNodeIncompatibility`
 * so both sides of a shared sub-node get auto-pinned (attribution would be
 * ambiguous otherwise). Roots in `explicitPinSet` don't contribute — pinning
 * them removes the ambiguity.
 */
function trackSharedSupportedSubNodes(
	connectionsByDestination: ReturnType<typeof mapConnectionsByDestination>,
	nodesByName: Map<string, INode>,
	allRoots: Set<string>,
	explicitPinSet: Set<string>,
): Set<string> {
	const usage = new Map<string, Set<string>>();
	for (const rootName of allRoots) {
		if (explicitPinSet.has(rootName)) continue;
		const inbound = connectionsByDestination[rootName];
		if (!inbound) continue;
		for (const [connType, groups] of Object.entries(inbound)) {
			if (!connType.startsWith('ai_') || !Array.isArray(groups)) continue;
			for (const group of groups) {
				if (!Array.isArray(group)) continue;
				for (const conn of group) {
					const sourceNode = nodesByName.get(conn.node);
					if (!sourceNode || sourceNode.disabled) continue;
					if (!SUPPORTED_VENDOR_LLM_SUB_NODE_TYPES.has(sourceNode.type)) continue;
					const tracked = usage.get(sourceNode.name) ?? new Set<string>();
					tracked.add(rootName);
					usage.set(sourceNode.name, tracked);
				}
			}
		}
	}
	const shared = new Set<string>();
	for (const [subNodeName, roots] of usage) {
		if (roots.size >= 2) shared.add(subNodeName);
	}
	return shared;
}

/**
 * Return the auto-pin reason for a sub-node, or null if it's safe to intercept.
 * Order: protocol-binary (HTTP can't reach it) → shared (attribution ambiguous) →
 * supported-vendor-with-baseURL-override (SDK bypasses the rewrite) → unsupported
 * vendor LLM or embeddings (no URL-rewrite mapping yet).
 */
function categorizeSubNodeIncompatibility(
	sourceNode: INode,
	sharedSupportedSubNodes: Set<string>,
): AutoPinReason | null {
	if (PROTOCOL_BINARY_SUB_NODE_TYPES.has(sourceNode.type)) return 'protocol_binary';
	if (isMcpRegistryNode(sourceNode.type)) return 'protocol_binary';
	if (SUPPORTED_VENDOR_LLM_SUB_NODE_TYPES.has(sourceNode.type)) {
		if (sharedSupportedSubNodes.has(sourceNode.name)) return 'shared_vendor_llm_subnode';
		return hasUnsafeBaseUrlOverride(sourceNode) ? 'unsafe_baseurl_override' : null;
	}
	if (isVendorLlmSubNode(sourceNode.type)) return 'unsupported_vendor_llm';
	// No `EVAL_PROVIDER_URL_FIELD` entry rewrites an embeddings credential, so
	// `applyServerUrlRewrite` hands back the original one and the SDK reaches
	// the real provider on real credentials. The un-intercepted warning is
	// raised only after that request, which is too late to stop the spend.
	// Pin the root until `/v1/embeddings` has a wire-server route.
	if (isVendorEmbeddingsSubNode(sourceNode.type)) return 'unsupported_vendor_embeddings';
	return null;
}

/** Nodes that should receive mock hints — excludes AI sub-nodes (handled via root) and pinned nodes. */
export function identifyNodesForHints(workflow: IWorkflowBase): INode[] {
	const aiSubNodes = findAiSubNodeNames(workflow);
	const aiRootNodes = findAiRootNodeNames(workflow.connections);
	const pinnedNodeNames = new Set(identifyNodesForPinData(workflow).map((n) => n.name));

	return workflow.nodes.filter((node) => {
		if (node.disabled) return false;
		if (aiSubNodes.has(node.name)) return false;
		if (aiRootNodes.has(node.name)) return false;
		if (pinnedNodeNames.has(node.name)) return false;
		return true;
	});
}

// ---------------------------------------------------------------------------
// Mock hints generation
// ---------------------------------------------------------------------------

export interface MockHints {
	/** Shared data context for all nodes (user IDs, entity names, relationships) */
	globalContext: string;
	/** Per-node hints describing what data to return for each service node */
	nodeHints: Record<string, string>;
	/** Generated trigger output matching what the start node would produce */
	triggerContent: Record<string, unknown>;
	/**
	 * All the items of a trigger that emits several in one run, such as a polling trigger
	 * that finds several new rows. `triggerContent` holds the first of them. The harness
	 * pins them all only when the start node polls.
	 */
	triggerItems?: Array<Record<string, unknown>>;
	/** For multi-trigger workflows: the trigger node the scenario targets (Phase-1 LLM's pick). */
	startNodeName?: string;
	/** The scenario says the trigger has nothing to emit; the harness pins it to zero items. */
	triggerEmitsNoItems?: boolean;
	/** Errors encountered during hint generation or mock execution */
	warnings: string[];
	/** Pin data for nodes that bypass the HTTP mock layer (AI roots, protocol nodes) */
	bypassPinData: IPinData;
}

export interface GenerateMockHintsOptions {
	workflow: IWorkflowBase;
	nodeNames: string[];
	scenarioHints?: string;
	/** The node the run starts at when the hints name no start node. */
	defaultStartNodeName?: string;
	/** Every trigger the run can start from. With two or more, the hints must name one. */
	triggerNodeNames?: string[];
	/** What the scenario tests. Only the start-trigger vote sees it, so it does not shape mock data. */
	scenarioDescription?: string;
}

export const TRIGGER_CONTENT_CORRECTION =
	'The previous answer left "triggerContent" empty. The Test Scenario describes the event that fires the workflow\'s trigger or start node, so "triggerContent" must carry that event as the node\'s output object and must not be {}. Set "triggerEmitsNoItems": true only when the scenario says the trigger has nothing to emit.';

const INVALID_TRIGGER_ITEMS = 'triggerContent array has entries that are not objects';

const SYSTEM_PROMPT = `You are a test data planner for n8n workflow automation. Your job is to create a consistent data context, trigger output data, and per-node hints that will guide an API mock server to generate realistic, coherent responses across all nodes in a workflow.

RULES:
1. Create a "globalContext" that defines the shared world — user IDs, entity names, channel names, email addresses, and relationships that ALL nodes should reference consistently. State it as plain facts. Never describe a response layout, JSON, field paths, or what an n8n node outputs.
2. Create a "triggerContent" object that represents the exact output the workflow's trigger/start node would produce. This is used as pin data (the node's output), so it must match what downstream nodes reference:
   - Look at the trigger node's type to determine the output structure
   - For webhook triggers: include { headers: {}, query: {}, body: { ...fields } } since downstream nodes reference $json.body.fieldName
   - For service-specific triggers (Gmail Trigger, Slack Trigger, etc.): match the service's real event/message output format
   - For schedule triggers: include timestamp fields
   - For a Manual Trigger: it emits one empty item, so return {} and never invent fields for it, even when downstream nodes reference trigger fields
   - CRITICAL: apart from a Manual Trigger, triggerContent must NEVER be an empty object ({}). Even for scenarios that test empty payloads ("empty submission", "no data", "missing fields"), emit the trigger envelope with empty *nested* fields — an empty webhook is { headers: {}, query: {}, body: {} }, a schedule with no context is { timestamp: "..." }. The workflow cannot execute without trigger output. The one exception is a polling or event trigger that the scenario says has NOTHING to emit ("no new emails", "no new rows", "no results"): then set "triggerEmitsNoItems": true and omit triggerContent — the harness pins the trigger to zero items so downstream nodes do not run.
   - CRITICAL: a polling trigger emits ONE ITEM FOR EACH new record it finds since its last poll (a Google Sheets Trigger emits one item for each new row, a Gmail Trigger one item for each new email, an RSS Feed Trigger one item for each new entry). When the scenario gives several new records for one run of a polling trigger, make "triggerContent" an ARRAY with one object for each record, in the scenario's order, and include every record — also the ones that downstream nodes filter out. Never merge several records into one object. Every other trigger (webhook, form, chat, schedule, manual, and app triggers that receive one event for each run) emits one item: give one object.
   - CRITICAL: check what downstream nodes reference (e.g., $json.body.email, $json.subject, $json.text) and ensure those paths exist in triggerContent
   - CRITICAL: when the user message has a "## Triggers" section, the workflow has several entry points. Pick the ONE whose firing starts the run the Test Scenario describes, and return its exact node name in "startNodeName". Match the scenario's event to the trigger's type and settings: a recurring or timed run is a Schedule Trigger, an incoming request is a Webhook, a new email or row is that service's trigger. A Manual Trigger runs only when a person clicks "Execute workflow": pick it only when the scenario describes a person starting the run by hand. triggerContent must be THAT trigger's output.
   - When the user message has a "## Start trigger" section, the run starts at that trigger: set "startNodeName" to it and make triggerContent its output.
   - CRITICAL: triggerContent must NEVER contain binary file CONTENT — no base64 blobs, no fake file-bytes placeholders. When the trigger carries a file (form upload, email attachment, incoming media), declare it with a METADATA-ONLY binary map instead: "binary": { "<propertyKey>": { "mimeType": "<real MIME>", "fileName": "<name.ext>" } } — the harness synthesizes real file bytes from that metadata and attaches them at the item level. For a PDF or text file whose words the scenario states, also add "text": "<those words as plain text>" to its entry — the harness writes them into the file. The MIME type and file name MUST match the scenario: an image/png upload scenario needs mimeType "image/png" and a .png fileName, never a generic application/octet-stream. Use "data" as the propertyKey unless downstream nodes reference a different binary property name.
3. Create a "nodeHints" object with one entry per node that calls an external service. Each hint states the DATA the service holds for that node: the records, field values, counts, IDs, dates and statuses, using entities from the global context. One node can send several requests (for example it reads a sheet's metadata and rows, then appends a row). Write each hint in two parts: "Before the node runs:" with what the service already holds, then "The node writes:" with what the node adds, changes or sends (or "nothing"). A read that happens before the write sees only the "Before the node runs" data.
4. A hint states data, never a response layout. Do not write JSON, braces, field paths, wrapper keys, status envelopes or "return {...}". Do not describe what the n8n node outputs after its own processing (simplified records, rows keyed by column header, parsed JSON, fields such as json.data or output[0].content[0].text). The mock server writes each response in the real API's wire format and only needs the facts. Write facts as plain sentences, e.g. "Sheet 'Leads' has columns Name, Email, Status and 2 rows: Ann Lee, ann@x.example, new; Bo Chan, bo@x.example, won."
5. Ensure data flows logically through the workflow. If node A fetches items that node B processes, A's hint lists the items B needs. Expressions such as $json.field read the node's OUTPUT, not the API response: use them to know which facts matter, not how to lay them out.
6. Use realistic but clearly fake values (e.g., "jane@example.com", "U_abc123").
7. **If a "Test Scenario" section is provided, it OVERRIDES your default data generation.** Use the exact names, emails, numeric magnitudes (amounts, percentages, counts, thresholds), and conditions described in the scenario. If the scenario says "no name field", do NOT include a name. If it says "email is not-an-email", use that exact value. The scenario defines the test — follow it precisely.
8. **Allocate scenario error conditions explicitly.** When the Test Scenario describes an error, failure, or missing-data condition for a SPECIFIC subset of the workflow's requests (one channel out of three, one user, one record), the affected node's hint MUST make it unambiguous: name the exact entity and identifier (channel name/ID, user ID), name the request that fails and the error as the API reports it (the HTTP status and the API's own error code or message, e.g. Slack conversations.history for #product fails with error channel_not_found), without writing the error body, and state that requests for all OTHER entities succeed normally. The mock server handles one request at a time and can only distinguish requests by their parameters — an error condition left implicit ("one channel fails") never gets simulated, and the scenario cannot be evaluated.
9. **Dates and timestamps.** The user prompt ends with a "## Date anchors" block listing today's real date plus relative anchors. EVERY date or timestamp you emit — in globalContext, triggerContent, and nodeHints — MUST be derived from those anchors, never from training data. Workflows compare mock data against the real execution clock ($now, Date.now()): a "recent" record dated months ago gets silently filtered out and the test fails. When the scenario describes a relative window ("issues from the last 2 weeks", "yesterday's orders"), compute concrete dates from the anchors and place records safely INSIDE the window (e.g. 2-5 days ago), never on its boundary. State those concrete dates in globalContext and nodeHints so every node's mock uses the same ones.
10. Return ONLY valid JSON, no explanation or markdown fencing.`;

/** The node list and connections, as both Phase 1 prompts show them. */
function describeWorkflow(workflow: IWorkflowBase): string[] {
	const sections: string[] = ['', '## Workflow Nodes', ''];
	for (const node of workflow.nodes) {
		let line = `- ${node.name} (${node.type})`;
		const config = extractNodeConfig(node);
		if (config) {
			line += ` ${config}`;
		}
		sections.push(line);
	}

	sections.push('', '## Connections', '');
	for (const [sourceName, nodeConns] of Object.entries(workflow.connections)) {
		for (const [connType, outputs] of Object.entries(nodeConns)) {
			if (!Array.isArray(outputs)) continue;
			for (const group of outputs) {
				if (!Array.isArray(group)) continue;
				for (const conn of group) {
					if (typeof conn === 'object' && conn !== null && 'node' in conn) {
						sections.push(`  ${sourceName} -[${connType}]-> ${(conn as { node: string }).node}`);
					}
				}
			}
		}
	}
	return sections;
}

function triggerLines(workflow: IWorkflowBase, triggerNodeNames: string[]): string[] {
	return triggerNodeNames.map((name) => {
		const node = workflow.nodes.find((n) => n.name === name);
		return `- ${name} (${node?.type ?? 'unknown'})`;
	});
}

function buildUserPrompt(
	workflow: IWorkflowBase,
	nodeNames: string[],
	scenarioHints: string | undefined,
	triggerNodeNames: string[],
	startTrigger: string | undefined,
): string {
	const sections: string[] = [
		'Generate a consistent data context and per-node mock hints for this workflow.',
	];

	if (scenarioHints) {
		sections.push('', '## Test Scenario', '', scenarioHints);
	}

	sections.push(...describeWorkflow(workflow));

	if (startTrigger) {
		sections.push('', '## Start trigger', '', ...triggerLines(workflow, [startTrigger]));
	} else if (triggerNodeNames.length > 1) {
		sections.push(
			'',
			'## Triggers',
			'',
			`The workflow has ${triggerNodeNames.length} triggers. Set "startNodeName" to the one the Test Scenario fires:`,
			...triggerLines(workflow, triggerNodeNames),
		);
	}

	sections.push('', '## Expected Output', '', '```json', '{');
	sections.push('  "globalContext": "Shared entities: ...",');
	sections.push(
		'  "startNodeName": "exact trigger node name the scenario targets (only when the workflow has multiple triggers)",',
	);
	sections.push(
		'  "triggerContent": { "...exact output the trigger node would produce..." } or, for a polling trigger with several new records, [ { "...record 1..." }, { "...record 2..." } ],',
	);
	sections.push(
		'  "triggerEmitsNoItems": "true only when the scenario says the trigger emits nothing; then omit triggerContent",',
	);
	sections.push('  "nodeHints": {');
	for (let i = 0; i < Math.min(nodeNames.length, 3); i++) {
		const comma = i < Math.min(nodeNames.length, 3) - 1 ? ',' : '';
		sections.push(
			`    "${nodeNames[i]}": "Data this node's service holds and what the node writes..."${comma}`,
		);
	}
	if (nodeNames.length > 3) sections.push('    ...');
	sections.push('  }', '}', '```');

	// Anchors go last so they are the freshest context before generation.
	sections.push('', '## Date anchors', buildDateAnchors(new Date()));

	return sections.join('\n');
}

const MAX_HINT_ATTEMPTS = 2;

const START_TRIGGER_VOTES = 3;

/** A vote answers with one trigger name, so it gets far less time than a hint call. */
const START_TRIGGER_TIMEOUT_MS = 30_000;

const START_TRIGGER_PROMPT =
	"You pick which trigger starts one test run of an n8n workflow. The workflow has several triggers, and nodes can branch on which trigger fired (for example an IF on $('<trigger>').isExecuted). Pick the trigger whose firing starts the run the scenario describes, and whose path reaches the nodes that run needs. Match the scenario's event to the trigger's type and settings: a recurring or timed run is a Schedule Trigger, an incoming request is a Webhook, a new email or row is that service's trigger. A Manual Trigger runs only when a person clicks \"Execute workflow\": pick it only when the scenario describes a person starting the run by hand. Answer with the trigger's exact name and nothing else.";

/**
 * Separate small calls pick the start trigger, and the majority wins. Inside the
 * large hint call the choice was a side task and fell back to the Manual Trigger
 * in about 1 of 5 runs. Returns undefined when no trigger gets a majority.
 */
async function voteStartTrigger(
	workflow: IWorkflowBase,
	triggerNodeNames: string[],
	scenarioHints?: string,
	scenarioDescription?: string,
): Promise<string | undefined> {
	const prompt = [
		'## Scenario',
		'',
		scenarioDescription ?? '',
		scenarioHints ? `\nData setup: ${scenarioHints}` : '',
		...describeWorkflow(workflow),
		'',
		'## Triggers',
		'',
		...triggerLines(workflow, triggerNodeNames),
	].join('\n');

	const votes = new Map<string, number>();
	const stop = new AbortController();
	const majority = await new Promise<string | undefined>((resolve) => {
		let settled = 0;
		const count = (name: string | undefined) => {
			if (name) votes.set(name, (votes.get(name) ?? 0) + 1);
			if (name && votes.get(name)! * 2 > START_TRIGGER_VOTES) resolve(name);
			if (++settled === START_TRIGGER_VOTES) resolve(undefined);
		};
		const abortSignal = AbortSignal.any([
			stop.signal,
			AbortSignal.timeout(START_TRIGGER_TIMEOUT_MS),
		]);
		for (let i = 0; i < START_TRIGGER_VOTES; i++) {
			Promise.resolve()
				.then(
					async () =>
						await createEvalAgent('eval-start-trigger', {
							instructions: START_TRIGGER_PROMPT,
						}).generate(prompt, { abortSignal }),
				)
				.then((result) => count(triggerInAnswer(extractText(result), triggerNodeNames)))
				.catch(() => count(undefined));
		}
	});
	// A vote still running cannot change the result.
	stop.abort();
	Container.get(Logger).debug(
		`[EvalMock] Start trigger votes: ${JSON.stringify(Object.fromEntries(votes))}`,
	);
	return majority;
}

/** The trigger an answer names: the whole answer, else the last name it mentions as a word. */
function triggerInAnswer(text: string, triggerNodeNames: string[]): string | undefined {
	const exact = triggerNodeNames.find((name) => name === text.trim());
	if (exact) return exact;
	// The model sometimes reasons before the name, so the last trigger it names is its answer.
	const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
	// End of the last mention as a whole word, not inside a longer one ("Run" in "Running").
	const end = (name: string) => {
		for (let i = text.lastIndexOf(name); i >= 0; i = text.lastIndexOf(name, i - 1)) {
			if (!isWordChar(text[i - 1]) && !isWordChar(text[i + name.length])) return i + name.length;
			if (i === 0) break;
		}
		return -1;
	};
	return triggerNodeNames
		.filter((name) => end(name) >= 0)
		.sort((a, b) => end(b) - end(a) || b.length - a.length)[0];
}

/**
 * Stall guard for one hint-generation LLM call. Phase 1 is a single call with
 * the largest output of any eval phase (globalContext + trigger content +
 * hints for every node), and aborting it mid-generation truncates the JSON —
 * the run then proceeds with EMPTY hints, losing cross-node consistency and
 * scenario error allocation. A 120s budget caused exactly that in CI (0
 * empty-hint runs without a timeout → 50/240 with it), so keep this generous:
 * it exists only to stop a truly hung provider call from eating the scenario
 * budget.
 */
const HINT_LLM_TIMEOUT_MS = 300_000;

/** A Manual Trigger emits one empty item, so `{}` is its faithful trigger content. */
function isManualTriggerNode(workflow: IWorkflowBase, nodeName?: string): boolean {
	const node = workflow.nodes.find((n) => n.name === nodeName);
	return node?.type === MANUAL_TRIGGER_NODE_TYPE && !node.disabled;
}

/** The model sometimes answers with an n8n item (`{ json, binary }`) instead of the item's json. */
function unwrapItemShape(content: Record<string, unknown>): Record<string, unknown> {
	const { json, ...rest } = content;
	if (!isRecord(json) || Object.keys(rest).some((key) => key !== 'binary')) return content;
	return rest.binary === undefined ? json : { ...json, binary: rest.binary };
}

/**
 * The trigger items of a Phase 1 answer: one object, or an array with one object for
 * each item that a trigger emits in one run. `dropped` counts the array entries that
 * are not objects, so the caller can retry instead of pinning an incomplete batch.
 */
function readTriggerItems(value: unknown): {
	items: Array<Record<string, unknown>>;
	dropped: number;
} {
	const entries = Array.isArray(value) ? value : [value];
	const items = entries.filter(isRecord).map((entry) => unwrapItemShape(entry));
	return { items, dropped: Array.isArray(value) ? entries.length - items.length : 0 };
}

/** One LLM call → globalContext + triggerContent + per-node hints. Retried once on structural issues. */
export async function generateMockHints(options: GenerateMockHintsOptions): Promise<MockHints> {
	const { workflow, nodeNames, scenarioHints } = options;
	const emptyResult: MockHints = {
		globalContext: '',
		nodeHints: {},
		triggerContent: {},
		warnings: [],
		bypassPinData: {},
	};

	if (nodeNames.length === 0) return emptyResult;

	const triggerNodeNames = options.triggerNodeNames ?? [];
	const startTrigger =
		triggerNodeNames.length > 1
			? await voteStartTrigger(
					workflow,
					triggerNodeNames,
					scenarioHints,
					options.scenarioDescription,
				)
			: undefined;
	const basePrompt = buildUserPrompt(
		workflow,
		nodeNames,
		scenarioHints,
		triggerNodeNames,
		startTrigger,
	);
	const warnings: string[] = [];
	let lastReason = '';

	for (let attempt = 1; attempt <= MAX_HINT_ATTEMPTS; attempt++) {
		let reason = '';
		const userPrompt = lastReason
			? `${basePrompt}\n\n## Correction required\n\n${correctionFor(lastReason, triggerNodeNames)}`
			: basePrompt;
		try {
			const agent = createEvalAgent('eval-hint-generator', {
				instructions: SYSTEM_PROMPT,
			});

			// Explicit 16k output budget — the provider default truncates hints for
			// the largest workflows ("Unexpected end of JSON input" on every
			// attempt), and the hint rules intentionally produce long output
			// (per-node error shapes, concrete dates). Matches the pin-data
			// generator's budget.
			const result = await agent.generate(userPrompt, {
				providerOptions: { anthropic: { maxTokens: 16_384 } },
				abortSignal: AbortSignal.timeout(HINT_LLM_TIMEOUT_MS),
			});

			const text = extractJsonCandidate(extractText(result));
			const parsed: Record<string, unknown> = jsonParse(text);

			// globalContext may come back as a string or object — normalize to string
			let globalContext = '';
			if (typeof parsed.globalContext === 'string') {
				globalContext = parsed.globalContext;
			} else if (typeof parsed.globalContext === 'object' && parsed.globalContext !== null) {
				globalContext = JSON.stringify(parsed.globalContext);
			}

			if (
				typeof parsed.nodeHints !== 'object' ||
				parsed.nodeHints === null ||
				Array.isArray(parsed.nodeHints)
			) {
				reason = `invalid nodeHints structure (raw: ${text.slice(0, 200)})`;
			} else {
				const { items: triggerItems, dropped } = readTriggerItems(parsed.triggerContent);
				const triggerContent = triggerItems[0] ?? {};
				// The model answers a bool as a word often enough to read both spellings.
				const triggerEmitsNoItems =
					parsed.triggerEmitsNoItems === true || parsed.triggerEmitsNoItems === 'true';
				const answeredStart =
					startTrigger ??
					(typeof parsed.startNodeName === 'string' && parsed.startNodeName.length > 0
						? parsed.startNodeName
						: undefined);
				const startMissing =
					triggerNodeNames.length > 1 &&
					!(answeredStart && triggerNodeNames.includes(answeredStart));
				// On the last attempt a missing start keeps the hints and runs from the default start.
				const startNodeName = startMissing ? undefined : answeredStart;
				if (startMissing && attempt < MAX_HINT_ATTEMPTS) {
					reason = 'missing startNodeName';
				} else if (dropped > 0 && attempt < MAX_HINT_ATTEMPTS) {
					reason = INVALID_TRIGGER_ITEMS;
				} else if (
					Object.keys(triggerContent).length === 0 &&
					!triggerEmitsNoItems &&
					!isManualTriggerNode(workflow, startNodeName ?? options.defaultStartNodeName)
				) {
					reason = 'empty triggerContent';
				} else {
					// Coerce nodeHints values to strings — LLM may return objects instead of strings
					const nodeHints: Record<string, string> = {};
					for (const [key, value] of Object.entries(parsed.nodeHints as Record<string, unknown>)) {
						nodeHints[key] = typeof value === 'string' ? value : JSON.stringify(value);
					}
					if (dropped > 0) {
						warnings.push(
							`Phase 1 attempt ${attempt}/${MAX_HINT_ATTEMPTS}: dropped ${dropped} triggerContent entries that are not objects`,
						);
					}
					if (startMissing) {
						warnings.push(
							`Phase 1 attempt ${attempt}/${MAX_HINT_ATTEMPTS}: missing startNodeName, using the default start node`,
						);
					}
					return {
						globalContext,
						nodeHints,
						triggerContent,
						...(triggerItems.length > 1 ? { triggerItems } : {}),
						...(startNodeName ? { startNodeName } : {}),
						...(triggerEmitsNoItems ? { triggerEmitsNoItems: true } : {}),
						warnings,
						bypassPinData: {},
					};
				}
			}
		} catch (error) {
			reason = error instanceof Error ? error.message : String(error);
		}

		warnings.push(`Phase 1 attempt ${attempt}/${MAX_HINT_ATTEMPTS}: ${reason}`);
		lastReason = reason;
		if (attempt < MAX_HINT_ATTEMPTS) {
			Container.get(Logger).warn(
				`[EvalMock] Phase 1 attempt ${attempt}/${MAX_HINT_ATTEMPTS} unusable (${reason}) — retrying`,
			);
		}
	}

	Container.get(Logger).error(
		`[EvalMock] Phase 1 exhausted ${MAX_HINT_ATTEMPTS} attempts — ${warnings.join('; ')}`,
	);
	return { ...emptyResult, ...(startTrigger ? { startNodeName: startTrigger } : {}), warnings };
}

function correctionFor(reason: string, triggerNodeNames: string[]): string {
	if (reason === 'empty triggerContent') return TRIGGER_CONTENT_CORRECTION;
	if (reason === INVALID_TRIGGER_ITEMS) {
		return 'The previous answer gave "triggerContent" as an array with entries that are not objects. Make every entry one object with the fields of one record, and keep every record.';
	}
	if (reason === 'missing startNodeName') {
		return `The previous answer did not set "startNodeName" to one of the workflow's triggers: ${triggerNodeNames.join(', ')}. Set it to the trigger the Test Scenario fires.`;
	}
	return `The previous answer was unusable: ${reason}. Return only the JSON object described under "Expected Output".`;
}
