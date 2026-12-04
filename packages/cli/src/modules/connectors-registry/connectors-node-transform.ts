import {
	getN8nCredentialTypeName,
	getN8nNodeTypeName,
	isApiKeyAuthMethod,
	isEmptyValue,
	parseSingleRef,
	parseTemplate,
	shapeOutput,
	type Action,
	type ApiKeyAuthMethod,
	type InputProperty,
	type Manifest,
	type TemplateRoot,
} from '@n8n/connectors-manifest';
import { isRecord } from '@n8n/utils/is-record';
import {
	NodeConnectionTypes,
	type IAuthenticateGeneric,
	type ICredentialTestRequest,
	type ICredentialType,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type IN8nHttpFullResponse,
	type INodeCredentialDescription,
	type INodeExecutionData,
	type INodeProperties,
	type INodePropertyOptions,
	type INodeType,
	type INodeTypeDescription,
	type NodeParameterValueType,
	type PostReceiveAction,
	type PreSendAction,
} from 'n8n-workflow';

/** Package prefix of the generated node types, for example `@n8n/connectors.connectorsGithub`. */
export const CONNECTORS_PACKAGE_NAME = '@n8n/connectors';

const DISPLAY_SUFFIX = '(Connectors)';
const FALLBACK_ICON = 'fa:plug';

export interface ConnectorsIntegration {
	manifest: Manifest;
	/** Absolute URL of the integration icon, if the registry has one. */
	iconUrl?: string;
}

type InputProperties = Record<string, InputProperty>;

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

function accessor(base: string, path: string[]): string {
	return path.reduce(
		(expr, key) => (IDENTIFIER.test(key) ? `${expr}.${key}` : `${expr}[${JSON.stringify(key)}]`),
		base,
	);
}

function humanize(name: string): string {
	return name
		.split(/[_-]/)
		.filter(Boolean)
		.map((part) => part[0].toUpperCase() + part.slice(1))
		.join(' ');
}

function isJsonInput(property: InputProperty | undefined): boolean {
	return property?.type === 'object' || property?.type === 'array';
}

/**
 * The n8n expression (without `{{ }}`) of a template reference. `json` parameters hold
 * their value as a string, so they are parsed before use.
 */
function refToExpression(
	root: TemplateRoot,
	path: string[],
	inputProperties: InputProperties,
): string {
	if (root === 'auth') return accessor('$credentials', path);

	const [name, ...rest] = path;
	const parameter = accessor('$parameter', [name]);
	if (!isJsonInput(inputProperties[name])) return accessor(parameter, rest);

	const parsed = `(typeof ${parameter} === "string" ? JSON.parse(${parameter} || "null") : ${parameter})`;
	return rest.reduce((expr, key) => `((${expr}) || {})[${JSON.stringify(key)}]`, parsed);
}

/**
 * Converts a manifest template to an n8n parameter value. A template that is exactly one
 * reference keeps the type of the referenced value, the same as the manifest template engine.
 */
function templateToExpression(
	template: string,
	inputProperties: InputProperties = {},
	encode = false,
): string {
	const single = parseSingleRef(template);
	if (single && !encode) {
		return `={{ ${refToExpression(single.root, single.path, inputProperties)} }}`;
	}

	const tokens = parseTemplate(template);
	if (tokens.every((token) => token.kind === 'text')) return template;

	return (
		'=' +
		tokens
			.map((token) => {
				if (token.kind === 'text') return token.value;
				const expr = refToExpression(token.root, token.path, inputProperties);
				return encode ? `{{ encodeURIComponent(String(${expr} ?? "")) }}` : `{{ ${expr} ?? "" }}`;
			})
			.join('')
	);
}

function convertValue(value: unknown, inputProperties: InputProperties): unknown {
	if (typeof value === 'string') return templateToExpression(value, inputProperties);
	if (Array.isArray(value)) return value.map((inner) => convertValue(inner, inputProperties));
	if (isRecord(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, inner]) => [key, convertValue(inner, inputProperties)]),
		);
	}
	return value;
}

function convertStringRecord(
	record: Record<string, string> | undefined,
	inputProperties: InputProperties = {},
): Record<string, string> | undefined {
	if (!record) return undefined;
	return Object.fromEntries(
		Object.entries(record).map(([key, value]) => [
			key,
			templateToExpression(value, inputProperties),
		]),
	);
}

/** Drops empty values deeply, the same as the manifest template engine does for rendered values. */
export function dropEmptyValues(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(dropEmptyValues);
	if (isRecord(value)) {
		const result: Record<string, unknown> = {};
		for (const [key, inner] of Object.entries(value)) {
			const cleaned = dropEmptyValues(inner);
			if (!isEmptyValue(cleaned)) result[key] = cleaned;
		}
		return result;
	}
	return value;
}

interface BaseUrlField {
	name: string;
	default: string;
}

function trimTrailingSlashes(url: string): string {
	return url.replace(/\/+$/, '');
}

/** A JS string literal that cannot close an n8n `{{ }}` block. */
function stringLiteral(value: string): string {
	return JSON.stringify(value).replace(/\{/g, '\\u007b').replace(/\}/g, '\\u007d');
}

