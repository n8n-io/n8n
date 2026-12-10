import { camelCase } from 'change-case';
import type {
	ICredentialType,
	INodeCredentialDescription,
	INodeProperties,
	INodeTypeDescription,
	Themed,
} from 'n8n-workflow';

import {
	getMcpRegistryAiGatewayCredentialTypeName,
	getMcpRegistryCredentialOptions,
	getMcpRegistryCredentialTypeName,
	MCP_BASE_OAUTH2_CREDENTIAL_NAME,
	MCP_REGISTRY_PACKAGE_NAME,
	getConfiguredEndpointUrl,
	resolveMcpRegistryConnection,
} from './mcp-registry-connection';
import {
	AI_GATEWAY_MANAGED_AUTH_TYPE,
	isAiGatewayAction,
	mcpRegistryExtendsCredentialSchema,
	mcpRegistryUsesCredentialsSchema,
	type McpRegistryAiGatewayPair,
	type McpRegistryExtendsCredential,
	type McpRegistryIcon,
	type McpRegistryServer,
	type McpRegistryUsesCredential,
} from './registry/mcp-registry.types';

export {
	LANGCHAIN_PACKAGE_NAME,
	MCP_BASE_OAUTH2_CREDENTIAL_NAME,
	MCP_REGISTRY_BASE_NODE_NAME,
	MCP_REGISTRY_PACKAGE_NAME,
} from './mcp-registry-connection';
export {
	getMcpRegistryCredentialOptions,
	getMcpRegistryCredentialTypeName,
} from './mcp-registry-connection';

/**
 * Predicate that tells whether a credential type name is registered in the runtime.
 */
export type IsKnownCredentialType = (name: string) => boolean;

/**
 * Get node type name based on server's slug
 */
function getMcpRegistryNodeTypeName(server: McpRegistryServer): string {
	return camelCase(server.slug);
}

/**
 * Shared identity fields for every synthetic credential the registry produces.
 */
function getMcpRegistryCredentialHeader(
	server: McpRegistryServer,
): Pick<ICredentialType, 'name' | 'icon' | 'displayName'> {
	return {
		name: getMcpRegistryCredentialTypeName(server),
		icon: `node:${MCP_REGISTRY_PACKAGE_NAME}.${getMcpRegistryNodeTypeName(server)}`,
		displayName: `${server.title} MCP OAuth2`,
	};
}

/**
 * Locks the synthetic credential's HTTP requests to the MCP server's hostname.
 */
function buildDomainRestrictionProperties(hostname: string): INodeProperties[] {
	return [
		{
			displayName: 'Allowed HTTP Request Domains',
			name: 'allowedHttpRequestDomains',
			type: 'hidden',
			default: 'domains',
		},
		{
			displayName: 'Allowed Domains',
			name: 'allowedDomains',
			type: 'hidden',
			default: hostname,
		},
	];
}

/**
 * Registry MCP server → service-specific credential type for OAuth2 auth type.
 * Plain `oauth2` credentials have no user-editable, host-bearing field of
 * their own to resolve a templated URL against, so templated remotes are
 * unsupported here and drop the row, same as an unparseable URL.
 */
function serverToOAuth2CredentialDescription(server: McpRegistryServer): ICredentialType | null {
	const remote = resolveMcpRegistryConnection(server);
	if (!remote || remote.isTemplated) return null;

	return {
		...getMcpRegistryCredentialHeader(server),
		extends: [MCP_BASE_OAUTH2_CREDENTIAL_NAME],
		properties: [
			{
				displayName: 'Use Dynamic Client Registration',
				name: 'useDynamicClientRegistration',
				type: 'hidden',
				default: true,
			},
			{
				displayName: 'Server URL',
				name: 'serverUrl',
				type: 'hidden',
				default: getConfiguredEndpointUrl(remote),
			},
			{
				displayName: 'Resource URL',
				name: 'resourceUrl',
				type: 'hidden',
				default: '',
			},
			...buildDomainRestrictionProperties(remote.endpointHostname),
		],
	};
}

/**
 * Parses `extendsCredential`, applies the predicate, and drops null/undefined override values.
 */
