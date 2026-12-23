/**
 * Eval mock helpers — support code for LLM-based HTTP mocking during evaluation.
 *
 * Used by the credential bypass (node-execution-context.ts), HTTP interception
 * (request-helper-functions.ts), and workflow validation bypass (workflow-execute.ts).
 * All eval-specific logic in packages/core is either in this file or in the
 * type definitions in index.ts (module augmentation).
 */

import { isRecord } from '@n8n/utils/is-record';
import type {
	IDataObject,
	IHttpRequestOptions,
	INode,
	INodeProperties,
	IRequestOptions,
} from 'n8n-workflow';
import { generateKeyPairSync } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import { Readable } from 'node:stream';

import type { EvalLlmMockHandler, EvalMockHttpResponse } from './index';
import { markSimulatedResponse } from './model-usage-context';

// ---------------------------------------------------------------------------
// Mock credentials
// ---------------------------------------------------------------------------

// NOT A SECRET — throwaway RSA key used only in eval mode to satisfy local
// JWT/OAuth signing (e.g. Google service-account nodes call jwt.sign with
// credentials.privateKey before any HTTP request) so requests reach the
// interception layer. Generated per process rather than checked in: a static
// PEM here rotted into an unparseable key, and every service-account node then
// crashed with "secretOrPrivateKey must be an asymmetric key when using RS256"
// before the interceptor could capture the request.
let evalMockRsaKey: string | undefined;
function getEvalMockRsaKey(): string {
	evalMockRsaKey ??= generateKeyPairSync('rsa', { modulusLength: 2048 })
		.privateKey.export({ type: 'pkcs1', format: 'pem' })
		.toString();
	return evalMockRsaKey;
}

// Name patterns that indicate a property holds a secret value (case-insensitive).
const SECRET_NAME_PATTERNS =
	/key|secret|token|password|credential|auth|connectionString|apiToken|accessCode/i;

// Name patterns that indicate a property holds configuration (case-insensitive).
const CONFIG_NAME_PATTERNS =
	/url|host|region|endpoint|domain|subdomain|port|base|zone|server|namespace|org|project|team|site|instance|tenant|account(?!.*key)|workspace|bucket|database|schema|cluster|version/i;

/**
 * Determine whether a credential property is a secret that must be masked,
 * or a config value whose default should be preserved for the LLM mock layer.
 *
 * Classification order:
 * 1. `typeOptions.password` — explicit secret marker by credential authors
 * 2. Non-string types (boolean, number, options) — always config. Nodes branch on
 *    these values (`keyType`, `authentication`), so a placeholder sends the node down
 *    a path that the default never takes. The default comes from the schema, not
 *    from a user, so keeping it leaks nothing.
 * 3. Secret name patterns — catches unmarked keys/tokens/passwords
 * 4. Config name patterns — URLs, regions, hosts, etc.
 * 5. Fallback — treat as secret (safe default: never leak to LLM)
 */
export function isSecretCredentialProperty(prop: INodeProperties): boolean {
	if (prop.typeOptions?.password === true) return true;
	if (prop.type === 'boolean' || prop.type === 'number' || prop.type === 'options') return false;

	if (SECRET_NAME_PATTERNS.test(prop.name)) return true;
	if (CONFIG_NAME_PATTERNS.test(prop.name)) return false;

	return true;
}

// Config fields that hold a full address, where an empty value means "use the node's default".
const URL_LIKE_NAME_PATTERNS = /url|host|endpoint|server/i;

