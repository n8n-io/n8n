import type { ApiKeyAuthMethod, AuthMethod } from '@n8n/connectors-manifest';

/** An auth method with fields. The other type, `mcpOAuth`, is a sign-in in the browser. */
export function isApiKeyMethod(method: AuthMethod): method is ApiKeyAuthMethod {
	return method.type === 'apiKey';
}