function getValidatedExtendsCredential(
	server: McpRegistryServer,
	isKnownCredentialType: IsKnownCredentialType,
) {
	if (server.authType !== 'extendsCredential') return null;

	const parseResult = mcpRegistryExtendsCredentialSchema.safeParse(server.extendsCredential);
	if (!parseResult.success) return null;

	const { extends: parentType, ...rawOverrides } = parseResult.data;
	if (!isKnownCredentialType(parentType)) return null;

	const overrides = Object.fromEntries(
		Object.entries(rawOverrides).filter(([, value]) => value !== null && value !== undefined),
	) as Record<
		keyof Omit<McpRegistryExtendsCredential, 'extends'>,
		NonNullable<McpRegistryExtendsCredential[keyof Omit<McpRegistryExtendsCredential, 'extends'>]>
	>;

	return { parentType, overrides };
}

function getValidatedUsesCredentials(
	server: McpRegistryServer,
	isKnownCredentialType: IsKnownCredentialType,
): McpRegistryUsesCredential[] | null {
	if (server.authType !== 'usesCredentials') return null;

	const parseResult = mcpRegistryUsesCredentialsSchema.safeParse(server.usesCredentials);
	if (!parseResult.success) return null;
	const supportedCredentials = parseResult.data.filter(({ credentialType }) =>
		isKnownCredentialType(credentialType),
	);
	return supportedCredentials.length > 0 ? supportedCredentials : null;
}

/**
 * Builds a dedicated credential type extending a known n8n credential. A
 * templated remote has no literal hostname, so the endpoint and the domain
 * pin are both written as `$self`-expressions resolved against the parent
 * credential's own `host` field, the same field the Strapi-authored URL
 * template itself already depends on.
 */
function serverToExtendedCredentialDescription(
	server: McpRegistryServer,
	isKnownCredentialType: IsKnownCredentialType,
): ICredentialType | null {
	const validated = getValidatedExtendsCredential(server, isKnownCredentialType);
	if (!validated) return null;

	const remote = resolveMcpRegistryConnection(server);
	if (!remote) return null;

	// A row that fixes `scope` makes the parent's "Custom Scopes" toggle dead
	// weight, so hide it unless the row sets `customScopes` itself.
	if (validated.overrides.scope !== undefined && validated.overrides.customScopes === undefined) {
		validated.overrides.customScopes = false;
	}

	const overrideProperties: INodeProperties[] = Object.entries(validated.overrides).map(
		([name, value]) => ({
			displayName: name,
			name,
			type: 'hidden',
			default: value,
		}),
	);

	const serverUrlProperty: INodeProperties = {
		displayName: 'Server URL',
		name: 'serverUrl',
		type: 'hidden',
		default: getConfiguredEndpointUrl(remote),
	};
	const serverUrlOverride = remote.isTemplated ? [serverUrlProperty] : [];

	const allowedDomainsDefault = remote.isTemplated
		? '={{$self["host"].extractDomain()}}'
		: remote.endpointHostname;

	return {
		...getMcpRegistryCredentialHeader(server),
		extends: [validated.parentType],
		properties: [
			...overrideProperties,
			...serverUrlOverride,
			...buildDomainRestrictionProperties(allowedDomainsDefault),
		],
	};
}

/**
 * Builds the credential type of an AI Gateway row. It has no base type and no
 * fields: the node slot holds the managed marker, and the credentials helper
 * mints the token without reading this type.
 */
function serverToAiGatewayCredentialDescription(server: McpRegistryServer): ICredentialType | null {
	if (!resolveMcpRegistryConnection(server)) return null;

	return {
		name: getMcpRegistryAiGatewayCredentialTypeName(server.slug),
		icon: `node:${MCP_REGISTRY_PACKAGE_NAME}.${getMcpRegistryNodeTypeName(server)}`,
		displayName: `${server.title} Gateway credits`,
		// Nobody creates this credential: the node slot holds the managed marker.
		hidden: true,
		properties: [],
	};
}

/**
 * Get the `credentials` property for node description based on the server's auth type
 */