function toKebab(name: string): string {
	return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/** Format a property name into a descriptive placeholder, e.g. `secretAccessKey` → `<secret-access-key>`. */
function toPlaceholder(name: string): string {
	return `<${toKebab(name)}>`;
}

/**
 * Build mock credentials for eval mode from the credential type's property definitions.
 *
 * Secret properties (API keys, passwords, tokens) are replaced with a
 * descriptive placeholder like `<api-key>` so identifying credentials never
 * reach the LLM, while the placeholder makes it obvious the value was mocked.
 * Config properties (URLs, regions, hosts) keep their schema default values
 * so the LLM mock handler sees realistic request URLs and can generate
 * accurate responses.
 *
 * Also includes auth-related fields (OAuth tokens, RSA keys) that nodes need
 * beyond the UI properties — nodes pick what they need and ignore the rest.
 */
export function buildEvalMockCredentials(properties: INodeProperties[]): Record<string, unknown> {
	const mockCredentials: Record<string, unknown> = {};
	for (const prop of properties) {
		if (prop.type === 'json') {
			// Nodes `jsonParse` these before the request — must be valid JSON.
			mockCredentials[prop.name] =
				typeof prop.default === 'string' && prop.default.trim() ? prop.default : '{}';
		} else if (isSecretCredentialProperty(prop)) {
			mockCredentials[prop.name] = toPlaceholder(prop.name);
		} else if (
			prop.type === 'string' &&
			prop.default === '' &&
			!URL_LIKE_NAME_PATTERNS.test(prop.name)
		) {
			// An empty identifier (an account SID, a subdomain) can go into a URL path or host, where n8n refuses
			// an empty value before the request reaches the mock. Letters and hyphens only, so it is valid in both.
			mockCredentials[prop.name] = `mock-${toKebab(prop.name)}`;
		} else {
			mockCredentials[prop.name] = prop.default ?? toPlaceholder(prop.name);
		}
	}
	mockCredentials.oauthTokenData = {
		access_token: 'eval-mock-access-token',
		token_type: 'Bearer',
		refresh_token: 'eval-mock-refresh-token',
	};
	mockCredentials.privateKey = getEvalMockRsaKey();
	return mockCredentials;
}

// ---------------------------------------------------------------------------
// HTTP response helpers
// ---------------------------------------------------------------------------

/**
 * Shape a mock response to match what axios's `result.data` would be for the
 * same request. Node code reads body based on the request's `encoding` field,
 * which maps 1:1 onto axios `responseType`.
 *
 * `__bodyResolved` tells HttpRequestV3 the body is already consumer-ready so
 * it skips its Buffer→string→JSON.parse pipeline (which would crash on a
 * plain object with "stream.on is not a function").
 */
export function serializeMockToHttpResponse(
	mock: EvalMockHttpResponse,
	requestOptions?: IHttpRequestOptions,
) {
	const common = {
		headers: mock.headers,
		statusCode: mock.statusCode,
		statusMessage: STATUS_CODES[mock.statusCode] ?? 'OK',
	};

	const bytes = () =>
		mock.body instanceof Buffer
			? mock.body
			: Buffer.from(typeof mock.body === 'string' ? mock.body : JSON.stringify(mock.body ?? ''));

	switch (requestOptions?.encoding) {
		case 'stream':
			return { ...common, body: Readable.from(bytes()) };
		case 'arraybuffer':
		case 'blob':
			return { ...common, body: bytes() };
		case 'text':
			return {
				...common,
				body:
					mock.body instanceof Buffer
						? mock.body.toString()
						: typeof mock.body === 'string'
							? mock.body
							: JSON.stringify(mock.body ?? ''),
				__bodyResolved: true,
			};
	}

	// Default path (encoding is 'json' or undefined) — axios would return
	// parsed data. If the mock already produced a parsed object, hand it
	// through. If it handed us raw bytes, return them and let the node decode.
	if (mock.body instanceof Buffer) {
		return { ...common, body: mock.body };
	}
	return { ...common, body: mock.body, __bodyResolved: true };
}

/**
 * Normalize legacy IRequestOptions or (uri, options) args into IHttpRequestOptions
 * for the eval mock handler. The legacy API has three mutually exclusive body
 * slots: `body`, `formData` (multipart), and `form` (URL-encoded) — fold them
 * all into `body` so the mock layer sees the payload regardless of transport
 * encoding (the binary redactor reduces multipart to part metadata before the
 * LLM). `simple: false` becomes `ignoreHttpStatusErrors`.
 *
 * A `form` body keeps the content type that the request library sends with it, so that a mock
 * reads the fields as a form and not as JSON.
 */
export function normalizeLegacyRequest(
	// oxlint-disable-next-line typescript/no-deprecated
	uriOrObject: string | IRequestOptions,
	// oxlint-disable-next-line typescript/no-deprecated
	options?: IRequestOptions,
): IHttpRequestOptions {
	const request = typeof uriOrObject === 'string' ? (options ?? {}) : uriOrObject;
	const url = typeof uriOrObject === 'string' ? uriOrObject : (request.url ?? request.uri ?? '');
	const isForm = isAbsent(request.body) && isAbsent(request.formData) && !isAbsent(request.form);
	const body = request.body ?? request.formData ?? request.form;
	return {
		url,
		method: request.method,
		headers: isForm ? withFormContentType(request.headers) : request.headers,
		body: body as IHttpRequestOptions['body'],
		qs: request.qs,
		...(request.simple === false ? { ignoreHttpStatusErrors: true } : {}),
	};
}

/** The `??` above skips a slot with this value. */
function isAbsent(value: unknown): value is null | undefined {
	return value === undefined || value === null;
}

/**
 * n8n sends a `form` body with the form content type and replaces any other content type. So a
 * content type of the caller stays only when it is already the form type.
 */
function withFormContentType(headers: IDataObject | undefined): IDataObject {
	const result: IDataObject = {};
	let hasFormType = false;
	for (const [name, value] of Object.entries(headers ?? {})) {
		if (name.toLowerCase() !== 'content-type') {
			result[name] = value;
		} else if (typeof value === 'string' && /^application\/x-www-form-urlencoded\b/i.test(value)) {
			result[name] = value;
			hasFormType = true;
		}
	}
	if (!hasFormType) result['content-type'] = 'application/x-www-form-urlencoded';
	return result;
}

const AWS_CREDENTIAL_TYPES = new Set(['aws', 'awsAssumeRole']);

// Not the credential's region: the resolver must not read credentials. The mock only
// needs a plausible, stable URL.
const AWS_PLACEHOLDER_REGION = 'us-east-1';

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * AWS nodes send no URL: they put `service`, `path` and `query` in `qs`, and the AWS
 * credential's `authenticate` builds the endpoint URL. The eval mock intercepts before
 * `authenticate`, so build the same default endpoint here. Credentials are not read, so
 * custom endpoints are ignored. Any other request, or one whose service or region makes
 * no valid URL, is returned unchanged.
 * Takes the legacy shape too: resolve before `normalizeLegacyRequest`, which drops the
 * top-level `region` and `baseURL`.
 */
// oxlint-disable-next-line typescript/no-deprecated
export function resolveEvalMockRequestUrl<T extends IHttpRequestOptions | IRequestOptions>(
	requestOptions: T,
	credentialsType: string,
): T {
	const qs = requestOptions.qs;
	const service = nonEmptyString(qs?.service);
	const legacyUri = 'uri' in requestOptions ? requestOptions.uri : undefined;
	const hasUrl = Boolean(requestOptions.url || requestOptions.baseURL || legacyUri);
	if (!AWS_CREDENTIAL_TYPES.has(credentialsType) || !qs || !service || hasUrl) {
		return requestOptions;
	}

	const requestRegion = 'region' in requestOptions ? requestOptions.region : undefined;
	const region =
		nonEmptyString(qs._region) ?? nonEmptyString(requestRegion) ?? AWS_PLACEHOLDER_REGION;
	const domain = region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com';
	const path = nonEmptyString(qs.path) ?? '';

	let url: URL;
	try {
		url = new URL(`https://${service}.${region}.${domain}${path}`);
	} catch {
		// A service or region that makes no valid host (e.g. `EU (Ireland)`): the mock
		// sees the request as the node sent it.
		return requestOptions;
	}
	if (isRecord(qs.query)) {
		for (const [key, value] of Object.entries(qs.query)) {
			url.searchParams.append(key, String(value));
		}
	}

	// The credential sends the query in the URL only, so `qs` is dropped as well.
	return { ...requestOptions, url: url.toString(), qs: undefined };
}

/**
 * Call the eval mock handler and format its response for the calling helper.
 * When `returnFullResponse` is true, serializes to `{ body: Buffer, headers, statusCode }`
 * matching the shape that nodes expect from real HTTP responses.
 * For error responses (status >= 400), throws an error matching the HTTP library's
 * error shape so nodes handle it identically to real HTTP failures, unless the
 * request set `ignoreHttpStatusErrors`.
 * Returns `undefined` if the handler did not produce a response.
 */
export async function callEvalMockHandler(
	handler: EvalLlmMockHandler,
	requestOptions: IHttpRequestOptions,
	node: INode,
	returnFullResponse?: boolean,
	httpLibrary: 'axios' | 'legacy' = 'axios',
): Promise<unknown> {
	const response = await handler(requestOptions, node);
	if (!response) return undefined;
	// Eval mocks and request guards both answer here. Their answer is not a model call.
	markSimulatedResponse();

	if (
		response.statusCode >= 400 &&
		!ignoresStatusError(requestOptions.ignoreHttpStatusErrors, response.statusCode)
	) {
		throwHttpError(response, httpLibrary);
	}

	return returnFullResponse ? serializeMockToHttpResponse(response, requestOptions) : response.body;
}

// Same rule as @n8n/backend-network: `true` ignores every status, the config form all but `except`.
function ignoresStatusError(
	option: IHttpRequestOptions['ignoreHttpStatusErrors'],
	statusCode: number,
): boolean {
	if (option === true) return true;
	if (typeof option === 'object' && option.ignore) return !option.except.includes(statusCode);
	return false;
}

/**
 * Throw an error matching what the real HTTP library would throw,
 * so node error handling (retries, continueOnFail, NodeApiError) works identically.
 */
function throwHttpError(response: EvalMockHttpResponse, library: 'axios' | 'legacy'): never {
	const message = `Request failed with status code ${response.statusCode}`;

	if (library === 'axios') {
		// Match AxiosError shape: error.response.{status, data, headers}, error.isAxiosError
		throw Object.assign(new Error(message), {
			isAxiosError: true,
			response: {
				status: response.statusCode,
				statusText: message,
				data: response.body,
				headers: response.headers,
			},
		});
	}

	// Match legacy request-promise error shape: error.statusCode, error.response.body
	throw Object.assign(new Error(message), {
		statusCode: response.statusCode,
		response: {
			statusCode: response.statusCode,
			body: response.body,
			headers: response.headers,
		},
	});
}
