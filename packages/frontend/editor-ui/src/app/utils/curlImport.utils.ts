import { HTTP_REQUEST_TOOL_NODE_TYPE } from '@/app/constants/nodeTypes';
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
		node.type !== HTTP_REQUEST_TOOL_NODE_TYPE ||
		node.typeVersion < 4.6 ||
		typeof parameters['parameters.url'] !== 'string'
	) {
		return parameters as unknown as Record<string, unknown>;
	}

	const { 'parameters.url': importedUrl, ...rest } = parameters;
	try {
		const parsed = new URL(importedUrl);
		// Slice path from the raw string so spaces inside `{{ ... }}` placeholders stay intact.
		const pathname = /^[^:/?#]+:\/\/[^/?#]*([^?#]*)/.exec(importedUrl)?.[1] ?? '';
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