function getBaseUrlFields(auths: ApiKeyAuthMethod[]): BaseUrlField[] {
	const fields = new Map<string, BaseUrlField>();
	for (const auth of auths) {
		for (const field of auth.fields) {
			if (field.overrides !== 'baseUrl') continue;
			const entry = { name: field.name, default: trimTrailingSlashes(field.default ?? '') };
			fields.set(`${entry.name}\n${entry.default}`, entry);
		}
	}
	return [...fields.values()];
}

/**
 * The base URL of a request. A field that overrides the base URL applies only when it is set
 * and differs from its default, so the field default (the public API URL) never replaces a
 * base URL that a registry overlay set.
 */
function baseUrlExpression(manifest: Manifest, fields: BaseUrlField[]): string {
	const manifestBaseUrl = trimTrailingSlashes(manifest.baseUrl ?? '');
	if (fields.length === 0) return manifestBaseUrl;

	const expression = fields.reduceRight((fallback, field) => {
		const value = accessor('$credentials', [field.name]);
		const trimmed = `${value}.replace(/\\/+$/, "")`;
		return `(${value} && ${trimmed} !== ${stringLiteral(field.default)}) ? ${trimmed} : ${fallback}`;
	}, stringLiteral(manifestBaseUrl));
	return `={{ ${expression} }}`;
}

// ---- Credential types -----------------------------------------------------------

export function authMethodToCredentialType(
	manifest: Manifest,
	auth: ApiKeyAuthMethod,
	iconUrl?: string,
): ICredentialType {
	const properties: INodeProperties[] = auth.fields.map((field) => ({
		displayName: field.title,
		name: field.name,
		type: 'string',
		...(field.secret ? { typeOptions: { password: true } } : {}),
		default: field.default ?? '',
		...(field.required ? { required: true } : {}),
		...(field.description ? { description: field.description } : {}),
	}));

	const authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			...(auth.inject.headers ? { headers: convertStringRecord(auth.inject.headers) } : {}),
			...(auth.inject.query ? { qs: convertStringRecord(auth.inject.query) } : {}),
		},
	};

	const credentialType: ICredentialType = {
		name: getN8nCredentialTypeName(manifest.slug, auth.id),
		displayName: `${manifest.title} ${auth.title} ${DISPLAY_SUFFIX}`,
		...(iconUrl ? { iconUrl } : { icon: FALLBACK_ICON }),
		properties,
		authenticate,
	};

	if (auth.test) {
		const test: ICredentialTestRequest = {
			request: {
				baseURL: baseUrlExpression(manifest, getBaseUrlFields([auth])),
				url: auth.test.path,
				method: auth.test.method,
				...(manifest.headers ? { headers: convertStringRecord(manifest.headers) } : {}),
			},
		};
		credentialType.test = test;
	}

	return credentialType;
}

/** n8n gets credential types only for API key methods. OAuth sign-ins work only with the MCP server. */
export function manifestToCredentialTypes(integration: ConnectorsIntegration): ICredentialType[] {
	return integration.manifest.auth
		.filter(isApiKeyAuthMethod)
		.map((auth) => authMethodToCredentialType(integration.manifest, auth, integration.iconUrl));
}

/** An integration with only an MCP server has no actions, so n8n generates no node for it. */
export function hasN8nNode(integration: ConnectorsIntegration): boolean {
	return integration.manifest.actions.length > 0 && integration.manifest.baseUrl !== undefined;
}

// ---- Node type --------------------------------------------------------------------

function inputDefault(property: InputProperty, required: boolean): NodeParameterValueType {
	const value = property.default;
	switch (property.type) {
		case 'boolean':
			return typeof value === 'boolean' ? value : false;
		case 'number':
		case 'integer':
			if (typeof value === 'number') return value;
			// An optional number without a default stays empty, so it is not sent.
			return required ? 0 : '';
		case 'array':
		case 'object':
			if (value !== undefined) return JSON.stringify(value, null, 2);
			if (!required) return '';
			return property.type === 'array' ? '[]' : '{}';
		default:
			if (typeof value === 'string' || typeof value === 'number') return value;
			return '';
	}
}

function inputToNodeProperty(
	name: string,
	property: InputProperty,
	required: boolean,
	action: Action,
): INodeProperties {
	const base = {
		displayName: property.title ?? humanize(name),
		name,
		...(property.description ? { description: property.description } : {}),
		...(required ? { required: true } : {}),
		displayOptions: { show: { resource: [action.group], operation: [action.name] } },
	};

	if (property.enum) {
		const options: INodePropertyOptions[] = property.enum.map((value) => ({
			name: String(value),
			value,
		}));
		const hasDefault =
			property.default !== undefined && property.enum.includes(property.default as string);
		if (!required && !hasDefault) options.unshift({ name: '(Not Set)', value: '' });
		return {
			...base,
			type: 'options',
			options,
			default: hasDefault ? (property.default as string | number) : options[0].value,
		};
	}

	const fieldDefault = inputDefault(property, required);
	switch (property.type) {
		case 'boolean':
			return { ...base, type: 'boolean', default: fieldDefault };
		case 'number':
			return { ...base, type: 'number', default: fieldDefault };
		case 'integer':
			return {
				...base,
				type: 'number',
				typeOptions: { numberPrecision: 0 },
				default: fieldDefault,
			};
		case 'array':
		case 'object':
			return { ...base, type: 'json', default: fieldDefault };
		default:
			return { ...base, type: 'string', default: fieldDefault };
	}
}