function getNodeDescriptionCredentials(
	server: McpRegistryServer,
	isKnownCredentialType: IsKnownCredentialType,
): INodeCredentialDescription[] {
	switch (server.authType) {
		case 'oauth2':
			return [{ name: getMcpRegistryCredentialTypeName(server), required: true }];
		case 'extendsCredential': {
			const validated = getValidatedExtendsCredential(server, isKnownCredentialType);
			if (!validated) return [];
			return [{ name: getMcpRegistryCredentialTypeName(server), required: true }];
		}
		case 'usesCredentials': {
			const credentials = getValidatedUsesCredentials(server, isKnownCredentialType);
			if (!credentials) return [];
			if (credentials.length === 1) {
				return [{ name: credentials[0].credentialType, required: true }];
			}
			return credentials.map(({ credentialType, value }) => ({
				name: credentialType,
				required: true,
				displayOptions: { show: { authentication: [value] } },
			}));
		}
		case AI_GATEWAY_MANAGED_AUTH_TYPE:
			return [{ name: getMcpRegistryAiGatewayCredentialTypeName(server.slug), required: true }];
		default:
			return [];
	}
}

function getAuthenticationProperty(
	server: McpRegistryServer,
	isKnownCredentialType: IsKnownCredentialType,
): INodeProperties | null {
	const credentials = getValidatedUsesCredentials(server, isKnownCredentialType);
	if (!credentials || credentials.length < 2) return null;

	return {
		displayName: 'Authentication',
		name: 'authentication',
		type: 'options',
		noDataExpression: true,
		options: credentials.map(({ name, value }) => ({ name, value })),
		default: credentials[0].value,
	};
}
const ICON_MIME_PREFERENCE: Array<McpRegistryIcon['mimeType']> = [
	'image/svg+xml',
	'image/webp',
	'image/png',
	'image/jpeg',
	'image/jpg',
];

/**
 * Picks the icon with the most preferred mime type (SVG > WebP > PNG > JPG),
 * falling back to the first icon when no mime type is set.
 */
function preferredIcon(icons: McpRegistryIcon[]): McpRegistryIcon | undefined {
	for (const mimeType of ICON_MIME_PREFERENCE) {
		const match = icons.find((icon) => icon.mimeType === mimeType);
		if (match) return match;
	}
	return icons[0];
}

/**
 * Returns a themed icon URL when both light and dark variants exist,
 * otherwise the URL of the most preferred icon (or undefined when none are provided).
 */
function pickIconUrl(icons: McpRegistryIcon[]): Themed<string> | undefined {
	const light = preferredIcon(icons.filter((icon) => icon.theme === 'light'));
	const dark = preferredIcon(icons.filter((icon) => icon.theme === 'dark'));
	if (light && dark) return { light: light.src, dark: dark.src };
	return preferredIcon(icons)?.src;
}

function withRemoteDefaults(
	properties: INodeProperties[],
	transport: 'httpStreamable' | 'sse',
	endpointUrl: string,
): INodeProperties[] {
	return properties.map((property) => {
		if (property.name === 'endpointUrl') return { ...property, default: endpointUrl };
		if (property.name === 'serverTransport') return { ...property, default: transport };
		return property;
	});
}

/**
 * Adds the Gateway credits choice of a paired server. It goes first in the
 * selector, but the default stays the own option, because saved workflows omit
 * default values.
 */
function addAiGatewayChoice(
	description: INodeTypeDescription,
	server: McpRegistryServer,
	aiGateway: McpRegistryAiGatewayPair,
): void {
	// The node drops registry credential types that n8n does not know. Use the first option that the
	// node kept, so the default does not point at a credential that the node hides.
	const declaredTypes = new Set((description.credentials ?? []).map(({ name }) => name));
	const ownOption = getMcpRegistryCredentialOptions({ ...server, aiGateway: undefined }).find(
		({ credentialType }) => declaredTypes.has(credentialType),
	);
	if (!ownOption) return;
	const aiGatewayOption = { name: 'Gateway credits', value: 'aiGateway' };
	description.credentials = [
		// A single own credential has no selector yet, so it gets one.
		...(description.credentials ?? []).map((credential) =>
			credential.displayOptions
				? credential
				: { ...credential, displayOptions: { show: { authentication: [ownOption.value] } } },
		),
		{
			name: getMcpRegistryAiGatewayCredentialTypeName(aiGateway.slug),
			required: true,
			displayOptions: { show: { authentication: [aiGatewayOption.value] } },
		},
	];

	const authenticationProperty = description.properties.find(
		({ name }) => name === 'authentication',
	);
	if (authenticationProperty) {
		authenticationProperty.options = [aiGatewayOption, ...(authenticationProperty.options ?? [])];
		return;
	}
	description.properties = [
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			noDataExpression: true,
			options: [aiGatewayOption, { name: ownOption.name, value: ownOption.value }],
			default: ownOption.value,
		},
		...description.properties,
	];
}

