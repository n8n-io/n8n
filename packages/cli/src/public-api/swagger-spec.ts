import { isRecord } from '@n8n/utils/is-record';
import path from 'node:path';
import type { OpenAPIV3 } from 'openapi-types';
import type { JsonObject } from 'swagger-ui-express';

// GitBook extension reference - https://gitbook.com/docs/create-content/openapi/extensions-reference
export const GITBOOK_DISPLAY_NAME_FIELD = 'x-displayName';
export const GITBOOK_PARENT_TAG_FIELD = 'x-parent';

/**
 * Strip GitBook specific nesting tags from the OpenAPI spec.
 * Swagger UI would render these as empty tags otherwise.
 */
export function stripGitBookParentTags(spec: JsonObject): JsonObject {
	const tags = Array.isArray(spec.tags) ? spec.tags : [];

	// Valid tags must be objects
	const validTags = tags.filter(isRecord);

	const parentTagNames = validTags
		.map((tag) => tag[GITBOOK_PARENT_TAG_FIELD])
		.filter((name): name is string => typeof name === 'string');
	const uniqueParentTagNames = new Set(parentTagNames);

	const swaggerTags = validTags.flatMap((tag) => {
		if (uniqueParentTagNames.has(String(tag.name))) {
			return [];
		}

		const child = { ...tag };

		delete child[GITBOOK_PARENT_TAG_FIELD];

		return [child];
	});

	return { ...spec, tags: swaggerTags };
}

export function createSwaggerDocument(
	spec: OpenAPIV3.Document,
	n8nPath: string,
	publicApiEndpoint: string,
	version: string,
): JsonObject {
	const [current, ...others] = spec.servers ?? [];
	const url = path.posix.join('/', n8nPath, publicApiEndpoint, version);
	return {
		...stripGitBookParentTags(spec),
		servers: [{ ...current, url }, ...others],
	};
}

type CopyButtonSystem = {
	React: { createElement(component: unknown, props: unknown): unknown };
	oas3Selectors: {
		selectedServer(): string;
		serverEffectiveValue(server: string): string;
	};
};

// swagger-ui-express sends the function source to the browser. Keep it self-contained.
export function copyEndpointUrlPlugin() {
	const wrapCopyButton =
		(original: unknown, { React, oas3Selectors }: CopyButtonSystem) =>
		(props: { textToCopy: string }) => {
			const server = oas3Selectors.serverEffectiveValue(oas3Selectors.selectedServer());
			const baseUrl = server.startsWith('/') ? window.location.origin + server : server;
			return React.createElement(original, {
				...props,
				textToCopy: baseUrl + props.textToCopy,
			});
		};
	return { wrapComponents: { CopyToClipboardBtn: wrapCopyButton } };
}
