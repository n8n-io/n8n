import {
	type Action,
	type AuthMethod,
	type HttpMethod,
	type InputProperty,
	isAllowedUrl,
	isApiKeyAuthMethod,
	type Manifest,
	renderPath,
	renderValue,
	shapeOutput,
} from '@n8n/connectors-manifest';
import { isRecord } from '@n8n/utils/is-record';

import { ToolError } from '../errors';
import {
	type ConnectionAuth,
	type HttpClientOptions,
	type HttpResponse,
	sendRequest,
} from './http-client';

const HTTP_METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

function isHttpMethod(value: string): value is HttpMethod {
	return HTTP_METHODS.includes(value);
}

/** Builds the auth of a connection. Checks that an overridden base URL is allowed. */
export function buildConnectionAuth(
	manifest: Manifest,
	authMethodId: string,
	data: Record<string, string>,
): ConnectionAuth {
	const method = manifest.auth.find((m) => m.id === authMethodId);
	if (!method) {
		throw new ToolError(`The integration has no auth method "${authMethodId}" anymore.`);
	}
	if (!isApiKeyAuthMethod(method)) {
		throw new ToolError(`The auth method "${authMethodId}" works only with the MCP server.`);
	}
	const override = method.fields.find((field) => field.overrides === 'baseUrl');
	const overrideValue = override ? data[override.name]?.trim().replace(/\/+$/, '') : undefined;
	// The field default is the public API URL. It must not replace a base URL that a registry overlay set.
	const isDefault =
		!overrideValue || overrideValue === override?.default?.trim().replace(/\/+$/, '');
	const baseUrl = isDefault ? manifest.baseUrl : overrideValue;
	if (baseUrl !== undefined && !isAllowedUrl(baseUrl, manifest.allowedHosts)) {
		throw new ToolError(
			`The connection's API URL host is not allowed. Allowed hosts: ${manifest.allowedHosts.join(', ')}.`,
		);
	}
	return {
		method,
		data,
		baseUrl,
		headers: manifest.headers ?? {},
		allowedHosts: manifest.allowedHosts,
	};
}

/** Fills secret and default values that the stored data does not have. */
export function withFieldDefaults(method: AuthMethod, data: Record<string, string>) {
	if (!isApiKeyAuthMethod(method)) return data;
	const result: Record<string, string> = {};
	for (const field of method.fields) {
		const value = data[field.name] ?? field.default;
		if (value !== undefined) result[field.name] = value;
	}
	return result;
}

function typeMatches(property: InputProperty, value: unknown): boolean {
	switch (property.type) {
		case 'string':
			return typeof value === 'string';
		case 'number':
			return typeof value === 'number' && Number.isFinite(value);
		case 'integer':
			return typeof value === 'number' && Number.isInteger(value);
		case 'boolean':
			return typeof value === 'boolean';
		case 'array':
			return Array.isArray(value);
		case 'object':
			return isRecord(value);
	}
}

/**
 * Checks tool arguments against the action's input schema and applies defaults.
 * Numbers sent as strings are converted, because some LLMs send them that way.
 */
export function prepareInput(
	action: Action,
	args: Record<string, unknown>,
): Record<string, unknown> {
	const problems: string[] = [];
	const input: Record<string, unknown> = {};

	for (const [name, property] of Object.entries(action.input.properties)) {
		let value = args[name] ?? property.default;
		if (value === undefined || value === null || value === '') continue;
		if (
			(property.type === 'integer' || property.type === 'number') &&
			typeof value === 'string' &&
			value.trim() !== '' &&
			!Number.isNaN(Number(value))
		) {
			value = Number(value);
		}
		if (!typeMatches(property, value)) {
			problems.push(`"${name}" must be of type ${property.type}`);
			continue;
		}
		if (property.enum && !property.enum.some((option) => option === value)) {
			problems.push(`"${name}" must be one of: ${property.enum.join(', ')}`);
			continue;
		}
		input[name] = value;
	}

	for (const name of action.input.required ?? []) {
		if (input[name] === undefined && !problems.some((p) => p.startsWith(`"${name}"`))) {
			problems.push(`"${name}" is required`);
		}
	}
	const unknown = Object.keys(args).filter((name) => !(name in action.input.properties));
	if (unknown.length > 0) problems.push(`unknown arguments: ${unknown.join(', ')}`);

	if (problems.length > 0) throw new ToolError(`Invalid arguments: ${problems.join('; ')}.`);
	return input;
}

function upstreamMessage(body: unknown): string | undefined {
	if (isRecord(body) && typeof body.message === 'string') return body.message;
	if (typeof body === 'string' && body.length > 0 && body.length < 500) return body;
	return undefined;
}

/** Turns an error status into a message that helps the LLM decide what to do next. */
export function describeHttpError(response: HttpResponse): string {
	const detail = upstreamMessage(response.body);
	const suffix = detail ? ` The service said: ${detail}` : '';
	switch (response.status) {
		case 401:
			return `The service rejected the connection's credentials (401). Ask the user to check the connection in n8n Connectors.${suffix}`;
		case 403:
			return `The connection has no permission for this request, or a rate limit applies (403).${suffix}`;
		case 404:
			return `Not found (404). Check the arguments. Some services also return 404 when the connection has no access to a private resource.${suffix}`;
		case 422:
			return `The service rejected the input (422).${suffix}`;
		case 429:
			return `Rate limit reached (429). Wait before you try again.${suffix}`;
		default:
			return `The request failed with status ${response.status}.${suffix}`;
	}
}

export class Executor {
	constructor(private readonly options: HttpClientOptions) {}

	async runAction(auth: ConnectionAuth, action: Action, args: Record<string, unknown>) {
		const input = prepareInput(action, args);
		const ctx = { input, auth: auth.data };
		const query = renderValue(action.request.query ?? {}, ctx);
		const headers = renderValue(action.request.headers ?? {}, ctx);
		const response = await sendRequest(
			auth,
			{
				method: action.request.method,
				path: renderPath(action.request.path, ctx),
				query: isRecord(query) ? query : {},
				headers: isRecord(headers)
					? Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)]))
					: {},
				body: action.request.body ? renderValue(action.request.body, ctx) : undefined,
			},
			this.options,
		);
		if (response.status >= 400) throw new ToolError(describeHttpError(response));
		return shapeOutput(action, response.body);
	}

	async runProxy(auth: ConnectionAuth, args: Record<string, unknown>) {
		const method = typeof args.method === 'string' ? args.method.toUpperCase() : 'GET';
		if (!isHttpMethod(method)) {
			throw new ToolError('Invalid arguments: "method" must be GET, POST, PUT, PATCH or DELETE.');
		}
		const path = args.path;
		if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) {
			throw new ToolError('Invalid arguments: "path" must start with a single "/".');
		}
		const response = await sendRequest(
			auth,
			{
				method,
				path,
				query: isRecord(args.query) ? args.query : undefined,
				body: args.body,
			},
			this.options,
		);
		if (response.status >= 400) throw new ToolError(describeHttpError(response));
		return response.body;
	}

	/** Runs the auth method's test request. Without a test, the connection counts as valid. */
	async testConnection(auth: ConnectionAuth): Promise<{ ok: boolean; message: string | null }> {
		const test = auth.method.test;
		if (!test) return { ok: true, message: 'This auth method has no test. The values were saved.' };
		try {
			const response = await sendRequest(
				auth,
				{ method: test.method, path: test.path },
				this.options,
			);
			if (response.status >= 400) return { ok: false, message: describeHttpError(response) };
			return { ok: true, message: null };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}
}
