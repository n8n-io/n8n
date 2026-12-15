/**
 * Decides which HTTP requests of a node are model calls. It runs on every request that a node
 * sends while model usage is recorded, so it rejects most requests with cheap checks: a few
 * patterns on the path, then a look at the body text before any parse.
 */

/**
 * The API format of a model call. It is a hint for the usage parser, which also reads the shape
 * of the response: a call on a path that no rule knows gets `openai`, the format of most gateways.
 */
export type ModelApiFormat =
	| 'openai'
	| 'anthropic'
	| 'gemini'
	| 'bedrock-converse'
	| 'bedrock-invoke'
	| 'dashscope'
	| 'ollama';

export interface DetectedModelCall {
	/** The request body, parsed once. */
	body: Record<string, unknown>;
	/** The requested model, from the URL or the body. */
	model?: string;
	format: ModelApiFormat;
}

interface ModelCallPath {
	name: string;
	/** Matches the path. A `model` group holds the model. */
	pattern: RegExp;
	format: ModelApiFormat | ((match: RegExpExecArray) => ModelApiFormat);
}

/**
 * Paths that are model calls whatever the body has. They match the path only, because a
 * credential can change the host (a region, a proxy or a self-hosted server). Most of them hold
 * the model, because the body does not name it. Add a provider here when its body alone does not
 * show a model call.
 */
const MODEL_CALL_PATHS: ModelCallPath[] = [
	{
		name: 'AWS Bedrock: invoke, converse and their streams',
		pattern:
			/\/model\/(?<model>[^/]+)\/(?<action>invoke|converse)(?:-with-response-stream|-stream)?\/?$/,
		format: (match) =>
			match.groups?.action === 'converse' ? 'bedrock-converse' : 'bedrock-invoke',
	},
	{
		name: 'Vertex AI: Anthropic models',
		pattern: /\/publishers\/anthropic\/models\/(?<model>[^/:]+):(?:streamRawPredict|rawPredict)$/,
		format: 'anthropic',
	},
	{
		name: 'Gemini and Vertex AI: generateContent and its stream',
		pattern:
			/\/(?:models|tunedModels)\/(?<model>[^/:]+):(?:streamGenerateContent|generateContent)$/,
		format: 'gemini',
	},
	{
		name: 'Azure OpenAI: the deployment names the model',
		pattern:
			/\/openai\/deployments\/(?<model>[^/]+)\/(?:chat\/completions|completions|responses|embeddings)$/,
		format: 'openai',
	},
	{
		name: 'Databricks: the serving endpoint names the model',
		pattern: /\/serving-endpoints\/(?<model>[^/]+)\/invocations$/,
		format: 'openai',
	},
	{
		name: 'OpenAI chat completions, also without a model in the body (Jina Deep Research)',
		pattern: /\/chat\/completions$/,
		format: 'openai',
	},
];

/**
 * The format of a call that its body shows, when the path tells more than the body. These paths
 * alone are no model calls: `/messages` is also an endpoint of many chat apps.
 */
const FORMAT_BY_PATH: Array<{ name: string; pattern: RegExp; format: ModelApiFormat }> = [
	{ name: 'Alibaba Cloud DashScope', pattern: /\/services\/aigc\//, format: 'dashscope' },
	{ name: 'Ollama', pattern: /\/api\/(?:chat|generate)$/, format: 'ollama' },
	{ name: 'Anthropic Messages', pattern: /\/messages$/, format: 'anthropic' },
];

/**
 * Paths that take a model call body but generate nothing: they count tokens or store a cache.
 * Some of them answer with token counts, which the usage parser would record as a call.
 */
const NOT_MODEL_CALL_PATHS = /(?::countTokens|\/count_tokens|\/input_tokens|\/cachedContents)$/;

const isSet = (value: unknown) => value !== undefined && value !== null;

/**
 * Whether the body shows a model call on any path, so that gateways and self-hosted servers work
 * too: a Gemini `contents` array, or a `model` with `messages`, `input`, `inputs` (Mistral
 * conversations) or `prompt`. A completion prompt is a string, a list of strings or token IDs.
 */
const isModelCallBody = (body: Record<string, unknown>) =>
	Array.isArray(body.contents) ||
	(typeof body.model === 'string' &&
		(Array.isArray(body.messages) ||
			isSet(body.input) ||
			isSet(body.inputs) ||
			isSet(body.prompt)));

/**
 * Whether a string body can pass `isModelCallBody`, without parsing it: a JSON object that has the
 * keys that the body rule reads. Most bodies fail here. It copies nothing.
 */
function mayBeModelCallText(body: string) {
	let start = 0;
	while (start < body.length && /\s/.test(body[start])) start++;
	if (body[start] !== '{') return false;
	if (body.includes('"contents"')) return true;
	return (
		body.includes('"model"') &&
		(body.includes('"messages"') ||
			body.includes('"input"') ||
			body.includes('"inputs"') ||
			body.includes('"prompt"'))
	);
}

/** A plain object. A Buffer, a form or a stream body is no JSON body. */
const isPlainObject = (value: unknown): value is Record<string, unknown> => {
	if (typeof value !== 'object' || value === null) return false;
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
};

function parseObject(body: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(body);
		return isPlainObject(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

/** The body as an object: a parsed JSON string, or an object as the node gave it. */
const bodyObject = (body: unknown) =>
	typeof body === 'string' ? parseObject(body) : isPlainObject(body) ? body : undefined;

function modelInPath(match: RegExpExecArray) {
	const model = match.groups?.model;
	if (!model) return undefined;
	try {
		// Bedrock model IDs have a `:` that the path holds as `%3A`.
		return decodeURIComponent(model);
	} catch {
		return model;
	}
}

const modelInBody = (body: Record<string, unknown>) =>
	typeof body.model === 'string' ? body.model : undefined;

/** The URL without its query and fragment. A query can hold any path, for example a redirect. */
function pathOf(url: string) {
	const end = url.search(/[?#]/);
	return end === -1 ? url : url.slice(0, end);
}

function matchModelCallPath(path: string) {
	for (const rule of MODEL_CALL_PATHS) {
		const match = rule.pattern.exec(path);
		if (match) return { rule, match };
	}
	return undefined;
}

function fromBody(path: string, body: unknown): DetectedModelCall | undefined {
	if (typeof body === 'string' && !mayBeModelCallText(body)) return undefined;
	const parsed = bodyObject(body);
	if (!parsed || !isModelCallBody(parsed) || NOT_MODEL_CALL_PATHS.test(path)) return undefined;
	const format = Array.isArray(parsed.contents)
		? 'gemini'
		: (FORMAT_BY_PATH.find((rule) => rule.pattern.test(path))?.format ?? 'openai');
	return { body: parsed, model: modelInBody(parsed), format };
}

/**
 * Returns the model call that a request makes, or `undefined` for any other request. A path rule
 * adds calls whose body does not show one. Only the paths that generate nothing rule a call out.
 */
export function detectModelCall(url: string, body: unknown): DetectedModelCall | undefined {
	const path = pathOf(url);
	const pathMatch = matchModelCallPath(path);
	if (!pathMatch) return fromBody(path, body);
	// The path decides. The body is parsed once, without the look at its text first.
	const parsed = bodyObject(body);
	if (!parsed) return undefined;
	const { rule, match } = pathMatch;
	return {
		body: parsed,
		model: modelInPath(match) ?? modelInBody(parsed),
		format: typeof rule.format === 'function' ? rule.format(match) : rule.format,
	};
}
