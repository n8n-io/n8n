/**
 * Decides which HTTP requests of a node are model calls. It runs on every request that a node
 * sends while model usage is recorded, so it rejects most requests with cheap checks: a few
 * patterns on the URL, then a look at the body text before any parse.
 */

/** The API format of a model call, so that the usage parser knows what to expect. */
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

/** A URL that is always a model call. `model` is the name of the group that holds the model. */
interface ModelCallUrl {
	name: string;
	pattern: RegExp;
	format: ModelApiFormat | ((match: RegExpExecArray) => ModelApiFormat);
}

/** The end of the path: the query and the fragment are not part of it. */
const END = '(?=$|[?#])';

/**
 * URLs that are model calls whatever the body has. They match the path only, because a
 * credential can change the host (a region, a proxy or a self-hosted server). Most of them have
 * the model in the URL, because the body does not name it. Add a provider here when its body
 * alone does not show a model call.
 */
const MODEL_CALL_URLS: ModelCallUrl[] = [
	{
		name: 'AWS Bedrock: invoke, converse and their streams',
		pattern: new RegExp(
			`/model/(?<model>[^/]+)/(?<action>invoke|converse)(?:-with-response-stream|-stream)?/?${END}`,
		),
		format: (match) =>
			match.groups?.action === 'converse' ? 'bedrock-converse' : 'bedrock-invoke',
	},
	{
		name: 'Vertex AI: Anthropic models',
		pattern: new RegExp(
			`/publishers/anthropic/models/(?<model>[^/:]+):(?:streamRawPredict|rawPredict)${END}`,
		),
		format: 'anthropic',
	},
	{
		name: 'Gemini and Vertex AI: generateContent and its stream',
		pattern: new RegExp(
			`/(?:models|tunedModels)/(?<model>[^/:]+):(?:streamGenerateContent|generateContent)${END}`,
		),
		format: 'gemini',
	},
	{
		name: 'Azure OpenAI: the deployment names the model',
		pattern: /\/openai\/deployments\/(?<model>[^/?#]+)\//,
		format: 'openai',
	},
	{
		name: 'Databricks: the serving endpoint names the model',
		pattern: new RegExp(`/serving-endpoints/(?<model>[^/]+)/invocations${END}`),
		format: 'openai',
	},
	{
		name: 'OpenAI chat completions, also without a model in the body (Jina Deep Research)',
		pattern: new RegExp(`/chat/completions${END}`),
		format: 'openai',
	},
];

/**
 * The format of a call that its body shows, when the path tells more than the body. These paths
 * alone are no model calls: `/messages` is also an endpoint of many chat apps.
 */
const FORMAT_BY_PATH: Array<{ name: string; pattern: RegExp; format: ModelApiFormat }> = [
	{
		name: 'Alibaba Cloud DashScope',
		pattern: /\/services\/aigc\//,
		format: 'dashscope',
	},
	{ name: 'Ollama', pattern: new RegExp(`/api/(?:chat|generate)${END}`), format: 'ollama' },
	{ name: 'Anthropic Messages', pattern: new RegExp(`/messages${END}`), format: 'anthropic' },
];

/**
 * Whether the body shows a model call on any URL, so that gateways and self-hosted servers work
 * too: a Gemini `contents` array, or a `model` with `messages`, `input` or `prompt`. A completion
 * prompt is a string, a list of strings or a list of token IDs.
 */
const isModelCallBody = (body: Record<string, unknown>) =>
	Array.isArray(body.contents) ||
	(typeof body.model === 'string' &&
		(Array.isArray(body.messages) ||
			body.input !== undefined ||
			(body.prompt !== undefined && body.prompt !== null)));

/**
 * Whether a string body can be a model call, without parsing it: a JSON object that names a
 * `model` or has `contents`. Most bodies fail here. It reads no more than needed and copies nothing.
 */
function mayBeModelCallText(body: string) {
	let start = 0;
	while (start < body.length && /\s/.test(body[start])) start++;
	return body[start] === '{' && (body.includes('"model"') || body.includes('"contents"'));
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

function modelInUrl(match: RegExpExecArray) {
	const model = match.groups?.model;
	if (!model) return undefined;
	try {
		// Bedrock model IDs have a `:` that the URL holds as `%3A`.
		return decodeURIComponent(model);
	} catch {
		return model;
	}
}

const modelInBody = (body: Record<string, unknown>) =>
	typeof body.model === 'string' ? body.model : undefined;

function matchModelCallUrl(url: string) {
	for (const rule of MODEL_CALL_URLS) {
		const match = rule.pattern.exec(url);
		if (match) return { rule, match };
	}
	return undefined;
}

function fromBody(url: string, body: unknown): DetectedModelCall | undefined {
	if (typeof body === 'string' && !mayBeModelCallText(body)) return undefined;
	const parsed = bodyObject(body);
	if (!parsed || !isModelCallBody(parsed)) return undefined;
	const format = Array.isArray(parsed.contents)
		? 'gemini'
		: (FORMAT_BY_PATH.find((rule) => rule.pattern.test(url))?.format ?? 'openai');
	return { body: parsed, model: modelInBody(parsed), format };
}

/**
 * Returns the model call that a request makes, or `undefined` for any other request. The URL
 * rules only add calls whose body does not show one, and never rule a request out.
 */
export function detectModelCall(url: string, body: unknown): DetectedModelCall | undefined {
	const urlMatch = matchModelCallUrl(url);
	if (!urlMatch) return fromBody(url, body);
	// The URL decides. The body is parsed once, without the look at its text first.
	const parsed = bodyObject(body);
	if (!parsed) return undefined;
	const { rule, match } = urlMatch;
	return {
		body: parsed,
		model: modelInUrl(match) ?? modelInBody(parsed),
		format: typeof rule.format === 'function' ? rule.format(match) : rule.format,
	};
}