/** Removes the empty values of optional inputs, so they are not sent. */
const dropEmptyRequestValues: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
) {
	if (isRecord(requestOptions.qs)) {
		requestOptions.qs = dropEmptyValues(requestOptions.qs) as IDataObject;
	}
	if (isRecord(requestOptions.body)) {
		requestOptions.body = dropEmptyValues(requestOptions.body) as IDataObject;
	}
	if (isRecord(requestOptions.headers)) {
		requestOptions.headers = dropEmptyValues(requestOptions.headers) as IDataObject;
	}
	return requestOptions;
};

function toExecutionData(value: unknown): INodeExecutionData {
	return {
		json: isRecord(value) ? (value as IDataObject) : { value: value as IDataObject[string] },
	};
}

function createOutputShaper(action: Action): PostReceiveAction {
	return async function (
		this: IExecuteSingleFunctions,
		_items: INodeExecutionData[],
		response: IN8nHttpFullResponse,
	) {
		const shaped = shapeOutput(action, response.body);
		if (Array.isArray(shaped)) return shaped.map(toExecutionData);
		return [toExecutionData(shaped)];
	};
}

function actionToOperationOption(action: Action): INodePropertyOptions {
	const inputProperties = action.input.properties;
	const { request } = action;

	return {
		name: action.title,
		value: action.name,
		action: action.title,
		description: action.description,
		routing: {
			request: {
				method: request.method,
				url: templateToExpression(request.path, inputProperties, true),
				...(request.query
					? { qs: convertValue(request.query, inputProperties) as IDataObject }
					: {}),
				...(request.body
					? { body: convertValue(request.body, inputProperties) as IDataObject }
					: {}),
				...(request.headers
					? { headers: convertStringRecord(request.headers, inputProperties) }
					: {}),
			},
			send: { preSend: [dropEmptyRequestValues] },
			output: { postReceive: [createOutputShaper(action)] },
		},
	};
}

function getCredentials(manifest: Manifest): INodeCredentialDescription[] {
	const auths = manifest.auth.filter(isApiKeyAuthMethod);
	if (auths.length === 1) {
		return [{ name: getN8nCredentialTypeName(manifest.slug, auths[0].id), required: true }];
	}
	return auths.map((auth) => ({
		name: getN8nCredentialTypeName(manifest.slug, auth.id),
		required: true,
		displayOptions: { show: { authentication: [auth.id] } },
	}));
}

export function manifestToNodeDescription(
	integration: ConnectorsIntegration,
): INodeTypeDescription {
	const { manifest, iconUrl } = integration;
	const displayName = `${manifest.title} ${DISPLAY_SUFFIX}`;

	const groups = [...new Set(manifest.actions.map((action) => action.group))];
	const properties: INodeProperties[] = [];

	const auths = manifest.auth.filter(isApiKeyAuthMethod);
	if (auths.length > 1) {
		properties.push({
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			noDataExpression: true,
			options: auths.map((auth) => ({ name: auth.title, value: auth.id })),
			default: auths[0].id,
		});
	}

	if (groups.length > 0) {
		properties.push({
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			noDataExpression: true,
			options: groups.map((group) => ({ name: humanize(group), value: group })),
			default: groups[0],
		});
	}

	for (const group of groups) {
		const actions = manifest.actions.filter((action) => action.group === group);
		properties.push({
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: { show: { resource: [group] } },
			options: actions.map(actionToOperationOption),
			default: actions[0].name,
		});
	}

	for (const action of manifest.actions) {
		const required = new Set(action.input.required ?? []);
		for (const [name, property] of Object.entries(action.input.properties)) {
			properties.push(inputToNodeProperty(name, property, required.has(name), action));
		}
	}

	return {
		displayName,
		name: getN8nNodeTypeName(manifest.slug),
		...(iconUrl ? { iconUrl } : { icon: FALLBACK_ICON }),
		group: ['transform'],
		version: 1,
		subtitle: '={{ $parameter["operation"] + ": " + $parameter["resource"] }}',
		description: manifest.description,
		defaults: { name: displayName },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: getCredentials(manifest),
		requestDefaults: {
			baseURL: baseUrlExpression(
				manifest,
				getBaseUrlFields(manifest.auth.filter(isApiKeyAuthMethod)),
			),
			...(manifest.headers ? { headers: convertStringRecord(manifest.headers) } : {}),
		},
		codex: {
			categories: ['Development'],
			alias: [manifest.title, manifest.slug, 'Connectors'],
		},
		properties,
	};
}

export function manifestToNodeType(integration: ConnectorsIntegration): INodeType {
	return { description: manifestToNodeDescription(integration) };
}
