/**
 * AI root node types (Agent/Chain/vendor LLM) and their pinned-item output
 * shapes. Keep in sync with new agent/chain types in
 * `@n8n/n8n-nodes-langchain` and with the editor's canonical list in
 * `editor-ui/src/features/ai/evaluation.ee/evaluation.constants.ts`.
 */

export const AGENT_NODE_TYPE = '@n8n/n8n-nodes-langchain.agent';
export const TEXT_CLASSIFIER_NODE_TYPE = '@n8n/n8n-nodes-langchain.textClassifier';
const CUSTOM_MODEL_ENDPOINT_NODE_TYPE = '@n8n/n8n-nodes-langchain.customModelEndpoint';

/**
 * Vendor API nodes (OpenAI, Anthropic, …): AI roots for detection purposes,
 * but their output is the vendor's API response shaped by the selected
 * resource/operation (and `simplify` toggles) — there is no stable wrapper
 * key to describe statically.
 */
const VENDOR_AI_ROOT_NODE_TYPES = new Set<string>([
	'@n8n/n8n-nodes-langchain.openAi',
	'@n8n/n8n-nodes-langchain.anthropic',
	'@n8n/n8n-nodes-langchain.googleGemini',
	'@n8n/n8n-nodes-langchain.ollama',
	'@n8n/n8n-nodes-langchain.alibabaCloud',
	'@n8n/n8n-nodes-langchain.miniMax',
	'@n8n/n8n-nodes-langchain.moonshot',
]);

const AI_ROOT_NODE_TYPES = new Set<string>([
	AGENT_NODE_TYPE,
	'@n8n/n8n-nodes-langchain.chainLlm',
	'@n8n/n8n-nodes-langchain.chainRetrievalQa',
	'@n8n/n8n-nodes-langchain.chainSummarization',
	'@n8n/n8n-nodes-langchain.informationExtractor',
	TEXT_CLASSIFIER_NODE_TYPE,
	'@n8n/n8n-nodes-langchain.sentimentAnalysis',
	// AI Agent 2.2 plus MLflow trace export: same `{ output }` envelope as the Agent.
	'@n8n/n8n-nodes-langchain.databricksAiAgent',
	// Wraps the answer in `text`, so it is not a raw vendor response.
	CUSTOM_MODEL_ENDPOINT_NODE_TYPE,
	...VENDOR_AI_ROOT_NODE_TYPES,
]);

export function isAiRootNodeType(nodeType: string): boolean {
	return AI_ROOT_NODE_TYPES.has(nodeType);
}

export interface AiRootShapeOptions {
	classifierReportsConfidence?: boolean;
}

/**
 * Per-root-type pinned item shape. textClassifier passes its input through,
 * adding a `classification` object only when its options ask for one, and
 * vendor nodes emit their API response, so neither shape can live in a
 * `__schema__` file. Every other root's shape (including the parser-conditional
 * Agent/ChainLlm variants) ships as `__schema__/v<X>/output[.with-parser].json`
 * in nodes-langchain — the prompt embeds those via the schema lookup and only
 * falls back to this prose when no schema resolves (missing/stale package build).
 */
export function describeAiRootShape(nodeType: string, options?: AiRootShapeOptions): string {
	switch (nodeType) {
		case TEXT_CLASSIFIER_NODE_TYPE:
			return options?.classifierReportsConfidence
				? 'the INPUT item passed through unchanged, plus a `classification` object holding `category` (the branch name), `confidence` (0-1), and `scores` (0-1 for every category) — the node routes items and adds only that one key.'
				: 'the INPUT item passed through UNCHANGED (this node routes items to a category branch without reshaping them) — emit a plausible input item, no classification wrapper key.';
		case CUSTOM_MODEL_ENDPOINT_NODE_TYPE:
			return '`{ "json": { "text": "<answer text>", "finishReason": "<why the model stopped>", "response": { <the raw API response> } } }` — in the Responses API format, `status` replaces `finishReason`.';
		default:
			if (VENDOR_AI_ROOT_NODE_TYPES.has(nodeType)) {
				return "a plausible vendor API response for the node's configured resource and operation — there is NO `output` wrapper key; mirror the vendor's response fields.";
			}
			return '`{ "json": { "output": "<final response text>" } }`.';
	}
}

/**
 * The single required object-typed property that wraps a root's structured
 * output (e.g. `output` for Agent and ChainLlm — the structured output
 * parser itself emits the `{ output: ... }` wrapper since parser v1.1), read
 * from a resolved `with-parser` `__schema__` variant. A root whose variant
 * declares no such property gets `undefined` and is never repaired.
 */
export function findEnvelopeKey(schema: Record<string, unknown> | undefined): string | undefined {
	if (!schema || typeof schema.properties !== 'object' || schema.properties === null) {
		return undefined;
	}
	const required: unknown[] = Array.isArray(schema.required) ? schema.required : [];
	const candidates = Object.entries(schema.properties as Record<string, unknown>).filter(
		([key, definition]) =>
			required.includes(key) &&
			typeof definition === 'object' &&
			definition !== null &&
			(definition as Record<string, unknown>).type === 'object',
	);
	return candidates.length === 1 ? candidates[0][0] : undefined;
}

/**
 * The placeholder item shape for a root with no resolved `__schema__`, from
 * the same per-type knowledge as `describeAiRootShape` — kept next to it so
 * the two cannot drift. `filler` is the caller's placeholder scalar.
 *
 * Returns `undefined` for the roots with no synthesizable shape: textClassifier
 * passes its input through, and vendor nodes emit the provider's own response.
 */
export function buildAiRootPlaceholder(
	nodeType: string,
	filler: string,
): Record<string, unknown> | undefined {
	switch (nodeType) {
		case AGENT_NODE_TYPE:
		case '@n8n/n8n-nodes-langchain.databricksAiAgent':
		case '@n8n/n8n-nodes-langchain.openAiAssistant':
		case '@n8n/n8n-nodes-langchain.informationExtractor':
			return { output: filler };
		case '@n8n/n8n-nodes-langchain.chainLlm':
		case CUSTOM_MODEL_ENDPOINT_NODE_TYPE:
			return { text: filler };
		case '@n8n/n8n-nodes-langchain.chainRetrievalQa':
			return { response: filler };
		case '@n8n/n8n-nodes-langchain.chainSummarization':
			return { output: { output_text: filler } };
		case '@n8n/n8n-nodes-langchain.sentimentAnalysis':
			return { sentimentAnalysis: { category: filler } };
		default:
			return undefined;
	}
}
