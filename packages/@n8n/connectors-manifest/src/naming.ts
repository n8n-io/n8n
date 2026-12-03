function pascalCase(value: string): string {
	return value
		.split(/[-_]/)
		.filter(Boolean)
		.map((part) => part[0].toUpperCase() + part.slice(1))
		.join('');
}

/** Type name of the n8n credential that n8n generates for an auth method. */
export function getN8nCredentialTypeName(slug: string, authId: string): string {
	return `connectors${pascalCase(slug)}${pascalCase(authId)}Api`;
}

/** Type name (without package prefix) of the n8n node that n8n generates for an integration. */
export function getN8nNodeTypeName(slug: string): string {
	return `connectors${pascalCase(slug)}`;
}

export const TOOL_NAME_SEPARATOR = '__';

export function getActionToolName(slug: string, action: string): string {
	return `${slug.replaceAll('-', '_')}${TOOL_NAME_SEPARATOR}${action}`;
}

export function getMcpToolName(slug: string, tool: string): string {
	return `${slug.replaceAll('-', '_')}${TOOL_NAME_SEPARATOR}mcp${TOOL_NAME_SEPARATOR}${tool}`;
}

export function getProxyToolName(slug: string): string {
	return `${slug.replaceAll('-', '_')}${TOOL_NAME_SEPARATOR}http_request`;
}