/** Whether the loader can load the server, by the same rules as `serverToNodeDescription`. */
export function canLoadMcpRegistryServer(
	server: McpRegistryServer,
	isKnownCredentialType: IsKnownCredentialType,
): boolean {
	return (
		resolveMcpRegistryConnection(server) !== null &&
		getNodeDescriptionCredentials(server, isKnownCredentialType).length > 0 &&
		(server.authType === 'usesCredentials' ||
			serverToCredentialDescription(server, isKnownCredentialType) !== null)
	);
}

/**
 * Registry MCP server → service-specific credential type depending on auth type for the server
 */
export function serverToCredentialDescription(
	server: McpRegistryServer,
	isKnownCredentialType: IsKnownCredentialType,
): ICredentialType | null {
	switch (server.authType) {
		case 'oauth2':
			return serverToOAuth2CredentialDescription(server);
		case 'extendsCredential':
			return serverToExtendedCredentialDescription(server, isKnownCredentialType);
		case AI_GATEWAY_MANAGED_AUTH_TYPE:
			return serverToAiGatewayCredentialDescription(server);
		case 'usesCredentials':
			return null;
		default:
			return null;
	}
}

/**
 * Registry MCP server + runtime base description → synthetic node type
 */
export function serverToNodeDescription(
	server: McpRegistryServer,
	baseDescription: INodeTypeDescription,
	isKnownCredentialType: IsKnownCredentialType,
): INodeTypeDescription | null {
	if (
		server.authType !== 'oauth2' &&
		server.authType !== 'extendsCredential' &&
		server.authType !== 'usesCredentials' &&
		server.authType !== AI_GATEWAY_MANAGED_AUTH_TYPE
	) {
		return null;
	}

	const connection = resolveMcpRegistryConnection(server);
	if (!connection) return null;
	const credentials = getNodeDescriptionCredentials(server, isKnownCredentialType);
	if (credentials.length === 0) return null;

	// An action is named after its task ("Read web page"). Node search ranks an exact
	// name match first, so a search for the task finds it.
	const displayName = isAiGatewayAction(server) ? server.title : `${server.title} MCP`;
	const description = structuredClone(baseDescription);

	// A paired AI Gateway row stays loaded for saved workflows. Its twin offers it.
	if (server.status === 'deprecated' || server.pairedSlug) {
		description.hidden = true;
	} else {
		delete description.hidden;
	}
	description.displayName = displayName;
	description.name = camelCase(server.slug);
	description.iconUrl = pickIconUrl(server.icons);
	description.description = server.tagline;
	description.defaults = { name: displayName };
	description.credentials = credentials;
	if (description.codex) {
		description.codex.alias?.push(...new Set([server.title, displayName]));
		// An action is named after a task, so its tags ("web-scraping") are the words
		// a user searches for. Other rows keep their alias.
		if (isAiGatewayAction(server)) {
			description.codex.alias?.push(...(server.tags ?? []).map((tag) => tag.replaceAll('-', ' ')));
		}
		if (server.websiteUrl) {
			description.codex.resources = { primaryDocumentation: [{ url: server.websiteUrl }] };
		}
	}
	description.properties = withRemoteDefaults(
		description.properties,
		connection.transport,
		getConfiguredEndpointUrl(connection),
	);
	const authenticationProperty = getAuthenticationProperty(server, isKnownCredentialType);
	if (authenticationProperty) {
		description.properties = [authenticationProperty, ...description.properties];
	}
	if (server.aiGateway) addAiGatewayChoice(description, server, server.aiGateway);
	description.builderHint = {
		...description.builderHint,
		// An action has no native node to compare with, so its hint says what it is for.
		searchHint: isAiGatewayAction(server)
			? `Gateway credits action: ${server.title}. Wire it as an ai_tool of an AI Agent. It runs on Gateway credits, so it needs no account or API key.`
			: `Agent-optimised ${server.title} integration. When wiring an ai_tool to an AI Agent for ${server.title}, use THIS node, not the native action node — this variant exposes ${server.title}'s tools in the shape AI Agents expect and ships pre-configured connection details.`,
	};

	return description;
}
