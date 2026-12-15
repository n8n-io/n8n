import type { CurlToJSONResponse } from '@/Interface';

/**
 * Splits `parameters.url` into `parameters.baseUrl` and `parameters.path`
 * when importing cURL into HTTP Request Tool v4.6+.
 */
export function mapCurlParametersForNode(
	parameters: CurlToJSONResponse,
	node: { type: string; typeVersion: number } | null | undefined,
): Record<string, unknown> {
	if (
		!node ||
		!node.type.endsWith('Tool') ||
		node.typeVersion < 4.6 ||
		typeof parameters['parameters.url'] !== 'string'
	) {
		return parameters as unknown as Record<string, unknown>;
	}

	const { 'parameters.url': importedUrl, ...rest } = parameters;
	try {
		const parsed = new URL(importedUrl);
		const pathname = parsed.pathname.replaceAll('%7B', '{').replaceAll('%7D', '}');
		return {
			...rest,
			'parameters.baseUrl': parsed.origin,
			'parameters.path': pathname === '/' ? '' : pathname,
		};
	} catch {
		return {
			...rest,
			'parameters.baseUrl': importedUrl,
		};
	}
}
