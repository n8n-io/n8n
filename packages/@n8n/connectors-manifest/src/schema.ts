import { z } from 'zod';

export const REGISTRY_PROTOCOL_VERSION = 1;

const identifier = z
	.string()
	.regex(/^[a-z][a-z0-9_]*$/, 'Use lowercase letters, digits and underscores only');

const slug = z.string().regex(/^[a-z][a-z0-9-]*$/, 'Use lowercase letters, digits and dashes only');

const httpMethod = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export const authFieldSchema = z.object({
	name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/, 'Use letters and digits only'),
	title: z.string(),
	description: z.string().optional(),
	secret: z.boolean().optional(),
	required: z.boolean().optional(),
	default: z.string().optional(),
	/** The value of this field replaces the manifest's `baseUrl` for the connection. */
	overrides: z.literal('baseUrl').optional(),
});

export const apiKeyAuthMethodSchema = z.object({
	id: identifier,
	type: z.literal('apiKey'),
	title: z.string(),
	description: z.string().optional(),
	fields: z.array(authFieldSchema).min(1),
	inject: z.object({
		headers: z.record(z.string(), z.string()).optional(),
		query: z.record(z.string(), z.string()).optional(),
	}),
	test: z.object({ method: httpMethod, path: z.string() }).optional(),
});

/**
 * OAuth with the authorization server of the integration's MCP server, as the MCP
 * authorization spec describes: discovery, dynamic client registration and PKCE.
 * The user signs in to the service in the browser. Only the MCP server accepts it.
 */
export const mcpOAuthAuthMethodSchema = z.object({
	id: identifier,
	type: z.literal('mcpOAuth'),
	title: z.string(),
	description: z.string().optional(),
	/** Scopes to request. Omit to use the scopes that the server advertises. */
	scopes: z.array(z.string()).optional(),
});

export const authMethodSchema = z.discriminatedUnion('type', [
	apiKeyAuthMethodSchema,
	mcpOAuthAuthMethodSchema,
]);

export const inputPropertySchema: z.ZodType<InputProperty> = z.lazy(() =>
	z
		.object({
			type: z.enum(['string', 'number', 'integer', 'boolean', 'array', 'object']),
			title: z.string().optional(),
			description: z.string().optional(),
			enum: z.array(z.union([z.string(), z.number()])).optional(),
			default: z.unknown().optional(),
			items: inputPropertySchema.optional(),
			properties: z.record(z.string(), inputPropertySchema).optional(),
		})
		.passthrough(),
);

export interface InputProperty {
	type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
	title?: string;
	description?: string;
	enum?: Array<string | number>;
	default?: unknown;
	items?: InputProperty;
	properties?: Record<string, InputProperty>;
	[key: string]: unknown;
}

export const actionSchema = z.object({
	name: identifier,
	group: identifier,
	title: z.string(),
	description: z.string(),
	annotations: z
		.object({
			readOnlyHint: z.boolean().optional(),
			destructiveHint: z.boolean().optional(),
			idempotentHint: z.boolean().optional(),
			openWorldHint: z.boolean().optional(),
		})
		.optional(),
	/** IDs of the auth methods that this action accepts. Defaults to all auth methods. */
	auth: z.array(identifier).optional(),
	input: z.object({
		type: z.literal('object'),
		required: z.array(z.string()).optional(),
		properties: z.record(z.string(), inputPropertySchema),
	}),
	request: z.object({
		method: httpMethod,
		path: z.string().startsWith('/'),
		query: z.record(z.string(), z.unknown()).optional(),
		headers: z.record(z.string(), z.string()).optional(),
		body: z.record(z.string(), z.unknown()).optional(),
	}),
	output: z
		.object({
			/** Dot path of the property to return instead of the whole response. */
			root: z.string().optional(),
			/** Dot paths to keep. Arrays apply the remaining path to every item. */
			pick: z.array(z.string()).min(1).optional(),
		})
		.optional(),
});

export const mcpBindingSchema = z.object({
	url: z.string().url(),
	transport: z.literal('streamable-http'),
	auth: z.array(identifier).min(1),
	/** Upstream tool names to expose. Omit to expose all tools. */
	include: z.array(z.string()).optional(),
	/** Upstream tool names to hide. Applies after `include`. */
	exclude: z.array(z.string()).optional(),
});

export const proxySchema = z.object({
	enabled: z.boolean(),
	description: z.string().optional(),
});

export const manifestSchema = z.object({
	slug,
	version: z.string(),
	title: z.string(),
	description: z.string(),
	/** Path relative to the registry endpoint, or an absolute URL. */
	icon: z.string().optional(),
	/** The API URL of actions, the proxy and the auth test. An integration with only an MCP server has none. */
	baseUrl: z.string().url().optional(),
	/** Headers for every API request: actions, the proxy and the auth test. Not sent to the MCP server. */
	headers: z.record(z.string(), z.string()).optional(),
	allowedHosts: z.array(z.string()).min(1),
	auth: z.array(authMethodSchema).min(1),
	actions: z.array(actionSchema),
	mcp: mcpBindingSchema.optional(),
	proxy: proxySchema.optional(),
});

export const overlaySchema = z.object({
	slug,
	version: z.string().optional(),
	mode: z.enum(['patch', 'hide']),
	title: z.string().optional(),
	description: z.string().optional(),
	baseUrl: z.string().url().optional(),
	/** Replaces the headers of the lower layer. */
	headers: z.record(z.string(), z.string()).optional(),
	/** Replaces the hosts of the lower layer. */
	allowedHosts: z.array(z.string()).min(1).optional(),
	/** Adds actions. An action with an existing name replaces that action. */
	addActions: z.array(actionSchema).optional(),
	removeActions: z.array(z.string()).optional(),
	/** `null` removes the MCP binding. */
	mcp: mcpBindingSchema.nullable().optional(),
	removeMcpTools: z.array(z.string()).optional(),
	proxy: proxySchema.optional(),
});

export const registryIndexEntrySchema = z.object({
	slug,
	version: z.string(),
	path: z.string(),
	sha256: z.string().regex(/^[a-f0-9]{64}$/),
	kind: z.enum(['manifest', 'overlay']),
});

export const registryIndexSchema = z.object({
	protocolVersion: z.literal(REGISTRY_PROTOCOL_VERSION),
	name: z.string(),
	integrations: z.array(registryIndexEntrySchema),
});

export type AuthField = z.infer<typeof authFieldSchema>;
export type AuthMethod = z.infer<typeof authMethodSchema>;
export type ApiKeyAuthMethod = z.infer<typeof apiKeyAuthMethodSchema>;
export type McpOAuthAuthMethod = z.infer<typeof mcpOAuthAuthMethodSchema>;

export function isApiKeyAuthMethod(method: AuthMethod): method is ApiKeyAuthMethod {
	return method.type === 'apiKey';
}
export type Action = z.infer<typeof actionSchema>;
export type McpBinding = z.infer<typeof mcpBindingSchema>;
export type ProxyConfig = z.infer<typeof proxySchema>;
export type Manifest = z.infer<typeof manifestSchema>;
export type Overlay = z.infer<typeof overlaySchema>;
export type RegistryIndexEntry = z.infer<typeof registryIndexEntrySchema>;
export type RegistryIndex = z.infer<typeof registryIndexSchema>;
export type HttpMethod = z.infer<typeof httpMethod>;
